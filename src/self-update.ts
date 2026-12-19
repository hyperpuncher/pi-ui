import { chmod, mkdir, rename, stat, unlink } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import {
	type InstallChannel,
	isNewerVersion,
	type ReleaseAsset,
	releaseAssetUrl,
	type UpdateFetcher,
	type UpdateProgress,
} from "#src/update-check.ts";
import { outputCommand } from "#src/utils/command.ts";
import { asRecord, isString, type JsonValue } from "#src/utils/type-guards.ts";
import { version as currentVersion } from "#src/version.ts";

const connectTimeoutMs = 30_000;
const stallTimeoutMs = 60_000;
const verifyTimeoutMs = 10_000;
const progressIntervalMs = 150;

type InstallStandaloneUpdateOptions = Readonly<{
	version: string;
	asset: ReleaseAsset;
	executablePath?: string;
	platform?: string;
	fetcher?: UpdateFetcher;
	downloadUrl?: string;
	connectTimeoutMs?: number;
	stallTimeoutMs?: number;
	onProgress?: (progress: UpdateProgress) => void;
	verifyExecutable?: (path: string) => Promise<string | undefined>;
}>;

/** Download, verify, extract, and atomically swap a standalone pi-ui binary. */
export async function installStandaloneUpdate(
	options: InstallStandaloneUpdateOptions,
): Promise<void> {
	const executablePath = options.executablePath ?? process.execPath;
	const platform = options.platform ?? process.platform;
	const fetcher = options.fetcher ?? fetch;
	const downloadUrl =
		options.downloadUrl ?? releaseAssetUrl(options.version, options.asset.name);
	const verifyExecutable = options.verifyExecutable ?? readBinaryVersion;

	const { bytes: archiveBytes, sha256: actualSha } = await downloadArchive(
		fetcher,
		downloadUrl,
		options.asset,
		options.connectTimeoutMs ?? connectTimeoutMs,
		options.stallTimeoutMs ?? stallTimeoutMs,
		options.onProgress,
	);
	if (actualSha !== options.asset.sha256.toLowerCase()) {
		throw new Error(`checksum mismatch for ${options.asset.name}`);
	}

	options.onProgress?.({
		phase: "verifying",
		receivedBytes: archiveBytes.byteLength,
		totalBytes: archiveBytes.byteLength,
	});

	const binaryBytes = await extractBinaryFromArchive(
		archiveBytes,
		options.asset.name,
		platform,
	);

	await mkdir(dirname(executablePath), { recursive: true });
	const stagingSuffix = platform === "win32" ? ".exe" : "";
	const stagingPath = `${executablePath}.new-${process.pid}-${Date.now()}${stagingSuffix}`;
	try {
		await Bun.write(stagingPath, binaryBytes);
		if (platform !== "win32") {
			await chmod(stagingPath, 0o755);
		}
		const stagedVersion = await verifyExecutable(stagingPath);
		if (stagedVersion !== options.version) {
			throw new Error(
				`downloaded binary reported version ${stagedVersion ?? "unknown"}, expected ${options.version}`,
			);
		}
		await swapExecutable(stagingPath, executablePath, platform);
	} finally {
		await unlink(stagingPath).catch(() => {});
	}
}

/** Remove a leftover .old executable created by an earlier Windows self-update. */
export async function cleanupOldExecutable(
	executablePath: string = process.execPath,
	platform: string = process.platform,
): Promise<void> {
	if (platform !== "win32") return;
	await unlink(`${executablePath}.old`).catch(() => {});
}

type InstalledVersionTrackerOptions = Readonly<{
	channel: InstallChannel;
	runningVersion?: string;
	executablePath?: string;
	entry?: string;
	readVersion?: (path: string, channel: InstallChannel) => Promise<string | undefined>;
}>;

export type InstalledVersionTracker = Readonly<{
	check(): Promise<string | undefined>;
}>;

/** Detect when a package manager or CLI command installs a newer version on disk. */
export async function createInstalledVersionTracker(
	options: InstalledVersionTrackerOptions,
): Promise<InstalledVersionTracker> {
	const targetPath = resolveInstalledPath(
		options.channel,
		options.executablePath ?? process.execPath,
		options.entry ?? process.argv[1] ?? "",
	);
	const runningVersion = options.runningVersion ?? currentVersion;
	const readVersion = options.readVersion ?? readInstalledVersion;
	if (!targetPath) {
		return { check: () => Promise.resolve(undefined) };
	}

	let lastFingerprint = await fileFingerprint(targetPath);
	let detectedVersion: string | undefined;

	return {
		async check(): Promise<string | undefined> {
			const nextFingerprint = await fileFingerprint(targetPath);
			if (!nextFingerprint || nextFingerprint === lastFingerprint) {
				return detectedVersion;
			}
			lastFingerprint = nextFingerprint;
			const versionOnDisk = await readVersion(targetPath, options.channel);
			if (versionOnDisk && isNewerVersion(versionOnDisk, runningVersion)) {
				detectedVersion = versionOnDisk;
			}
			return detectedVersion;
		},
	};
}

async function downloadArchive(
	fetcher: UpdateFetcher,
	url: string,
	asset: ReleaseAsset,
	connectMs: number,
	stallMs: number,
	onProgress?: (progress: UpdateProgress) => void,
): Promise<{ bytes: Uint8Array; sha256: string }> {
	const controller = new AbortController();
	const response = await fetchWithConnectTimeout(
		fetcher,
		url,
		asset.name,
		connectMs,
		controller,
	);
	const headerLength = Number.parseInt(
		response.headers.get("content-length") ?? "",
		10,
	);
	const totalBytes =
		Number.isFinite(headerLength) && headerLength > 0 ? headerLength : asset.size;
	if (!response.body) {
		throw new Error(`empty download body for ${asset.name}`);
	}
	return await readStreamedResponse(
		response.body,
		asset.name,
		totalBytes,
		stallMs,
		controller,
		onProgress,
	);
}

async function fetchWithConnectTimeout(
	fetcher: UpdateFetcher,
	url: string,
	assetName: string,
	connectMs: number,
	controller: AbortController,
): Promise<Response> {
	const timer = setTimeout(
		() =>
			controller.abort(new Error(`timed out connecting to download ${assetName}`)),
		connectMs,
	);
	try {
		const response = await fetcher(url, { signal: controller.signal });
		if (!response.ok) {
			throw new Error(`failed to download ${assetName} (HTTP ${response.status})`);
		}
		return response;
	} finally {
		clearTimeout(timer);
	}
}

async function readStreamedResponse(
	body: ReadableStream<Uint8Array>,
	assetName: string,
	totalBytes: number | undefined,
	stallMs: number,
	controller: AbortController,
	onProgress?: (progress: UpdateProgress) => void,
): Promise<{ bytes: Uint8Array; sha256: string }> {
	const reader = body.getReader();
	const hasher = new Bun.CryptoHasher("sha256");
	const chunks: Uint8Array[] = [];
	let receivedBytes = 0;
	let lastReportedAt = 0;
	const stall = createStallTimer(stallMs, () => {
		controller.abort(
			new Error(
				`download stalled for ${Math.round(stallMs / 1000)}s while fetching ${assetName}`,
			),
		);
		void reader.cancel().catch(() => {});
	});

	onProgress?.({ phase: "downloading", receivedBytes: 0, totalBytes });
	try {
		stall.reset();
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			stall.reset();
			chunks.push(value);
			hasher.update(value);
			receivedBytes += value.byteLength;
			const now = Date.now();
			if (onProgress && now - lastReportedAt >= progressIntervalMs) {
				lastReportedAt = now;
				onProgress({ phase: "downloading", receivedBytes, totalBytes });
			}
		}
		if (controller.signal.aborted) {
			throw abortError(controller.signal.reason, assetName);
		}
	} catch (error) {
		throw controller.signal.aborted
			? abortError(controller.signal.reason, assetName)
			: error;
	} finally {
		stall.clear();
		reader.releaseLock();
	}

	onProgress?.({
		phase: "downloading",
		receivedBytes,
		totalBytes: totalBytes ?? receivedBytes,
	});
	const bytes = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, receivedBytes);
	return { bytes, sha256: hasher.digest("hex") };
}

function createStallTimer(stallMs: number, onStall: () => void) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	return {
		reset(): void {
			clearTimeout(timer);
			timer = setTimeout(onStall, stallMs);
		},
		clear(): void {
			clearTimeout(timer);
		},
	};
}

function abortError(reason: ErrorOptions["cause"], assetName: string): Error {
	return reason instanceof Error
		? reason
		: new Error(`download aborted for ${assetName}`);
}

async function extractBinaryFromArchive(
	archiveBytes: Uint8Array,
	archiveName: string,
	platform: string,
): Promise<Uint8Array> {
	const expectedName = platform === "win32" ? "pi-ui.exe" : "pi-ui";
	const archiveData = archiveName.endsWith(".tar.zst")
		? await Bun.zstdDecompress(archiveBytes)
		: archiveBytes;
	const files = await new Bun.Archive(archiveData).files();
	for (const [entryPath, file] of files) {
		if (basename(entryPath.replaceAll("\\", "/")) === expectedName) {
			return await file.bytes();
		}
	}
	throw new Error(`${expectedName} not found in ${archiveName}`);
}

function resolveInstalledPath(
	channel: InstallChannel,
	executablePath: string,
	entry: string,
): string | undefined {
	switch (channel) {
		case "dev":
			return undefined;
		case "homebrew":
			return executablePath.replace(
				/([\\/])Cellar[\\/]pi-ui[\\/][^\\/]+([\\/])/i,
				"$1opt/pi-ui$2",
			);
		case "npm":
			return entry ? resolve(dirname(entry), "../../package.json") : undefined;
		case "aur":
		case "standalone":
			return executablePath;
	}
}

async function readBinaryVersion(path: string): Promise<string | undefined> {
	try {
		const output = await outputCommand(path, {
			args: ["--version"],
			timeout: verifyTimeoutMs,
		});
		if (!output.success) return undefined;
		return new TextDecoder().decode(output.stdout).trim() || undefined;
	} catch {
		return undefined;
	}
}

async function readInstalledVersion(
	path: string,
	channel: InstallChannel,
): Promise<string | undefined> {
	if (channel === "npm") {
		try {
			const payload = (await Bun.file(path).json()) as JsonValue;
			const version = asRecord(payload)?.version;
			return isString(version) ? version : undefined;
		} catch {
			return undefined;
		}
	}
	return await readBinaryVersion(path);
}

async function fileFingerprint(path: string): Promise<string | undefined> {
	try {
		const info = await stat(path);
		return `${info.ino}\0${info.size}\0${info.mtimeMs}`;
	} catch {
		return undefined;
	}
}

async function swapExecutable(
	stagingPath: string,
	executablePath: string,
	platform: string,
): Promise<void> {
	if (platform !== "win32") {
		await rename(stagingPath, executablePath);
		return;
	}
	const backupPath = `${executablePath}.old`;
	await unlink(backupPath).catch(() => {});
	await rename(executablePath, backupPath);
	try {
		await rename(stagingPath, executablePath);
	} catch (error) {
		await rename(backupPath, executablePath).catch(() => {});
		throw error;
	}
}
