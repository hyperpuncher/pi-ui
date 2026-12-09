import { afterEach, test } from "bun:test";
import { mkdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";

import {
	clearWorkspaceFaviconCache,
	discoverWorkspaceFaviconPath,
	readWorkspaceFavicon,
} from "#src/server/workspace-favicon.ts";
import { assertEquals } from "#testing/assertions";
import { makeTempDir } from "#testing/temp";

afterEach(() => {
	clearWorkspaceFaviconCache();
});

test("resolves icons by stem priority and prefers svg over raster formats", async () => {
	const workspace = await makeTempDir();
	try {
		await mkdir(join(workspace, "src/app"), { recursive: true });
		await Bun.write(join(workspace, "logo.svg"), "<svg>logo</svg>");
		await Bun.write(join(workspace, "src/app/favicon.ico"), new Uint8Array([0]));
		await Bun.write(join(workspace, "src/app/favicon.png"), new Uint8Array([1]));
		await Bun.write(join(workspace, "src/app/favicon.svg"), "<svg>fav</svg>");

		assertEquals(
			await discoverWorkspaceFaviconPath(workspace),
			join(workspace, "src/app/favicon.svg"),
		);
	} finally {
		await rm(workspace, { recursive: true });
	}
});

test("discovers desktop app icons and project-named icons", async () => {
	const root = await makeTempDir();
	try {
		const appIconRepo = join(root, "xenon");
		await mkdir(join(appIconRepo, "app"), { recursive: true });
		await Bun.write(join(appIconRepo, "app/icon.svg"), "<svg/>");
		assertEquals(
			await discoverWorkspaceFaviconPath(appIconRepo),
			join(appIconRepo, "app/icon.svg"),
		);

		const nestedAppIconRepo = join(root, "spoti");
		await mkdir(join(nestedAppIconRepo, "assets/app"), { recursive: true });
		await Bun.write(
			join(nestedAppIconRepo, "assets/app/icon.png"),
			new Uint8Array([1]),
		);
		await Bun.write(join(nestedAppIconRepo, "assets/app/icon.svg"), "<svg/>");
		assertEquals(
			await discoverWorkspaceFaviconPath(nestedAppIconRepo),
			join(nestedAppIconRepo, "assets/app/icon.svg"),
		);

		const namedIconRepo = join(root, "stuff");
		await mkdir(join(namedIconRepo, "assets"), { recursive: true });
		await Bun.write(join(namedIconRepo, "assets/stuff.svg"), "<svg/>");
		assertEquals(
			await discoverWorkspaceFaviconPath(namedIconRepo),
			join(namedIconRepo, "assets/stuff.svg"),
		);
	} finally {
		await rm(root, { recursive: true });
	}
});

test("ignores unrelated nested icons and skips broken symlinks", async () => {
	const workspace = await makeTempDir();
	try {
		await mkdir(join(workspace, "extensions/demo/icons"), { recursive: true });
		await mkdir(join(workspace, "app/icons"), { recursive: true });
		await Bun.write(
			join(workspace, "extensions/demo/icons/icon.png"),
			new Uint8Array([1]),
		);
		await Bun.write(join(workspace, "app/icons/check.svg"), "<svg/>");
		assertEquals(await discoverWorkspaceFaviconPath(workspace), undefined);

		await mkdir(join(workspace, "public"), { recursive: true });
		await symlink(
			join(workspace, "missing.svg"),
			join(workspace, "public/favicon.svg"),
		);
		await Bun.write(join(workspace, "public/favicon.png"), new Uint8Array([1, 2]));
		assertEquals(
			await discoverWorkspaceFaviconPath(workspace),
			join(workspace, "public/favicon.png"),
		);
	} finally {
		await rm(workspace, { recursive: true });
	}
});

test("caches misses until TTL expires and invalidates deleted hits immediately", async () => {
	const workspace = await makeTempDir();
	try {
		assertEquals(
			await readWorkspaceFavicon(workspace, { now: 1_000, missTtlMs: 5_000 }),
			undefined,
		);

		const iconPath = join(workspace, "favicon.svg");
		await Bun.write(iconPath, "<svg>new</svg>");

		assertEquals(
			await readWorkspaceFavicon(workspace, { now: 3_000, missTtlMs: 5_000 }),
			undefined,
		);

		const discovered = await readWorkspaceFavicon(workspace, {
			now: 7_000,
			missTtlMs: 5_000,
		});
		assertEquals(await discovered?.text(), "<svg>new</svg>");

		await rm(iconPath);
		assertEquals(
			await readWorkspaceFavicon(workspace, { now: 7_100, missTtlMs: 5_000 }),
			undefined,
		);
	} finally {
		await rm(workspace, { recursive: true });
	}
});
