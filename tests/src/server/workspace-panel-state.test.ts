import { test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { openWorkspaceStateStore } from "#src/server/workspace-panel-state.ts";
import { AppStore } from "#src/state/app-store.ts";
import { WorkspaceStateStore } from "#src/state/workspace-panel-state.ts";
import { projectBackendSignals } from "#src/ui/backend-signals.ts";
import { assertEquals } from "#testing/assertions";
import { makeTempDir } from "#testing/temp";

test("WorkspaceStateStore persists per-workspace tab and file, handles corrupt files, and bounds entries", async () => {
	const dir = await makeTempDir();
	const path = join(dir, "workspace-panel-state.json");
	try {
		const { flush, store } = await openWorkspaceStateStore(path);
		store.setTab("/alpha", "files");
		store.setFile("/alpha", "src/index.ts");
		store.setGitFile("/alpha", "src/changed.ts");
		store.setFile("/beta", "README.md");
		store.setFile("/beta");
		await flush();

		const { store: reloaded } = await openWorkspaceStateStore(path);
		assertEquals(reloaded.tab("/alpha"), "files");
		assertEquals(reloaded.file("/alpha"), "src/index.ts");
		assertEquals(reloaded.gitFile("/alpha"), "src/changed.ts");
		assertEquals(reloaded.tab("/beta"), "git");
		assertEquals(reloaded.file("/beta"), undefined);

		await Bun.write(path, "{invalid json");
		const { store: corrupt } = await openWorkspaceStateStore(path);
		assertEquals(corrupt.tab("/alpha"), "git");

		const bounded = new WorkspaceStateStore();
		for (let i = 0; i < 205; i += 1) bounded.setFile(`/ws/${i}`, `file-${i}.ts`);
		assertEquals(bounded.file("/ws/4"), undefined);
		assertEquals(bounded.file("/ws/5"), "file-5.ts");
	} finally {
		await rm(dir, { recursive: true });
	}
});

test("AppStore projects per-workspace _workspaceReviewTab with git default in repos", () => {
	const store = new AppStore();
	const gitSnapshot = (revision: string) => ({
		branch: "main",
		changeCount: 0,
		changes: [],
		commits: [],
		isGitRepository: true,
		revision,
	});

	store.setWorkspacePath("/alpha", gitSnapshot("rev-a"));
	assertEquals(projectBackendSignals(store)._workspaceReviewTab, "git");

	store.setWorkspacePath("/beta", gitSnapshot("rev-b"));
	store.setWorkspaceTab("files");
	assertEquals(projectBackendSignals(store)._workspaceReviewTab, "files");

	store.setWorkspacePath("/gamma", gitSnapshot("rev-c"));
	assertEquals(projectBackendSignals(store)._workspaceReviewTab, "git");

	store.setWorkspacePath("/beta", gitSnapshot("rev-b"));
	assertEquals(projectBackendSignals(store)._workspaceReviewTab, "files");
});
