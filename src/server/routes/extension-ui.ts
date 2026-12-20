import { bool, opt, str } from "@earendil-works/pi-schema";

import {
	datastarResponse,
	nonEmptyString,
	readSignals,
	signalSchema,
} from "#src/server/datastar.ts";
import type { RouteMap } from "#src/server/route.ts";
import { requireHost, type RouteContext } from "#src/server/routes/context.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";

const editorSignals = signalSchema({ prompt: str() });
const responseSignals = signalSchema({
	extensionCancelled: opt(bool()),
	extensionRequestId: nonEmptyString,
	extensionResponse: str(),
});

export const extensionUiRoutes = {
	[endpoints.extensionUiEditor]: {
		POST: async (request, context) => {
			const { prompt } = await readSignals(request, editorSignals);
			context.store.setPromptEditorText(prompt, { broadcast: false });
			return datastarResponse();
		},
	},
	[endpoints.extensionUiResponse]: {
		POST: async (request, context) => {
			const signals = await readSignals(request, responseSignals);
			requireHost(context).extensionUi.respond(
				signals.extensionRequestId,
				signals.extensionResponse,
				signals.extensionCancelled ?? false,
			);
			return datastarResponse();
		},
	},
} satisfies RouteMap<RouteContext>;
