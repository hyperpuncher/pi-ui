import { oneOf } from "@earendil-works/pi-schema";
import { preloadHighlighter } from "@pierre/diffs";

import { findCodeTheme } from "#src/code-themes.ts";
import { activeCodeThemes, setCodeThemes } from "#src/pierre-theme.ts";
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
import { renderCodeThemeGallery } from "#src/ui/code-theme-dialog.tsx";

const codeThemeSignals = signalSchema({
	codeThemeAppearance: oneOf(["light", "dark"]),
	codeThemeName: nonEmptyString,
});

export const codeThemeRoutes = {
	[endpoints.codeTheme]: {
		GET: () =>
			datastarResponse([
				{ type: "elements", elements: renderCodeThemeGallery() },
				{ type: "script", script: "window.piUi.codeTheme.loadPreviews();" },
			]),
		POST: async (request, context) => {
			const { codeThemeAppearance: appearance, codeThemeName: name } =
				await readSignals(request, codeThemeSignals);
			const theme = findCodeTheme(appearance, name);
			if (!theme) throw new RouteError(400, "Unknown code theme.");

			await preloadHighlighter({
				langs: [],
				themes: [theme.name],
				preferredHighlighter: "highlights",
			});
			const themes = { ...activeCodeThemes, [appearance]: theme.name };
			await updateAppConfig((config) => {
				config.codeTheme = themes;
			});
			setCodeThemes(themes);
			context.renderer.codeThemeChanged();
			return datastarResponse();
		},
	},
} satisfies RouteMap<RouteContext>;
