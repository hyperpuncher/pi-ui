import { readActionSignals, requiredString } from "#src/server/action-input.ts";
import { updateAppConfig } from "#src/server/app-config.ts";
import { datastarResponse } from "#src/server/datastar.ts";
import {
	reorderPinnedSessions,
	writeCollapsedWorkspaces,
	writePinnedSessions,
} from "#src/server/pinned-sessions.ts";
import type { RouteMap } from "#src/server/route.ts";
import type { RouteContext } from "#src/server/routes/context.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";
import {
	mergeSessionSidebarConfig,
	normalizeSessionSidebarPreferences,
	type SessionSidebarPreferences,
} from "#src/session-sidebar-types.ts";
import { isBoolean } from "#src/utils/type-guards.ts";

async function persistSessionSidebar(
	context: RouteContext,
	incoming: SessionSidebarPreferences,
): Promise<void> {
	const config = mergeSessionSidebarConfig(context.store.sessionSidebar, incoming);
	context.store.sessionSidebar = config;
	await updateAppConfig((appConfig) => {
		appConfig.sessionSidebar = config;
	});
}

export async function persistPinnedSessions(
	context: RouteContext,
	pinned: readonly string[],
): Promise<void> {
	const normalized = await writePinnedSessions(pinned);
	context.store.pinnedSessionPaths = normalized;
	context.store.sessionsRevision += 1;
}

export const sessionSidebarRoutes = {
	[endpoints.sessionSidebar]: {
		POST: async (request, context) => {
			const incoming = normalizeSessionSidebarPreferences(
				(await readActionSignals(request)).sessionSidebar,
			);
			await persistSessionSidebar(context, incoming);
			return datastarResponse();
		},
	},
	[endpoints.sessionSidebarArchive]: {
		POST: async (_request, context) => {
			await persistSessionSidebar(context, {
				archive: !context.store.sessionSidebar.archive,
			});
			context.renderer.requestCommit();
			return datastarResponse();
		},
	},
	[endpoints.sessionSidebarGroupByWorkspace]: {
		POST: async (_request, context) => {
			await persistSessionSidebar(context, {
				groupByWorkspace: !context.store.sessionSidebar.groupByWorkspace,
			});
			context.renderer.requestCommit();
			return datastarResponse();
		},
	},
	[endpoints.sessionSidebarWorkspaceSort]: {
		POST: async (_request, context) => {
			await persistSessionSidebar(context, {
				workspaceSort:
					context.store.sessionSidebar.workspaceSort === "name"
						? "recent"
						: "name",
			});
			context.renderer.requestCommit();
			return datastarResponse();
		},
	},
	[endpoints.sessionSidebarGroupToggle]: {
		POST: async (request, context) => {
			const signals = await readActionSignals(request);
			const groupId = requiredString(signals, "groupId").trim();
			const current = context.store.collapsedSessionWorkspaces;
			const shouldCollapse = isBoolean(signals.open)
				? !signals.open
				: !current.includes(groupId);
			if (shouldCollapse !== current.includes(groupId)) {
				const next = shouldCollapse
					? [...current, groupId]
					: current.filter((id) => id !== groupId);
				context.store.collapsedSessionWorkspaces =
					await writeCollapsedWorkspaces(next);
				context.renderer.requestCommit();
			}
			return datastarResponse();
		},
	},
	[endpoints.sessionSidebarPin]: {
		POST: async (request, context) => {
			const path = requiredString(
				await readActionSignals(request),
				"sessionPath",
			).trim();
			const current = context.store.pinnedSessionPaths;
			const unpinning = current.includes(path);
			const pinned = unpinning
				? current.filter((candidate) => candidate !== path)
				: [path, ...current];
			if (unpinning) context.store.expandWorkspaceGroupForSession(path);
			await persistPinnedSessions(context, pinned);
			context.renderer.requestCommit();
			return datastarResponse();
		},
	},
	[endpoints.sessionSidebarPinReorder]: {
		POST: async (request, context) => {
			const signals = await readActionSignals(request);
			const source = requiredString(signals, "sessionPath").trim();
			const target = requiredString(signals, "targetSessionPath").trim();
			const placement = signals.placement === "after" ? "after" : "before";
			const current = context.store.pinnedSessionPaths;
			const reordered = reorderPinnedSessions(current, source, target, placement);
			if (!Bun.deepEquals(reordered, current)) {
				await persistPinnedSessions(context, reordered);
				context.renderer.requestCommit();
			}
			return datastarResponse();
		},
	},
} satisfies RouteMap<RouteContext>;
