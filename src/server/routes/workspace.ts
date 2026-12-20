import { basename, dirname, extname, isAbsolute, join } from "node:path";

import { bool, lit, obj, str, union } from "@earendil-works/pi-schema";

import {
	compileSignalValidator,
	datastarResponse,
	nonEmptyString,
	optionalSignalString,
	readSignals,
	signalSchema,
	signalsResponse,
} from "#src/server/datastar.ts";
import { canRevealFiles, revealFile } from "#src/server/file-manager.ts";
import {
	createGitBranch,
	createGitWorktree,
	defaultWorktreeBase,
	deleteGitBranch,
	GitWorktreeError,
	ignoredWorktreePaths,
	inspectGitWorktrees,
	removeGitWorktree,
	switchGitBranch,
} from "#src/server/git-worktrees.ts";
import { RouteError, type RouteMap } from "#src/server/route.ts";
import type { RouteContext } from "#src/server/routes/context.ts";
import { endpoints, filePreviewUrl } from "#src/server/routes/endpoints.ts";
import {
	createWorkspaceEntry,
	listWorkspaceFiles,
	moveWorkspaceEntry,
	readWorkspaceFile,
	removeWorkspaceEntry,
	resolveFile,
	resolvePath,
	WorkspaceFileError,
	workspaceFilePreview,
	writeWorkspaceFile,
} from "#src/server/workspace-files.ts";
import { findGitRoot } from "#src/server/workspace-review.ts";
import { browseWorkspaceDirectories } from "#src/server/workspace-search.ts";
import { clientScripts } from "#src/ui/client-scripts.ts";
import { renderMarkdownFinal } from "#src/ui/markdown.tsx";
import {
	renderWorkspaceBrowserContent,
	renderWorkspaceBrowserError,
	renderWorkspacePickerRecent,
} from "#src/ui/pickers.tsx";
import {
	renderWorktreeDialogContent,
	renderWorktreeIgnoredPaths,
} from "#src/ui/worktree-dialog.tsx";
import { isRecord, isString } from "#src/utils/type-guards.ts";

const workspaceSearchSignals = signalSchema({ workspaceDraft: str() });
const workspaceBrowseSignals = compileSignalValidator(
	union([
		obj({ mode: lit("recent") }, { open: true }),
		obj(
			{
				mode: optionalSignalString,
				query: optionalSignalString,
				showHidden: bool(),
				workspacePath: str(),
			},
			{ open: true },
		),
	]),
);
const workspaceCreateFolderSignals = signalSchema({
	folderName: str(),
	showHidden: bool(),
	workspacePath: nonEmptyString,
});
const workspaceOpenSignals = signalSchema({ workspacePath: nonEmptyString });
const branchSignals = signalSchema({ branch: nonEmptyString });
const worktreeRemovePreviewSignals = signalSchema({ path: nonEmptyString });
const worktreeRemoveSignals = signalSchema({
	path: nonEmptyString,
	revision: nonEmptyString,
});
const worktreeCreateSignals = signalSchema({
	base: nonEmptyString,
	branch: nonEmptyString,
});

export const workspaceRoutes = {
	[endpoints.workspaceSearch]: {
		POST: async (request, context) => {
			const { workspaceDraft } = await readSignals(request, workspaceSearchSignals);
			await context.renderer.setWorkspaceSearch(workspaceDraft);
			return datastarResponse();
		},
	},
	[endpoints.workspaceBrowse]: {
		GET: async (request, context) => {
			const signals = await readSignals(request, workspaceBrowseSignals);
			if (!("workspacePath" in signals)) {
				return datastarResponse([
					{
						type: "elements",
						elements: renderWorkspacePickerRecent(context.store),
					},
					{
						type: "signals",
						signals: {
							_workspaceFolderCreating: false,
							_workspaceFolderName: "",
							_workspaceFolderError: "",
							workspaceDraft: "",
						},
					},
				]);
			}
			const value = signals.workspacePath;
			const showHidden = signals.showHidden;
			const query = signals.query || undefined;
			const listing = await browseWorkspaceDirectories(
				context.store.workspacePath,
				value,
				showHidden,
			).catch(() => undefined);
			return workspaceBrowserResponse(
				listing,
				value,
				context.store.workspacePath,
				query,
			);
		},
	},
	[endpoints.workspaceCreateFolder]: {
		POST: async (request, context) => {
			const signals = await readSignals(request, workspaceCreateFolderSignals);
			const parent = signals.workspacePath;
			const name = signals.folderName.trim();
			const showHidden = signals.showHidden;
			if (!name || name === "." || name === ".." || /[/\\\0]/.test(name)) {
				return signalsResponse({
					_workspaceFolderError: "Enter a folder name without slashes.",
				});
			}
			try {
				await createWorkspaceEntry(parent, name, "folder");
			} catch (cause) {
				return signalsResponse({
					_workspaceFolderError:
						cause instanceof WorkspaceFileError
							? cause.message
							: "Could not create the folder.",
				});
			}
			const listing = await browseWorkspaceDirectories(
				context.store.workspacePath,
				join(parent, name),
				showHidden,
			);
			return workspaceBrowserResponse(
				listing,
				join(parent, name),
				context.store.workspacePath,
			);
		},
	},
	[endpoints.workspaceFiles]: {
		GET: async (_request, context) => {
			const workspacePath = context.store.workspacePath;
			const includeHiddenDirectories = Boolean(await findGitRoot(workspacePath));
			const openFile = context.store.workspaceState.file(workspacePath);
			return Response.json(
				{
					...(openFile ? { openFile } : {}),
					paths: await listWorkspaceFiles(workspacePath, {
						includeHiddenDirectories,
					}),
					workspacePath,
				},
				{ headers: { "cache-control": "no-store" } },
			);
		},
	},
	[endpoints.workspaceFileReveal]: {
		GET: (request, context) =>
			Response.json(
				{ available: canRevealFiles(request, context.clientAddress) },
				{ headers: { "cache-control": "no-store" } },
			),
		POST: async (request, context) => {
			if (
				!canRevealFiles(request, context.clientAddress) ||
				request.headers.get("origin") !== new URL(request.url).origin
			) {
				throw new RouteError(
					403,
					"The file manager is only available for local connections.",
				);
			}
			const value: unknown = await request.json();
			if (!isRecord(value) || !isString(value.path))
				throw new RouteError(400, "Invalid file path.");
			const { path, info } = await resolvePath(
				context.store.workspacePath,
				value.path,
			);
			if (!info.isFile() && !info.isDirectory())
				throw new RouteError(400, "Not a file or folder.");
			try {
				await revealFile(path, info.isDirectory());
			} catch {
				throw new RouteError(503, "Could not open the file manager.");
			}
			return Response.json({ path: value.path });
		},
	},
	[endpoints.workspaceFileEntry]: {
		POST: async (request, context) => {
			const value: unknown = await request.json();
			if (
				!isRecord(value) ||
				!isString(value.path) ||
				(value.kind !== "file" && value.kind !== "folder")
			)
				throw new RouteError(400, "Invalid workspace entry.");
			const { kind, path } = value;
			const created = await createWorkspaceEntry(
				context.store.workspacePath,
				path,
				kind,
			);
			void context.store.refreshWorkspace?.({ treeChanged: true });
			return workspaceFileResponse(created);
		},
		PATCH: async (request, context) => {
			const value: unknown = await request.json();
			if (!isRecord(value) || !isString(value.path) || !isString(value.destination))
				throw new RouteError(400, "Invalid workspace entry move.");
			const { destination, path } = value;
			const workspacePath = context.store.workspacePath;
			const moved = await moveWorkspaceEntry(workspacePath, path, destination);
			const openFile = context.store.workspaceState.file(workspacePath);
			if (isWithinPath(openFile, path)) {
				context.store.workspaceState.setFile(
					workspacePath,
					`${moved.path}${openFile.slice(path.length)}`,
				);
			}
			void context.store.refreshWorkspace?.({ treeChanged: true });
			return workspaceFileResponse(moved);
		},
		DELETE: async (request, context) => {
			const value: unknown = await request.json();
			if (!isRecord(value) || !isString(value.path)) {
				throw new RouteError(400, "Invalid workspace entry deletion.");
			}
			const { path } = value;
			const workspacePath = context.store.workspacePath;
			await removeWorkspaceEntry(workspacePath, path);
			if (isWithinPath(context.store.workspaceState.file(workspacePath), path)) {
				context.store.workspaceState.setFile(workspacePath);
			}
			void context.store.refreshWorkspace?.({ treeChanged: true });
			return workspaceFileResponse({ path });
		},
	},
	[endpoints.workspaceFileContent]: {
		GET: async (request, context, url) => {
			const params = url.searchParams;
			const filePath = params.get("path") ?? "";
			if (params.get("download") === "1") {
				const { path } = await resolveFile(context.store.workspacePath, filePath);
				const file = Bun.file(path);
				return new Response(file, {
					headers: {
						"content-type": [".ts", ".tsx", ".mts", ".cts"].includes(
							extname(path).toLowerCase(),
						)
							? "text/plain; charset=utf-8"
							: file.type,
						"content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(basename(filePath))}`,
						"x-content-type-options": "nosniff",
						"cache-control": "no-store",
					},
				});
			}
			if (params.get("preview") === "1") {
				const { path, size } = await resolveFile(
					context.store.workspacePath,
					filePath,
				);
				const file = Bun.file(path);
				const preview = workspaceFilePreview(file.type);
				if (!preview || preview.kind === "html" || preview.kind === "markdown") {
					throw new RouteError(415, "This file cannot be previewed.");
				}
				return previewFileResponse(file, filePath, size, preview.mimeType);
			}
			return workspaceFileViewResponse(context, request, filePath);
		},
		PUT: async (request, context) => {
			const value: unknown = await request.json();
			if (
				!isRecord(value) ||
				!isString(value.path) ||
				!isString(value.contents) ||
				!isString(value.revision)
			) {
				throw new RouteError(400, "Invalid workspace file update.");
			}
			const { path, contents, revision } = value;
			const file = await writeWorkspaceFile(
				context.store.workspacePath,
				path,
				contents,
				revision,
			);
			void context.store.refreshWorkspace?.({ treeChanged: false });
			return workspaceFileViewResponse(context, request, path, file);
		},
	},
	[endpoints.workspaceOpen]: {
		POST: async (request, context) => {
			const { workspacePath: path } = await readSignals(
				request,
				workspaceOpenSignals,
			);
			if (!(await context.openWorkspace(path))) {
				throw new RouteError(422, "Workspace transition failed.");
			}
			return datastarResponse();
		},
	},
	[endpoints.worktrees]: {
		GET: async (_request, context) => await worktreeDialogResponse(context, true),
	},
	[endpoints.branchSwitch]: {
		POST: (request, context) =>
			worktreeAction(async () => {
				const { branch } = await readSignals(request, branchSignals);
				await switchGitBranch(context.store.workspacePath, branch);
				return closeWorktreeDialog();
			}),
	},
	[endpoints.branchCreate]: {
		POST: (request, context) =>
			worktreeAction(async () => {
				const { branch } = await readSignals(request, branchSignals);
				await createGitBranch(context.store.workspacePath, branch);
				return closeWorktreeDialog();
			}),
	},
	[endpoints.branchDelete]: {
		POST: (request, context) =>
			worktreeAction(async () => {
				const { branch } = await readSignals(request, branchSignals);
				await deleteGitBranch(context.store.workspacePath, branch);
				return await worktreeDialogResponse(context);
			}),
	},
	[endpoints.worktreeRemove]: {
		GET: (request, context) =>
			worktreeAction(async () => {
				const { path } = await readSignals(request, worktreeRemovePreviewSignals);
				const { target } = await removableWorktree(context, path);
				return await worktreeRemovalPreview(target.path);
			}, "_worktreeRemoveError"),
		POST: (request, context) =>
			worktreeAction(async () => {
				const { path, revision } = await readSignals(
					request,
					worktreeRemoveSignals,
				);
				const { projectRoot, target } = await removableWorktree(context, path);
				try {
					await removeGitWorktree(projectRoot, target.path, revision);
				} catch (error) {
					if (!(error instanceof GitWorktreeError)) throw error;
					return await worktreeRemovalPreview(target.path, error.message);
				}
				const worktrees = await inspectGitWorktrees(context.store.workspacePath);
				return datastarResponse([
					{
						type: "elements",
						elements: renderWorktreeDialogContent(worktrees),
					},
					{
						type: "signals",
						signals: { _worktreeRemovePath: "" },
					},
				]);
			}, "_worktreeRemoveError"),
	},
	[endpoints.worktreeCreate]: {
		POST: (request, context) =>
			worktreeAction(async () => {
				const { base, branch } = await readSignals(
					request,
					worktreeCreateSignals,
				);
				const workspacePath = context.store.workspacePath;
				const created = await createGitWorktree(workspacePath, branch, base);
				if (!(await context.openWorkspace(created.sessionPath))) {
					// Roll back the new branch only when opening its checkout failed.
					await removeGitWorktree(created.projectRoot, created.path)
						.then(() => deleteGitBranch(created.projectRoot, created.branch))
						.catch(() => {});
					return signalsResponse({
						_worktreeError: "Could not open the new worktree.",
					});
				}
				return closeWorktreeDialog();
			}),
	},
} satisfies RouteMap<RouteContext>;

async function removableWorktree(context: RouteContext, path: string) {
	const mentioned = await inspectGitWorktrees(context.store.workspacePath);
	const target = mentioned?.worktrees.find((worktree) => worktree.path === path);
	if (!mentioned || !target || target.current || target.path === mentioned.projectRoot)
		throw new GitWorktreeError("This checkout cannot be removed.");
	if (!context.resources.host)
		throw new GitWorktreeError(
			"Session runtime unavailable. Cannot remove the checkout.",
		);
	if (await context.resources.host.hasRunningSessionInWorktree(target.path))
		throw new GitWorktreeError(
			"A session is running in this checkout. Wait for it to finish before removing the checkout.",
		);
	return { projectRoot: mentioned.projectRoot, target };
}

async function worktreeRemovalPreview(path: string, error = ""): Promise<Response> {
	const { paths, revision } = await ignoredWorktreePaths(path);
	return datastarResponse([
		{ type: "elements", elements: renderWorktreeIgnoredPaths(paths) },
		{
			type: "signals",
			signals: {
				_worktreeRemoveReady: true,
				_worktreeRemoveCount: paths.length,
				_worktreeRemoveRevision: revision,
				_worktreeRemoveError: error,
			},
		},
	]);
}

async function worktreeDialogResponse(
	context: RouteContext,
	reset = false,
): Promise<Response> {
	const worktrees = await inspectGitWorktrees(context.store.workspacePath);
	// Recompute the base on every refresh so a deleted branch cannot stay selected.
	const baseSignals = {
		_worktreeBase: defaultWorktreeBase(worktrees),
		_worktreeError: "",
	};
	const resetSignals = {
		_worktreeBranch: "",
		_branchName: "",
		_worktreeCreating: false,
		_worktreeTab: "branches",
	};
	const signals = reset ? { ...baseSignals, ...resetSignals } : baseSignals;
	return datastarResponse([
		{ type: "signals", signals },
		{ type: "elements", elements: renderWorktreeDialogContent(worktrees) },
	]);
}

function workspaceBrowserResponse(
	listing: Awaited<ReturnType<typeof browseWorkspaceDirectories>> | undefined,
	requestedPath: string,
	fallbackHome: string,
	query?: string,
): Response {
	const baseSignals = {
		_workspaceFolderCreating: false,
		_workspaceFolderName: "",
		_workspaceFolderError: "",
	};
	const signals =
		query === undefined ? { ...baseSignals, workspaceDraft: "" } : baseSignals;
	return datastarResponse([
		{
			type: "elements",
			elements: listing
				? renderWorkspaceBrowserContent(listing, query ?? "")
				: renderWorkspaceBrowserError(requestedPath, fallbackHome),
		},
		{ type: "signals", signals },
	]);
}

function closeWorktreeDialog(): Response {
	return datastarResponse([
		{ type: "script", script: clientScripts.closeWorktreePicker },
	]);
}

/** Surfaces a git failure as the dialog's inline error; anything else propagates. */
async function worktreeAction(
	run: () => Promise<Response>,
	errorSignal = "_worktreeError",
): Promise<Response> {
	try {
		return await run();
	} catch (error) {
		if (!(error instanceof GitWorktreeError)) throw error;
		return signalsResponse({ [errorSignal]: error.message });
	}
}

function isWithinPath(target: string | undefined, entryPath: string): target is string {
	return target === entryPath || target?.startsWith(`${entryPath}/`) === true;
}

function workspaceFileResponse<Value>(value: Value): Response {
	return Response.json(value, {
		headers: { "cache-control": "no-store" },
	});
}

async function workspaceFileViewResponse(
	context: RouteContext,
	request: Request,
	filePath: string,
	file?: Awaited<ReturnType<typeof readWorkspaceFile>>,
): Promise<Response> {
	const knownRevision = request.headers.get("if-none-match");
	if (!file && knownRevision) {
		const candidate = await readWorkspaceFile(context.store.workspacePath, filePath);
		if ("resolvedPath" in candidate) context.watchOpenFile?.(candidate.resolvedPath);
		if ("revision" in candidate && candidate.revision === knownRevision) {
			return new Response(null, {
				status: 304,
				headers: { "cache-control": "no-store", etag: candidate.revision },
			});
		}
		file = candidate;
	}
	file ??= await readWorkspaceFile(context.store.workspacePath, filePath);
	if ("resolvedPath" in file) context.watchOpenFile?.(file.resolvedPath);
	if (!isAbsolute(file.path)) {
		context.store.workspaceState.setFile(context.store.workspacePath, file.path);
	}
	if (!("preview" in file) || !file.preview) return workspaceFileResponse(file);
	if (file.preview.kind === "markdown") {
		if (!("contents" in file))
			throw new RouteError(415, "This file cannot be previewed.");
		const html = renderMarkdownFinal(file.contents, {
			cacheKey: `file:${file.resolvedPath}`,
			localImageBase: dirname(file.resolvedPath),
		});
		return workspaceFileResponse({ ...file, preview: { ...file.preview, html } });
	}
	const url =
		file.preview.kind === "html"
			? filePreviewUrl(file.resolvedPath)
			: `${endpoints.workspaceFileContent}?path=${encodeURIComponent(file.path)}&preview=1`;
	return workspaceFileResponse({ ...file, preview: { ...file.preview, url } });
}

function previewFileResponse(
	file: Bun.BunFile,
	filePath: string,
	size: number,
	mimeType: string,
): Response {
	const headers = new Headers({
		"cache-control": "no-store",
		"content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(basename(filePath))}`,
		"content-type": mimeType,
		"content-length": String(size),
		"x-content-type-options": "nosniff",
	});
	if (mimeType === "image/svg+xml") {
		headers.set(
			"content-security-policy",
			"sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
		);
	}
	return new Response(file, { headers });
}
