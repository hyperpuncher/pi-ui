import { test } from "bun:test";
import { mkdir, rm, symlink, unlink } from "node:fs/promises";
import { join } from "node:path";

import {
	cleanupOldExecutable,
	createInstalledVersionTracker,
	installStandaloneUpdate,
} from "#src/self-update.ts";
import { checkForUpdate } from "#src/update-check.ts";
import { assertEquals, assertRejects } from "#testing/assertions";
import { makeTempDir } from "#testing/temp";

import { generateReleaseManifest } from "../../scripts/generate-release-manifest.ts";

function sha256(bytes: Uint8Array): string {
	return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

async function createTarZstBytes(
	files: Record<string, string>,
): Promise<Uint8Array<ArrayBuffer>> {
	const tarBytes = await new Bun.Archive(files).bytes();
	return new Uint8Array(await Bun.zstdCompress(tarBytes));
}

test("installStandaloneUpdate streams progress, extracts .tar.zst, verifies version, and swaps on posix", async () => {
	const dir = await makeTempDir();
	try {
		const executablePath = join(dir, "pi-ui");
		await Bun.write(executablePath, "old-binary");

		const tarBytes = await new Bun.Archive({ "pi-ui": "new-binary-v0.80.0" }).bytes();
		const archiveBytes = new Uint8Array(await Bun.zstdCompress(tarBytes));
		const digest = sha256(archiveBytes);
		const progressEvents: Array<{ phase: string; received: number; total?: number }> =
			[];

		await installStandaloneUpdate({
			version: "0.80.0",
			asset: {
				name: "pi-ui-linux-x64.tar.zst",
				sha256: digest,
				size: archiveBytes.byteLength,
			},
			executablePath,
			platform: "linux",
			fetcher: () =>
				Promise.resolve(
					new Response(archiveBytes, {
						headers: { "content-length": String(archiveBytes.byteLength) },
					}),
				),
			onProgress: (progress) =>
				progressEvents.push({
					phase: progress.phase,
					received: progress.receivedBytes,
					total: progress.totalBytes,
				}),
			verifyExecutable: () => Promise.resolve("0.80.0"),
		});

		assertEquals(await Bun.file(executablePath).text(), "new-binary-v0.80.0");
		assertEquals(progressEvents.at(-1), {
			phase: "verifying",
			received: archiveBytes.byteLength,
			total: archiveBytes.byteLength,
		});
		assertEquals(
			progressEvents.some(
				(event) =>
					event.phase === "downloading" &&
					event.received === archiveBytes.byteLength,
			),
			true,
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("installStandaloneUpdate extracts .tar.zst, renames running exe to .old on windows, and cleans up .old", async () => {
	const dir = await makeTempDir();
	try {
		const executablePath = join(dir, "pi-ui.exe");
		await Bun.write(executablePath, "old-exe");

		const archiveBytes = await createTarZstBytes({
			"pi-ui.exe": "new-exe-v0.80.0",
		});
		const digest = sha256(archiveBytes);
		let verifiedPath = "";

		await installStandaloneUpdate({
			version: "0.80.0",
			asset: { name: "pi-ui-windows-x64.tar.zst", sha256: digest },
			executablePath,
			platform: "win32",
			fetcher: () => Promise.resolve(new Response(archiveBytes)),
			verifyExecutable: (path) => {
				verifiedPath = path;
				return Promise.resolve("0.80.0");
			},
		});

		assertEquals(verifiedPath.endsWith(".exe"), true);
		assertEquals(await Bun.file(executablePath).text(), "new-exe-v0.80.0");
		assertEquals(await Bun.file(`${executablePath}.old`).text(), "old-exe");

		await cleanupOldExecutable(executablePath, "win32");
		assertEquals(await Bun.file(`${executablePath}.old`).exists(), false);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("installStandaloneUpdate leaves original binary intact on bad checksum, bad version, or stall", async () => {
	const dir = await makeTempDir();
	try {
		const executablePath = join(dir, "pi-ui");
		await Bun.write(executablePath, "original-binary");

		const archiveBytes = await createTarZstBytes({
			"pi-ui": "tampered",
		});

		await assertRejects(
			() =>
				installStandaloneUpdate({
					version: "0.80.0",
					asset: { name: "pi-ui-darwin-arm64.tar.zst", sha256: "0".repeat(64) },
					executablePath,
					platform: "darwin",
					fetcher: () => Promise.resolve(new Response(archiveBytes)),
					verifyExecutable: () => Promise.resolve("0.80.0"),
				}),
			Error,
			"checksum mismatch",
		);

		const validDigest = sha256(archiveBytes);
		await assertRejects(
			() =>
				installStandaloneUpdate({
					version: "0.80.0",
					asset: { name: "pi-ui-darwin-arm64.tar.zst", sha256: validDigest },
					executablePath,
					platform: "darwin",
					fetcher: () => Promise.resolve(new Response(archiveBytes)),
					verifyExecutable: () => Promise.resolve("0.79.0"),
				}),
			Error,
			"expected 0.80.0",
		);

		const stalledStream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array([1, 2, 3]));
			},
		});
		await assertRejects(
			() =>
				installStandaloneUpdate({
					version: "0.80.0",
					asset: { name: "pi-ui-linux-x64.tar.zst", sha256: validDigest },
					executablePath,
					platform: "linux",
					stallTimeoutMs: 40,
					fetcher: () => Promise.resolve(new Response(stalledStream)),
					verifyExecutable: () => Promise.resolve("0.80.0"),
				}),
			Error,
			"download stalled",
		);

		assertEquals(await Bun.file(executablePath).text(), "original-binary");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("installed version tracker detects both in-place replacements and homebrew symlink upgrades", async () => {
	const dir = await makeTempDir();
	try {
		// In-place binary replacement (AUR / standalone).
		const binaryPath = join(dir, "pi-ui");
		await Bun.write(binaryPath, "v1");
		let aurReads = 0;
		const aurTracker = await createInstalledVersionTracker({
			channel: "aur",
			runningVersion: "0.79.0",
			executablePath: binaryPath,
			readVersion: () => {
				aurReads += 1;
				return Promise.resolve("0.80.0");
			},
		});
		assertEquals(await aurTracker.check(), undefined);
		assertEquals(aurReads, 0);
		await Bun.write(binaryPath, "v2-bigger-binary");
		assertEquals(await aurTracker.check(), "0.80.0");
		assertEquals(await aurTracker.check(), "0.80.0");
		assertEquals(aurReads, 1);

		// Homebrew Cellar -> opt symlink retargeting.
		const v1Dir = join(dir, "Cellar", "pi-ui", "0.79.0", "bin");
		const v2Dir = join(dir, "Cellar", "pi-ui", "0.80.0", "bin");
		const optDir = join(dir, "opt");
		await Promise.all([
			mkdir(v1Dir, { recursive: true }),
			mkdir(v2Dir, { recursive: true }),
			mkdir(optDir, { recursive: true }),
		]);
		await Bun.write(join(v1Dir, "pi-ui"), "brew-v1");
		await Bun.write(join(v2Dir, "pi-ui"), "brew-v2");
		await symlink(join(dir, "Cellar", "pi-ui", "0.79.0"), join(optDir, "pi-ui"));

		const brewTracker = await createInstalledVersionTracker({
			channel: "homebrew",
			runningVersion: "0.79.0",
			executablePath: join(v1Dir, "pi-ui"),
			readVersion: () => Promise.resolve("0.80.0"),
		});
		assertEquals(await brewTracker.check(), undefined);

		await unlink(join(optDir, "pi-ui"));
		await symlink(join(dir, "Cellar", "pi-ui", "0.80.0"), join(optDir, "pi-ui"));
		assertEquals(await brewTracker.check(), "0.80.0");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("generateReleaseManifest produces a manifest consumed end-to-end by checkForUpdate", async () => {
	const dir = await makeTempDir();
	try {
		await Bun.write(join(dir, "pi-ui-linux-x64.tar.zst"), "linux-x64-archive");
		await Bun.write(join(dir, "pi-ui-windows-arm64.tar.zst"), "win-arm64-archive");
		await Bun.write(join(dir, "ignored.txt"), "ignore-me");

		const manifest = await generateReleaseManifest(dir, "v0.80.0");
		const manifestText = await Bun.file(join(dir, "manifest.json")).text();
		const update = await checkForUpdate(
			() =>
				Promise.resolve(
					new Response(manifestText, {
						headers: { "content-type": "application/json" },
					}),
				),
			"0.79.0",
			{ channel: "standalone", platform: "win32", arch: "arm64" },
		);
		assertEquals(update?.canAutoUpdate, true);
		assertEquals(update?.asset, manifest.assets["windows-arm64"]);
		assertEquals(update?.asset?.size, "win-arm64-archive".length);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
