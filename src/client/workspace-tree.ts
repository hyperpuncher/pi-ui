import type { FileTree, FileTreeBatchOperation } from "@pierre/trees";

import { isString } from "#src/utils/type-guards.ts";

function ancestorDirectories(path: string): string[] {
	const ancestors: string[] = [];
	for (
		let index = path.indexOf("/");
		index !== -1;
		index = path.indexOf("/", index + 1)
	) {
		ancestors.push(path.slice(0, index + 1));
	}
	return ancestors;
}

export function revealWorkspaceTreePath(tree: FileTree, path: string): void {
	const ancestors = ancestorDirectories(path);
	const expanded = new Set(tree.getExpandedPaths());
	if (ancestors.some((dir) => !expanded.has(dir))) {
		tree.setExpandedPaths([...new Set([...expanded, ...ancestors])]);
	}
	tree.getItem(path)?.select();
	tree.scrollToPath(path, { focus: false, offset: "nearest" });
}

function pathsWithAncestors(paths: readonly string[]): Set<string> {
	const result = new Set(paths);
	for (const path of paths) {
		for (const ancestor of ancestorDirectories(path)) {
			result.add(ancestor);
		}
	}
	return result;
}

/** Remember expansion per workspace and panel for this browser tab. */
export function createWorkspaceTreeExpansion(
	tree: FileTree,
	panel: "files" | "git",
	getWorkspacePath: () => string,
	storage?: Pick<Storage, "getItem" | "setItem">,
) {
	let hasPaths = false;
	const storageKey = () => `pi-ui:tree-expansion:${panel}:${getWorkspacePath()}`;

	function sync(
		previous: readonly string[] | undefined,
		next: readonly string[],
	): void {
		syncWorkspaceTreePaths(tree, previous, next);
		hasPaths = next.length > 0;
		if (previous) return;
		try {
			const saved: unknown = JSON.parse(
				(storage ?? window.sessionStorage).getItem(storageKey()) ?? "null",
			);
			if (!Array.isArray(saved) || !saved.every(isString)) return;
			tree.setExpandedPaths(saved);
		} catch {
			// Storage can be unavailable or contain an invalid old value.
		}
	}

	function save(): void {
		if (!hasPaths) return;
		try {
			(storage ?? window.sessionStorage).setItem(
				storageKey(),
				JSON.stringify(tree.getExpandedPaths()),
			);
		} catch {
			// Folder persistence must not prevent navigation when storage is unavailable.
		}
	}

	return { sync, save };
}

/** Keep surviving folders and their expansion state when workspace paths change. */
export function syncWorkspaceTreePaths(
	tree: FileTree,
	previous: readonly string[] | undefined,
	next: readonly string[],
): void {
	if (!previous) {
		tree.resetPaths(next);
		return;
	}
	if (
		previous.length === next.length &&
		previous.every((path, index) => path === next[index])
	)
		return;
	const before = pathsWithAncestors(previous);
	const after = pathsWithAncestors(next);
	const operations: FileTreeBatchOperation[] = [];
	// Add first so replacing a folder's last file does not recreate the folder.
	for (const path of next) {
		if (!before.has(path)) operations.push({ type: "add", path });
	}
	// Remove children before parents, including implicitly created folders.
	for (const path of [...before.difference(after)].toSorted(
		(a, b) => b.length - a.length,
	)) {
		operations.push({ type: "remove", path });
	}
	if (operations.length > 0) tree.batch(operations);
}
