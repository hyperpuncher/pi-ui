import { realpath, stat } from "node:fs/promises";

import { bool, opt, str } from "@earendil-works/pi-schema";

import type { SessionTransitionResult } from "#src/agent/session-transition-controller.ts";
import {
	datastarResponse,
	errorResponse,
	nonEmptyString,
	optionalSignalString,
	readSignals,
	signalSchema,
} from "#src/server/datastar.ts";
import { htmlPageDocument, htmlPageSecurityPolicy } from "#src/server/html-page-store.ts";
import { RouteError, type RouteMap } from "#src/server/route.ts";
import { requireHost, type RouteContext } from "#src/server/routes/context.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";
import { persistPinnedSessions } from "#src/server/routes/session-sidebar.ts";
import {
	readWorkspaceFavicon,
	specialWorkspaceIcon,
	WORKSPACE_FAVICON_MAX_AGE_SECONDS,
	type WorkspaceIconName,
} from "#src/server/workspace-favicon.ts";
import { sessionWorkspacePageSize } from "#src/session-sidebar-types.ts";
import { clientScripts } from "#src/ui/client-scripts.ts";
import icons from "#src/ui/icons.json";
import { renderSessionPickerContent } from "#src/ui/pickers.tsx";
import { expandHomePath } from "#src/utils/workspace.ts";

const sessionSearchSignals = signalSchema({
	openDialog: opt(bool()),
	sessionSearch: str(),
});
const sessionMoreSignals = signalSchema({ groupId: optionalSignalString });
const backgroundAbortSignals = signalSchema({ backgroundSessionPath: nonEmptyString });
const sessionRenameSignals = signalSchema({
	sessionRenamePath: nonEmptyString,
	sessionRenameTitle: nonEmptyString,
});
const sessionPathSignals = signalSchema({ sessionPath: str() });
const requiredSessionPathSignals = signalSchema({ sessionPath: nonEmptyString });
const sessionDeleteSignals = signalSchema({ sessionDeletePath: nonEmptyString });
const sessionForkToWorkspaceSignals = signalSchema({
	sessionPath: str(),
	workspacePath: nonEmptyString,
});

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
			const signals = await readSignals(request, sessionSearchSignals);
			const query = signals.sessionSearch;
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
		POST: async (request, context) => {
			const signals = request.headers.get("content-type")?.includes("json")
				? await readSignals(request, sessionMoreSignals)
				: {};
			const groupId = signals.groupId?.trim();
			if (groupId) {
				context.store.loadMoreWorkspaceSessions(
					groupId,
					sessionWorkspacePageSize(groupId),
				);
				return datastarResponse();
			}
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
			const fallback: WorkspaceIconName =
				url.searchParams.get("open") === "1" ? "folder-open" : "folder";
			const cwd = url.searchParams.get("cwd");
			if (!cwd) return workspaceIconResponse(fallback);

			const specialIcon = specialWorkspaceIcon(cwd);
			if (specialIcon) return workspaceIconResponse(specialIcon);

			const knownWorkspace = context.store
				.getSessionCatalog()
				.some((candidate) => candidate.cwd === cwd);
			if (!knownWorkspace) return workspaceIconResponse(fallback);

			const favicon = await readWorkspaceFavicon(cwd);
			return favicon
				? new Response(favicon, { headers: faviconHeaders(favicon.type) })
				: workspaceIconResponse(fallback);
		},
	},
	[endpoints.sessionsBackgroundAbort]: {
		POST: async (request, context) => {
			const { backgroundSessionPath: path } = await readSignals(
				request,
				backgroundAbortSignals,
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
			const { sessionRenamePath: path, sessionRenameTitle: title } =
				await readSignals(request, sessionRenameSignals);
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
	[endpoints.sessionsRegenerateTitle]: {
		POST: async (request, context) => {
			const sessionPath =
				(await readSignals(request, sessionPathSignals)).sessionPath.trim() ||
				undefined;
			if (!(await requireHost(context).regenerateSessionTitle(sessionPath))) {
				throw new RouteError(409, "Session title could not be regenerated.");
			}
			return datastarResponse([
				{ type: "script", script: clientScripts.refreshOpenSessionPicker },
			]);
		},
	},
	[endpoints.sessionsDelete]: {
		POST: async (request, context) => {
			const { sessionDeletePath: path } = await readSignals(
				request,
				sessionDeleteSignals,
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
			const path = (
				await readSignals(request, requiredSessionPathSignals)
			).sessionPath.trim();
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
				(await readSignals(request, sessionPathSignals)).sessionPath.trim() ||
				undefined;
			return sessionTransitionResponse(
				await requireHost(context).forkSession(sessionPath),
			);
		},
	},
	[endpoints.sessionsForkToWorkspace]: {
		POST: async (request, context) => {
			const signals = await readSignals(request, sessionForkToWorkspaceSignals);
			const requestedPath = signals.workspacePath.trim();
			const sessionPath = signals.sessionPath.trim() || undefined;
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

function faviconHeaders(contentType: string): HeadersInit {
	return {
		"cache-control": `private, max-age=${WORKSPACE_FAVICON_MAX_AGE_SECONDS}`,
		"content-type": contentType,
		"x-content-type-options": "nosniff",
	};
}

function workspaceIconResponse(name: WorkspaceIconName): Response {
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke-width="2"><style>:root{color:#737373}@media(prefers-color-scheme:dark){:root{color:#a1a1aa}}</style>${icons[name]}</svg>`;
	return new Response(svg, {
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
