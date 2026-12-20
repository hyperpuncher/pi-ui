import { bool, opt } from "@earendil-works/pi-schema";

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
import { clientScripts } from "#src/ui/client-scripts.ts";
import { renderTreePicker } from "#src/ui/tree-picker.tsx";

const treeNavigateSignals = signalSchema({
	treeEntryId: nonEmptyString,
	treeSummarize: opt(bool()),
	treeSummaryInstructions: optionalSignalString,
});

export const treeRoutes = {
	[endpoints.treeOpen]: {
		POST: (_request, context) =>
			datastarResponse([
				{
					type: "elements",
					elements: renderTreePicker(requireHost(context).treeEntries()),
				},
				{ type: "script", script: clientScripts.showTreeDialog },
			]),
	},
	[endpoints.treeNavigate]: {
		POST: async (request, context) => {
			const signals = await readSignals(request, treeNavigateSignals);
			const entryId = signals.treeEntryId;
			const summarize = signals.treeSummarize ?? false;
			const customInstructions =
				signals.treeSummaryInstructions?.trim() || undefined;
			const host = requireHost(context);
			const result = await host.navigateTree(entryId, {
				summarize,
				customInstructions,
			});
			if (context.resources.host !== host) return datastarResponse([]);
			if (result.status === "busy") {
				throw new RouteError(409, "Tree navigation is already running.");
			}
			if (result.status === "cancelled") return datastarResponse([]);
			return datastarResponse([
				{ type: "signals", signals: { prompt: result.editorText ?? "" } },
				{ type: "script", script: clientScripts.focusPrompt },
			]);
		},
	},
} satisfies RouteMap<RouteContext>;
