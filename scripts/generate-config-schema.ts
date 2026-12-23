import { arr, bool, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";

import { codeThemesFor } from "#src/code-themes.ts";
import { appConfigSchemaUrl, defaultAppConfig } from "#src/config-schema.ts";
import { fontOptions } from "#src/fonts.ts";
import { keybindIds } from "#src/keybinds.ts";
import {
	sessionSidebarArchiveAfterDaysMax,
	sessionSidebarArchiveAfterDaysMin,
	sessionSidebarWidthMax,
	sessionSidebarWidthMin,
	sessionWorkspaceSortValues,
} from "#src/session-sidebar-types.ts";
import {
	changesRatioMax,
	changesRatioMin,
	gitPaneRatioMax,
	gitPaneRatioMin,
	reviewSidebarWidthMax,
	reviewSidebarWidthMin,
} from "#src/workspace-review-types.ts";

const defaults = defaultAppConfig();

const schema = obj(
	{
		$schema: opt(
			str({
				format: "uri",
				description: "JSON Schema for this config file",
			}),
		),
		autoTitle: opt(
			obj(
				{
					enabled: opt(
						bool({
							default: defaults.autoTitle.enabled,
							description:
								"Generate a session title after the first message",
						}),
					),
					models: opt(
						arr(
							str({
								minLength: 1,
								description:
									"Model in provider/model:thinking-level format",
							}),
							{
								default: [...defaults.autoTitle.models],
								description: "Models to try in order",
							},
						),
					),
					prompt: opt(
						str({
							default: defaults.autoTitle.prompt,
							description: "Extra instructions for title generation",
						}),
					),
				},
				{
					description: "Automatic session title generation",
				},
			),
		),
		codeTheme: opt(
			obj(
				{
					dark: oneOf(
						codeThemesFor("dark").map((theme) => theme.name),
						{
							default: defaults.codeTheme.dark,
						},
					),
					light: oneOf(
						codeThemesFor("light").map((theme) => theme.name),
						{
							default: defaults.codeTheme.light,
						},
					),
				},
				{
					description: "Syntax themes for light and dark mode",
				},
			),
		),
		fonts: opt(
			obj(
				{
					mono: oneOf<readonly string[]>(fontOptions("mono"), {
						default: defaults.fonts.mono,
					}),
					sans: oneOf<readonly string[]>(fontOptions("sans"), {
						default: defaults.fonts.sans,
					}),
				},
				{
					description: "Interface and code fonts",
				},
			),
		),
		gitView: opt(
			obj(
				{
					changesRatio: opt(
						num({
							minimum: changesRatioMin,
							maximum: changesRatioMax,
							default: defaults.gitView.changesRatio,
						}),
					),
					gitPaneRatio: opt(
						num({
							minimum: gitPaneRatioMin,
							maximum: gitPaneRatioMax,
							default: defaults.gitView.gitPaneRatio,
						}),
					),
					layout: opt(
						oneOf(["split", "unified"], { default: defaults.gitView.layout }),
					),
					mode: opt(
						oneOf(["all", "selected"], { default: defaults.gitView.mode }),
					),
					reviewSidebarWidth: opt(
						num({
							minimum: reviewSidebarWidthMin,
							maximum: reviewSidebarWidthMax,
							default: defaults.gitView.reviewSidebarWidth,
						}),
					),
					tab: opt(oneOf(["files", "git"], { default: defaults.gitView.tab })),
					wrap: opt(bool({ default: defaults.gitView.wrap })),
				},
				{
					description: "Workspace panel preferences",
				},
			),
		),
		keybindHints: opt(
			bool({
				default: defaults.keybindHints,
				description: "Show keyboard shortcut hints",
			}),
		),
		keybinds: opt(
			obj(
				Object.fromEntries(
					keybindIds().map((id) => [
						id,
						opt(str({ pattern: "^[a-zA-Z0-9^/]+( [a-zA-Z0-9^/]+)*$" })),
					]),
				),
				{
					description:
						"Keyboard shortcut overrides by action id (for example ctrl O or alt shift T)",
				},
			),
		),
		minimalMode: opt(
			bool({
				default: defaults.minimalMode,
				description: "Hide thinking, keybind hints, and tool outputs",
			}),
		),
		sessionSidebar: opt(
			obj(
				{
					open: opt(
						bool({
							default: defaults.sessionSidebar.open,
							description: "Open the session sidebar on desktop",
						}),
					),
					width: opt(
						num({
							minimum: sessionSidebarWidthMin,
							maximum: sessionSidebarWidthMax,
							default: defaults.sessionSidebar.width,
							description: "Desktop session sidebar width in pixels",
						}),
					),
					archive: opt(
						bool({
							default: defaults.sessionSidebar.archive,
							description:
								"Group older sessions into a collapsed Archive section",
						}),
					),
					archiveAfterDays: opt(
						num({
							minimum: sessionSidebarArchiveAfterDaysMin,
							maximum: sessionSidebarArchiveAfterDaysMax,
							default: defaults.sessionSidebar.archiveAfterDays,
							description: "Days before older sessions move to Archive",
						}),
					),
					groupByWorkspace: opt(
						bool({
							default: defaults.sessionSidebar.groupByWorkspace,
							description: "Group sidebar sessions by workspace",
						}),
					),
					workspaceSort: opt(
						oneOf(sessionWorkspaceSortValues, {
							default: defaults.sessionSidebar.workspaceSort,
							description:
								"Sort workspace groups alphabetically (name) or by most recent session (recent)",
						}),
					),
				},
				{
					description: "Session sidebar preferences",
				},
			),
		),
		theme: opt(
			oneOf(["system", "light", "dark"], {
				default: defaults.theme,
				description: "Interface color scheme (system follows OS appearance)",
			}),
		),
		toolOutputHidden: opt(
			bool({
				default: defaults.toolOutputHidden,
				description: "Collapse tool outputs",
			}),
		),
		toolbarHidden: opt(
			bool({
				default: defaults.toolbarHidden,
				description: "Hide the toolbar",
			}),
		),
		tools: opt(
			obj(
				{
					codemode: opt(
						bool({
							default: defaults.tools.codemode,
							description: "Enable the codemode JavaScript sandbox tool",
						}),
					),
					fetchUrl: opt(
						bool({
							default: defaults.tools.fetchUrl,
							description: "Enable the built-in fetch_url web reader tool",
						}),
					),
					mcp: opt(
						bool({
							default: defaults.tools.mcp,
							description: "Enable configured MCP servers and tools",
						}),
					),
					renderHtml: opt(
						bool({
							default: defaults.tools.renderHtml,
							description: "Enable the inline render_html tool",
						}),
					),
				},
				{
					description: "Enable or disable built-in agent tools and extensions",
				},
			),
		),
		updates: opt(
			oneOf(["auto", "check", "off"], {
				default: defaults.updates,
				description:
					"Update behavior (auto downloads standalone updates and restarts when idle, check only notifies, off disables checks)",
			}),
		),
	},
	{
		title: "pi-ui configuration",
		description: "pi-ui configuration",
		open: true,
	},
);

const schemaOutput = `${JSON.stringify(
	{
		$schema: "https://json-schema.org/draft/2020-12/schema",
		$id: appConfigSchemaUrl,
		...schema,
	},
	null,
	"\t",
)}\n`;
const schemaUrl = new URL("../config.schema.json", import.meta.url);

const readmeUrl = new URL("../README.md", import.meta.url);
const readmeStart = "<!-- config-defaults:start -->";
const readmeEnd = "<!-- config-defaults:end -->";
const readmeCurrent = await Bun.file(readmeUrl).text();
const startIndex = readmeCurrent.indexOf(readmeStart);
const endIndex = readmeCurrent.indexOf(readmeEnd);
if (startIndex === -1 || endIndex === -1 || endIndex < startIndex) {
	throw new Error(`README.md is missing ${readmeStart} / ${readmeEnd} markers`);
}
const readmeBlock = `${readmeStart}\n\n\`\`\`json\n${JSON.stringify(defaults, null, "\t")}\n\`\`\`\n\n${readmeEnd}`;
const readmeOutput =
	readmeCurrent.slice(0, startIndex) +
	readmeBlock +
	readmeCurrent.slice(endIndex + readmeEnd.length);

if (process.argv.includes("--check")) {
	const currentSchema = await Bun.file(schemaUrl)
		.text()
		.catch(() => "");
	if (currentSchema !== schemaOutput || readmeCurrent !== readmeOutput) {
		throw new Error(
			"config.schema.json or README.md config defaults are stale; run `bun run schema:build`",
		);
	}
} else {
	await Promise.all([
		Bun.write(schemaUrl, schemaOutput),
		Bun.write(readmeUrl, readmeOutput),
	]);
}
