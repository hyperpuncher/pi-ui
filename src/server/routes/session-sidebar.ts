import { readActionSignals } from "#src/server/action-input.ts";
import { updateAppConfig } from "#src/server/app-config.ts";
import { datastarResponse } from "#src/server/datastar.ts";
import type { RouteMap } from "#src/server/route.ts";
import type { RouteContext } from "#src/server/routes/context.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";
import {
	mergeSessionSidebarConfig,
	normalizeSessionSidebarPreferences,
	type SessionSidebarPreferences,
} from "#src/session-sidebar-types.ts";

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
} satisfies RouteMap<RouteContext>;
