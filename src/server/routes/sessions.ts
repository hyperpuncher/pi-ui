import { realpath, stat } from "node:fs/promises";
import { join } from "node:path";

import type { SessionTransitionResult } from "#src/agent/session-transition-controller.ts";
import {
	readActionSignals,
	requiredString,
	stringField,
} from "#src/server/action-input.ts";
import { datastarResponse, errorResponse } from "#src/server/datastar.ts";
import { htmlPageDocument, htmlPageSecurityPolicy } from "#src/server/html-page-store.ts";
import { RouteError, type RouteMap } from "#src/server/route.ts";
import { requireHost, type RouteContext } from "#src/server/routes/context.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";
import { persistPinnedSessions } from "#src/server/routes/session-sidebar.ts";
import { clientScripts } from "#src/ui/client-scripts.ts";
import { renderSessionPickerContent } from "#src/ui/pickers.tsx";
import { BoundedCache } from "#src/ui/render-cache.ts";
import { expandHomePath } from "#src/utils/workspace.ts";

export const sessionRoutes = {
	[endpoints.sessionsNew]: {
		POST: async (_request, context) =>
			sessionTransitionResponse(await requireHost(context).newSession()),
	},
	[endpoints.sessionsNewTemporary]: {
		POST: async (_request, context) =>
			sessionTransitionResponse(await requireHost(context).newTemporarySession()),
	},
	[endpoints.sessionsSearch]: {
		POST: async (request, context) => {
			const signals = await readActionSignals(request);
			const query = stringField(signals, "sessionSearch");
			const trimmed = query.trim();
			const elements = renderSessionPickerContent(
				{
					activityText: context.store.activityText,
					currentSessionPath: context.store.currentSessionPath,
					sessions: trimmed
						? context.store.searchSessions(query)
						: context.store.sessions,
					sessionsHasMore: trimmed ? false : context.store.sessionsHasMore,
				},
				query,
			);
			return datastarResponse([
				{ type: "elements", elements },
				...(signals.openDialog === true
					? [
							{ type: "signals" as const, signals: { sessionSearch: "" } },
							{
								type: "script" as const,
								script: clientScripts.showSessionDialog,
							},
						]
					: []),
			]);
		},
	},
	[endpoints.sessionsMore]: {
		POST: (_request, context) => {
			context.store.loadMoreSessions();
			return datastarResponse([
				{ type: "script", script: clientScripts.refreshOpenSessionPicker },
			]);
		},
	},
	[endpoints.sessionsPage]: {
		GET: (_request, context, url) => {
			const html = context.resources.htmlPages.get(
				url.searchParams.get("id") ?? "",
			);
			if (html === undefined) throw new RouteError(404, "Page not found.");
			return new Response(
				htmlPageDocument(
					html,
					context.store.theme === "system" ? "light dark" : context.store.theme,
				),
				{
					headers: {
						"cache-control": "no-cache",
						"content-type": "text/html; charset=utf-8",
						"content-security-policy": htmlPageSecurityPolicy,
						"referrer-policy": "no-referrer",
						"x-content-type-options": "nosniff",
					},
				},
			);
		},
	},
	[endpoints.sessionsImage]: {
		GET: async (_request, context, url) => {
			const id = url.searchParams.get("id") ?? "";
			const image = context.resources.sessionImages.get(id);
			if (!image) throw new RouteError(404, "Session image not found.");
			if (!url.searchParams.has("thumb")) {
				return new Response(image.data, {
					headers: {
						"cache-control": "private, max-age=3600",
						"content-type": image.mimeType,
						"x-content-type-options": "nosniff",
					},
				});
			}
			const thumbnail = await context.resources.sessionImages.getThumbnail(id);
			// Unresizable sources (tiny, animated, exotic) fall back to full.
			const body: { data: BodyInit; mimeType: string } = thumbnail ?? {
				data: image.data,
				mimeType: image.mimeType,
			};
			return new Response(body.data, {
				headers: {
					"cache-control": "private, max-age=3600",
					"content-type": body.mimeType,
					"x-content-type-options": "nosniff",
				},
			});
		},
	},
	[endpoints.sessionsFavicon]: {
		GET: async (_request, context, url) => {
			const cwd = url.searchParams.get("cwd");
			const knownWorkspace = context.store
				.getSessionCatalog()
				.some((candidate) => candidate.cwd === cwd);
			if (!cwd || !knownWorkspace) return folderIconResponse();

			const favicon = await readWorkspaceFavicon(cwd);
			return favicon
				? new Response(favicon, { headers: faviconHeaders(favicon.type) })
				: folderIconResponse();
		},
	},
	[endpoints.sessionsBackgroundAbort]: {
		POST: async (request, context) => {
			const path = requiredString(
				await readActionSignals(request),
				"backgroundSessionPath",
			);
			if (!(await requireHost(context).abortBackgroundSession(path))) {
				throw new RouteError(409, "Background session could not be aborted.");
			}
			return datastarResponse([
				{ type: "signals", signals: { backgroundSessionPath: "" } },
				{ type: "script", script: clientScripts.refreshOpenSessionPicker },
			]);
		},
	},
	[endpoints.sessionsRename]: {
		POST: async (request, context) => {
			const signals = await readActionSignals(request);
			const path = requiredString(signals, "sessionRenamePath");
			const title = requiredString(signals, "sessionRenameTitle");
			if (!(await requireHost(context).renameSession(path, title))) {
				throw new RouteError(409, "Session could not be renamed.");
			}
			return datastarResponse([
				{
					type: "signals",
					signals: { sessionRenamePath: "", sessionRenameTitle: "" },
				},
				{ type: "script", script: clientScripts.refreshOpenSessionPicker },
			]);
		},
	},
	[endpoints.sessionsDelete]: {
		POST: async (request, context) => {
			const path = requiredString(
				await readActionSignals(request),
				"sessionDeletePath",
			);
			if (!(await requireHost(context).deleteSession(path))) {
				throw new RouteError(409, "Session could not be deleted.");
			}
			if (context.store.pinnedSessionPaths.includes(path)) {
				await persistPinnedSessions(
					context,
					context.store.pinnedSessionPaths.filter(
						(candidate) => candidate !== path,
					),
				);
			}
			return datastarResponse([
				{
					type: "signals",
					signals: { sessionDeletePath: "", sessionDeleteTitle: "" },
				},
				{ type: "script", script: clientScripts.focusSessionPicker },
				{ type: "script", script: clientScripts.refreshOpenSessionPicker },
			]);
		},
	},
	[endpoints.sessionsResume]: {
		POST: async (request, context) => {
			const path = requiredString(
				await readActionSignals(request),
				"sessionPath",
			).trim();
			return sessionTransitionResponse(
				await requireHost(context).resumeSession(path),
			);
		},
	},
	[endpoints.sessionsPrevious]: {
		POST: async (_request, context) => {
			const path = context.store.previousSessionPath;
			// The shortcut is a no-op until a persisted session has been switched away from.
			if (!path) return datastarResponse();
			return sessionTransitionResponse(
				await requireHost(context).resumeSession(path),
			);
		},
	},
	[endpoints.sessionsFork]: {
		POST: async (request, context) => {
			const sessionPath =
				stringField(await readActionSignals(request), "sessionPath").trim() ||
				undefined;
			return sessionTransitionResponse(
				await requireHost(context).forkSession(sessionPath),
			);
		},
	},
	[endpoints.sessionsForkToWorkspace]: {
		POST: async (request, context) => {
			const signals = await readActionSignals(request);
			const requestedPath = requiredString(signals, "workspacePath").trim();
			const sessionPath = stringField(signals, "sessionPath").trim() || undefined;
			const workspacePath = await realpath(expandHomePath(requestedPath));
			if (!(await stat(workspacePath)).isDirectory()) {
				throw new RouteError(422, "Workspace is not a directory.");
			}
			return sessionTransitionResponse(
				await requireHost(context).forkSessionToWorkspace(
					workspacePath,
					sessionPath,
				),
			);
		},
	},
} satisfies RouteMap<RouteContext>;

const FAVICON_DIRECTORIES = [
	"",
	"public",
	"static",
	"site",
	"site/public",
	"site/static",
	"app",
	"src/app",
] as const;
const FAVICON_EXTENSIONS = ["ico", "svg", "png"] as const;

const FAVICON_CANDIDATES = FAVICON_DIRECTORIES.flatMap((directory) =>
	FAVICON_EXTENSIONS.map((extension) => join(directory, `favicon.${extension}`)),
);
const faviconPathCache = new BoundedCache<string, string>(200);

const FOLDER_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24"><style>:root{color:#737373}@media(prefers-color-scheme:dark){:root{color:#a1a1aa}}</style><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>`;

async function readWorkspaceFavicon(cwd: string): Promise<Bun.BunFile | undefined> {
	const cachedPath = faviconPathCache.get(cwd);
	if (cachedPath) {
		const cachedFile = Bun.file(cachedPath);
		if (await cachedFile.exists()) return cachedFile;
		faviconPathCache.delete(cwd);
	}
	const paths = FAVICON_CANDIDATES.map((candidate) => join(cwd, candidate));
	const files = paths.map((path) => Bun.file(path));
	const exists = await Promise.all(files.map((file) => file.exists()));
	const index = exists.indexOf(true);
	if (index < 0) return undefined;
	faviconPathCache.set(cwd, paths[index]!);
	return files[index];
}

function faviconHeaders(contentType: string): HeadersInit {
	return {
		"cache-control": "private, max-age=300",
		"content-type": contentType,
		"x-content-type-options": "nosniff",
	};
}

function folderIconResponse(): Response {
	return new Response(FOLDER_ICON, {
		headers: faviconHeaders("image/svg+xml; charset=utf-8"),
	});
}

export function sessionTransitionResponse(result: SessionTransitionResult): Response {
	switch (result.status) {
		case "success":
			return datastarResponse();
		case "busy":
			return errorResponse(409, "A session transition is already running.");
		case "cancelled":
			return errorResponse(422, "Session transition was cancelled.");
		case "error":
			return errorResponse(500, "Session transition failed.");
	}
}
