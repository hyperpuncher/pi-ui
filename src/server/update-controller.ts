import type { UpdateMode } from "#src/config-schema.ts";
import {
	createInstalledVersionTracker,
	type InstalledVersionTracker,
	installStandaloneUpdate,
} from "#src/self-update.ts";
import {
	type AvailableUpdate,
	checkForUpdate,
	detectInstallChannel,
	type InstallChannel,
	releaseNotesUrl,
	type UpdateProgress,
	upgradeCommand,
} from "#src/update-check.ts";
import { errorMessage } from "#src/utils/errors.ts";
import { version as currentVersion } from "#src/version.ts";

const remoteCheckIntervalMs = 2 * 60 * 60 * 1000;
const diskCheckIntervalMs = 30 * 1000;
const idleRestartGraceMs = 5 * 1000;
const restartFlushDelayMs = 150;

type UpdateControllerOptions = Readonly<{
	mode: UpdateMode;
	onUpdate: (update: AvailableUpdate) => void;
	onRestart?: () => Promise<void>;
	hasActiveClients: () => boolean;
	hasRunningSessions: () => boolean;
	channel?: InstallChannel;
	runningVersion?: string;
	checkRemote?: () => Promise<AvailableUpdate | undefined>;
	installUpdate?: (
		update: AvailableUpdate,
		onProgress: (progress: UpdateProgress) => void,
	) => Promise<void>;
	createTracker?: () => Promise<InstalledVersionTracker>;
	remoteIntervalMs?: number;
	diskIntervalMs?: number;
	idleGraceMs?: number;
	restartFlushMs?: number;
	autoUpdateDisabled?: boolean;
	updateCheckDisabled?: boolean;
}>;

/** Coordinates update checks, background standalone installs, disk upgrade detection, and restarts. */
export class UpdateController {
	private state: AvailableUpdate | undefined;
	private installing: Promise<void> | undefined;
	private restarting = false;
	private disposed = false;
	private remoteTimer: ReturnType<typeof setInterval> | undefined;
	private diskTimer: ReturnType<typeof setInterval> | undefined;
	private idleTimer: ReturnType<typeof setTimeout> | undefined;
	private tracker: InstalledVersionTracker | undefined;

	private readonly channel: InstallChannel;
	private readonly runningVersion: string;
	private readonly autoEnabled: boolean;
	private readonly checkEnabled: boolean;

	constructor(private readonly options: UpdateControllerOptions) {
		this.channel = options.channel ?? detectInstallChannel();
		this.runningVersion = options.runningVersion ?? currentVersion;
		const checkDisabled =
			options.updateCheckDisabled ?? process.env.PI_UI_NO_UPDATE_CHECK === "1";
		const autoDisabled =
			options.autoUpdateDisabled ?? process.env.PI_UI_NO_AUTO_UPDATE === "1";
		this.checkEnabled = options.mode !== "off" && !checkDisabled;
		this.autoEnabled = options.mode === "auto" && !checkDisabled && !autoDisabled;
	}

	start(): void {
		if (this.disposed) return;
		if (this.channel !== "dev") {
			const createTracker =
				this.options.createTracker ??
				(() =>
					createInstalledVersionTracker({
						channel: this.channel,
						runningVersion: this.runningVersion,
					}));
			void createTracker().then((tracker) => {
				if (this.disposed) return;
				this.tracker = tracker;
				this.diskTimer = setInterval(
					() => void this.pollDiskAndIdle(),
					this.options.diskIntervalMs ?? diskCheckIntervalMs,
				).unref();
			});
		}

		if (this.checkEnabled) {
			void this.checkNow();
			this.remoteTimer = setInterval(
				() => void this.checkNow(),
				this.options.remoteIntervalMs ?? remoteCheckIntervalMs,
			).unref();
		}
	}

	async checkNow(): Promise<void> {
		if (!this.isActive()) return;
		await this.checkInstalledOnDisk();
		if (this.isStagedOrInstalling()) return;

		const checkRemote =
			this.options.checkRemote ??
			(() => checkForUpdate(fetch, this.runningVersion, { channel: this.channel }));
		const update = await checkRemote();
		if (!update || !this.isActive() || this.isStagedOrInstalling()) return;

		this.setState(update);
		if (this.autoEnabled && update.canAutoUpdate) {
			void this.install();
		}
	}

	async install(): Promise<void> {
		if (this.disposed || this.restarting) return;
		if (this.installing) return await this.installing;
		const update = this.state;
		if (!update || !update.canAutoUpdate || !update.asset) return;
		if (update.status === "ready") return;

		const run = (async () => {
			this.setState({
				...update,
				status: "downloading",
				progress: {
					phase: "downloading",
					receivedBytes: 0,
					totalBytes: update.asset?.size,
				},
				error: undefined,
			});
			const onProgress = (progress: UpdateProgress) => {
				if (!this.isActive()) return;
				this.setState({
					...update,
					status: "downloading",
					progress,
					error: undefined,
				});
			};
			try {
				await this.runInstall(update, onProgress);
				if (!this.isActive()) return;
				this.markReady(update.latestVersion, update);
			} catch (error) {
				if (!this.isActive()) return;
				this.setState({
					...update,
					status: "error",
					progress: undefined,
					error: errorMessage(error),
				});
			}
		})();

		this.installing = run;
		try {
			await run;
		} finally {
			if (this.installing === run) this.installing = undefined;
		}
	}

	async restart(): Promise<void> {
		if (this.disposed || this.restarting || this.state?.status !== "ready") return;
		this.restarting = true;
		clearTimeout(this.idleTimer);
		this.setState({
			...this.state,
			status: "restarting",
			progress: undefined,
			error: undefined,
		});
		const flushMs = this.options.restartFlushMs ?? restartFlushDelayMs;
		if (flushMs > 0) await Bun.sleep(flushMs);
		await this.options.onRestart?.();
	}

	notifyAllClientsDisconnected(): void {
		if (this.disposed || this.restarting) return;
		if (!this.canIdleAutoRestart()) return;
		clearTimeout(this.idleTimer);
		this.idleTimer = setTimeout(() => {
			if (this.canIdleAutoRestart()) {
				void this.restart();
			}
		}, this.options.idleGraceMs ?? idleRestartGraceMs).unref();
	}

	dispose(): void {
		this.disposed = true;
		clearInterval(this.remoteTimer);
		clearInterval(this.diskTimer);
		clearTimeout(this.idleTimer);
	}

	private async pollDiskAndIdle(): Promise<void> {
		if (this.disposed || this.restarting) return;
		await this.checkInstalledOnDisk();
		if (this.canIdleAutoRestart()) {
			void this.restart();
		}
	}

	private async checkInstalledOnDisk(): Promise<void> {
		if (!this.tracker) return;
		const installedVersion = await this.tracker.check();
		if (!installedVersion || this.disposed || this.restarting) return;
		if (
			this.state?.status === "ready" &&
			this.state.latestVersion === installedVersion
		) {
			return;
		}
		this.markReady(installedVersion, this.state);
	}

	private markReady(targetVersion: string, existing?: AvailableUpdate): void {
		this.setState({
			status: "ready",
			currentVersion: this.runningVersion,
			latestVersion: targetVersion,
			releaseUrl: releaseNotesUrl(targetVersion),
			channel: this.channel,
			canAutoUpdate: existing?.canAutoUpdate ?? false,
			upgradeCommand: existing?.upgradeCommand ?? upgradeCommand(this.channel),
			asset: existing?.asset,
			progress: undefined,
			error: undefined,
		});
		if (this.canIdleAutoRestart()) {
			void this.restart();
		}
	}

	private canIdleAutoRestart(): boolean {
		return (
			this.autoEnabled &&
			this.channel !== "dev" &&
			this.state?.status === "ready" &&
			!this.restarting &&
			!this.options.hasActiveClients() &&
			!this.options.hasRunningSessions()
		);
	}

	private async runInstall(
		target: AvailableUpdate,
		onProgress: (progress: UpdateProgress) => void,
	): Promise<void> {
		if (this.options.installUpdate) {
			await this.options.installUpdate(target, onProgress);
			return;
		}
		if (!target.asset) throw new Error("release asset metadata missing");
		await installStandaloneUpdate({
			version: target.latestVersion,
			asset: target.asset,
			onProgress,
		});
	}

	private isActive(): boolean {
		return !this.disposed && !this.restarting;
	}

	private isStagedOrInstalling(): boolean {
		return this.state?.status === "ready" || this.state?.status === "downloading";
	}

	private setState(next: AvailableUpdate): void {
		this.state = next;
		this.options.onUpdate(next);
	}
}
