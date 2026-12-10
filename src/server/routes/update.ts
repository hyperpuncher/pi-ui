import { datastarResponse } from "#src/server/datastar.ts";
import type { RouteMap } from "#src/server/route.ts";
import type { RouteContext } from "#src/server/routes/context.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";

export const updateRoutes = {
	[endpoints.updateInstall]: {
		POST: (_request, context) => {
			void context.updates.install();
			return datastarResponse();
		},
	},
	[endpoints.updateRestart]: {
		POST: (_request, context) => {
			void context.updates.restart();
			return datastarResponse();
		},
	},
} satisfies RouteMap<RouteContext>;
