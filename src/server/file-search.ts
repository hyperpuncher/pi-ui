import type { Dirent } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, relative, resolve } from "node:path";

import type { AutocompleteItem } from "@earendil-works/pi-tui";

import { gitText, runGit } from "#src/server/git.ts";

const BROWSE_LIMIT = 50;
const SEARCH_LIMIT = 20;
const WORKSPACE_MAX_DEPTH = 16;
const EXTERNAL_MAX_DEPTH = 4;
const MAX_WALK_DIRS = 12_000;
const MAX_WALK_ENTRIES = 80_000;
const WALK_CONCURRENCY = 64;
const WALK_CACHE_TTL_MS = 10_000;
const WALK_CACHE_MAX_ENTRIES = 8;
const GIT_CACHE_TTL_MS = 10_000;
const GIT_RECENCY_MAX_COMMITS = 10;
const GIT_RECENCY_MAX_FILES_PER_COMMIT = 50;
const MAX_FRECENCY_TIMESTAMPS = 32;
const FRECENCY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const TYPO_FALLBACK_MIN_QUERY_LEN = 4;
const TYPO_FALLBACK_THRESHOLD = 5;

const FLAG_DIRECTORY = 1;
const FLAG_SPECIAL_ENTRY = 2;

const SPECIAL_ENTRY_POINTS = new Set([
	"mod.rs",
	"lib.rs",
	"main.rs",
	"index.js",
	"index.jsx",
	"index.ts",
	"index.tsx",
	"index.mjs",
	"index.cjs",
	"index.vue",
	"__init__.py",
	"__main__.py",
	"main.go",
	"main.c",
	"index.php",
	"main.rb",
	"index.rb",
]);

// AI-mode burst thresholds inspired by fff (frecency.rs).
const AI_RECENCY_THRESHOLDS: ReadonlyArray<readonly [number, number]> = [
	[16, 30 * 1000],
	[8, 5 * 60 * 1000],
	[4, 15 * 60 * 1000],
	[2, 60 * 60 * 1000],
	[1, 4 * 60 * 60 * 1000],
];

const naturalCollator = new Intl.Collator(undefined, {
	numeric: true,
	sensitivity: "base",
});

type SearchScope = {
	baseDir: string;
	displayBase: string;
	filter: string;
	browseOnly: boolean;
	maxDepth: number;
	isQuoted: boolean;
	isWorkspaceRoot: boolean;
};

type MatcherBucket = {
	names: Set<string>;
	exts: Set<string>;
	paths: Set<string>;
	pathByRoot: Map<string, RegExp>;
	nameRegex?: RegExp;
	pathRegex?: RegExp;
};

type IgnoreBand = {
	negated: boolean;
	any: MatcherBucket;
	dir?: MatcherBucket;
};

type IgnoreLayer = {
	prefix: string;
	ancestorPrefix: string;
	bands: IgnoreBand[];
};

/** Structure-of-Arrays index avoids tens of thousands of per-entry JS objects. */
type WalkIndex = {
	count: number;
	paths: string[];
	lowerPaths: string[];
	nameOffsets: Uint16Array;
	pathMasks: Uint32Array;
	nameMasks: Uint32Array;
	depths: Uint8Array;
	flags: Uint8Array;
};

type ScoredHit = {
	index: number;
	score: number;
};

type GitSignals = {
	modifiedFiles: ReadonlySet<string>;
	gitRecency: ReadonlyMap<string, number>;
};

type TimedCacheEntry<T> = {
	value: T;
	expiresAt: number;
	timer: ReturnType<typeof setTimeout>;
};

const EMPTY_GIT_SIGNALS: GitSignals = {
	modifiedFiles: new Set(),
	gitRecency: new Map(),
};

const walkCache = new Map<string, TimedCacheEntry<WalkIndex>>();
const inFlightWalks = new Map<string, Promise<WalkIndex>>();
const gitCache = new Map<string, TimedCacheEntry<GitSignals>>();
const inFlightGit = new Map<string, Promise<GitSignals>>();
const frecencyHistory = new Map<string, Map<string, number[]>>();
let cachedGlobalIgnore:
	{ path: string; expiresAt: number; layer: IgnoreLayer | undefined } | undefined;

export function clearFileSearchCache(): void {
	clearTimedCache(walkCache);
	clearTimedCache(gitCache);
	inFlightWalks.clear();
	inFlightGit.clear();
	frecencyHistory.clear();
	cachedGlobalIgnore = undefined;
}

export function recordFileAccess(
	workspacePath: string,
	filePath: string,
	now = Date.now(),
): void {
	const normalized = normalizeAccessPath(workspacePath, filePath);
	if (!normalized) return;

	let workspaceMap = frecencyHistory.get(workspacePath);
	if (!workspaceMap) {
		workspaceMap = new Map();
		frecencyHistory.set(workspacePath, workspaceMap);
	}
	let timestamps = workspaceMap.get(normalized);
	if (!timestamps) {
		timestamps = [];
		workspaceMap.set(normalized, timestamps);
	}
	const cutoff = now - FRECENCY_MAX_AGE_MS;
	while (
		timestamps.length > 0 &&
		(timestamps[0] < cutoff || timestamps.length >= MAX_FRECENCY_TIMESTAMPS)
	) {
		timestamps.shift();
	}
	timestamps.push(now);
}

export async function primeGitSignals(workspacePath: string): Promise<GitSignals> {
	return await loadGitSignals(workspacePath);
}

type SearchFilesOptions = {
	isGitRepository?: boolean;
	modifiedFiles?: ReadonlySet<string>;
};

export async function searchFiles(
	workspacePath: string,
	query: string,
	signal: AbortSignal = new AbortController().signal,
	options: SearchFilesOptions = {},
): Promise<AutocompleteItem[]> {
	signal.throwIfAborted();
	const scope = await resolveSearchScope(workspacePath, query, signal);
	signal.throwIfAborted();
	if (!scope) return [];

	const skipGit = options.isGitRepository === false;
	const skipStatus = options.modifiedFiles !== undefined;

	if (scope.browseOnly) {
		const [ancestorLayers, loadedGit] = await Promise.all([
			collectAncestorIgnoreLayers(scope.baseDir, signal),
			scope.isWorkspaceRoot && !skipGit
				? raceWithAbort(
						Promise.race([
							loadGitSignals(workspacePath, skipStatus),
							Bun.sleep(25).then(() => EMPTY_GIT_SIGNALS),
						]),
						signal,
					)
				: Promise.resolve(EMPTY_GIT_SIGNALS),
		]);
		signal.throwIfAborted();
		const entries = await listDirectoryEntries(scope.baseDir, ancestorLayers, signal);
		entries.sort((a, b) => {
			if (scope.isWorkspaceRoot) {
				const aHidden = a.name.startsWith(".");
				const bHidden = b.name.startsWith(".");
				if (aHidden !== bHidden) return aHidden ? 1 : -1;
			}
			return a.isDirectory !== b.isDirectory
				? a.isDirectory
					? -1
					: 1
				: compareNames(a.name, b.name);
		});
		const result: AutocompleteItem[] = [];
		const seen = new Set<string>();
		if (scope.isWorkspaceRoot) {
			const modified =
				!skipGit && options.modifiedFiles !== undefined
					? options.modifiedFiles
					: loadedGit.modifiedFiles;
			const hot = await collectHotWorkspaceFiles(
				workspacePath,
				modified,
				loadedGit.gitRecency,
				frecencyHistory.get(workspacePath),
			);
			signal.throwIfAborted();
			for (const relPath of hot) {
				seen.add(relPath);
				const slash = relPath.lastIndexOf("/");
				const name = slash === -1 ? relPath : relPath.slice(slash + 1);
				result.push(toAutocompleteItem(relPath, name, false, scope));
			}
		}
		for (const entry of entries) {
			if (result.length >= BROWSE_LIMIT) break;
			if (seen.has(entry.name)) continue;
			result.push(
				toAutocompleteItem(entry.name, entry.name, entry.isDirectory, scope),
			);
		}
		if (scope.isWorkspaceRoot) {
			queueMicrotask(() => prewarmWalk(scope.baseDir, WORKSPACE_MAX_DEPTH));
		}
		return result;
	}

	if (!skipGit && (scope.isWorkspaceRoot || scope.baseDir.startsWith(workspacePath))) {
		prewarmGitSignals(workspacePath, skipStatus);
	}

	const index = await getWalkIndex(scope.baseDir, scope.maxDepth, signal);
	signal.throwIfAborted();

	const useWorkspaceSignals =
		scope.isWorkspaceRoot ||
		(!scope.displayBase.startsWith("~") &&
			!scope.displayBase.startsWith("/") &&
			!scope.displayBase.startsWith(".."));
	const cachedGit =
		useWorkspaceSignals && !skipGit
			? (getTimedCacheValue(gitCache, workspacePath) ?? EMPTY_GIT_SIGNALS)
			: EMPTY_GIT_SIGNALS;
	const gitSignals: GitSignals =
		useWorkspaceSignals && !skipGit && options.modifiedFiles !== undefined
			? {
					modifiedFiles: options.modifiedFiles,
					gitRecency: cachedGit.gitRecency,
				}
			: cachedGit;
	const workspaceFrecency = useWorkspaceSignals
		? frecencyHistory.get(workspacePath)
		: undefined;
	const workspaceRelPrefix = scope.displayBase.replace(/\/+$/, "");
	const now = Date.now();

	const filter = scope.filter;
	const lowerFilter = filter.toLowerCase();
	const hasUppercase = filter !== lowerFilter;
	const hasSlash = lowerFilter.includes("/");
	const filterMask = asciiCharMask(lowerFilter);

	const compareHits = (a: ScoredHit, b: ScoredHit) => compareIndexHits(index, a, b);
	const collector = createTopKCollector(SEARCH_LIMIT, compareHits);
	const hasGitBoosts =
		gitSignals.modifiedFiles.size > 0 || gitSignals.gitRecency.size > 0;
	const hasFrecency = Boolean(workspaceFrecency && workspaceFrecency.size > 0);

	for (let i = 0; i < index.count; i += 1) {
		if ((index.pathMasks[i] & filterMask) !== filterMask) continue;

		const base = scoreIndexEntry(
			index,
			i,
			filter,
			lowerFilter,
			filterMask,
			hasUppercase,
			hasSlash,
		);
		if (base === 0) continue;

		let total = base;
		if (hasGitBoosts || hasFrecency) {
			const relKey = workspaceRelPrefix
				? `${workspaceRelPrefix}/${index.paths[i]}`
				: index.paths[i];
			if (gitSignals.modifiedFiles.has(relKey)) {
				total += Math.round((base * 15) / 100);
			}
			const recency = gitSignals.gitRecency.get(relKey);
			if (recency) total += Math.min(10, recency) * 3;
			if (hasFrecency) {
				const timestamps = workspaceFrecency?.get(relKey);
				if (timestamps && timestamps.length > 0) {
					const frecency = computeFrecencyScore(timestamps, now);
					if (frecency > 0) {
						total += Math.round((base * Math.min(32, frecency)) / 100);
					}
				}
			}
		}
		collector.push(i, total);
	}

	const top = collector.finish();

	if (
		top.length < TYPO_FALLBACK_THRESHOLD &&
		lowerFilter.length >= TYPO_FALLBACK_MIN_QUERY_LEN
	) {
		const seen = new Set(top.map((hit) => hit.index));
		const typoCollector = createTopKCollector(SEARCH_LIMIT - top.length, compareHits);
		const masks = hasSlash ? index.pathMasks : index.nameMasks;

		for (let i = 0; i < index.count; i += 1) {
			if (seen.has(i)) continue;
			if (popcount32(filterMask & ~masks[i]) > 1) continue;

			const lowerPath = index.lowerPaths[i];
			const offset = index.nameOffsets[i];
			const target = hasSlash || offset === 0 ? lowerPath : lowerPath.slice(offset);
			const typoScore = scoreOneTypo(lowerFilter, target);
			if (typoScore > 0) typoCollector.push(i, typoScore);
		}

		for (const hit of typoCollector.finish()) top.push(hit);
		top.sort(compareHits);
		if (top.length > SEARCH_LIMIT) top.length = SEARCH_LIMIT;
	}

	return top.map(({ index: i }) => {
		const path = index.paths[i];
		const offset = index.nameOffsets[i];
		const name = offset === 0 ? path : path.slice(offset);
		return toAutocompleteItem(
			path,
			name,
			(index.flags[i] & FLAG_DIRECTORY) !== 0,
			scope,
		);
	});
}

function createTopKCollector(
	limit: number,
	compare: (a: ScoredHit, b: ScoredHit) => number,
) {
	const items: ScoredHit[] = [];
	const flushAt = Math.max(limit * 2, 16);
	let cutoff: ScoredHit | undefined;

	return {
		push(index: number, score: number) {
			if (limit <= 0) return;
			const candidate: ScoredHit = { index, score };
			if (cutoff && compare(candidate, cutoff) >= 0) return;
			items.push(candidate);
			if (items.length >= flushAt) {
				items.sort(compare);
				items.length = limit;
				cutoff = items[limit - 1];
			}
		},
		finish(): ScoredHit[] {
			items.sort(compare);
			if (items.length > limit) items.length = limit;
			return items;
		},
	};
}

function compareIndexHits(index: WalkIndex, a: ScoredHit, b: ScoredHit): number {
	const scoreDiff = b.score - a.score;
	if (scoreDiff !== 0) return scoreDiff;

	const depthDiff = index.depths[a.index] - index.depths[b.index];
	if (depthDiff !== 0) return depthDiff;

	const aDir = (index.flags[a.index] & FLAG_DIRECTORY) !== 0;
	const bDir = (index.flags[b.index] & FLAG_DIRECTORY) !== 0;
	if (aDir !== bDir) return aDir ? -1 : 1;

	const aPath = index.paths[a.index];
	const bPath = index.paths[b.index];
	const lengthDiff = aPath.length - bPath.length;
	if (lengthDiff !== 0) return lengthDiff;

	return compareNames(aPath, bPath);
}

function scoreIndexEntry(
	index: WalkIndex,
	i: number,
	filter: string,
	lowerFilter: string,
	filterMask: number,
	hasUppercase: boolean,
	hasSlash: boolean,
): number {
	const lowerPath = index.lowerPaths[i];
	if (!hasSubsequence(lowerFilter, lowerPath)) return 0;
	const rawPath = index.paths[i];

	const offset = index.nameOffsets[i];

	if (!hasSlash) {
		if ((index.nameMasks[i] & filterMask) === filterMask) {
			const lowerName = offset === 0 ? lowerPath : lowerPath.slice(offset);
			if (hasSubsequence(lowerFilter, lowerName)) {
				const rawName = offset === 0 ? rawPath : rawPath.slice(offset);
				const nameScore = scoreMatch(
					filter,
					lowerFilter,
					rawName,
					lowerName,
					hasUppercase,
				);
				if (nameScore > 0) {
					const bonus = lowerName === lowerFilter ? 40 : 20;
					return nameScore + Math.round((nameScore * bonus) / 100);
				}
			}
		}

		const pathScore = scoreMatch(
			filter,
			lowerFilter,
			rawPath,
			lowerPath,
			hasUppercase,
		);
		if (pathScore <= 0) return 0;
		if ((index.flags[i] & FLAG_SPECIAL_ENTRY) !== 0) {
			return pathScore + Math.round((pathScore * 5) / 100);
		}
		return pathScore;
	}

	const tail = lowerFilter.slice(lowerFilter.lastIndexOf("/") + 1);
	const lowerName = offset === 0 ? lowerPath : lowerPath.slice(offset);
	const tailInName = tail.length > 0 && hasSubsequence(tail, lowerName);
	if (tail.length >= 2 && !tailInName) return 0;

	const base = scoreMatch(filter, lowerFilter, rawPath, lowerPath, hasUppercase);
	if (base <= 0) return 0;

	let score = tailInName ? base + Math.round((base * 20) / 100) : base;
	if (lowerFilter.length >= 6) {
		const suffixLen = commonSuffixLength(lowerPath, lowerFilter);
		if (suffixLen >= 6) {
			const coverage = suffixLen / lowerFilter.length;
			if (coverage >= 0.3) score += Math.round(base * coverage);
		}
	}
	return score;
}

function scoreMatch(
	rawNeedle: string,
	lowerNeedle: string,
	rawHaystack: string,
	lowerHaystack: string,
	hasUppercase: boolean,
): number {
	const n = lowerNeedle.length;
	if (n === 0 || n > lowerHaystack.length) return 0;

	let best = 0;
	for (
		let idx = lowerHaystack.indexOf(lowerNeedle);
		idx !== -1;
		idx = lowerHaystack.indexOf(lowerNeedle, idx + 1)
	) {
		const score = scoreContiguousSpan(
			rawNeedle,
			lowerNeedle,
			rawHaystack,
			lowerHaystack,
			idx,
			hasUppercase,
		);
		if (score > best) best = score;
	}

	const subseqScore = scoreSubsequence(
		rawNeedle,
		lowerNeedle,
		rawHaystack,
		lowerHaystack,
		hasUppercase,
	);
	return subseqScore > best ? subseqScore : best;
}

function scoreContiguousSpan(
	rawNeedle: string,
	lowerNeedle: string,
	rawHaystack: string,
	lowerHaystack: string,
	start: number,
	hasUppercase: boolean,
): number {
	const n = lowerNeedle.length;
	let score = n * 16 + (n > 1 ? (n - 1) * 10 : 0);

	if (start === 0) score += 28;
	else if (isWordStart(rawHaystack, lowerHaystack, start)) score += 18;

	for (let i = 0; i < n; i += 1) {
		const pos = start + i;
		if (i > 0 && isWordStart(rawHaystack, lowerHaystack, pos)) score += 8;
		if (hasUppercase && rawNeedle[i] === rawHaystack[pos]) score += 6;
	}
	if (start + n === lowerHaystack.length) score += 8;

	score -= Math.min(20, start);
	score -= Math.min(24, Math.floor((lowerHaystack.length - n) / 2));
	return Math.max(1, score);
}

function scoreSubsequence(
	rawNeedle: string,
	lowerNeedle: string,
	rawHaystack: string,
	lowerHaystack: string,
	hasUppercase: boolean,
): number {
	const n = lowerNeedle.length;
	let score = 0;
	let firstPos = -1;
	let lastPos = -1;
	let consecutive = 0;

	for (let i = 0; i < n; i += 1) {
		const ch = lowerNeedle[i];
		const scan = lowerHaystack.indexOf(ch, lastPos + 1);
		if (scan === -1) return 0;

		let pos = scan;
		if (scan !== lastPos + 1 && !isWordStart(rawHaystack, lowerHaystack, scan)) {
			let alt = lowerHaystack.indexOf(ch, scan + 1);
			while (alt !== -1) {
				if (isWordStart(rawHaystack, lowerHaystack, alt)) {
					if (canFitSubsequence(lowerNeedle, i + 1, lowerHaystack, alt + 1)) {
						pos = alt;
					}
					break;
				}
				alt = lowerHaystack.indexOf(ch, alt + 1);
			}
		}

		score += 14;
		if (pos === 0) score += 20;
		else if (isWordStart(rawHaystack, lowerHaystack, pos)) score += 14;

		if (lastPos >= 0) {
			const gap = pos - lastPos - 1;
			if (gap === 0) {
				consecutive += 1;
				score += 6 + Math.min(consecutive * 2, 10);
			} else {
				consecutive = 0;
				score -= Math.min(gap * 2, 12);
			}
		}
		if (hasUppercase && rawNeedle[i] === rawHaystack[pos]) score += 6;
		if (firstPos === -1) firstPos = pos;
		lastPos = pos;
	}

	const span = lastPos - firstPos + 1;
	score -= Math.min(30, (span - n) * 2);
	score -= Math.min(24, Math.floor((lowerHaystack.length - n) / 2));
	return Math.max(1, score);
}

function scoreOneTypo(lowerNeedle: string, lowerTarget: string): number {
	const scaled = (needle: string, idx: number, factor: number) =>
		Math.max(
			1,
			Math.round(
				scoreContiguousSpan(
					needle,
					needle,
					lowerTarget,
					lowerTarget,
					idx,
					false,
				) * factor,
			),
		);

	// 1. Adjacent transposition (e.g. "picekr" -> "picker").
	for (let i = 0; i < lowerNeedle.length - 1; i += 1) {
		if (lowerNeedle[i] === lowerNeedle[i + 1]) continue;
		const swapped =
			lowerNeedle.slice(0, i) +
			lowerNeedle[i + 1] +
			lowerNeedle[i] +
			lowerNeedle.slice(i + 2);
		const idx = lowerTarget.indexOf(swapped);
		if (idx !== -1) return scaled(swapped, idx, 0.65);
	}

	// 2. Single extra char in query.
	for (let i = 0; i < lowerNeedle.length; i += 1) {
		const reduced = lowerNeedle.slice(0, i) + lowerNeedle.slice(i + 1);
		const idx = lowerTarget.indexOf(reduced);
		if (idx !== -1) return scaled(reduced, idx, 0.55);
	}

	// 3. Single substituted char in an equal-length window.
	const n = lowerNeedle.length;
	if (lowerTarget.length >= n) {
		let bestIdx = -1;
		for (let start = 0; start <= lowerTarget.length - n; start += 1) {
			let diffs = 0;
			for (let j = 0; j < n; j += 1) {
				if (lowerNeedle[j] !== lowerTarget[start + j] && ++diffs > 1) break;
			}
			if (diffs === 1) {
				bestIdx = start;
				if (start === 0 || isBoundaryChar(lowerTarget[start - 1])) break;
			}
		}
		if (bestIdx !== -1) return scaled(lowerNeedle, bestIdx, 0.6);
	}
	return 0;
}

function getTimedCacheValue<T>(
	cache: Map<string, TimedCacheEntry<T>>,
	key: string,
): T | undefined {
	const entry = cache.get(key);
	if (!entry) return undefined;
	if (entry.expiresAt <= Date.now()) {
		clearTimeout(entry.timer);
		cache.delete(key);
		return undefined;
	}
	return entry.value;
}

function setTimedCacheValue<T>(
	cache: Map<string, TimedCacheEntry<T>>,
	key: string,
	value: T,
	ttlMs: number,
	maxEntries: number,
): void {
	const existing = cache.get(key);
	if (existing) clearTimeout(existing.timer);
	else if (cache.size >= maxEntries) {
		const oldestKey = cache.keys().next().value;
		if (oldestKey !== undefined) {
			const oldest = cache.get(oldestKey);
			if (oldest) clearTimeout(oldest.timer);
			cache.delete(oldestKey);
		}
	}
	const timer = setTimeout(() => {
		if (cache.get(key)?.timer === timer) cache.delete(key);
	}, ttlMs);
	timer.unref();
	cache.set(key, { value, expiresAt: Date.now() + ttlMs, timer });
}

function clearTimedCache<T>(cache: Map<string, TimedCacheEntry<T>>): void {
	for (const entry of cache.values()) clearTimeout(entry.timer);
	cache.clear();
}

function prewarmWalk(baseDir: string, maxDepth: number): void {
	const cacheKey = `${baseDir}\0${maxDepth}`;
	if (getTimedCacheValue(walkCache, cacheKey) || inFlightWalks.has(cacheKey)) return;
	void startCachedWalk(baseDir, maxDepth, cacheKey).catch(() => {});
}

async function getWalkIndex(
	baseDir: string,
	maxDepth: number,
	signal: AbortSignal,
): Promise<WalkIndex> {
	const cacheKey = `${baseDir}\0${maxDepth}`;
	const cached = getTimedCacheValue(walkCache, cacheKey);
	if (cached) return cached;

	const existing = inFlightWalks.get(cacheKey);
	if (existing) return await raceWithAbort(existing, signal);

	return await raceWithAbort(startCachedWalk(baseDir, maxDepth, cacheKey), signal);
}

function startCachedWalk(
	baseDir: string,
	maxDepth: number,
	cacheKey: string,
): Promise<WalkIndex> {
	const controller = new AbortController();
	const promise = (async () => {
		const ancestorLayers = await collectAncestorIgnoreLayers(
			baseDir,
			controller.signal,
		);
		const index = await walkEntries(
			baseDir,
			ancestorLayers,
			maxDepth,
			controller.signal,
		);
		setTimedCacheValue(
			walkCache,
			cacheKey,
			index,
			WALK_CACHE_TTL_MS,
			WALK_CACHE_MAX_ENTRIES,
		);
		return index;
	})().finally(() => {
		if (inFlightWalks.get(cacheKey) === promise) inFlightWalks.delete(cacheKey);
	});
	inFlightWalks.set(cacheKey, promise);
	return promise;
}

function abortError(signal: AbortSignal): Error {
	return signal.reason instanceof Error
		? signal.reason
		: new DOMException("Aborted", "AbortError");
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	signal.throwIfAborted();
	return new Promise<T>((resolvePromise, rejectPromise) => {
		const onAbort = () => {
			rejectPromise(abortError(signal));
		};
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener("abort", onAbort);
				resolvePromise(value);
			},
			(error: unknown) => {
				signal.removeEventListener("abort", onAbort);
				rejectPromise(error instanceof Error ? error : new Error(String(error)));
			},
		);
	});
}

function prewarmGitSignals(workspacePath: string, skipStatus = false): void {
	if (getTimedCacheValue(gitCache, workspacePath) || inFlightGit.has(workspacePath)) {
		return;
	}
	void loadGitSignals(workspacePath, skipStatus).catch(() => {});
}

function loadGitSignals(workspacePath: string, skipStatus = false): Promise<GitSignals> {
	const cached = getTimedCacheValue(gitCache, workspacePath);
	if (cached) return Promise.resolve(cached);
	const existing = inFlightGit.get(workspacePath);
	if (existing) return existing;

	const promise = (async () => {
		const [statusResult, logResult] = await Promise.all([
			skipStatus
				? undefined
				: runGit(
						workspacePath,
						["status", "--porcelain", "-z", "--untracked-files=normal"],
						{ timeout: 2_000 },
					),
			runGit(
				workspacePath,
				[
					"log",
					"--no-merges",
					"--name-only",
					"--pretty=format:--COMMIT--",
					"-n",
					String(GIT_RECENCY_MAX_COMMITS * 2),
				],
				{ timeout: 2_000 },
			),
		]);

		const modifiedFiles = new Set<string>();
		if (statusResult?.success && statusResult.stdout.byteLength > 0) {
			const parts = gitText(statusResult.stdout).split("\0");
			for (let i = 0; i < parts.length; i += 1) {
				const record = parts[i];
				if (!record || record.length < 4) continue;
				const statusCode = record.slice(0, 2);
				const filePath = record
					.slice(3)
					.replaceAll("\\", "/")
					.replace(/\/+$/, "");
				if (filePath) modifiedFiles.add(filePath);
				if (statusCode.includes("R") || statusCode.includes("C")) i += 1;
			}
		}

		const gitRecency = new Map<string, number>();
		if (logResult.success && logResult.stdout.byteLength > 0) {
			let countedCommits = 0;
			for (const block of gitText(logResult.stdout).split("--COMMIT--")) {
				if (countedCommits >= GIT_RECENCY_MAX_COMMITS) break;
				const files = block
					.split(/\r?\n/)
					.map((line) => line.trim().replaceAll("\\", "/"))
					.filter(Boolean);
				if (
					files.length === 0 ||
					files.length > GIT_RECENCY_MAX_FILES_PER_COMMIT
				) {
					continue;
				}
				countedCommits += 1;
				for (const file of files) {
					gitRecency.set(file, (gitRecency.get(file) ?? 0) + 1);
				}
			}
		}

		const signals: GitSignals = { modifiedFiles, gitRecency };
		setTimedCacheValue(
			gitCache,
			workspacePath,
			signals,
			GIT_CACHE_TTL_MS,
			WALK_CACHE_MAX_ENTRIES,
		);
		return signals;
	})().finally(() => {
		if (inFlightGit.get(workspacePath) === promise) inFlightGit.delete(workspacePath);
	});

	inFlightGit.set(workspacePath, promise);
	return promise;
}

async function resolveSearchScope(
	workspacePath: string,
	rawQuery: string,
	signal: AbortSignal,
): Promise<SearchScope | undefined> {
	const isQuoted = rawQuery.startsWith('"');
	const normalized = (isQuoted ? rawQuery.slice(1) : rawQuery)
		.replace(/"$/, "")
		.replaceAll("\\", "/");

	if (!normalized) {
		if (!(await isDirectoryPath(workspacePath))) return undefined;
		return {
			baseDir: workspacePath,
			displayBase: "",
			filter: "",
			browseOnly: true,
			maxDepth: 1,
			isQuoted,
			isWorkspaceRoot: true,
		};
	}

	if (normalized === "~" || normalized.startsWith("~/")) {
		const home = homedir();
		if (!home || !(await isDirectoryPath(home))) return undefined;
		return await resolveExplicitScope(
			home,
			"~",
			normalized === "~" ? "" : normalized.slice(2),
			isQuoted,
			signal,
		);
	}

	if (isAbsolute(normalized)) {
		const root = parse(normalized).root.replaceAll("\\", "/");
		return await resolveExplicitScope(
			root,
			root,
			normalized.slice(root.length),
			isQuoted,
			signal,
		);
	}

	if (
		normalized === "." ||
		normalized === ".." ||
		normalized.startsWith("./") ||
		normalized.startsWith("../")
	) {
		const trailingSlash = normalized.endsWith("/");
		const trimmed = normalized.replace(/\/+$/, "");
		if (trailingSlash || normalized === "." || normalized === "..") {
			const target = resolve(workspacePath, trimmed || ".");
			if (!(await isDirectoryPath(target))) return undefined;
			return {
				baseDir: target,
				displayBase: trimmed || ".",
				filter: "",
				browseOnly: true,
				maxDepth: 1,
				isQuoted,
				isWorkspaceRoot: false,
			};
		}
		const lastSlash = normalized.lastIndexOf("/");
		const dirPart = normalized.slice(0, lastSlash) || ".";
		const target = resolve(workspacePath, dirPart);
		if (!(await isDirectoryPath(target))) return undefined;
		return {
			baseDir: target,
			displayBase: dirPart,
			filter: normalized.slice(lastSlash + 1),
			browseOnly: false,
			maxDepth: EXTERNAL_MAX_DEPTH,
			isQuoted,
			isWorkspaceRoot: false,
		};
	}

	if (normalized.endsWith("/")) {
		const trimmed = normalized.replace(/\/+$/, "");
		const target = resolve(workspacePath, trimmed);
		if (await isDirectoryPath(target)) {
			return {
				baseDir: target,
				displayBase: trimmed,
				filter: "",
				browseOnly: true,
				maxDepth: 1,
				isQuoted,
				isWorkspaceRoot: false,
			};
		}
	}

	if (normalized.includes("/")) {
		const segments = normalized.split("/").filter(Boolean);
		const walked = await walkExistingDirs(
			workspacePath,
			"",
			segments,
			segments.length - 1,
			signal,
		);
		if (walked.consumed > 0) {
			return {
				baseDir: walked.dir,
				displayBase: walked.display,
				filter: segments.slice(walked.consumed).join("/"),
				browseOnly: false,
				maxDepth: WORKSPACE_MAX_DEPTH,
				isQuoted,
				isWorkspaceRoot: false,
			};
		}
	}

	if (!(await isDirectoryPath(workspacePath))) return undefined;
	return {
		baseDir: workspacePath,
		displayBase: "",
		filter: normalized,
		browseOnly: false,
		maxDepth: WORKSPACE_MAX_DEPTH,
		isQuoted,
		isWorkspaceRoot: true,
	};
}

async function resolveExplicitScope(
	rootDir: string,
	rootDisplay: string,
	rest: string,
	isQuoted: boolean,
	signal: AbortSignal,
): Promise<SearchScope | undefined> {
	const trailingSlash = rest.endsWith("/");
	const segments = rest.split("/").filter(Boolean);
	const maxConsume = trailingSlash ? segments.length : Math.max(0, segments.length - 1);
	const walked = await walkExistingDirs(
		rootDir,
		rootDisplay,
		segments,
		maxConsume,
		signal,
	);
	if (trailingSlash && walked.consumed < segments.length) return undefined;

	const filter = trailingSlash ? "" : segments.slice(walked.consumed).join("/");
	const isFilesystemRoot =
		walked.dir === parse(walked.dir).root && walked.display === rootDisplay;
	return {
		baseDir: walked.dir,
		displayBase: walked.display,
		filter,
		browseOnly: filter === "",
		maxDepth: isFilesystemRoot ? 1 : EXTERNAL_MAX_DEPTH,
		isQuoted,
		isWorkspaceRoot: false,
	};
}

async function walkExistingDirs(
	rootDir: string,
	rootDisplay: string,
	segments: readonly string[],
	maxConsume: number,
	signal: AbortSignal,
): Promise<{ dir: string; display: string; consumed: number }> {
	let dir = rootDir;
	let display = rootDisplay;
	let consumed = 0;
	for (let i = 0; i < maxConsume; i += 1) {
		signal.throwIfAborted();
		const segment = segments[i];
		const candidate = join(dir, segment);
		if (!(await isDirectoryPath(candidate))) break;
		dir = candidate;
		display = joinDisplayPath(display, segment);
		consumed = i + 1;
	}
	return { dir, display, consumed };
}

async function listDirectoryEntries(
	dir: string,
	ancestorLayers: readonly IgnoreLayer[],
	signal: AbortSignal,
): Promise<Array<{ name: string; isDirectory: boolean }>> {
	signal.throwIfAborted();
	let dirents: Dirent[];
	try {
		dirents = await readdir(dir, { withFileTypes: true });
	} catch {
		return [];
	}
	const localLayer = await readDirectoryIgnoreLayer(dir, "", dirents);
	signal.throwIfAborted();
	const layers = localLayer ? [...ancestorLayers, localLayer] : ancestorLayers;
	const entries: Array<{ name: string; isDirectory: boolean }> = [];
	const symlinks: Dirent[] = [];

	for (const dirent of dirents) {
		if (dirent.name === ".git") continue;
		if (dirent.isDirectory() || dirent.isFile()) {
			const isDirectory = dirent.isDirectory();
			if (!isIgnored(dirent.name, dirent.name, isDirectory, layers)) {
				entries.push({ name: dirent.name, isDirectory });
			}
		} else if (dirent.isSymbolicLink()) {
			symlinks.push(dirent);
		}
	}

	if (symlinks.length > 0) {
		await Promise.all(
			symlinks.map(async (dirent) => {
				const kind = await resolveSymlinkKind(join(dir, dirent.name));
				if (!kind) return;
				const isDirectory = kind === "directory";
				if (!isIgnored(dirent.name, dirent.name, isDirectory, layers)) {
					entries.push({ name: dirent.name, isDirectory });
				}
			}),
		);
	}
	return entries;
}

async function walkEntries(
	baseDir: string,
	ancestorLayers: readonly IgnoreLayer[],
	maxDepth: number,
	signal: AbortSignal,
): Promise<WalkIndex> {
	const paths: string[] = [];
	const lowerPaths: string[] = [];
	const nameOffsetsList: number[] = [];
	const pathMasksList: number[] = [];
	const nameMasksList: number[] = [];
	const depthsList: number[] = [];
	const flagsList: number[] = [];

	const pushEntry = (
		relPath: string,
		name: string,
		nameOffset: number,
		depth: number,
		isDirectory: boolean,
	) => {
		const lowerPath = relPath.toLowerCase();
		let pathMask = 0;
		let nameMask = 0;
		for (let i = 0; i < lowerPath.length; i += 1) {
			const bit = asciiCharBit(lowerPath.charCodeAt(i));
			if (bit !== 0) {
				pathMask |= bit;
				if (i >= nameOffset) nameMask |= bit;
			}
		}
		let flags = isDirectory ? FLAG_DIRECTORY : 0;
		if (
			!isDirectory &&
			name.length >= 5 &&
			name.length <= 11 &&
			SPECIAL_ENTRY_POINTS.has(
				nameOffset === 0 ? lowerPath : lowerPath.slice(nameOffset),
			)
		) {
			flags |= FLAG_SPECIAL_ENTRY;
		}
		paths.push(relPath);
		lowerPaths.push(lowerPath);
		nameOffsetsList.push(nameOffset);
		pathMasksList.push(pathMask);
		nameMasksList.push(nameMask);
		depthsList.push(depth);
		flagsList.push(flags);
	};

	const visitedRealDirs = new Set<string>();
	const baseReal = await safeRealpath(baseDir);
	if (baseReal) visitedRealDirs.add(baseReal);

	type WalkNode = {
		dir: string;
		relDir: string;
		depth: number;
		layers: readonly IgnoreLayer[];
	};

	const queue: WalkNode[] = [
		{ dir: baseDir, relDir: "", depth: 1, layers: ancestorLayers },
	];
	let head = 0;
	let active = 0;
	let walkedDirs = 0;

	await new Promise<void>((resolveWalk, rejectWalk) => {
		let settled = false;

		const finish = () => {
			if (settled) return;
			settled = true;
			signal.removeEventListener("abort", onAbort);
			resolveWalk();
		};

		const onAbort = () => {
			if (settled) return;
			settled = true;
			signal.removeEventListener("abort", onAbort);
			rejectWalk(abortError(signal));
		};

		if (signal.aborted) {
			onAbort();
			return;
		}
		signal.addEventListener("abort", onAbort, { once: true });

		const processNode = async (node: WalkNode) => {
			let dirents: Dirent[];
			try {
				dirents = await readdir(node.dir, { withFileTypes: true });
			} catch {
				return;
			}
			if (settled) return;

			const localLayer = await readDirectoryIgnoreLayer(
				node.dir,
				node.relDir,
				dirents,
			);
			if (settled) return;

			const layers = localLayer ? [...node.layers, localLayer] : node.layers;
			const symlinks: Dirent[] = [];
			const relPrefix = node.relDir ? `${node.relDir}/` : "";
			const nameOffset = relPrefix.length;

			for (let i = 0; i < dirents.length; i += 1) {
				if (paths.length >= MAX_WALK_ENTRIES) break;
				const dirent = dirents[i];
				const name = dirent.name;
				if (name === ".git") continue;

				let isDirectory: boolean;
				if (dirent.isDirectory()) isDirectory = true;
				else if (dirent.isFile()) isDirectory = false;
				else if (dirent.isSymbolicLink()) {
					symlinks.push(dirent);
					continue;
				} else continue;

				const relPath = relPrefix ? `${relPrefix}${name}` : name;
				if (isIgnored(relPath, name, isDirectory, layers)) continue;

				pushEntry(relPath, name, nameOffset, node.depth, isDirectory);
				if (isDirectory && node.depth < maxDepth) {
					queue.push({
						dir: join(node.dir, name),
						relDir: relPath,
						depth: node.depth + 1,
						layers,
					});
				}
			}

			if (symlinks.length > 0 && paths.length < MAX_WALK_ENTRIES) {
				const resolvedLinks = await Promise.all(
					symlinks.map(async (dirent) => {
						const fullPath = join(node.dir, dirent.name);
						const kind = await resolveSymlinkKind(fullPath);
						if (!kind) return undefined;
						return {
							name: dirent.name,
							fullPath,
							isDirectory: kind === "directory",
							targetReal:
								kind === "directory"
									? await safeRealpath(fullPath)
									: undefined,
						};
					}),
				);
				if (settled) return;

				for (const link of resolvedLinks) {
					if (!link || paths.length >= MAX_WALK_ENTRIES) continue;
					const relPath = relPrefix ? `${relPrefix}${link.name}` : link.name;
					if (isIgnored(relPath, link.name, link.isDirectory, layers)) continue;
					pushEntry(
						relPath,
						link.name,
						nameOffset,
						node.depth,
						link.isDirectory,
					);
					if (
						link.isDirectory &&
						node.depth < maxDepth &&
						link.targetReal &&
						!visitedRealDirs.has(link.targetReal)
					) {
						visitedRealDirs.add(link.targetReal);
						queue.push({
							dir: link.fullPath,
							relDir: relPath,
							depth: node.depth + 1,
							layers,
						});
					}
				}
			}
		};

		const pump = () => {
			if (settled) return;
			while (
				active < WALK_CONCURRENCY &&
				head < queue.length &&
				walkedDirs < MAX_WALK_DIRS &&
				paths.length < MAX_WALK_ENTRIES
			) {
				const node = queue[head++];
				active += 1;
				walkedDirs += 1;
				void processNode(node).finally(() => {
					active -= 1;
					if (settled) return;
					if (
						active === 0 &&
						(head >= queue.length ||
							walkedDirs >= MAX_WALK_DIRS ||
							paths.length >= MAX_WALK_ENTRIES)
					) {
						finish();
					} else {
						pump();
					}
				});
			}
			if (active === 0) finish();
		};

		pump();
	});

	return {
		count: paths.length,
		paths,
		lowerPaths,
		nameOffsets: Uint16Array.from(nameOffsetsList),
		pathMasks: Uint32Array.from(pathMasksList),
		nameMasks: Uint32Array.from(nameMasksList),
		depths: Uint8Array.from(depthsList),
		flags: Uint8Array.from(flagsList),
	};
}

async function getGlobalIgnoreLayer(): Promise<IgnoreLayer | undefined> {
	const xdgConfig = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
	const filePath = join(xdgConfig, "git", "ignore");
	const now = Date.now();
	if (
		cachedGlobalIgnore &&
		cachedGlobalIgnore.path === filePath &&
		cachedGlobalIgnore.expiresAt > now
	) {
		return cachedGlobalIgnore.layer;
	}
	const text = await safeReadText(filePath);
	const layer = text ? compileIgnoreLayer("", "", text.split(/\r?\n/)) : undefined;
	cachedGlobalIgnore = { path: filePath, expiresAt: now + WALK_CACHE_TTL_MS, layer };
	return layer;
}

async function collectAncestorIgnoreLayers(
	startDir: string,
	signal: AbortSignal,
): Promise<IgnoreLayer[]> {
	const layers: IgnoreLayer[] = [];
	const globalLayer = await getGlobalIgnoreLayer();
	if (globalLayer) layers.push(globalLayer);

	const ancestors: Array<{ dir: string; ancestorPrefix: string }> = [];
	const prefixParts: string[] = [];
	let current = dirname(startDir);
	let child = startDir;
	let gitRoot: string | undefined;

	if (await pathExists(join(startDir, ".git"))) {
		gitRoot = startDir;
	} else {
		while (current && current !== dirname(current)) {
			signal.throwIfAborted();
			const childName = child.slice(current.length).replace(/^[\\/]+/, "");
			prefixParts.unshift(childName);
			ancestors.push({ dir: current, ancestorPrefix: prefixParts.join("/") });
			if (await pathExists(join(current, ".git"))) {
				gitRoot = current;
				break;
			}
			child = current;
			current = dirname(current);
		}
	}

	if (!gitRoot) return layers;

	const excludeText = await safeReadText(join(gitRoot, ".git", "info", "exclude"));
	if (excludeText) {
		const rootPrefix =
			gitRoot === startDir ? "" : relative(gitRoot, startDir).replaceAll("\\", "/");
		const excludeLayer = compileIgnoreLayer(
			"",
			rootPrefix,
			excludeText.split(/\r?\n/),
		);
		if (excludeLayer) layers.push(excludeLayer);
	}

	ancestors.reverse();
	for (const { dir, ancestorPrefix } of ancestors) {
		signal.throwIfAborted();
		const lines = await readIgnoreFilesInDir(dir, true, true);
		const layer = compileIgnoreLayer("", ancestorPrefix, lines);
		if (layer) layers.push(layer);
	}
	return layers;
}

async function readDirectoryIgnoreLayer(
	dir: string,
	prefix: string,
	dirents: readonly Dirent[],
): Promise<IgnoreLayer | undefined> {
	let hasGitignore = false;
	let hasIgnore = false;
	for (let i = 0; i < dirents.length; i += 1) {
		const name = dirents[i].name;
		if (name === ".gitignore") hasGitignore = true;
		else if (name === ".ignore") hasIgnore = true;
	}
	if (!hasGitignore && !hasIgnore) return undefined;
	return compileIgnoreLayer(
		prefix,
		"",
		await readIgnoreFilesInDir(dir, hasGitignore, hasIgnore),
	);
}

async function readIgnoreFilesInDir(
	dir: string,
	hasGitignore: boolean,
	hasIgnore: boolean,
): Promise<string[]> {
	const [gitignoreText, ignoreText] = await Promise.all([
		hasGitignore ? safeReadText(join(dir, ".gitignore")) : "",
		hasIgnore ? safeReadText(join(dir, ".ignore")) : "",
	]);
	const lines: string[] = [];
	if (gitignoreText) lines.push(...gitignoreText.split(/\r?\n/));
	if (ignoreText) lines.push(...ignoreText.split(/\r?\n/));
	return lines;
}

type DraftBucket = {
	names: Set<string>;
	exts: Set<string>;
	paths: Set<string>;
	pathByRoot: Map<string, string[]>;
	namePatterns: string[];
	pathPatterns: string[];
};

function createDraftBucket(): DraftBucket {
	return {
		names: new Set(),
		exts: new Set(),
		paths: new Set(),
		pathByRoot: new Map(),
		namePatterns: [],
		pathPatterns: [],
	};
}

function finalizeBucket(draft: DraftBucket): MatcherBucket | undefined {
	if (
		draft.names.size === 0 &&
		draft.exts.size === 0 &&
		draft.paths.size === 0 &&
		draft.pathByRoot.size === 0 &&
		draft.namePatterns.length === 0 &&
		draft.pathPatterns.length === 0
	) {
		return undefined;
	}
	const pathByRoot = new Map<string, RegExp>();
	for (const [root, patterns] of draft.pathByRoot) {
		const regex = compileUnionRegex(patterns);
		if (regex) pathByRoot.set(root, regex);
	}
	return {
		names: draft.names,
		exts: draft.exts,
		paths: draft.paths,
		pathByRoot,
		nameRegex: compileUnionRegex(draft.namePatterns),
		pathRegex: compileUnionRegex(draft.pathPatterns),
	};
}

function compileIgnoreLayer(
	prefix: string,
	ancestorPrefix: string,
	lines: readonly string[],
): IgnoreLayer | undefined {
	const draftBands: Array<{ negated: boolean; any: DraftBucket; dir: DraftBucket }> =
		[];
	const currentBand = (negated: boolean) => {
		const last = draftBands.at(-1);
		if (last && last.negated === negated) return last;
		const band = { negated, any: createDraftBucket(), dir: createDraftBucket() };
		draftBands.push(band);
		return band;
	};

	for (const rawLine of lines) {
		const line = rawLine.replace(/(?<!\\)\s+$/, "");
		if (!line || line.startsWith("#")) continue;

		let negated = false;
		let pattern = line;
		if (pattern.startsWith("!")) {
			negated = true;
			pattern = pattern.slice(1);
		} else if (pattern.startsWith("\\#") || pattern.startsWith("\\!")) {
			pattern = pattern.slice(1);
		}
		if (!pattern) continue;

		const dirOnly = pattern.endsWith("/");
		if (dirOnly) pattern = pattern.replace(/\/+$/, "");
		if (!pattern) continue;

		const hasLeadingSlash = pattern.startsWith("/");
		if (hasLeadingSlash) pattern = pattern.slice(1);
		while (!hasLeadingSlash && pattern.startsWith("**/")) pattern = pattern.slice(3);
		const anchored = hasLeadingSlash || pattern.includes("/");
		if (!pattern) continue;

		const bucket = dirOnly ? currentBand(negated).dir : currentBand(negated).any;
		if (!/[*?[\]{}\\]/.test(pattern)) {
			(anchored ? bucket.paths : bucket.names).add(pattern);
			continue;
		}
		if (!anchored && /^\*\.[^.*?[\]{}\\/]+$/.test(pattern)) {
			bucket.exts.add(pattern.slice(1));
			continue;
		}

		const regexSource = globToRegexSource(pattern);
		if (anchored) {
			const slashIdx = pattern.indexOf("/");
			const firstSegment = slashIdx > 0 ? pattern.slice(0, slashIdx) : "";
			if (firstSegment && !/[*?[\]{}\\]/.test(firstSegment)) {
				let list = bucket.pathByRoot.get(firstSegment);
				if (!list) {
					list = [];
					bucket.pathByRoot.set(firstSegment, list);
				}
				list.push(regexSource);
			} else {
				bucket.pathPatterns.push(regexSource);
			}
		} else {
			bucket.namePatterns.push(regexSource);
		}
	}

	if (draftBands.length === 0) return undefined;
	const emptyBucket: MatcherBucket = {
		names: new Set(),
		exts: new Set(),
		paths: new Set(),
		pathByRoot: new Map(),
	};
	const bands: IgnoreBand[] = draftBands.map((draft) => ({
		negated: draft.negated,
		any: finalizeBucket(draft.any) ?? emptyBucket,
		dir: finalizeBucket(draft.dir),
	}));
	return { prefix, ancestorPrefix, bands };
}

function isIgnored(
	relPath: string,
	name: string,
	isDirectory: boolean,
	layers: readonly IgnoreLayer[],
): boolean {
	if (layers.length === 0) return false;
	const dotIndex = name.lastIndexOf(".");
	const ext = dotIndex > 0 ? name.slice(dotIndex) : "";
	let ignored = false;

	for (let i = 0; i < layers.length; i += 1) {
		const layer = layers[i];
		const relFromLayer = layer.ancestorPrefix
			? `${layer.ancestorPrefix}/${relPath}`
			: layer.prefix
				? relPath.slice(layer.prefix.length + 1)
				: relPath;
		let firstSegment: string | undefined;

		for (let b = 0; b < layer.bands.length; b += 1) {
			const band = layer.bands[b];
			if (band.negated !== ignored) continue;

			const getFirst = () => {
				if (firstSegment === undefined) {
					const slashIdx = relFromLayer.indexOf("/");
					firstSegment = slashIdx > 0 ? relFromLayer.slice(0, slashIdx) : "";
				}
				return firstSegment;
			};

			if (
				matchesBucket(band.any, name, ext, relFromLayer, getFirst) ||
				(isDirectory &&
					band.dir !== undefined &&
					matchesBucket(band.dir, name, ext, relFromLayer, getFirst))
			) {
				ignored = !band.negated;
			}
		}
	}
	return ignored;
}

function matchesBucket(
	bucket: MatcherBucket,
	name: string,
	ext: string,
	relPath: string,
	getFirstSegment: () => string,
): boolean {
	if (bucket.names.has(name)) return true;
	if (ext && bucket.exts.has(ext)) return true;
	if (bucket.paths.size > 0 && bucket.paths.has(relPath)) return true;
	if (bucket.nameRegex?.test(name)) return true;
	if (bucket.pathByRoot.size > 0) {
		const first = getFirstSegment();
		if (first && bucket.pathByRoot.get(first)?.test(relPath)) return true;
	}
	return Boolean(bucket.pathRegex?.test(relPath));
}

function compileUnionRegex(sources: readonly string[]): RegExp | undefined {
	if (sources.length === 0) return undefined;
	try {
		return new RegExp(`^(?:${sources.join("|")})$`);
	} catch {
		return undefined;
	}
}

function globToRegexSource(glob: string): string {
	let out = "";
	for (let i = 0; i < glob.length; i += 1) {
		const ch = glob[i];
		if (ch === "\\" && i + 1 < glob.length) {
			out += escapeRegexChar(glob[++i]);
		} else if (ch === "*") {
			if (glob[i + 1] === "*") {
				if (glob[i + 2] === "/") {
					out += "(?:.*/)?";
					i += 2;
				} else {
					out += ".*";
					i += 1;
				}
			} else {
				out += "[^/]*";
			}
		} else if (ch === "?") {
			out += "[^/]";
		} else if (ch === "{") {
			const end = glob.indexOf("}", i + 1);
			if (end === -1) out += "\\{";
			else {
				const parts = glob
					.slice(i + 1, end)
					.split(",")
					.map((part) => globToRegexSource(part));
				out += `(?:${parts.join("|")})`;
				i = end;
			}
		} else if (ch === "[") {
			const end = glob.indexOf("]", i + 1);
			if (end === -1) out += "\\[";
			else {
				let content = glob.slice(i + 1, end);
				if (content.startsWith("!")) content = `^${content.slice(1)}`;
				out += `[${content}]`;
				i = end;
			}
		} else {
			out += escapeRegexChar(ch);
		}
	}
	return out;
}

function escapeRegexChar(ch: string): string {
	return /[.+^$|(){}[\\]/.test(ch) ? `\\${ch}` : ch;
}

function asciiCharBit(code: number): number {
	if (code >= 97 && code <= 122) return 1 << (code - 97);
	if (code >= 48 && code <= 57) return 1 << 26;
	if (code === 46) return 1 << 27;
	if (code === 45) return 1 << 28;
	if (code === 95) return 1 << 29;
	if (code === 47) return 1 << 30;
	return 0;
}

function asciiCharMask(lower: string): number {
	let mask = 0;
	for (let i = 0; i < lower.length; i += 1) {
		mask |= asciiCharBit(lower.charCodeAt(i));
	}
	return mask;
}

function popcount32(value: number): number {
	let x = value >>> 0;
	x -= (x >>> 1) & 0x55555555;
	x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
	return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function hasSubsequence(needle: string, haystack: string): boolean {
	let pos = -1;
	for (let i = 0; i < needle.length; i += 1) {
		pos = haystack.indexOf(needle[i], pos + 1);
		if (pos === -1) return false;
	}
	return true;
}

function canFitSubsequence(
	needle: string,
	needleStart: number,
	haystack: string,
	haystackStart: number,
): boolean {
	let pos = haystackStart - 1;
	for (let i = needleStart; i < needle.length; i += 1) {
		pos = haystack.indexOf(needle[i], pos + 1);
		if (pos === -1) return false;
	}
	return true;
}

function isWordStart(raw: string, lower: string, index: number): boolean {
	if (index <= 0) return true;
	if (isBoundaryChar(lower[index - 1])) return true;
	const rawChar = raw.charCodeAt(index);
	const prevRaw = raw.charCodeAt(index - 1);
	return rawChar >= 65 && rawChar <= 90 && prevRaw >= 97 && prevRaw <= 122;
}

function isBoundaryChar(ch: string): boolean {
	return (
		ch === "/" || ch === "-" || ch === "_" || ch === "." || ch === " " || ch === ":"
	);
}

function commonSuffixLength(a: string, b: string): number {
	let len = 0;
	let i = a.length - 1;
	let j = b.length - 1;
	while (i >= 0 && j >= 0 && a[i] === b[j]) {
		len += 1;
		i -= 1;
		j -= 1;
	}
	return len;
}

async function collectHotWorkspaceFiles(
	workspacePath: string,
	modifiedFiles: ReadonlySet<string>,
	gitRecency: ReadonlyMap<string, number>,
	workspaceFrecency: ReadonlyMap<string, number[]> | undefined,
): Promise<string[]> {
	const scores = new Map<string, number>();
	const now = Date.now();
	if (workspaceFrecency) {
		for (const [path, timestamps] of workspaceFrecency) {
			const score = computeFrecencyScore(timestamps, now);
			if (score > 0) scores.set(path, (scores.get(path) ?? 0) + score * 4);
		}
	}
	for (const path of modifiedFiles) {
		scores.set(path, (scores.get(path) ?? 0) + 60);
	}
	for (const [path, count] of gitRecency) {
		scores.set(path, (scores.get(path) ?? 0) + Math.min(10, count) * 5);
	}
	if (scores.size === 0) return [];
	const candidates = [...scores.entries()]
		.sort((a, b) => b[1] - a[1] || compareNames(a[0], b[0]))
		.slice(0, 12);
	const checks = await Promise.all(
		candidates.map(async ([relPath]) => {
			try {
				return (await stat(join(workspacePath, relPath))).isFile()
					? relPath
					: undefined;
			} catch {
				return undefined;
			}
		}),
	);
	return checks.filter((path): path is string => path !== undefined);
}

function computeFrecencyScore(timestamps: readonly number[], now: number): number {
	let total = 0;
	for (let i = timestamps.length - 1; i >= 0; i -= 1) {
		const ageMs = Math.max(0, now - timestamps[i]);
		let points = 0;
		for (const [weight, windowMs] of AI_RECENCY_THRESHOLDS) {
			if (ageMs <= windowMs) {
				points = weight;
				break;
			}
		}
		if (points === 0) break;
		total += points;
		if (total >= 32) return 32;
	}
	return total;
}

function normalizeAccessPath(workspacePath: string, filePath: string): string {
	const trimmed = filePath.trim();
	if (!trimmed) return "";
	const resolved = isAbsolute(trimmed) ? trimmed : resolve(workspacePath, trimmed);
	const rel = relative(workspacePath, resolved).replaceAll("\\", "/");
	if (!rel || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return "";
	return rel.replace(/\/+$/, "");
}

function toAutocompleteItem(
	path: string,
	name: string,
	isDirectory: boolean,
	scope: SearchScope,
): AutocompleteItem {
	const displayPath = scope.displayBase
		? joinDisplayPath(scope.displayBase, path)
		: path;
	const completionPath = isDirectory ? `${displayPath}/` : displayPath;
	// Avoid inserting a leading "!" or single-segment "/cmd" that would parse as a command.
	const text = completionPath.startsWith("!") ? `./${completionPath}` : completionPath;
	const isSingleSegmentRoot = text.startsWith("/") && !text.includes("/", 1);
	const needsQuotes = scope.isQuoted || /\s/.test(text) || isSingleSegmentRoot;
	return {
		value: needsQuotes ? `"${text}"` : text,
		label: isDirectory ? `${name}/` : name,
		description: displayPath,
	};
}

function joinDisplayPath(base: string, child: string): string {
	if (!base) return child;
	return base.endsWith("/") ? `${base}${child}` : `${base}/${child}`;
}

function compareNames(a: string, b: string): number {
	const diff = naturalCollator.compare(a, b);
	if (diff !== 0) return diff;
	return a < b ? -1 : a > b ? 1 : 0;
}

async function resolveSymlinkKind(
	fullPath: string,
): Promise<"directory" | "file" | undefined> {
	try {
		const info = await stat(fullPath);
		if (info.isDirectory()) return "directory";
		if (info.isFile()) return "file";
	} catch {
		return undefined;
	}
	return undefined;
}

async function safeReadText(filePath: string): Promise<string> {
	try {
		return await Bun.file(filePath).text();
	} catch {
		return "";
	}
}

async function isDirectoryPath(target: string): Promise<boolean> {
	try {
		return (await stat(target)).isDirectory();
	} catch {
		return false;
	}
}

async function pathExists(target: string): Promise<boolean> {
	try {
		await stat(target);
		return true;
	} catch {
		return false;
	}
}

async function safeRealpath(target: string): Promise<string | undefined> {
	try {
		return await realpath(target);
	} catch {
		return undefined;
	}
}
