import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";

import { BoundedCache } from "#src/ui/render-cache.ts";

/**
 * Candidate directories in priority order. Parent-to-child traversal is derived
 * from this list so absent directories cost zero extra filesystem calls.
 */
const ICON_DIRECTORIES = [
	"",
	"public",
	"static",
	"assets",
	"assets/app",
	"assets/images",
	"app",
	"src/app",
	"src/assets",
	"site",
	"site/public",
	"site/static",
	"web",
	"web/public",
	"web/static",
	"resources",
	"build",
	"src-tauri/icons",
] as const;

const ICON_DIRECTORY_SET = new Set<string>(ICON_DIRECTORIES);
const ICON_DIR_CHILDREN = new Map<string, string[]>();
for (const dir of ICON_DIRECTORIES) {
	if (!dir) continue;
	const segments = dir.split("/");
	for (let i = 0; i < segments.length; i += 1) {
		const parent = segments.slice(0, i).join("/");
		const child = segments[i]!;
		const children = ICON_DIR_CHILDREN.get(parent) ?? [];
		if (!children.includes(child)) {
			children.push(child);
			ICON_DIR_CHILDREN.set(parent, children);
		}
	}
}

const ICON_EXTENSIONS = ["svg", "png", "ico", "webp"] as const;

export const WORKSPACE_FAVICON_MAX_AGE_SECONDS = 300;
const MISS_TTL_MS = WORKSPACE_FAVICON_MAX_AGE_SECONDS * 1000;

type FileCandidate = {
	name: string;
	isSymlink: boolean;
};

type CacheEntry = {
	path: string | undefined;
	checkedAt: number;
};

const faviconCache = new BoundedCache<string, CacheEntry>(200);

export async function discoverWorkspaceFaviconPath(
	cwd: string,
): Promise<string | undefined> {
	const filesByDir = new Map<string, Map<string, FileCandidate>>();

	async function scanDir(relDir: string): Promise<void> {
		let entries;
		try {
			entries = await readdir(relDir ? join(cwd, relDir) : cwd, {
				withFileTypes: true,
			});
		} catch {
			return;
		}
		const collectFiles = ICON_DIRECTORY_SET.has(relDir);
		const files = collectFiles ? new Map<string, FileCandidate>() : undefined;
		const subdirs = new Set<string>();
		for (const entry of entries) {
			const isSymlink = entry.isSymbolicLink();
			if (files && (entry.isFile() || isSymlink)) {
				files.set(entry.name.toLowerCase(), { name: entry.name, isSymlink });
			}
			if (entry.isDirectory() || isSymlink) {
				subdirs.add(entry.name);
			}
		}
		if (files) filesByDir.set(relDir, files);
		const children = ICON_DIR_CHILDREN.get(relDir);
		if (!children) return;
		const existingChildren = children.filter((child) => subdirs.has(child));
		if (existingChildren.length === 0) return;
		await Promise.all(
			existingChildren.map((child) =>
				scanDir(relDir ? `${relDir}/${child}` : child),
			),
		);
	}

	await scanDir("");

	const projectName = basename(cwd).toLowerCase();
	const stems = new Set([
		"favicon",
		"icon",
		"app-icon",
		...(projectName ? [projectName] : []),
		"apple-touch-icon",
		"logo",
	]);

	for (const stem of stems) {
		for (const dir of ICON_DIRECTORIES) {
			const files = filesByDir.get(dir);
			if (!files) continue;
			for (const ext of ICON_EXTENSIONS) {
				const match = files.get(`${stem}.${ext}`);
				if (!match) continue;
				const fullPath = dir ? join(cwd, dir, match.name) : join(cwd, match.name);
				if (!match.isSymlink || (await Bun.file(fullPath).exists())) {
					return fullPath;
				}
			}
		}
	}

	return undefined;
}

export async function readWorkspaceFavicon(
	cwd: string,
	options?: { now?: number; missTtlMs?: number },
): Promise<Bun.BunFile | undefined> {
	const now = options?.now ?? Date.now();
	const missTtlMs = options?.missTtlMs ?? MISS_TTL_MS;
	const cached = faviconCache.get(cwd);
	if (cached) {
		if (cached.path) {
			const cachedFile = Bun.file(cached.path);
			if (await cachedFile.exists()) return cachedFile;
			faviconCache.delete(cwd);
		} else if (now - cached.checkedAt < missTtlMs) {
			return undefined;
		}
	}

	const discovered = await discoverWorkspaceFaviconPath(cwd);
	faviconCache.set(cwd, { path: discovered, checkedAt: now });
	return discovered ? Bun.file(discovered) : undefined;
}

export function clearWorkspaceFaviconCache(): void {
	faviconCache.clear();
}
