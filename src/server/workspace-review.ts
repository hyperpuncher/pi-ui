import { gitText, runGit } from "#src/server/git.ts";
import { sortWorkspaceReviewEntries } from "#src/workspace-review-tree.ts";
import {
	emptyWorkspaceReviewSnapshot,
	type WorkspaceCommit,
	type WorkspaceCommitDetail,
	type WorkspaceFileChange,
	type WorkspaceFileStatus,
	workspaceReviewHistoryPageSize,
	type WorkspaceReviewSnapshot,
} from "#src/workspace-review-types.ts";
export type {
	WorkspaceCommit,
	WorkspaceCommitDetail,
	WorkspaceFileChange,
	WorkspaceReviewSnapshot,
} from "#src/workspace-review-types.ts";

type GitResult = Readonly<{ code: number; stderr: string; stdout: string }>;
const commitLogArgs = [
	"--decorate=short",
	"--decorate-refs=refs/tags/*",
	"--format=format:%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%D%x1e",
];
export const maximumWorkspaceDiffBytes = 2 * 1024 * 1024;
const maximumAllDiffFiles = 100;

export async function findGitRoot(workspacePath: string): Promise<string | undefined> {
	const result = await git(workspacePath, "rev-parse", "--show-toplevel");
	return result.code === 0 ? result.stdout.trim() : undefined;
}

export async function findGitWatchDirs(
	workspacePath: string,
): Promise<string[] | undefined> {
	const root = await findGitRoot(workspacePath);
	if (!root) return undefined;
	const [gitDirResult, commonDirResult] = await Promise.all([
		git(root, "rev-parse", "--absolute-git-dir"),
		git(root, "rev-parse", "--path-format=absolute", "--git-common-dir"),
	]);
	const gitDirs: string[] = [];
	for (const result of [gitDirResult, commonDirResult]) {
		const path = result.code === 0 ? result.stdout.trim() : "";
		if (path && !gitDirs.includes(path)) gitDirs.push(path);
	}
	return gitDirs;
}

export type WorkspaceReviewMetadataCache = {
	value?: Awaited<ReturnType<typeof readWorkspaceMetadata>>;
};

async function readWorkspaceMetadata(root: string) {
	return {
		root,
		...(await Promise.allKeyed({
			headResult: git(root, "rev-parse", "--verify", "HEAD"),
			logResult: git(
				root,
				"log",
				"-n",
				String(workspaceReviewHistoryPageSize),
				...commitLogArgs,
			),
			branchResult: git(root, "symbolic-ref", "--quiet", "--short", "HEAD"),
		})),
	};
}

export async function readWorkspaceReview(
	workspacePath: string,
	metadataCache?: WorkspaceReviewMetadataCache,
): Promise<WorkspaceReviewSnapshot> {
	const root = await findGitRoot(workspacePath);
	if (!root) return emptyWorkspaceReviewSnapshot;
	const statusPromise = git(
		root,
		"status",
		"--porcelain=v1",
		"--untracked-files=all",
		"-z",
	);
	const upstreamPromise = git(
		root,
		"rev-list",
		`--max-count=${workspaceReviewHistoryPageSize}`,
		"@{upstream}..HEAD",
	);
	const metadata =
		metadataCache?.value?.root === root
			? metadataCache.value
			: await readWorkspaceMetadata(root);
	const { headResult, logResult, branchResult } = metadata;
	// Failed reads must be retried, not retained as an empty history.
	if (
		metadataCache &&
		headResult.code === 0 &&
		logResult.code === 0 &&
		(branchResult.code === 0 || branchResult.code === 1)
	)
		metadataCache.value = metadata;
	const [upstreamResult, statusResult] = await Promise.all([
		upstreamPromise,
		statusPromise,
	]);
	const branch =
		branchResult.code === 0
			? branchResult.stdout.trim()
			: headResult.code === 0
				? `detached@${headResult.stdout.trim().slice(0, 7)}`
				: null;
	const commits =
		logResult.code === 0
			? parseCommitLog(logResult.stdout, unpushedHashes(upstreamResult))
			: [];
	const metadataRevisionInputs = [
		headResult.stdout,
		logResult.stdout,
		upstreamResult.code,
		upstreamResult.stdout,
		branchResult.stdout,
	];
	assertGit(statusResult, "read repository status");
	let changes = sortWorkspaceReviewEntries(parsePorcelainStatus(statusResult.stdout));
	// Collapsed untracked directories keep the badge honest without a second
	// full worktree scan: ls-files --directory walks only untracked paths.
	const untrackedCount = changes.reduce(
		(count, change) => (change.status === "untracked" ? count + 1 : count),
		0,
	);
	let collapsedUntracked = "";
	if (untrackedCount > 0) {
		const collapsed = await git(
			root,
			"ls-files",
			"--others",
			"--exclude-standard",
			"--directory",
			"-z",
		);
		assertGit(collapsed, "read grouped repository status");
		collapsedUntracked = collapsed.stdout;
	}
	const changeCount =
		changes.length - untrackedCount + parsePorcelainCount(collapsedUntracked);
	const revisionInputs = [
		statusResult.stdout,
		collapsedUntracked,
		...metadataRevisionInputs,
	];
	let counts = "";
	if (changes.some((change) => change.status !== "untracked")) {
		const stats = await git(
			root,
			"diff",
			"--numstat",
			"--find-renames",
			"-z",
			"--no-ext-diff",
			"--no-textconv",
			...(headResult.code === 0 ? ["HEAD"] : ["--cached"]),
			"--",
		);
		assertGit(stats, "read change counts");
		counts = stats.stdout;
		changes = addNumStats(changes, counts);
	}
	return {
		branch,
		changes,
		commits,
		isGitRepository: true,
		changeCount,
		revision: hash(JSON.stringify([revisionInputs, counts])),
	};
}

// Watch snapshots contain metadata only. Session preparation and review requests
// read diff contents here, with a limit before buffering or parsing them.
export async function readWorkspaceDiff(
	workspacePath: string,
	path?: string,
	signal?: AbortSignal,
	commit?: string,
): Promise<string> {
	const root = await findGitRoot(workspacePath);
	if (!root) throw new WorkspaceReviewError(404, "Git repository not found.");
	if (commit !== undefined) {
		if (!/^[0-9a-f]{40}$/i.test(commit))
			throw new WorkspaceReviewError(400, "Invalid commit hash.");
		if (path === undefined) {
			const status = await runGit(
				root,
				commitDiffTreeArgs("--name-status", commit),
				{ signal },
			);
			if (signal?.aborted) throw signal.reason;
			if (status.code !== 0)
				throw new WorkspaceReviewError(404, "Commit not found.");
			if (parseNameStatus(gitText(status.stdout)).length > maximumAllDiffFiles) {
				throw new WorkspaceReviewError(
					413,
					"Too many changes for All files. Select a file to review.",
				);
			}
		}
		const args = [
			"show",
			"--format=",
			"--no-color",
			"--no-ext-diff",
			"--find-renames",
			"--diff-merges=first-parent",
			"--root",
			"--unified=3",
			commit,
			"--",
		];
		if (path !== undefined) args.push(path);
		return await boundedGit(root, args, signal);
	}
	const status = await boundedGit(
		root,
		["status", "--porcelain=v1", "--untracked-files=all", "-z"],
		signal,
	);
	const entries = parsePorcelainEntries(status);
	const selected =
		path === undefined ? entries : entries.filter((entry) => entry.path === path);
	if (path !== undefined && selected.length === 0)
		throw new WorkspaceReviewError(404, "Changed file not found.");
	if (selected.length > maximumAllDiffFiles)
		throw new WorkspaceReviewError(
			413,
			"Too many changes for All files. Select a file to review.",
		);
	if (selected.length === 0) return "";
	const options = [
		"diff",
		"--find-renames",
		"--no-color",
		"--no-ext-diff",
		"--no-textconv",
		"--unified=3",
	];
	const tracked = selected.filter((entry) => entry.code !== "??");
	let patch = "";
	if (tracked.length > 0) {
		const head = await git(root, "rev-parse", "--verify", "HEAD");
		const paths = tracked.flatMap((entry) =>
			entry.sourcePath ? [entry.path, entry.sourcePath] : [entry.path],
		);
		patch = await boundedGit(
			root,
			[...options, ...(head.code === 0 ? ["HEAD"] : ["--cached"]), "--", ...paths],
			signal,
		);
	}
	const untracked = selected.filter((entry) => entry.code === "??");
	if (untracked.length > 0) {
		let remaining = maximumWorkspaceDiffBytes - Buffer.byteLength(patch);
		const parts = await Promise.all(
			untracked.map((entry) =>
				boundedGit(
					root,
					[...options, "--no-index", "--", "/dev/null", entry.path],
					signal,
					remaining,
				),
			),
		);
		for (const part of parts) {
			remaining -= Buffer.byteLength(part);
			if (remaining < 0) {
				throw new WorkspaceReviewError(
					413,
					"Diff too large to preview. Select a smaller file.",
				);
			}
			patch += part;
		}
	}
	return patch;
}

async function boundedGit(
	root: string,
	args: string[],
	signal?: AbortSignal,
	maxBuffer = maximumWorkspaceDiffBytes,
): Promise<string> {
	signal?.throwIfAborted();
	if (maxBuffer <= 0)
		throw new WorkspaceReviewError(
			413,
			"Diff too large to preview. Select a smaller file.",
		);
	const result = await runGit(root, ["--literal-pathspecs", ...args], {
		signal,
		maxOutputBytes: maxBuffer,
	});
	if (signal?.aborted) throw signal.reason;
	if (result.exceededMaxOutput) {
		throw new WorkspaceReviewError(
			413,
			"Diff too large to preview. Select a smaller file.",
		);
	}
	if (result.code !== 0 && !(args[0] === "diff" && result.code === 1)) {
		throw new Error(
			gitText(result.stderr).trim() || `Git exited with code ${result.code}.`,
		);
	}
	return gitText(result.stdout);
}

export async function discardWorkspaceChange(
	workspacePath: string,
	changePath: string,
): Promise<void> {
	const root = await findGitRoot(workspacePath);
	if (!root) throw new WorkspaceReviewError(404, "Git repository not found.");
	const statusResult = await git(
		root,
		"status",
		"--porcelain=v1",
		"--untracked-files=all",
		"-z",
	);
	assertGit(statusResult, "read repository status");
	const entry = parsePorcelainEntries(statusResult.stdout).find(
		({ path }) => path === changePath,
	);
	if (!entry) throw new WorkspaceReviewError(409, "This file is no longer changed.");

	if (entry.code === "??") {
		const result = await git(root, "clean", "-f", "--", entry.path);
		assertGit(result, "discard untracked file");
		return;
	}

	const head = await git(root, "rev-parse", "--verify", "HEAD");
	const paths = entry.sourcePath ? [entry.path, entry.sourcePath] : [entry.path];
	const result =
		head.code === 0
			? await git(
					root,
					"restore",
					"--source=HEAD",
					"--staged",
					"--worktree",
					"--",
					...paths,
				)
			: await git(root, "rm", "-f", "--", ...paths);
	assertGit(result, "discard file changes");
}

export class WorkspaceReviewError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
		this.name = "WorkspaceReviewError";
	}
}

function commitDiffTreeArgs(
	format: "--name-status" | "--numstat",
	hash: string,
): string[] {
	return [
		"diff-tree",
		"--root",
		"--no-commit-id",
		format,
		"-r",
		"-z",
		"--find-renames",
		"--diff-merges=first-parent",
		hash,
	];
}

export async function readWorkspaceCommit(
	workspacePath: string,
	hash: string,
	signal?: AbortSignal,
): Promise<WorkspaceCommitDetail | undefined> {
	if (!/^[0-9a-f]{40}$/i.test(hash)) return undefined;
	const root = await findGitRoot(workspacePath);
	if (!root) return undefined;
	const run = (...args: string[]) => runGit(root, args, { signal });
	const [metadataResult, statusResult, numstatResult, upstreamResult] =
		await Promise.all([
			run("show", "-s", ...commitLogArgs, hash),
			run(...commitDiffTreeArgs("--name-status", hash)),
			run(...commitDiffTreeArgs("--numstat", hash)),
			run("merge-base", "--is-ancestor", hash, "@{upstream}"),
		]);
	if (metadataResult.code !== 0 || statusResult.code !== 0 || numstatResult.code !== 0)
		return undefined;
	const commit = parseCommitLog(
		gitText(metadataResult.stdout),
		commitPushSet(
			{
				code: upstreamResult.code,
				stdout: gitText(upstreamResult.stdout),
				stderr: gitText(upstreamResult.stderr),
			},
			hash,
		),
	)[0];
	if (!commit) return undefined;
	return {
		changes: addNumStats(
			parseNameStatus(gitText(statusResult.stdout)),
			gitText(numstatResult.stdout),
		),
		commit,
	};
}

export async function readWorkspaceHistory(
	workspacePath: string,
	offset: number,
): Promise<WorkspaceCommit[]> {
	if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) return [];
	const root = await findGitRoot(workspacePath);
	if (!root) return [];
	const [logResult, upstreamResult] = await Promise.all([
		git(
			root,
			"log",
			"-n",
			String(workspaceReviewHistoryPageSize),
			`--skip=${offset}`,
			...commitLogArgs,
		),
		git(
			root,
			"rev-list",
			`--max-count=${workspaceReviewHistoryPageSize}`,
			`--skip=${offset}`,
			"@{upstream}..HEAD",
		),
	]);
	return logResult.code === 0
		? parseCommitLog(logResult.stdout, unpushedHashes(upstreamResult))
		: [];
}

export function parseCommitLog(
	output: string,
	unpushed?: ReadonlySet<string>,
): WorkspaceCommit[] {
	const commits: WorkspaceCommit[] = [];
	for (const rawRecord of output.split("\x1e")) {
		const record = rawRecord.replace(/^\n+|\n+$/g, "");
		if (!record) continue;
		const [hash, shortHash, author, authoredAt, subject, tags = ""] =
			record.split("\x1f");
		if (!hash || !shortHash || !authoredAt) continue;
		commits.push({
			author,
			authoredAt,
			hash,
			pushed: unpushed ? !unpushed.has(hash) : null,
			shortHash,
			subject,
			tags: tags ? tags.replace(/^tag: /, "").split(", tag: ") : [],
		});
	}
	return commits;
}

export function parsePorcelainStatus(output: string): WorkspaceFileChange[] {
	// A path deleted from the index and recreated in the worktree is listed
	// twice; the file tree needs one row per path, so the staged entry wins.
	const changes = new Map<string, WorkspaceFileChange>();
	for (const { code, path } of parsePorcelainEntries(output)) {
		if (!changes.has(path))
			changes.set(path, {
				additions: 0,
				deletions: 0,
				path,
				status: statusFromCode(code),
			});
	}
	return [...changes.values()];
}

function parsePorcelainCount(output: string): number {
	let count = 0;
	for (const record of output.split("\0")) {
		if (record) count += 1;
	}
	return count;
}

function parsePorcelainEntries(output: string): Array<{
	code: string;
	path: string;
	sourcePath?: string;
}> {
	const records = output.split("\0");
	const entries = [];
	for (let index = 0; index < records.length; index++) {
		const record = records[index];
		if (!record || record.length < 4) continue;
		const code = record.slice(0, 2);
		const renamed = code.includes("R") || code.includes("C");
		entries.push({
			code,
			path: record.slice(3),
			sourcePath: renamed ? records[++index] : undefined,
		});
	}
	return entries;
}

export function parseNameStatus(output: string): WorkspaceFileChange[] {
	const records = output.split("\0");
	const changes: WorkspaceFileChange[] = [];
	for (let index = 0; index < records.length; index++) {
		const code = records[index];
		if (!code) continue;
		const renamed = code.startsWith("R") || code.startsWith("C");
		const firstPath = records[++index];
		const path = renamed ? records[++index] : firstPath;
		if (!path) continue;
		changes.push({
			additions: 0,
			deletions: 0,
			path,
			status: statusFromCode(code),
		});
	}
	return changes;
}

function addNumStats(
	changes: readonly WorkspaceFileChange[],
	output: string,
): WorkspaceFileChange[] {
	const records = output.split("\0");
	const stats = new Map<string, { additions: number; deletions: number }>();
	for (let index = 0; index < records.length; index++) {
		const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(records[index]);
		if (!match) continue;
		let path = match[3];
		if (!path) {
			index += 2; // A rename has separate old and new path records.
			path = records[index]!;
		}
		stats.set(path, {
			additions: Number(match[1]) || 0,
			deletions: Number(match[2]) || 0,
		});
	}
	return changes.map((change) => ({ ...change, ...stats.get(change.path) }));
}

function statusFromCode(code: string): WorkspaceFileStatus {
	if (code === "??") return "untracked";
	if (code.includes("R") || code.includes("C")) return "renamed";
	if (code.includes("D")) return "deleted";
	if (code.includes("A")) return "added";
	return "modified";
}

function hash(value: string): string {
	return new Bun.CryptoHasher("sha256").update(value).digest("hex");
}

function commitPushSet(result: GitResult, hash: string): ReadonlySet<string> | undefined {
	if (result.code === 0) return new Set();
	if (result.code === 1) return new Set([hash]);
	return undefined;
}

function unpushedHashes(result: GitResult): ReadonlySet<string> | undefined {
	if (result.code !== 0) return undefined;
	const hashes = new Set(result.stdout.split("\n"));
	hashes.delete("");
	return hashes;
}

function assertGit(result: GitResult, action: string): void {
	if (result.code !== 0)
		throw new Error(`Unable to ${action}: ${result.stderr.trim()}`);
}

async function git(cwd: string, ...args: string[]): Promise<GitResult> {
	const output = await runGit(cwd, args);
	return {
		code: output.code,
		stderr: gitText(output.stderr),
		stdout: gitText(output.stdout),
	};
}
