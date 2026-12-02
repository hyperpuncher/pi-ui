import { defaultAutoTitleConfig } from "#src/agent/auto-title.ts";
import { defaultCodeThemes } from "#src/code-themes.ts";
import { defaultFonts } from "#src/fonts.ts";
import { defaultKeybinds } from "#src/keybinds.ts";
import {
	defaultSessionSidebarConfig,
	parseSessionSidebarConfig,
	type SessionSidebarConfig,
} from "#src/session-sidebar-types.ts";
import { isBoolean, type JsonObject } from "#src/utils/type-guards.ts";
import { defaultWorkspaceReviewPreferences } from "#src/workspace-review-types.ts";

export const appConfigSchemaUrl = "https://pi-ui.app/config.schema.json";

export type AppTheme = "system" | "light" | "dark";

type AppPreferences = Readonly<{
	keybindHints: boolean;
	minimalMode: boolean;
	sessionSidebar: SessionSidebarConfig;
	theme: AppTheme;
	toolOutputHidden: boolean;
	toolbarHidden: boolean;
	updateCheck: boolean;
}>;

export const defaultAppPreferences: AppPreferences = {
	keybindHints: true,
	minimalMode: false,
	sessionSidebar: defaultSessionSidebarConfig,
	theme: "system",
	toolOutputHidden: false,
	toolbarHidden: false,
	updateCheck: true,
};

function booleanOrDefault(value: JsonObject[string], fallback: boolean): boolean {
	return isBoolean(value) ? value : fallback;
}

export function parseAppPreferences(config: JsonObject): AppPreferences {
	return {
		keybindHints: booleanOrDefault(
			config.keybindHints,
			defaultAppPreferences.keybindHints,
		),
		minimalMode: booleanOrDefault(
			config.minimalMode,
			defaultAppPreferences.minimalMode,
		),
		sessionSidebar: parseSessionSidebarConfig(config.sessionSidebar),
		theme:
			config.theme === "light" || config.theme === "dark"
				? config.theme
				: defaultAppPreferences.theme,
		toolOutputHidden: booleanOrDefault(
			config.toolOutputHidden,
			defaultAppPreferences.toolOutputHidden,
		),
		toolbarHidden: booleanOrDefault(
			config.toolbarHidden,
			defaultAppPreferences.toolbarHidden,
		),
		updateCheck: booleanOrDefault(
			config.updateCheck,
			defaultAppPreferences.updateCheck,
		),
	};
}

export function defaultAppConfig() {
	return {
		$schema: appConfigSchemaUrl,
		autoTitle: {
			...defaultAutoTitleConfig,
			models: [...defaultAutoTitleConfig.models],
		},
		codeTheme: defaultCodeThemes(),
		fonts: defaultFonts(),
		gitView: { ...defaultWorkspaceReviewPreferences },
		keybindHints: defaultAppPreferences.keybindHints,
		keybinds: defaultKeybinds(),
		minimalMode: defaultAppPreferences.minimalMode,
		sessionSidebar: { ...defaultAppPreferences.sessionSidebar },
		theme: defaultAppPreferences.theme,
		toolOutputHidden: defaultAppPreferences.toolOutputHidden,
		toolbarHidden: defaultAppPreferences.toolbarHidden,
		updateCheck: defaultAppPreferences.updateCheck,
	};
}
