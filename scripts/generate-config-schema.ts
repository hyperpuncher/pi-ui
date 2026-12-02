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
				description: "JSON Schema used to validate this file.",
			}),
		),
		autoTitle: opt(
			obj(
				{
					enabled: opt(
						bool({
							default: defaults.autoTitle.enabled,
							description: "Generate a title after the first user message.",
						}),
					),
					models: opt(
						arr(
							str({
								minLength: 1,
								description:
									"Model in provider/model:thinking-level format.",
							}),
							{
								default: [...defaults.autoTitle.models],
								description: "Models to try in order.",
							},
						),
					),
					prompt: opt(
						str({
							default: defaults.autoTitle.prompt,
							description: "Additional title style instructions.",
						}),
					),
				},
				{
					description: "Automatic session title generation.",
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
					description: "Code themes selected for each appearance.",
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
					description: "Fonts used for interface text and code.",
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
					description: "Workspace panel preferences.",
				},
			),
		),
		keybindHints: opt(
			bool({
				default: defaults.keybindHints,
				description: "Show keyboard shortcut hints in the interface.",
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
						"Keyboard shortcut overrides by action id, for example ctrl O, ctrl alt O, or alt shift T.",
				},
			),
		),
		minimalMode: opt(
			bool({
				default: defaults.minimalMode,
				description: "Hide thinking details, keybind hints, and tool output.",
			}),
		),
		sessionSidebar: opt(
			obj(
				{
					open: opt(
						bool({
							default: defaults.sessionSidebar.open,
							description:
								"Open the session sidebar on desktop (mobile always starts closed).",
						}),
					),
					width: opt(
						num({
							minimum: sessionSidebarWidthMin,
							maximum: sessionSidebarWidthMax,
							default: defaults.sessionSidebar.width,
							description: "Session sidebar width in pixels on desktop.",
						}),
					),
					archive: opt(
						bool({
							default: defaults.sessionSidebar.archive,
							description:
								"Group sessions older than the archive threshold into a collapsed Archive section.",
						}),
					),
					archiveAfterDays: opt(
						num({
							minimum: sessionSidebarArchiveAfterDaysMin,
							maximum: sessionSidebarArchiveAfterDaysMax,
							default: defaults.sessionSidebar.archiveAfterDays,
							description:
								"Number of days of sessions to keep visible before archiving them.",
						}),
					),
				},
				{
					description: "Session sidebar preferences.",
				},
			),
		),
		theme: opt(
			oneOf(["system", "light", "dark"], {
				default: defaults.theme,
				description:
					"Interface appearance. System follows the operating system color scheme.",
			}),
		),
		toolOutputHidden: opt(
			bool({
				default: defaults.toolOutputHidden,
				description: "Hide tool output and show compact one-line tool calls.",
			}),
		),
		toolbarHidden: opt(
			bool({
				default: defaults.toolbarHidden,
				description: "Hide the toolbar.",
			}),
		),
		updateCheck: opt(
			bool({
				default: defaults.updateCheck,
				description: "Check for a newer pi-ui release and show an update notice.",
			}),
		),
	},
	{
		title: "pi-ui configuration",
		description: "Configuration for pi-ui.",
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
