import { oneOf } from "@earendil-works/pi-schema";

import { findFontOption, getActiveFonts, setActiveFonts } from "#src/fonts.ts";
import { activeCodeThemes } from "#src/pierre-theme.ts";
import { updateAppConfig } from "#src/server/app-config.ts";
import {
	datastarResponse,
	nonEmptyString,
	readSignals,
	signalSchema,
} from "#src/server/datastar.ts";
import { RouteError, type RouteMap } from "#src/server/route.ts";
import type { RouteContext } from "#src/server/routes/context.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";
import { renderFontGallery } from "#src/ui/font-dialog.tsx";

const fontSignals = signalSchema({
	fontKind: oneOf(["sans", "mono"]),
	fontName: nonEmptyString,
});

export const fontRoutes = {
	[endpoints.fonts]: {
		GET: () =>
			datastarResponse([
				{ type: "elements", elements: renderFontGallery() },
				{
					type: "script",
					script: `window.piUi.codeTheme.loadFontPreviews(${JSON.stringify(activeCodeThemes.light)}, ${JSON.stringify(activeCodeThemes.dark)});`,
				},
			]),
		POST: async (request, context) => {
			const { fontKind: kind, fontName: name } = await readSignals(
				request,
				fontSignals,
			);
			if (!findFontOption(kind, name)) throw new RouteError(400, "Unknown font.");

			const fonts = { ...getActiveFonts(), [kind]: name };
			await updateAppConfig((config) => {
				config.fonts = fonts;
			});
			setActiveFonts(fonts);
			context.renderer.requestCommit();
			return datastarResponse();
		},
	},
} satisfies RouteMap<RouteContext>;
