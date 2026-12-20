import { type FSWatcher, watch as watchFileSystem } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { findGitProjectRoot } from "#src/server/git-worktrees.ts";
import {
	findGitWatchDirs,
	readWorkspaceCommit,
	readWorkspaceDiff,
	readWorkspaceReview,
	type WorkspaceReviewMetadataCache,
} from "#src/server/workspace-review.ts";
import type { AppStore } from "#src/state/app-store.ts";
import { errorMessage } from "#src/utils/errors.ts";
import type { WorkspaceReviewSnapshot } from "#src/workspace-review-types.ts";

const defaultDebounceMs = 200;
const gitMetadataSubdirs = ["refs", "reftable"] as const;

export type WorkspaceReviewControllerOptions = {
	debounceMs?: number;
};

export type WorkspaceRefreshOptions = {
	treeChanged?: boolean;
	immediate?: boolean;
	invalidateMetadata?: boolean;
};

/**
 * Keeps workspace Git review and file state fresh without recursive working-tree
 * watches. Watches only Git metadata directories (`HEAD`, `index`, `refs/`,
 * `reftable/`) plus the currently open file, and refreshes working-tree changes
 * on agent tool/turn activity, UI file mutations, and browser focus/drawer open.
 */
export class WorkspaceReviewController {
	private generation = 0;
	private activePath: string | undefined;
	private metadataCache: WorkspaceReviewMetadataCache = {};
	private activeRefresh: Promise<boolean> | undefined;
	private refreshAgain = false;
	private pendingTreeChanged = false;
	private pendingFilesChanged = false;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private watchAbort: AbortController | undefined;
	private readonly watchers = new Map<string, FSWatcher>();
	private openFilePath: string | undefined;
	private openFileWatcher: FSWatcher | undefined;
	private readonly debounceMs: number;

	constructor(
		private readonly store: AppStore,
		options?: WorkspaceReviewControllerOptions,
	) {
		this.debounceMs = options?.debounceMs ?? defaultDebounceMs;
		store.prepareWorkspace = (path) => this.prepare(path);
		store.refreshWorkspace = (refreshOptions) => this.refresh(refreshOptions);
		store.listenForWorkspacePath((path) => {
			void this.open(path);
		});
	}

	async prepare(path: string): Promise<WorkspaceReviewSnapshot> {
		if (
			path === this.store.workspacePath &&
			this.store.workspaceReview.revision !== "git-unloaded"
		) {
			return this.store.workspaceReview;
		}
		const snapshot = await readWorkspaceReview(path);
		const preferences = this.store.workspaceReviewPreferences;
		if (!snapshot.isGitRepository || this.store.workspaceState.tab(path) === "files")
			return snapshot;
		const rememberedGitFile = this.store.workspaceState.gitFile(path);
		const selectedPath =
			preferences.mode === "all"
				? undefined
				: (snapshot.changes.find((change) => change.path === rememberedGitFile)
						?.path ?? snapshot.changes[0]?.path);
		try {
			if (snapshot.changes.length > 0) {
				const patch = await readWorkspaceDiff(path, selectedPath);
				return { ...snapshot, initialView: { path: selectedPath, patch } };
			}
			const hash = snapshot.commits[0]?.hash;
			const commit = hash ? await readWorkspaceCommit(path, hash) : undefined;
			return { ...snapshot, initialView: { commit } };
		} catch (error) {
			return {
				...snapshot,
				initialView: { path: selectedPath, error: errorMessage(error) },
			};
		}
	}

	open(path: string): Promise<void> {
		const generation = ++this.generation;
		this.activePath = path;
		this.openFilePath = undefined;
		this.metadataCache = {};
		this.activeRefresh = undefined;
		this.refreshAgain = false;
		this.pendingTreeChanged = false;
		this.pendingFilesChanged = false;
		this.stopWatcher();
		return this.watch(path, generation).catch((error: ErrorOptions["cause"]) => {
			if (generation === this.generation)
				console.error("Failed to watch workspace", error);
		});
	}

	/** Refreshes the active workspace Git review and notifies file observers. */
	refresh(options: WorkspaceRefreshOptions = {}): Promise<void> {
		const path = this.activePath;
		if (!path) return Promise.resolve();
		const generation = this.generation;
		if (options.invalidateMetadata) this.metadataCache = {};
		if (options.treeChanged !== undefined) {
			this.pendingFilesChanged = true;
			if (options.treeChanged) this.pendingTreeChanged = true;
		}
		if (options.immediate) {
			if (this.timer !== undefined) clearTimeout(this.timer);
			this.timer = undefined;
			return this.flush(path, generation);
		}
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.timer = undefined;
			void this.flush(path, generation);
		}, this.debounceMs);
		return Promise.resolve();
	}

	/** Watches the currently open file in the editor/viewer. */
	watchOpenFile(filePath: string): void {
		const resolved = resolve(filePath);
		if (resolved === this.openFilePath) return;
		this.openFileWatcher?.close();
		this.openFileWatcher = undefined;
		this.openFilePath = resolved;
		const parentDir = dirname(resolved);
		const rel = relative(resolve(this.store.workspacePath), resolved);
		const insideWorkspace = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
		const name = basename(resolved);
		try {
			const watcher = watchFileSystem(parentDir, (_event, filename) => {
				if (filename && basename(filename) !== name) return;
				if (insideWorkspace) void this.refresh({ treeChanged: false });
				else this.store.workspaceFilesChanged(false);
			});
			watcher.on("error", () => watcher.close());
			this.openFileWatcher = watcher;
		} catch {
			// Ignore unwatcheable directories.
		}
	}

	dispose(): void {
		this.generation++;
		this.activePath = undefined;
		this.openFilePath = undefined;
		this.stopWatcher();
	}

	private async flush(path: string, generation: number): Promise<void> {
		if (generation !== this.generation) return;
		const notifyFiles = this.pendingFilesChanged;
		const treeChanged = this.pendingTreeChanged;
		this.pendingFilesChanged = false;
		this.pendingTreeChanged = false;
		if (notifyFiles) this.store.workspaceFilesChanged(treeChanged);
		const changed = await this.runRefresh(path, generation);
		if (changed && !notifyFiles && generation === this.generation) {
			this.store.workspaceFilesChanged(true);
		}
	}

	private runRefresh(path: string, generation: number): Promise<boolean> {
		if (this.activeRefresh) {
			this.refreshAgain = true;
			return this.activeRefresh;
		}
		const run = (async () => {
			let changed = false;
			try {
				do {
					this.refreshAgain = false;
					const previous = this.store.workspaceReview.revision;
					const snapshot = await readWorkspaceReview(path, this.metadataCache);
					if (generation !== this.generation) return false;
					if (previous !== "git-unloaded" && snapshot.revision !== previous) {
						changed = true;
					}
					this.store.setWorkspaceReview(snapshot);
					if (
						previous === "non-git" &&
						snapshot.isGitRepository &&
						this.watchers.size === 0
					) {
						void this.startGitMetadataWatchers(path, generation);
					}
				} while (this.refreshAgain && generation === this.generation);
				return changed;
			} catch (error) {
				if (generation === this.generation) {
					console.error("Failed to refresh workspace review", error);
				}
				return false;
			} finally {
				if (generation === this.generation) this.activeRefresh = undefined;
			}
		})();
		this.activeRefresh = run;
		return run;
	}

	private async watch(path: string, generation: number): Promise<void> {
		const active = () => generation === this.generation;
		const prepared =
			path === this.store.workspacePath &&
			this.store.workspaceReview.revision !== "git-unloaded";
		await Promise.all([
			prepared ? undefined : this.runRefresh(path, generation),
			findGitProjectRoot(path).then((projectRoot) => {
				if (active()) this.store.setProjectRoot(projectRoot ?? path);
			}),
			this.startGitMetadataWatchers(path, generation),
		]);
	}

	private async startGitMetadataWatchers(
		path: string,
		generation: number,
	): Promise<void> {
		const active = () => generation === this.generation;
		const gitDirs = await findGitWatchDirs(path);
		if (!active() || !gitDirs?.length || this.watchers.size > 0) return;

		this.watchAbort?.abort();
		const abort = new AbortController();
		this.watchAbort = abort;
		const signal = abort.signal;
		const dropSubtreeWatches = (targetDir: string): void => {
			const nestedPrefix = `${targetDir}/`;
			for (const [watched, watcher] of this.watchers) {
				if (watched !== targetDir && !watched.startsWith(nestedPrefix)) continue;
				watcher.close();
				this.watchers.delete(watched);
			}
		};
		const watchGitDir = (gitDir: string, dir: string): void => {
			if (!active() || this.watchers.has(dir)) return;
			const relDir = relative(gitDir, dir).replaceAll("\\", "/");
			const prefix = relDir && relDir !== "." ? `${relDir}/` : "";
			try {
				const watcher = watchFileSystem(
					dir,
					{ recursive: false },
					(event, filename) => {
						if (!active()) return;
						const relPath = filename
							? `${prefix}${filename.replaceAll("\\", "/")}`
							: null;
						if (
							relPath &&
							(relPath.startsWith("objects/") ||
								relPath.startsWith("logs/") ||
								relPath.endsWith(".lock"))
						)
							return;
						void this.refresh({
							treeChanged: true,
							invalidateMetadata: true,
						});
						if (
							event === "rename" &&
							filename &&
							relPath &&
							/^(refs|reftable)(\/|$)/.test(relPath)
						) {
							const childDir = join(dir, filename);
							void (async () => {
								const info = await lstat(childDir).catch(() => undefined);
								if (!active()) return;
								if (!info?.isDirectory()) {
									if (this.watchers.has(childDir))
										dropSubtreeWatches(childDir);
									return;
								}
								for (const subdir of await listSubdirectories(
									childDir,
									signal,
								)) {
									watchGitDir(gitDir, subdir);
								}
							})();
						}
					},
				);
				watcher.on("error", () => {
					watcher.close();
					if (this.watchers.get(dir) === watcher) this.watchers.delete(dir);
				});
				if (!active()) {
					watcher.close();
					return;
				}
				this.watchers.set(dir, watcher);
			} catch {
				// Ignore transient or unwatcheable metadata subdirectories.
			}
		};

		const gitDirLists = await Promise.all(
			gitDirs.map(async (gitDir) => ({
				gitDir,
				dirs: [
					gitDir,
					...(
						await Promise.all(
							gitMetadataSubdirs.map((sub) =>
								listSubdirectories(join(gitDir, sub), signal),
							),
						)
					).flat(),
				],
			})),
		);
		if (!active()) return;
		for (const { gitDir, dirs } of gitDirLists) {
			for (const dir of dirs) watchGitDir(gitDir, dir);
		}
	}

	private stopWatcher(): void {
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.timer = undefined;
		this.watchAbort?.abort();
		this.watchAbort = undefined;
		for (const watcher of this.watchers.values()) watcher.close();
		this.watchers.clear();
		this.openFileWatcher?.close();
		this.openFileWatcher = undefined;
	}
}

async function listSubdirectories(
	rootDir: string,
	signal: AbortSignal,
): Promise<string[]> {
	const info = await lstat(rootDir).catch(() => undefined);
	if (signal.aborted || !info?.isDirectory()) return [];
	const dirs = [rootDir];
	for (let i = 0; i < dirs.length && !signal.aborted; i += 1) {
		const dirents = await readdir(dirs[i], { withFileTypes: true }).catch(
			() => undefined,
		);
		if (!dirents) continue;
		for (const dirent of dirents) {
			if (dirent.isDirectory()) dirs.push(join(dirs[i], dirent.name));
		}
	}
	return dirs;
}
