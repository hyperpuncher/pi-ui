import { test } from "bun:test";
import { mkdir, rm, symlink } from "node:fs/promises";
import { homedir } from "node:os";
import { relative } from "node:path";

import {
	clearFileSearchCache,
	primeGitSignals,
	recordFileAccess,
	searchFiles,
} from "#src/server/file-search.ts";
import { outputCommand } from "#src/utils/command.ts";
import { assertEquals, assertRejects } from "#testing/assertions";
import { makeTempDir } from "#testing/temp";

test("file search respects .gitignore, .ignore, .git/info/exclude, and hidden matches", async () => {
	clearFileSearchCache();
	const workspace = await makeTempDir();
	try {
		assertEquals(
			(await outputCommand("git", { args: ["init", "--quiet", workspace] }))
				.success,
			true,
		);
		await Bun.write(`${workspace}/.gitignore`, "ignored/\n*.log\n");
		await Bun.write(`${workspace}/.ignore`, "extra/\n");
		await Bun.write(`${workspace}/.git/info/exclude`, "excluded.txt\n");
		await mkdir(`${workspace}/src/deep/a/b/c`, { recursive: true });
		await Bun.write(`${workspace}/src/.gitignore`, "*.tmp\n!target-keep.tmp\n");
		for (const directory of ["ignored", "extra", ".hidden"])
			await mkdir(`${workspace}/${directory}`);
		for (const file of [
			"target.txt",
			"excluded.txt",
			".hidden/target.txt",
			"src/deep/a/b/c/target.txt",
			"src/target-keep.tmp",
			"src/target-skip.tmp",
			"ignored/target.txt",
			"extra/target.txt",
			"target.log",
		]) {
			await Bun.write(`${workspace}/${file}`, "");
		}
		const results = await searchFiles(workspace, "target");
		assertEquals(results.map((item) => item.value).sort(), [
			".hidden/target.txt",
			"src/deep/a/b/c/target.txt",
			"src/target-keep.tmp",
			"target.txt",
		]);
		assertEquals(await searchFiles(workspace, "excluded"), []);
	} finally {
		await rm(workspace, { recursive: true });
	}
});

test("directory browsing is deterministic across large folders and sorts dirs first naturally", async () => {
	clearFileSearchCache();
	const workspace = await makeTempDir();
	try {
		await mkdir(`${workspace}/downloads/zeta`, { recursive: true });
		await mkdir(`${workspace}/downloads/alpha`, { recursive: true });
		for (let i = 1; i <= 150; i += 1) {
			await Bun.write(`${workspace}/downloads/item-${i}.txt`, "");
		}
		const first = await searchFiles(workspace, "downloads/");
		const second = await searchFiles(workspace, "downloads/");
		assertEquals(first, second);
		assertEquals(
			first.slice(0, 6).map((item) => item.label),
			["alpha/", "zeta/", "item-1.txt", "item-2.txt", "item-3.txt", "item-4.txt"],
		);
		assertEquals(first[0]?.description, "downloads/alpha");
		assertEquals(first[2]?.value, "downloads/item-1.txt");
	} finally {
		await rm(workspace, { recursive: true });
	}
});

test("file search ranks exact filenames, word boundaries, entry points, git changes, frecency, and typos", async () => {
	clearFileSearchCache();
	const workspace = await makeTempDir();
	try {
		assertEquals(
			(await outputCommand("git", { args: ["init", "--quiet", workspace] }))
				.success,
			true,
		);
		await mkdir(`${workspace}/src/ui`, { recursive: true });
		await mkdir(`${workspace}/src/router`, { recursive: true });
		await Bun.write(`${workspace}/src/ui/pickers.tsx`, "a");
		await Bun.write(`${workspace}/src/ui/my-pick.ts`, "a");
		await Bun.write(`${workspace}/src/ui/spick.ts`, "a");
		await Bun.write(`${workspace}/src/router/index.ts`, "a");
		await Bun.write(`${workspace}/src/router/helper.ts`, "a");
		await Bun.write(`${workspace}/alpha-report.ts`, "a");
		await Bun.write(`${workspace}/beta-report.ts`, "a");

		// Commit baseline so we can test dirty git boost on beta-report.ts.
		await outputCommand("git", { cwd: workspace, args: ["add", "."] });
		await outputCommand("git", {
			cwd: workspace,
			args: [
				"-c",
				"user.name=Test",
				"-c",
				"user.email=test@example.com",
				"commit",
				"--quiet",
				"-m",
				"init",
			],
		});
		await Bun.write(`${workspace}/beta-report.ts`, "modified");
		await primeGitSignals(workspace);

		// Word-boundary match ("my-pick.ts") beats mid-word match ("spick.ts").
		const boundary = await searchFiles(workspace, "pick");
		const myPickIdx = boundary.findIndex((item) => item.label === "my-pick.ts");
		const spickIdx = boundary.findIndex((item) => item.label === "spick.ts");
		assertEquals(myPickIdx >= 0 && spickIdx >= 0 && myPickIdx < spickIdx, true);

		// Entry-point file ("src/router/index.ts") ranks ahead of "src/router/helper.ts" when matching folder.
		const routerResults = await searchFiles(workspace, "router");
		const indexIdx = routerResults.findIndex(
			(item) => item.description === "src/router/index.ts",
		);
		const helperIdx = routerResults.findIndex(
			(item) => item.description === "src/router/helper.ts",
		);
		assertEquals(indexIdx >= 0 && helperIdx >= 0 && indexIdx < helperIdx, true);

		// Dirty git file ("beta-report.ts") outranks clean peer ("alpha-report.ts").
		const gitBoosted = await searchFiles(workspace, "report");
		assertEquals(gitBoosted[0]?.value, "beta-report.ts");

		// Session frecency boosts a frequently accessed file.
		recordFileAccess(workspace, "alpha-report.ts");
		recordFileAccess(workspace, "alpha-report.ts");
		const frecencyBoosted = await searchFiles(workspace, "report");
		assertEquals(frecencyBoosted[0]?.value, "alpha-report.ts");

		// Typo fallback catches transpositions and single-char typos.
		assertEquals((await searchFiles(workspace, "picekr"))[0]?.label, "pickers.tsx");
		assertEquals((await searchFiles(workspace, "pockers"))[0]?.label, "pickers.tsx");

		// Slash queries require the trailing segment to match the filename.
		assertEquals(
			(await searchFiles(workspace, "router/index"))[0]?.label,
			"index.ts",
		);
		assertEquals(await searchFiles(workspace, "router/zzz"), []);

		// Empty root browse surfaces recent/dirty files first, then visible dirs ahead of dotfiles.
		await mkdir(`${workspace}/.config-dir`);
		const rootBrowse = await searchFiles(workspace, "");
		assertEquals(rootBrowse[0]?.value, "alpha-report.ts");
		assertEquals(rootBrowse[1]?.value, "beta-report.ts");
		const srcIdx = rootBrowse.findIndex((item) => item.label === "src/");
		const dotIdx = rootBrowse.findIndex((item) => item.label === ".config-dir/");
		assertEquals(srcIdx >= 0 && dotIdx > srcIdx, true);
	} finally {
		await rm(workspace, { recursive: true });
	}
});

test("file search supports scoped paths, quoting, fuzzy matching, symlink loops, and result limits", async () => {
	clearFileSearchCache();
	const workspace = await makeTempDir();
	try {
		await mkdir(`${workspace}/src`);
		await mkdir(`${workspace}/space dir`);
		await Bun.write(`${workspace}/space dir/space file.txt`, "");
		await Bun.write(`${workspace}/src/pierre-theme.ts`, "");
		await symlink(`${workspace}/src`, `${workspace}/src/loop`);
		for (let i = 0; i < 25; i++)
			await Bun.write(`${workspace}/src/target-${i}.txt`, "");

		assertEquals((await searchFiles(workspace, "src/target")).length, 20);
		await mkdir(`${workspace}/@types`);
		await Bun.write(`${workspace}/@types/global.d.ts`, "");
		await Bun.write(`${workspace}/!date`, "");

		assertEquals(
			(await searchFiles(workspace, '"space dir/space')).map((item) => item.value),
			['"space dir/space file.txt"'],
		);
		assertEquals(
			(await searchFiles(workspace, "pt"))[0]?.value,
			"src/pierre-theme.ts",
		);
		assertEquals(
			(await searchFiles(workspace, "@types/global"))[0]?.value,
			"@types/global.d.ts",
		);
		assertEquals((await searchFiles(workspace, "!date"))[0]?.value, "./!date");
		assertEquals(
			(await searchFiles(workspace, `${workspace}/src/pierre`))[0]?.value,
			`${workspace}/src/pierre-theme.ts`,
		);
		const relFromHome = relative(homedir(), workspace).replaceAll("\\", "/");
		if (relFromHome && !relFromHome.startsWith("..")) {
			assertEquals(
				(await searchFiles(workspace, `~/${relFromHome}/src/pierre`))[0]?.value,
				`~/${relFromHome}/src/pierre-theme.ts`,
			);
		}
		assertEquals(await searchFiles(workspace, "missing-no-such-path"), []);
	} finally {
		await rm(workspace, { recursive: true });
	}
});

test("file search propagates cancellation before and during discovery", async () => {
	clearFileSearchCache();
	const workspace = await makeTempDir();
	try {
		const controller = new AbortController();
		const pending = searchFiles(workspace, "", controller.signal);
		controller.abort(new Error("cancelled file search"));
		await assertRejects(() => pending, Error, "cancelled file search");
		await assertRejects(
			() => searchFiles(workspace, "", controller.signal),
			Error,
			"cancelled file search",
		);
	} finally {
		await rm(workspace, { recursive: true });
	}
});
