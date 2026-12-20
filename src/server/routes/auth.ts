import { oneOf } from "@earendil-works/pi-schema";

import {
	datastarResponse,
	nonEmptyString,
	optionalSignalString,
	readSignals,
	signalSchema,
} from "#src/server/datastar.ts";
import { RouteError, type RouteMap } from "#src/server/route.ts";
import { requireHost, type RouteContext } from "#src/server/routes/context.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";

const authLoginStartSignals = signalSchema({
	authProvider: nonEmptyString,
	authType: oneOf(["oauth", "api_key"]),
});
const authInputSignals = signalSchema({ authInput: optionalSignalString });
const authLogoutSignals = signalSchema({ authProvider: nonEmptyString });

export const authRoutes = {
	[endpoints.authOpenLogin]: {
		POST: (_request, context) => {
			requireHost(context).auth.openLogin();
			return datastarResponse();
		},
	},
	[endpoints.authOpenLogout]: {
		POST: (_request, context) => {
			requireHost(context).auth.openLogout();
			return datastarResponse();
		},
	},
	[endpoints.authLoginStart]: {
		POST: async (request, context) => {
			const { authProvider: provider, authType: type } = await readSignals(
				request,
				authLoginStartSignals,
			);
			if (!requireHost(context).auth.startLogin(provider, type)) {
				throw new RouteError(409, "Login could not be started.");
			}
			return datastarResponse();
		},
	},
	[endpoints.authInput]: {
		POST: async (request, context) => {
			const input = (await readSignals(request, authInputSignals)).authInput ?? "";
			if (!requireHost(context).auth.submitInput(input)) {
				throw new RouteError(409, "Authentication input was not accepted.");
			}
			return datastarResponse();
		},
	},
	[endpoints.authLogout]: {
		POST: async (request, context) => {
			const { authProvider: provider } = await readSignals(
				request,
				authLogoutSignals,
			);
			if (!requireHost(context).auth.logout(provider)) {
				throw new RouteError(409, "Logout could not be started.");
			}
			return datastarResponse();
		},
	},
	[endpoints.authClose]: {
		POST: (_request, context) => {
			requireHost(context).auth.close();
			return datastarResponse();
		},
	},
} satisfies RouteMap<RouteContext>;
