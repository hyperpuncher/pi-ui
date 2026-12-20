import { oneOf } from "@earendil-works/pi-schema";
import { fuzzyFilter } from "@earendil-works/pi-tui";

import { getModelSearchPenalty } from "#pi/modes/interactive/model-search.js";
import { updateAppConfig } from "#src/server/app-config.ts";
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
import { renderModelOptions } from "#src/ui/prompt-pickers.tsx";
import { modelSearchText } from "#src/utils/model-search.ts";

const directions = ["forward", "backward"] as const;
const modelSearchSignals = signalSchema({ modelSearch: optionalSignalString });
const modelSignals = signalSchema({ model: nonEmptyString });
const modelCycleSignals = signalSchema({ modelCycleDirection: oneOf(directions) });
const thinkingSignals = signalSchema({ thinkingLevel: nonEmptyString });
const thinkingCycleSignals = signalSchema({ thinkingCycleDirection: oneOf(directions) });

/** Caps one picker payload so hundreds of models stay out of every patch. */
const maxModelOptions = 60;

export const modelRoutes = {
	[endpoints.modelsRefresh]: {
		POST: async (request, context) => {
			await requireHost(context).models.refresh(
				AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
			);
			return datastarResponse();
		},
	},
	[endpoints.modelsList]: {
		GET: async (request, context) => {
			const query =
				(await readSignals(request, modelSearchSignals)).modelSearch ?? "";
			const { models, currentModel } = context.store;
			const filtered = query.trim()
				? fuzzyFilter([...models], query, modelSearchText, getModelSearchPenalty)
				: [...models];
			const shown = filtered.slice(0, maxModelOptions);
			const hidden = filtered.length - shown.length;
			return datastarResponse([
				{
					type: "elements",
					elements: `${renderModelOptions(shown, currentModel)}${hidden > 0 ? `<div class="fine-print model-options-more" role="status">${hidden} more — keep typing to narrow</div>` : ""}`,
					options: { selector: "#model-select-options", mode: "inner" },
				},
			]);
		},
	},
	[endpoints.model]: {
		POST: async (request, context) => {
			const { model } = await readSignals(request, modelSignals);
			if (!(await requireHost(context).models.set(model))) {
				throw new RouteError(409, "Model could not be selected.");
			}
			return datastarResponse();
		},
	},
	[endpoints.modelCycle]: {
		POST: async (request, context) => {
			const { modelCycleDirection: direction } = await readSignals(
				request,
				modelCycleSignals,
			);
			if (!(await requireHost(context).models.cycle(direction))) {
				throw new RouteError(409, "Model could not be cycled.");
			}
			return datastarResponse();
		},
	},
	[endpoints.modelsScopeToggle]: {
		POST: async (request, context) => {
			const { model } = await readSignals(request, modelSignals);
			if (!(await requireHost(context).models.toggleScoped(model))) {
				throw new RouteError(409, "Model scope could not be changed.");
			}
			return datastarResponse();
		},
	},
	[endpoints.thinking]: {
		POST: async (request, context) => {
			const { thinkingLevel: level } = await readSignals(request, thinkingSignals);
			if (!requireHost(context).models.setThinking(level)) {
				throw new RouteError(409, "Thinking level could not be selected.");
			}
			return datastarResponse();
		},
	},
	[endpoints.thinkingCycle]: {
		POST: async (request, context) => {
			const { thinkingCycleDirection: direction } = await readSignals(
				request,
				thinkingCycleSignals,
			);
			if (!requireHost(context).models.cycleThinking(direction)) {
				throw new RouteError(409, "Thinking level could not be cycled.");
			}
			return datastarResponse();
		},
	},
	[endpoints.thinkingVisibilityToggle]: {
		POST: async (_request, context) => {
			const host = requireHost(context);
			const exitMinimal = context.store.minimalMode;
			if (!host.toggleThinkingBlockVisibility(exitMinimal ? false : undefined)) {
				throw new RouteError(
					409,
					"Thinking block visibility could not be toggled.",
				);
			}
			if (exitMinimal) {
				await updateAppConfig((config) => {
					config.minimalMode = false;
				});
				context.store.update(() => {
					context.store.minimalMode = false;
				});
			}
			return datastarResponse();
		},
	},
} satisfies RouteMap<RouteContext>;
