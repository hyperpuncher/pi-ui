import { defaultAutoTitleConfig } from "#src/agent/auto-title.ts";
import { defaultCodeThemes } from "#src/code-themes.ts";
import { defaultFonts } from "#src/fonts.ts";
import { defaultKeybinds } from "#src/keybinds.ts";
import {
	defaultSessionSidebarConfig,
	parseSessionSidebarConfig,
	type SessionSidebarConfig,
} from "#src/session-sidebar-types.ts";
import {
	isBoolean,
	isJsonObject,
	type JsonObject,
	type JsonValue,
} from "#src/utils/type-guards.ts";
import { defaultWorkspaceReviewPreferences } from "#src/workspace-review-types.ts";

export const appConfigSchemaUrl = "https://pi-ui.app/config.schema.json";

export type AppTheme = "system" | "light" | "dark";
export type UpdateMode = "auto" | "check" | "off";

export type ToolsConfig = Readonly<{
	codemode: boolean;
	fetchUrl: boolean;
	mcp: boolean;
	renderHtml: boolean;
}>;

export const defaultToolsConfig: ToolsConfig = {
	codemode: true,
	fetchUrl: true,
	mcp: true,
	renderHtml: true,
};

type AppPreferences = Readonly<{
	keybindHints: boolean;
	minimalMode: boolean;
	sessionSidebar: SessionSidebarConfig;
	theme: AppTheme;
	toolOutputHidden: boolean;
	toolbarHidden: boolean;
	updates: UpdateMode;
}>;

export const defaultAppPreferences: AppPreferences = {
	keybindHints: true,
	minimalMode: false,
	sessionSidebar: defaultSessionSidebarConfig,
	theme: "system",
	toolOutputHidden: true,
	toolbarHidden: false,
	updates: "auto",
};

function booleanOrDefault(value: JsonObject[string], fallback: boolean): boolean {
	return isBoolean(value) ? value : fallback;
}

function parseUpdateMode(config: JsonObject): UpdateMode {
	if (
		config.updates === "auto" ||
		config.updates === "check" ||
		config.updates === "off"
	) {
		return config.updates;
	}
	if (config.updateCheck === false) return "off";
	return defaultAppPreferences.updates;
}

export function parseToolsConfig(value: JsonValue | undefined): ToolsConfig {
	const record = isJsonObject(value) ? value : {};
	return {
		codemode: booleanOrDefault(record.codemode, defaultToolsConfig.codemode),
		fetchUrl: booleanOrDefault(record.fetchUrl, defaultToolsConfig.fetchUrl),
		mcp: booleanOrDefault(record.mcp, defaultToolsConfig.mcp),
		renderHtml: booleanOrDefault(record.renderHtml, defaultToolsConfig.renderHtml),
	};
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
		updates: parseUpdateMode(config),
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
		tools: { ...defaultToolsConfig },
		updates: defaultAppPreferences.updates,
	};
}
