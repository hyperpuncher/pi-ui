import { test } from "bun:test";

import { checkForUpdate, detectInstallChannel } from "#src/update-check.ts";
import { assertEquals } from "#testing/assertions";

const validSha = "a".repeat(64);

test("update checks resolve platform assets from release manifest and reject bad checksums", async () => {
	const manifest = {
		version: "0.80.0",
		assets: {
			"windows-arm64": {
				name: "pi-ui-windows-arm64.tar.zst",
				sha256: validSha,
				size: 42_000_000,
			},
			"linux-x64": { name: "pi-ui-linux-x64.tar.zst", sha256: "not-hex" },
		},
	};
	const fetcher = async (url: string) =>
		url.endsWith("/manifest.json")
			? Response.json(manifest)
			: new Response("not found", { status: 404 });

	const winArm = await checkForUpdate(fetcher, "0.79.0", {
		channel: "standalone",
		platform: "win32",
		arch: "arm64",
	});
	assertEquals(winArm, {
		status: "available",
		currentVersion: "0.79.0",
		latestVersion: "0.80.0",
		releaseUrl: "https://github.com/hyperpuncher/pi-ui/releases/tag/v0.80.0",
		channel: "standalone",
		canAutoUpdate: true,
		upgradeCommand: "pi-ui update",
		asset: {
			name: "pi-ui-windows-arm64.tar.zst",
			sha256: validSha,
			size: 42_000_000,
		},
	});

	const badChecksum = await checkForUpdate(fetcher, "0.79.0", {
		channel: "standalone",
		platform: "linux",
		arch: "x64",
	});
	assertEquals(badChecksum?.canAutoUpdate, false);
	assertEquals(badChecksum?.asset, undefined);
});

test("update checks fall back to npm when manifest is missing and query npm directly for npm channel", async () => {
	const fallback = await checkForUpdate(
		async (url) =>
			url.endsWith("/manifest.json")
				? new Response("missing", { status: 404 })
				: Response.json({ version: "0.80.0" }),
		"0.79.0",
		{ channel: "standalone", platform: "linux", arch: "x64" },
	);
	assertEquals(fallback?.latestVersion, "0.80.0");
	assertEquals(fallback?.canAutoUpdate, false);

	const urls: string[] = [];
	const npmUpdate = await checkForUpdate(
		async (url) => {
			urls.push(url);
			return Response.json({ version: "0.80.0" });
		},
		"0.79.0",
		{ channel: "npm" },
	);
	assertEquals(urls, ["https://registry.npmjs.org/@hyperpuncher/pi-ui/latest"]);
	assertEquals(npmUpdate?.upgradeCommand, "bun i -g @hyperpuncher/pi-ui");
	assertEquals(npmUpdate?.canAutoUpdate, false);
});

test("update checks ignore current versions, failed responses, and malformed payloads", async () => {
	assertEquals(
		await checkForUpdate(
			async () => Response.json({ version: "0.79.0", assets: {} }),
			"0.79.0",
			{ channel: "standalone" },
		),
		undefined,
	);
	assertEquals(
		await checkForUpdate(async () => new Response("nope", { status: 503 }), "0.79.0"),
		undefined,
	);
	assertEquals(
		await checkForUpdate(async () => Response.json({ version: 45 }), "0.79.0"),
		undefined,
	);
	assertEquals(
		await checkForUpdate(async () => Response.json({ version: "latest" }), "0.79.0"),
		undefined,
	);
	assertEquals(
		await checkForUpdate(async () => {
			throw new Error("offline");
		}, "0.79.0"),
		undefined,
	);
});

test("install channel detection distinguishes standalone and package managers", () => {
	assertEquals(
		detectInstallChannel({
			standalone: true,
			platform: "win32",
			executable: "C:\\Users\\test\\AppData\\Local\\Programs\\pi-ui\\pi-ui.exe",
			archLinux: false,
		}),
		"standalone",
	);
	assertEquals(
		detectInstallChannel({
			standalone: true,
			platform: "darwin",
			executable: "/opt/homebrew/Cellar/pi-ui/0.79.0/bin/pi-ui",
			archLinux: false,
		}),
		"homebrew",
	);
	assertEquals(
		detectInstallChannel({
			standalone: true,
			platform: "linux",
			executable: "/usr/bin/pi-ui",
			archLinux: true,
		}),
		"aur",
	);
	assertEquals(
		detectInstallChannel({
			standalone: true,
			platform: "linux",
			executable: "/home/user/.local/bin/pi-ui",
			archLinux: true,
		}),
		"standalone",
	);
	assertEquals(
		detectInstallChannel({
			standalone: false,
			platform: "linux",
			executable: "/home/user/.bun/bin/bun",
			entry: "/home/user/.bun/install/global/node_modules/@hyperpuncher/pi-ui/dist/npm/server-main.js",
			archLinux: false,
		}),
		"npm",
	);
	assertEquals(
		detectInstallChannel({
			standalone: false,
			platform: "linux",
			executable: "/home/user/.bun/bin/bun",
			entry: "/home/user/projects/pi-ui/src/server-main.ts",
			archLinux: false,
		}),
		"dev",
	);
});
