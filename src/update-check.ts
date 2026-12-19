import { existsSync } from "node:fs";

import { asRecord, isNumber, isString, type JsonValue } from "#src/utils/type-guards.ts";
import { version as currentVersion } from "#src/version.ts";

export type InstallChannel = "standalone" | "homebrew" | "aur" | "npm" | "dev";

type UpdateStatus = "available" | "downloading" | "ready" | "restarting" | "error";

export type ReleaseAsset = Readonly<{
	name: string;
	sha256: string;
	size?: number;
}>;

export type ReleaseManifest = Readonly<{
	version: string;
	assets: Readonly<Record<string, ReleaseAsset>>;
}>;

export type UpdateProgress = Readonly<{
	phase: "downloading" | "verifying";
	receivedBytes: number;
	totalBytes?: number;
}>;

export type AvailableUpdate = Readonly<{
	status: UpdateStatus;
	currentVersion: string;
	latestVersion: string;
	releaseUrl: string;
	channel: InstallChannel;
	canAutoUpdate: boolean;
	upgradeCommand: string;
	asset?: ReleaseAsset;
	progress?: UpdateProgress;
	error?: string;
}>;

type InstallChannelEnvironment = Readonly<{
	standalone?: boolean;
	platform?: string;
	executable?: string;
	entry?: string;
	archLinux?: boolean;
}>;

type CheckForUpdateOptions = Readonly<{
	channel?: InstallChannel;
	platform?: string;
	arch?: string;
}>;

const releaseRepository = "hyperpuncher/pi-ui";
const manifestUrl = `https://github.com/${releaseRepository}/releases/latest/download/manifest.json`;
const npmLatestUrl = "https://registry.npmjs.org/@hyperpuncher/pi-ui/latest";
const releaseNotesBaseUrl = `https://github.com/${releaseRepository}/releases/tag/v`;
const releaseDownloadBaseUrl = `https://github.com/${releaseRepository}/releases/download/v`;
const requestTimeoutMs = 5000;
const sha256Pattern = /^[0-9a-f]{64}$/i;

export type UpdateFetcher = (input: string, init?: RequestInit) => Promise<Response>;

export function releaseNotesUrl(version: string): string {
	return `${releaseNotesBaseUrl}${version}`;
}

export function releaseAssetUrl(version: string, assetName: string): string {
	return `${releaseDownloadBaseUrl}${version}/${assetName}`;
}

function releaseAssetKey(
	platform: string = process.platform,
	arch: string = process.arch,
): string | undefined {
	const os =
		platform === "win32"
			? "windows"
			: platform === "darwin" || platform === "linux"
				? platform
				: undefined;
	if (!os) return undefined;
	if (arch !== "x64" && arch !== "arm64") return undefined;
	return `${os}-${arch}`;
}

export function detectInstallChannel(
	environment: InstallChannelEnvironment = {},
): InstallChannel {
	const standalone = environment.standalone ?? Bun.isStandaloneExecutable;
	const platform = environment.platform ?? process.platform;
	const executable = environment.executable ?? process.execPath;
	const entry = environment.entry ?? process.argv[1] ?? "";
	const archLinux = environment.archLinux ?? existsSync("/etc/arch-release");

	if (!standalone) {
		if (isPackageManagerPath(executable) || isPackageManagerPath(entry)) return "npm";
		return "dev";
	}
	if (isHomebrewPath(executable)) return "homebrew";
	if (platform === "linux" && archLinux && isSystemPath(executable)) return "aur";
	return "standalone";
}

/** Pick the CLI upgrade command for an installation channel. */
export function upgradeCommand(channel: InstallChannel = detectInstallChannel()): string {
	switch (channel) {
		case "homebrew":
			return "brew upgrade hyperpuncher/tap/pi-ui";
		case "aur":
			return "paru -S pi-ui-bin";
		case "npm":
			return "bun i -g @hyperpuncher/pi-ui";
		case "standalone":
			return "pi-ui update";
		case "dev":
			return "git pull";
	}
}

function parseReleaseManifest(payload: JsonValue): ReleaseManifest | undefined {
	const record = asRecord(payload);
	const rawAssets = record ? asRecord(record.assets) : undefined;
	if (!record || !isString(record.version) || !rawAssets) return undefined;
	const assets: Record<string, ReleaseAsset> = {};
	for (const [key, value] of Object.entries(rawAssets)) {
		const asset = parseReleaseAsset(asRecord(value));
		if (asset) assets[key] = asset;
	}
	return { version: record.version, assets };
}

function parseReleaseAsset(entry: ReturnType<typeof asRecord>): ReleaseAsset | undefined {
	if (!entry || !isString(entry.name) || !isString(entry.sha256)) return undefined;
	if (!sha256Pattern.test(entry.sha256)) return undefined;
	const sha256 = entry.sha256.toLowerCase();
	if (isNumber(entry.size) && Number.isFinite(entry.size) && entry.size > 0) {
		return { name: entry.name, sha256, size: entry.size };
	}
	return { name: entry.name, sha256 };
}

/** Resolve the newest published version, or undefined when offline or already current. */
export async function checkForUpdate(
	fetcher: UpdateFetcher = fetch,
	runningVersion: string = currentVersion,
	options: CheckForUpdateOptions = {},
): Promise<AvailableUpdate | undefined> {
	const channel = options.channel ?? detectInstallChannel();
	const assetKey = releaseAssetKey(options.platform, options.arch);

	let latestVersion: string | undefined;
	let asset: ReleaseAsset | undefined;

	if (channel === "npm") {
		latestVersion = await fetchNpmLatestVersion(fetcher);
	} else {
		const manifest = await fetchReleaseManifest(fetcher);
		if (manifest) {
			latestVersion = manifest.version;
			asset = assetKey ? manifest.assets[assetKey] : undefined;
		} else {
			latestVersion = await fetchNpmLatestVersion(fetcher);
		}
	}

	if (!latestVersion || !isNewerVersion(latestVersion, runningVersion)) {
		return undefined;
	}

	const result: AvailableUpdate = {
		status: "available",
		currentVersion: runningVersion,
		latestVersion,
		releaseUrl: releaseNotesUrl(latestVersion),
		channel,
		canAutoUpdate: channel === "standalone" && asset !== undefined,
		upgradeCommand: upgradeCommand(channel),
		asset,
	};
	return result;
}

export function isNewerVersion(candidate: string, baseline: string): boolean {
	try {
		return Bun.semver.order(candidate, baseline) === 1;
	} catch {
		return false;
	}
}

async function fetchReleaseManifest(
	fetcher: UpdateFetcher,
): Promise<ReleaseManifest | undefined> {
	try {
		const response = await fetcher(manifestUrl, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(requestTimeoutMs),
		});
		if (!response.ok) return undefined;
		const payload = (await response.json()) as JsonValue;
		return parseReleaseManifest(payload);
	} catch {
		return undefined;
	}
}

async function fetchNpmLatestVersion(
	fetcher: UpdateFetcher,
): Promise<string | undefined> {
	try {
		const response = await fetcher(npmLatestUrl, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(requestTimeoutMs),
		});
		if (!response.ok) return undefined;
		const payload = (await response.json()) as JsonValue;
		const latest = asRecord(payload)?.version;
		return isString(latest) ? latest : undefined;
	} catch {
		// Update checks are best-effort; offline and transient failures are ignored.
		return undefined;
	}
}

export function isHomebrewPath(path: string): boolean {
	return /[\\/](?:Cellar|homebrew)[\\/]/i.test(path);
}

function isPackageManagerPath(path: string): boolean {
	return /[\\/]node_modules[\\/]|[\\/]\.bun[\\/]install[\\/]/i.test(path);
}

function isSystemPath(path: string): boolean {
	const normalized = path.replaceAll("\\", "/");
	return normalized.startsWith("/usr/bin/") || normalized.startsWith("/usr/local/bin/");
}
