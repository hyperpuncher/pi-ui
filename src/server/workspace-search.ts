import type { Dirent } from "node:fs";
import { access, readdir, stat } from "node:fs/promises";
import os from "node:os";
import * as path from "node:path";

import { expandHomePath } from "#src/utils/workspace.ts";

export const WORKSPACE_DRIVES_PATH = "__drives__";

export type WorkspaceSuggestion = {
	path: string;
};

export type WorkspaceBreadcrumb = {
	label: string;
	path: string;
};

export type WorkspaceDirectoryListing = {
	path: string;
	isDrivesRoot?: boolean;
	parent?: string;
	directories: string[];
	drives: string[];
	breadcrumbs: WorkspaceBreadcrumb[];
	homePath: string;
	showHidden: boolean;
};

export type BrowseWorkspaceOptions = {
	platform?: NodeJS.Platform;
	listDrives?: () => Promise<string[]>;
	homePath?: string;
};

const maxResults = 20;
const windowsSystemDirs = new Set([
	"config.msi",
	"recovery",
	"system volume information",
]);

export function isHiddenDirectoryName(
	name: string,
	platform: NodeJS.Platform = process.platform,
): boolean {
	if (name.startsWith(".")) return true;
	if (platform === "win32") {
		if (name.startsWith("$")) return true;
		if (windowsSystemDirs.has(name.toLowerCase())) return true;
	}
	return false;
}

export async function listWindowsDrives(): Promise<string[]> {
	if (process.platform !== "win32") return [];
	const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
	const checks = [...letters].map(async (letter) => {
		const root = `${letter}:\\`;
		try {
			await access(root);
			return root;
		} catch {
			return undefined;
		}
	});
	const results = await Promise.all(checks);
	return results.filter((drive): drive is string => drive !== undefined);
}

export async function searchWorkspaces(
	workspacePath: string,
	query: string,
): Promise<WorkspaceSuggestion[]> {
	const value = query.trim();
	if (!value) return [];

	const isWin = process.platform === "win32";
	const normalizedInput = isWin ? normalizeWindowsInput(value) : value;
	const expanded = expandHomePath(normalizedInput);
	const target = path.isAbsolute(expanded)
		? expanded
		: path.resolve(workspacePath, expanded);
	const trailingSeparator =
		target.endsWith(path.sep) || (isWin && target.endsWith("/"));
	const directory = trailingSeparator ? target : path.dirname(target);
	const prefix = trailingSeparator ? "" : path.basename(target).toLowerCase();

	try {
		const allowHidden = prefix.startsWith(".") || (isWin && prefix.startsWith("$"));
		const dirs = await readSubdirectories(
			directory,
			(name) =>
				(allowHidden || !isHiddenDirectoryName(name)) &&
				name.toLowerCase().includes(prefix),
			path,
		);
		return dirs
			.sort((left, right) => compareWorkspacePaths(left, right, prefix))
			.slice(0, maxResults)
			.map((dir) => ({ path: dir }));
	} catch {
		return [];
	}
}

export async function browseWorkspaceDirectories(
	workspacePath: string,
	value: string,
	showHidden: boolean,
	options: BrowseWorkspaceOptions = {},
): Promise<WorkspaceDirectoryListing> {
	const platform = options.platform ?? process.platform;
	const isWin = platform === "win32";
	const pathImpl = isWin ? path.win32 : path.posix;
	const homePath = options.homePath ?? (os.homedir() || workspacePath);
	const drives = isWin ? await (options.listDrives ?? listWindowsDrives)() : [];
	const trimmed = value.trim();

	if (isWin && trimmed === WORKSPACE_DRIVES_PATH) {
		return {
			path: WORKSPACE_DRIVES_PATH,
			isDrivesRoot: true,
			directories: drives,
			drives,
			breadcrumbs: [{ label: "This PC", path: WORKSPACE_DRIVES_PATH }],
			homePath,
			showHidden,
		};
	}

	const rawTarget = trimmed || workspacePath;
	const normalizedTarget = isWin ? normalizeWindowsInput(rawTarget) : rawTarget;
	const expanded = expandHomePath(normalizedTarget);
	const directory = pathImpl.isAbsolute(expanded)
		? pathImpl.normalize(expanded)
		: pathImpl.resolve(workspacePath, expanded);
	const directories = (
		await readSubdirectories(
			directory,
			(name) => showHidden || !isHiddenDirectoryName(name, platform),
			pathImpl,
		)
	).sort((left, right) => left.localeCompare(right));
	const parentDir = pathImpl.dirname(directory);
	const parent =
		parentDir === directory
			? isWin && drives.length > 0
				? WORKSPACE_DRIVES_PATH
				: undefined
			: parentDir;

	return {
		path: directory,
		parent,
		directories,
		drives,
		breadcrumbs: buildWorkspaceBreadcrumbs(directory, homePath, isWin),
		homePath,
		showHidden,
	};
}

export function buildWorkspaceBreadcrumbs(
	directory: string,
	homePath: string,
	isWin: boolean,
): WorkspaceBreadcrumb[] {
	if (directory === WORKSPACE_DRIVES_PATH) {
		return [{ label: "This PC", path: WORKSPACE_DRIVES_PATH }];
	}
	const sep = isWin ? "\\" : "/";
	const inHome =
		!isWin &&
		Boolean(homePath) &&
		(directory === homePath || directory.startsWith(`${homePath}/`));
	const crumbs: WorkspaceBreadcrumb[] = isWin
		? [{ label: "This PC", path: WORKSPACE_DRIVES_PATH }]
		: [{ label: inHome ? "~" : "/", path: inHome ? homePath : "/" }];
	const parts = (inHome ? directory.slice(homePath.length) : directory)
		.split(/[\\/]+/)
		.filter(Boolean);
	let acc = inHome ? homePath : "";
	for (const [index, part] of parts.entries()) {
		acc =
			isWin && index === 0
				? `${part}\\`
				: `${acc}${acc.endsWith(sep) ? "" : sep}${part}`;
		crumbs.push({ label: part, path: acc });
	}
	return crumbs;
}

async function readSubdirectories(
	directory: string,
	include: (name: string) => boolean,
	pathImpl: typeof path.posix | typeof path.win32,
): Promise<string[]> {
	const entries = (await readdir(directory, { withFileTypes: true })).filter((entry) =>
		include(entry.name),
	);
	const resolved = await Promise.all(
		entries.map(async (entry: Dirent) => {
			const fullPath = pathImpl.join(directory, entry.name);
			if (entry.isDirectory()) return fullPath;
			if (!entry.isSymbolicLink()) return undefined;
			try {
				return (await stat(fullPath)).isDirectory() ? fullPath : undefined;
			} catch {
				return undefined;
			}
		}),
	);
	return resolved.filter((dir): dir is string => dir !== undefined);
}

function normalizeWindowsInput(value: string): string {
	const trimmed = value.trim();
	if (/^[a-zA-Z]:$/.test(trimmed)) return `${trimmed.toUpperCase()}\\`;
	if (/^[a-zA-Z]:[\\/]/.test(trimmed)) {
		return `${trimmed[0]?.toUpperCase() ?? ""}${trimmed.slice(1).replaceAll("/", "\\")}`;
	}
	return trimmed;
}

function compareWorkspacePaths(left: string, right: string, prefix: string): number {
	const leftName = path.basename(left).toLowerCase();
	const rightName = path.basename(right).toLowerCase();
	const leftStartsWithPrefix = leftName.startsWith(prefix);
	const rightStartsWithPrefix = rightName.startsWith(prefix);
	if (leftStartsWithPrefix !== rightStartsWithPrefix) {
		return leftStartsWithPrefix ? -1 : 1;
	}
	return left.localeCompare(right);
}
