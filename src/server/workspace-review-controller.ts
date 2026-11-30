import { type FSWatcher, watch as watchFileSystem } from "node:fs";
import os from "node:os";
import { basename, dirname, isAbsolute, parse, relative, resolve } from "node:path";

import { findGitProjectRoot } from "#src/server/git-worktrees.ts";
import {
	areWorkspacePathsIgnored,
	findGitWatchPaths,
	readWorkspaceCommit,
	readWorkspaceDiff,
	readWorkspaceReview,
	type WorkspaceReviewMetadataCache,
} from "#src/server/workspace-review.ts";
import type { AppStore } from "#src/state/app-store.ts";
import { errorMessage } from "#src/utils/errors.ts";
import { operatingSystem } from "#src/utils/platform.ts";
import type { WorkspaceReviewSnapshot } from "#src/workspace-review-types.ts";

const defaultDebounceMs = 200;
// Recursive watches block the event loop for up to a few hundred ms on large trees.
// Starting them after the switch's frame keeps quick session jumps fast.
const defaultWatchDelayMs = 500;

export type WorkspaceReviewControllerOptions = {
	debounceMs?: number;
	watchDelayMs?: number;
};

/** Watches the active workspace and publishes file and Git changes through AppStore. */
export class WorkspaceReviewController {
	private generation = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private watchers: FSWatcher[] = [];
	private watchingRecursively = false;
	private openFilePath: string | undefined;
	private openFileWatcher: FSWatcher | undefined;
	private readonly debounceMs: number;
	private readonly watchDelayMs: number;

	constructor(
		private readonly store: AppStore,
		options?: WorkspaceReviewControllerOptions,
	) {
		this.debounceMs = options?.debounceMs ?? defaultDebounceMs;
		this.watchDelayMs = options?.watchDelayMs ?? defaultWatchDelayMs;
		store.prepareWorkspace = (path) => this.prepare(path);
		store.listenForWorkspacePath((path) => this.open(path));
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
		if (!snapshot.isGitRepository || preferences.tab === "files") return snapshot;
		const selectedPath =
			preferences.mode === "all" ? undefined : snapshot.changes[0]?.path;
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
		this.openFilePath = undefined;
		this.stopWatcher();
		return this.watch(path, generation).catch((error: ErrorOptions["cause"]) => {
			if (generation === this.generation)
				console.error("Failed to watch workspace", error);
		});
	}

	/** Watches an open file when it is outside the active workspace watcher. */
	watchOpenFile(filePath: string): void {
		const resolved = resolve(filePath);
		if (resolved === this.openFilePath) return;
		this.openFileWatcher?.close();
		this.openFileWatcher = undefined;
		this.openFilePath = resolved;
		const rel = relative(resolve(this.store.workspacePath), resolved);
		const insideWorkspace = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
		if (insideWorkspace && (this.watchingRecursively || !rel.includes("/"))) {
			return;
		}
		const name = basename(resolved);
		try {
			const watcher = watchFileSystem(dirname(resolved), (_event, filename) => {
				if (filename && basename(filename) !== name) return;
				this.store.workspaceFilesChanged(false);
			});
			watcher.on("error", () => watcher.close());
			this.openFileWatcher = watcher;
		} catch {
			// Ignore unwatcheable external directories.
		}
	}

	dispose(): void {
		this.generation++;
		this.openFilePath = undefined;
		this.stopWatcher();
	}

	private async watch(path: string, generation: number): Promise<void> {
		const prepared =
			path === this.store.workspacePath &&
			this.store.workspaceReview.revision !== "git-unloaded";
		let refreshing = false;
		let refreshAgain = false;
		let metadataCache: WorkspaceReviewMetadataCache = {};
		const active = () => generation === this.generation;
		const refresh = async () => {
			if (refreshing) {
				refreshAgain = true;
				return;
			}
			refreshing = true;
			try {
				do {
					refreshAgain = false;
					const snapshot = await readWorkspaceReview(path, metadataCache);
					if (active()) this.store.setWorkspaceReview(snapshot);
				} while (refreshAgain && active());
			} finally {
				refreshing = false;
			}
		};

		await Promise.all([
			prepared ? undefined : refresh(),
			findGitProjectRoot(path).then((projectRoot) => {
				if (active()) this.store.setProjectRoot(projectRoot ?? path);
			}),
		]);
		if (!active()) return;
		if (this.watchDelayMs > 0) await Bun.sleep(this.watchDelayMs);
		if (!active()) return;
		const gitPaths = await findGitWatchPaths(path);
		if (!active()) return;
		// The initial read ran before the watchers could observe metadata changes.
		metadataCache = {};
		// Undefined means this batch requires a full refresh, regardless of later events.
		let pendingPaths: Set<string> | undefined = new Set();
		let treeChanged = false;
		const flush = async () => {
			if (!active()) return;
			const paths = pendingPaths;
			pendingPaths = new Set();
			this.store.workspaceFilesChanged(treeChanged);
			treeChanged = false;
			if (
				paths &&
				gitPaths?.[0] &&
				(await areWorkspacePathsIgnored(gitPaths[0], [...paths]))
			)
				return;
			if (active()) await refresh();
		};
		const changed = (watchPath: string, event: string, filename: string | null) => {
			if (!active()) return;
			const relative = filename?.replaceAll("\\", "/");
			if (gitPaths && relative) {
				const metadataPrefix = watchPath === gitPaths[0] ? ".git/" : "";
				const metadataPath = relative.startsWith(metadataPrefix)
					? relative.slice(metadataPrefix.length)
					: "";
				// Refs, HEAD, index, and config still trigger refreshes when published.
				if (
					metadataPath.startsWith("objects/") ||
					metadataPath.startsWith("logs/") ||
					metadataPath.endsWith(".lock")
				)
					return;
			}
			// A later content event must not erase a structural change in this batch.
			if (event !== "change" || !filename) treeChanged = true;
			// Directory renames can hide tracked descendants; metadata and ignore
			// rule changes can alter the review without changing any source file.
			if (
				event === "change" &&
				filename &&
				relative &&
				watchPath === gitPaths?.[0] &&
				relative !== ".git" &&
				!relative.startsWith(".git/") &&
				relative.split("/").at(-1) !== ".gitignore"
			)
				pendingPaths?.add(filename);
			else {
				pendingPaths = undefined;
				// Replace the cache immediately so an in-flight read cannot refill it.
				metadataCache = {};
			}
			if (this.timer !== undefined) clearTimeout(this.timer);
			this.timer = setTimeout(() => {
				this.timer = undefined;
				void flush();
			}, this.debounceMs);
		};
		const recursive = canWatchRecursively(path, gitPaths !== undefined);
		this.watchingRecursively = recursive;
		this.watchers = (gitPaths ?? [path])
			.map((watchPath) =>
				this.startDirectoryWatcher(
					watchPath,
					recursive,
					active,
					(event, filename) => changed(watchPath, event, filename),
				),
			)
			.filter((watcher): watcher is FSWatcher => watcher !== undefined);
		// Catches Git changes made before the watchers started.
		await refresh();
	}

	private startDirectoryWatcher(
		watchPath: string,
		recursive: boolean,
		active: () => boolean,
		onChange: (event: string, filename: string | null) => void,
	): FSWatcher | undefined {
		const attach = (useRecursive: boolean): FSWatcher | undefined => {
			try {
				const watcher = watchFileSystem(
					watchPath,
					{ recursive: useRecursive },
					onChange,
				);
				watcher.on("error", (error) => {
					watcher.close();
					this.watchers = this.watchers.filter((item) => item !== watcher);
					if (!active()) return;
					if (useRecursive) {
						this.watchingRecursively = false;
						const fallback = attach(false);
						if (fallback) this.watchers.push(fallback);
						return;
					}
					console.warn("Workspace watch stopped:", errorMessage(error));
				});
				return watcher;
			} catch (error) {
				if (useRecursive) {
					this.watchingRecursively = false;
					return attach(false);
				}
				console.warn("Failed to watch workspace directory:", errorMessage(error));
				return undefined;
			}
		};
		return attach(recursive);
	}

	private stopWatcher(): void {
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.timer = undefined;
		for (const watcher of this.watchers) watcher.close();
		this.watchers = [];
		this.watchingRecursively = false;
		this.openFileWatcher?.close();
		this.openFileWatcher = undefined;
	}
}

function canWatchRecursively(workspacePath: string, isGitRepository: boolean): boolean {
	if (operatingSystem === "linux" && !isGitRepository) return false;
	const workspace = resolve(workspacePath);
	const home = os.homedir();
	return workspace !== parse(workspace).root && (!home || workspace !== resolve(home));
}
