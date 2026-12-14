import { test } from "bun:test";
import { rename, rm } from "node:fs/promises";

import { WorkspaceReviewController } from "#src/server/workspace-review-controller.ts";
import { maximumWorkspaceDiffBytes } from "#src/server/workspace-review.ts";
import { AppStore } from "#src/state/app-store.ts";
import { outputCommand } from "#src/utils/command.ts";
import { assertEquals } from "#testing/assertions";
import { makeTempDir } from "#testing/temp";

const testControllerOptions = { debounceMs: 25 };

test.concurrent(
	"refresh publishes Git changes and preserves structural flags across debounced updates",
	async () => {
		const workspace = await makeTempDir();
		const store = new AppStore();
		const controller = new WorkspaceReviewController(store, testControllerOptions);
		try {
			await initGit(workspace);
			await Bun.write(`${workspace}/example.txt`, "first\n");
			await git(workspace, "add", "example.txt");
			await git(workspace, "commit", "-m", "initial");

			await controller.open(workspace);
			assertEquals(store.workspaceReview.isGitRepository, true);
			const revision = store.workspaceReview.revision;
			const filesRevision = store.workspaceFilesRevision;
			const treeRevision = store.workspaceTreeRevision;

			// Unchanged immediate refresh is a no-op for file observers.
			await controller.refresh({ immediate: true });
			assertEquals(store.workspaceReview.revision, revision);
			assertEquals(store.workspaceFilesRevision, filesRevision);

			// Content-only refresh notifies files without bumping treeRevision.
			await Bun.write(`${workspace}/example.txt`, "second\n");
			await controller.refresh({ treeChanged: false, immediate: true });
			assertEquals(store.workspaceReview.changes[0]?.path, "example.txt");
			assertEquals(store.workspaceFilesRevision > filesRevision, true);
			assertEquals(store.workspaceTreeRevision, treeRevision);

			// Structural refresh followed by a content refresh in the same debounce window preserves treeChanged.
			const beforeTree = store.workspaceTreeRevision;
			void controller.refresh({ treeChanged: true });
			void controller.refresh({ treeChanged: false });
			await waitFor(() => store.workspaceTreeRevision > beforeTree);
		} finally {
			controller.dispose();
			await rm(workspace, { recursive: true });
		}
	},
);

for (const linkedWorktree of [false, true]) {
	test.concurrent(
		`Git metadata watcher ignores internals and observes commits and branches (${linkedWorktree ? "linked worktree" : "repository"})`,
		async () => {
			const repository = await makeTempDir();
			const workspace = linkedWorktree ? await makeTempDir() : repository;
			const store = new AppStore();
			const controller = new WorkspaceReviewController(
				store,
				testControllerOptions,
			);
			try {
				await initGit(repository);
				await git(repository, "commit", "--allow-empty", "-m", "initial");
				if (linkedWorktree) {
					await rm(workspace, { recursive: true });
					await git(repository, "worktree", "add", "-b", "feature", workspace);
				}

				await controller.open(workspace);
				assertEquals(store.workspaceReview.commits.length, 1);
				assertEquals(store.projectRoot, repository);
				const filesRevision = store.workspaceFilesRevision;
				await Bun.write(`${repository}/.git/objects/pack/noise.tmp`, "noise");
				await Bun.write(`${repository}/.git/logs/noise`, "noise");
				await Bun.write(`${repository}/.git/index.lock`, "noise");
				await Bun.sleep(100);
				assertEquals(store.workspaceFilesRevision, filesRevision);
				await rm(`${repository}/.git/index.lock`);

				await git(workspace, "commit", "--allow-empty", "-m", "next");
				await waitFor(() => store.workspaceReview.commits.length === 2);
				await git(workspace, "checkout", "-b", "feat/nested/branch");
				await waitFor(
					() => store.workspaceReview.branch === "feat/nested/branch",
				);
				await git(workspace, "checkout", "--detach", "HEAD");
				await waitFor(
					() => store.workspaceReview.branch?.startsWith("detached@") === true,
				);
			} finally {
				controller.dispose();
				if (linkedWorktree) await rm(workspace, { recursive: true });
				await rm(repository, { recursive: true });
			}
		},
	);
}

test.concurrent(
	"workspace preparation supplies initial content without changing the active workspace",
	async () => {
		const workspace = await makeTempDir();
		const store = new AppStore();
		const controller = new WorkspaceReviewController(store, testControllerOptions);
		const activePath = store.workspacePath;
		try {
			await initGit(workspace);
			await Bun.write(`${workspace}/a.txt`, "initial\n");
			await git(workspace, "add", ".");
			await git(workspace, "commit", "-m", "initial");
			const clean = await controller.prepare(workspace);
			assertEquals(clean.initialView?.commit?.patch.includes("initial"), true);

			await Bun.write(`${workspace}/a.txt`, "first file\n");
			await Bun.write(`${workspace}/b.txt`, "second file\n");
			const selected = await controller.prepare(workspace);
			assertEquals(selected.initialView?.patch?.includes("first file"), true);
			assertEquals(selected.initialView?.patch?.includes("second file"), false);
			assertEquals(store.workspacePath, activePath);

			store.setWorkspaceReviewPreferences({ mode: "all" });
			assertEquals(
				(await controller.prepare(workspace)).initialView?.patch?.includes(
					"second file",
				),
				true,
			);

			await Bun.write(
				`${workspace}/a.txt`,
				"x".repeat(maximumWorkspaceDiffBytes * 2),
			);
			const large = await controller.prepare(workspace);
			assertEquals(large.initialView?.patch, undefined);
			assertEquals(Boolean(large.initialView?.error), true);
		} finally {
			controller.dispose();
			await rm(workspace, { recursive: true });
		}
	},
);

test.concurrent(
	"watchOpenFile notifies AppStore for external, atomic, and in-workspace edits",
	async () => {
		const workspace = await makeTempDir();
		const externalDir = await makeTempDir();
		const externalFile = `${externalDir}/notes.md`;
		const store = new AppStore();
		const controller = new WorkspaceReviewController(store, testControllerOptions);
		try {
			await initGit(workspace);
			await Bun.write(`${workspace}/nested/inside.md`, "v1\n");
			await git(workspace, "add", ".");
			await git(workspace, "commit", "-m", "initial");
			await Bun.write(externalFile, "v1\n");
			store.setWorkspacePath(workspace);
			await controller.open(workspace);

			const initialRevision = store.workspaceFilesRevision;
			controller.watchOpenFile(externalFile);
			await Bun.write(externalFile, "v2\n");
			await waitFor(() => store.workspaceFilesRevision > initialRevision);

			const afterEdit = store.workspaceFilesRevision;
			const tempFile = `${externalDir}/notes.md.tmp`;
			await Bun.write(tempFile, "atomic\n");
			await rename(tempFile, externalFile);
			await waitFor(() => store.workspaceFilesRevision > afterEdit);

			// Editing an open workspace file also updates the Git review snapshot.
			const nestedFile = `${workspace}/nested/inside.md`;
			controller.watchOpenFile(nestedFile);
			await Bun.write(nestedFile, "v2\n");
			await waitFor(() =>
				store.workspaceReview.changes.some(
					({ path }) => path === "nested/inside.md",
				),
			);
		} finally {
			controller.dispose();
			await rm(workspace, { recursive: true });
			await rm(externalDir, { recursive: true });
		}
	},
);

async function initGit(cwd: string): Promise<void> {
	await git(cwd, "init");
	await git(cwd, "config", "user.email", "pi-ui@example.test");
	await git(cwd, "config", "user.name", "pi-ui");
}

async function git(cwd: string, ...args: string[]): Promise<void> {
	const output = await outputCommand("git", {
		args: ["-C", cwd, ...args],
	});
	if (!output.success) throw new Error(new TextDecoder().decode(output.stderr));
}

async function waitFor(predicate: () => boolean): Promise<void> {
	const deadline = Date.now() + 5_000;
	while (!predicate()) {
		if (Date.now() >= deadline) throw new Error("Timed out waiting for Git state");
		await Bun.sleep(10);
	}
}
