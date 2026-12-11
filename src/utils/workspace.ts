import { existsSync } from "node:fs";
import os from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { appDataPath } from "#src/utils/app-dirs.ts";

export function defaultWorkspacePath(): string {
	return os.homedir() || process.cwd();
}

export function existingMentionPath(mentionPath: string, workspacePath: string): boolean {
	const trimmed = mentionPath.trim();
	if (!trimmed || trimmed.includes("\0")) return false;
	const expanded = expandHomePath(trimmed);
	const target = isAbsolute(expanded) ? expanded : resolve(workspacePath, expanded);
	try {
		return existsSync(target);
	} catch {
		return false;
	}
}

export function expandHomePath(path: string): string {
	const home = os.homedir();
	if (!home || (path !== "~" && !path.startsWith("~/") && !path.startsWith("~\\"))) {
		return path;
	}
	if (path === "~") return home;
	return `${home}${path.slice(1)}`;
}

export function formatHomePath(path: string): string {
	const home = os.homedir();
	if (!home) return path;
	if (path === home) return "~";
	if (path.startsWith(`${home}/`)) return `~/${path.slice(home.length + 1)}`;
	if (path.startsWith(`${home}\\`)) return `~\\${path.slice(home.length + 1)}`;
	return path;
}

export function workspaceDisplayName(path: string): string {
	const display = formatHomePath(path).replaceAll("\\", "/");
	if (display === "~") return display;
	return display.split("/").filter(Boolean).at(-1) ?? display;
}

export function appWorktreeRoot(): string {
	return appDataPath("worktrees");
}

/** Git forbids `~` in ref names, so it encodes the path separator. */
export function managedWorktreeDirectoryName(branch: string): string {
	return `${branch.replaceAll("/", "~")}-${crypto.randomUUID().slice(0, 8)}`;
}

export function managedWorktreeParts(
	path: string,
): { project: string; branch: string } | undefined {
	const nested = relative(appWorktreeRoot(), path);
	if (!nested || isAbsolute(nested) || nested.startsWith(`..${sep}`)) return undefined;
	const [project, worktree] = nested.split(sep);
	if (!project || !worktree) return undefined;
	return {
		project,
		// Undoes managedWorktreeDirectoryName: drop the unique id, restore `/`.
		branch: worktree.replace(/-[0-9a-f]{8}$/i, "").replaceAll("~", "/"),
	};
}

/** Maps each workspace display name to its unique non-worktree path, or undefined if ambiguous. */
export function parentWorkspacesByName(
	sessions: Iterable<{ cwd: string }>,
): Map<string, string | undefined> {
	const parents = new Map<string, string | undefined>();
	for (const { cwd } of sessions) {
		if (managedWorktreeParts(cwd)) continue;
		const label = workspaceDisplayName(cwd);
		if (!parents.has(label)) parents.set(label, cwd);
		else if (parents.get(label) !== cwd) parents.set(label, undefined);
	}
	return parents;
}

/** Resolves a session's workspace group metadata, joining managed worktrees to a unique parent. */
export function resolveSessionWorkspace(
	cwd: string,
	parents: ReadonlyMap<string, string | undefined>,
) {
	const managed = managedWorktreeParts(cwd);
	const parentCwd = managed ? parents.get(managed.project) : undefined;
	const targetCwd = parentCwd ?? cwd;
	return {
		key: managed ? (parentCwd ?? `worktree:${managed.project}`) : cwd,
		label: managed ? managed.project : workspaceDisplayName(cwd),
		path: managed && !parentCwd ? managed.project : formatHomePath(targetCwd),
		faviconCwd: targetCwd,
		branch: managed?.branch,
	};
}
