import {
	datastarResponse,
	nonEmptyString,
	readSignals,
	signalSchema,
} from "#src/server/datastar.ts";
import { RouteError, type RouteMap } from "#src/server/route.ts";
import { requireHost, type RouteContext } from "#src/server/routes/context.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";

const llamaToggleSignals = signalSchema({ llamaModel: nonEmptyString });

export const llamaRoutes = {
	[endpoints.llamaOpen]: {
		POST: (_request, context) => {
			requireHost(context).llama.open();
			return datastarResponse();
		},
	},
	[endpoints.llamaToggle]: {
		POST: async (request, context) => {
			const { llamaModel: model } = await readSignals(request, llamaToggleSignals);
			if (!requireHost(context).llama.toggle(model)) {
				throw new RouteError(409, "llama.cpp model action could not be started.");
			}
			return datastarResponse();
		},
	},
	[endpoints.llamaClose]: {
		POST: (_request, context) => {
			requireHost(context).llama.close();
			return datastarResponse();
		},
	},
} satisfies RouteMap<RouteContext>;
