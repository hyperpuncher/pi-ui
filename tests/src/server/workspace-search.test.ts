import { test } from "bun:test";
import { mkdir, rm, symlink } from "node:fs/promises";
import * as path from "node:path";

import {
	browseWorkspaceDirectories,
	buildWorkspaceBreadcrumbs,
	isHiddenDirectoryName,
	searchWorkspaces,
	WORKSPACE_DRIVES_PATH,
} from "#src/server/workspace-search.ts";
import { assertEquals } from "#testing/assertions";
import { makeTempDir } from "#testing/temp";

test("workspace search completes matching directories", async () => {
	const root = await makeTempDir();
	try {
		await mkdir(path.join(root, "alpha"));
		await mkdir(path.join(root, "alpine"));
		await mkdir(path.join(root, "beta"));
		await mkdir(path.join(root, ".hidden"));
		await Bun.write(path.join(root, "alphabet.txt"), "");

		assertEquals(await searchWorkspaces(root, path.join(root, "alp")), [
			{ path: path.join(root, "alpha") },
			{ path: path.join(root, "alpine") },
		]);
		assertEquals(await searchWorkspaces(root, path.join(root, ".h")), [
			{ path: path.join(root, ".hidden") },
		]);
	} finally {
		await rm(root, { recursive: true });
	}
});

test("workspace browser lists directories and resolves relative paths", async () => {
	const root = await makeTempDir();
	try {
		await mkdir(path.join(root, "alpha"));
		await mkdir(path.join(root, "beta"));
		await mkdir(path.join(root, ".hidden"));
		await Bun.write(path.join(root, "file.txt"), "");

		const listing = await browseWorkspaceDirectories(root, ".", false);
		assertEquals(listing.path, root);
		assertEquals(listing.parent, path.dirname(root));
		assertEquals(listing.directories, [
			path.join(root, "alpha"),
			path.join(root, "beta"),
		]);
		assertEquals(listing.showHidden, false);
		assertEquals((await browseWorkspaceDirectories(root, ".", true)).directories, [
			path.join(root, ".hidden"),
			path.join(root, "alpha"),
			path.join(root, "beta"),
		]);
	} finally {
		await rm(root, { recursive: true });
	}
});

test("workspace search resolves relative paths from the active workspace", async () => {
	const root = await makeTempDir();
	try {
		await mkdir(path.join(root, "projects"));
		await mkdir(path.join(root, "projects", "pi-ui"));

		assertEquals(await searchWorkspaces(root, "projects/pi"), [
			{ path: path.join(root, "projects", "pi-ui") },
		]);
	} finally {
		await rm(root, { recursive: true });
	}
});

test("windows drive root lists drives and builds This PC breadcrumbs", async () => {
	const listing = await browseWorkspaceDirectories(
		"C:\\Users\\igor",
		WORKSPACE_DRIVES_PATH,
		false,
		{
			platform: "win32",
			homePath: "C:\\Users\\igor",
			listDrives: () => Promise.resolve(["C:\\", "D:\\", "E:\\"]),
		},
	);
	assertEquals(listing, {
		path: WORKSPACE_DRIVES_PATH,
		isDrivesRoot: true,
		directories: ["C:\\", "D:\\", "E:\\"],
		drives: ["C:\\", "D:\\", "E:\\"],
		breadcrumbs: [{ label: "This PC", path: WORKSPACE_DRIVES_PATH }],
		homePath: "C:\\Users\\igor",
		showHidden: false,
	});

	assertEquals(
		buildWorkspaceBreadcrumbs("D:\\projects\\pi-ui", "C:\\Users\\igor", true),
		[
			{ label: "This PC", path: WORKSPACE_DRIVES_PATH },
			{ label: "D:", path: "D:\\" },
			{ label: "projects", path: "D:\\projects" },
			{ label: "pi-ui", path: "D:\\projects\\pi-ui" },
		],
	);
});

test("windows hidden directory filter hides system folders by default", () => {
	assertEquals(isHiddenDirectoryName("$Recycle.Bin", "win32"), true);
	assertEquals(isHiddenDirectoryName("$WINDOWS.~BT", "win32"), true);
	assertEquals(isHiddenDirectoryName("Config.Msi", "win32"), true);
	assertEquals(isHiddenDirectoryName(".git", "win32"), true);
	assertEquals(isHiddenDirectoryName("Projects", "win32"), false);
	assertEquals(isHiddenDirectoryName("$Recycle.Bin", "linux"), false);
});

test("workspace search and browser follow symlinked directories", async () => {
	const root = await makeTempDir();
	const target = await makeTempDir();
	try {
		await symlink(target, path.join(root, "linked-project"));
		await symlink(path.join(root, "missing"), path.join(root, "broken-link"));

		const listing = await browseWorkspaceDirectories(root, ".", false);
		assertEquals(listing.directories, [path.join(root, "linked-project")]);
		assertEquals(await searchWorkspaces(root, "linked"), [
			{ path: path.join(root, "linked-project") },
		]);
	} finally {
		await rm(root, { recursive: true });
		await rm(target, { recursive: true });
	}
});
