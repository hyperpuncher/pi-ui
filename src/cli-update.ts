import { installStandaloneUpdate } from "#src/self-update.ts";
import { restartServerService } from "#src/server-autostart.ts";
import {
	checkForUpdate,
	detectInstallChannel,
	type UpdateProgress,
	upgradeCommand,
} from "#src/update-check.ts";
import { version as currentVersion } from "#src/version.ts";

export async function runUpdateCommand(args: readonly string[]): Promise<void> {
	const checkOnly = args.length === 1 && args[0] === "--check";
	if (args.length > 0 && !checkOnly) {
		throw new Error("usage: pi-ui update [--check]");
	}

	const channel = detectInstallChannel();
	const update = await checkForUpdate(fetch, currentVersion, { channel });
	if (!update) {
		console.log(`pi-ui ${currentVersion} is up to date`);
		return;
	}

	if (checkOnly || channel !== "standalone") {
		const summary = checkOnly
			? `update available: ${update.currentVersion} -> ${update.latestVersion}`
			: `pi-ui ${update.currentVersion} -> ${update.latestVersion} is managed by ${channel}`;
		console.log(summary);
		console.log(`run: ${upgradeCommand(channel)}`);
		return;
	}

	if (!update.asset) {
		throw new Error(
			`no release archive found for ${process.platform}-${process.arch} in v${update.latestVersion}`,
		);
	}

	const progress = createCliProgressReporter(update.latestVersion);
	try {
		await installStandaloneUpdate({
			version: update.latestVersion,
			asset: update.asset,
			onProgress: (state) => progress.report(state),
		});
	} finally {
		progress.finish();
	}
	console.log(`updated pi-ui ${update.currentVersion} -> ${update.latestVersion}`);
	await restartAfterCliUpdate();
}

function createCliProgressReporter(version: string) {
	const isTty = Boolean(process.stdout.isTTY);
	let lastLine = "";
	if (!isTty) {
		console.log(`downloading pi-ui ${version}...`);
	}
	return {
		report(progress: UpdateProgress): void {
			if (!isTty) return;
			const line = formatCliProgressLine(version, progress);
			if (line === lastLine) return;
			lastLine = line;
			process.stdout.write(`\r${line}\x1b[K`);
		},
		finish(): void {
			if (isTty && lastLine) process.stdout.write("\n");
		},
	};
}

function formatCliProgressLine(version: string, progress: UpdateProgress): string {
	if (progress.phase === "verifying") return `verifying pi-ui ${version}...`;
	const receivedMb = (progress.receivedBytes / 1_000_000).toFixed(1);
	if (!progress.totalBytes) {
		return `downloading pi-ui ${version}... ${receivedMb} MB`;
	}
	const percent = Math.min(
		100,
		Math.round((progress.receivedBytes / progress.totalBytes) * 100),
	);
	const totalMb = (progress.totalBytes / 1_000_000).toFixed(1);
	return `downloading pi-ui ${version}... ${percent}% (${receivedMb} / ${totalMb} MB)`;
}

async function restartAfterCliUpdate(): Promise<void> {
	try {
		if (await restartServerService()) {
			console.log("restarted pi-ui service");
		}
	} catch (error) {
		console.warn(
			"updated binary, but could not restart the background service:",
			error,
		);
	}
}
