import { bool } from "@earendil-works/pi-schema";

import { updateAppConfig } from "#src/server/app-config.ts";
import { datastarResponse, readSignals, signalSchema } from "#src/server/datastar.ts";
import type { RouteMap } from "#src/server/route.ts";
import type { RouteContext } from "#src/server/routes/context.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";

const booleanPreferences = [
	{ endpoint: endpoints.keybindHints, signal: "keybindHints" },
	{ endpoint: endpoints.minimalMode, signal: "minimalMode" },
	{ endpoint: endpoints.toolOutput, signal: "toolOutputHidden" },
	{ endpoint: endpoints.toolbar, signal: "toolbarHidden" },
] as const;

export const displayPreferenceRoutes = Object.fromEntries(
	booleanPreferences.map(({ endpoint, signal }) => {
		const validator = signalSchema({ [signal]: bool() });
		return [
			endpoint,
			{
				POST: async (request: Request, context: RouteContext) => {
					const value = (await readSignals(request, validator))[signal];
					const exitMinimal =
						signal === "toolOutputHidden" && context.store.minimalMode;
					await updateAppConfig((config) => {
						config[signal] = value;
						if (exitMinimal) config.minimalMode = false;
					});
					context.store.update(() => {
						context.store[signal] = value;
						if (exitMinimal) context.store.minimalMode = false;
					});
					return datastarResponse();
				},
			},
		] as const;
	}),
) satisfies RouteMap<RouteContext>;
