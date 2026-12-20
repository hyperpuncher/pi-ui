import { oneOf } from "@earendil-works/pi-schema";

import { updateAppConfig } from "#src/server/app-config.ts";
import { datastarResponse, readSignals, signalSchema } from "#src/server/datastar.ts";
import type { RouteMap } from "#src/server/route.ts";
import type { RouteContext } from "#src/server/routes/context.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";

const themeSignals = signalSchema({ theme: oneOf(["system", "light", "dark"]) });

export const themeRoutes = {
	[endpoints.theme]: {
		POST: async (request, context) => {
			const { theme } = await readSignals(request, themeSignals);
			await updateAppConfig((config) => {
				config.theme = theme;
			});
			context.store.update(() => {
				context.store.theme = theme;
			});
			return datastarResponse();
		},
	},
} satisfies RouteMap<RouteContext>;
