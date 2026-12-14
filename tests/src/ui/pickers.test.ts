import { test } from "bun:test";
import os from "node:os";

import { WORKSPACE_DRIVES_PATH } from "#src/server/workspace-search.ts";
import {
	renderFilePickerResults,
	renderSessionPicker,
	renderSlashPicker,
	renderWorkspaceBrowserContent,
	renderWorkspaceDialog,
	renderWorkspaceDialogMenu,
} from "#src/ui/pickers.tsx";
import {
	renderModelOptions,
	renderModelPicker,
	renderThinkingPicker,
	renderWorkspacePicker,
	renderWorktreePicker,
} from "#src/ui/prompt-pickers.tsx";
import { assertFalse, assertStringIncludes } from "#testing/assertions";
import { appRenderSnapshot } from "#tests/src/ui/test-fixtures.ts";

test("slash picker anchors its selected result nearest the prompt", () => {
	const html = renderSlashPicker(
		appRenderSnapshot({
			slashCommands: [
				{ name: "login", description: "Log in", source: "system" },
				{ name: "logout", description: "Log out", source: "system" },
			],
		}),
	);
	assertStringIncludes(html, 'id="slash-picker-list"');
	assertStringIncludes(html, 'aria-label="Commands"');
	assertStringIncludes(html, 'id="slash-option-login"');
	assertFalse(html.includes("<button"));
	assertFalse(html.includes("tabindex="));
	assertStringIncludes(html, 'aria-selected="true"');
	assertStringIncludes(html, "$prompt = '';");
	assertStringIncludes(html, "@post('/prompt'");
	assertStringIncludes(html, "payload: { prompt: &#34;/login&#34; }");
});

test("slash picker completes user-defined commands instead of running them", () => {
	const html = renderSlashPicker(
		appRenderSnapshot({
			slashCommands: [
				{ name: "skill:review", description: "Review code", source: "skill" },
				{ name: "plan", description: "Plan", source: "prompt" },
				{
					name: "compact",
					description: "Compact",
					source: "system",
					argumentHint: "[instructions]",
				},
				{ name: "reload", description: "Reload", source: "system" },
			],
		}),
	);
	assertStringIncludes(html, "window.piUi.pickers.complete(&#34;skill:review&#34;)");
	assertStringIncludes(html, "window.piUi.pickers.complete(&#34;plan&#34;)");
	assertStringIncludes(html, "window.piUi.pickers.complete(&#34;compact&#34;)");
	assertStringIncludes(html, "payload: { prompt: &#34;/reload&#34; }");
});

test("file suggestions have stable option ids without nested focus targets", () => {
	const html = renderFilePickerResults([
		{ value: '@"src/my file.ts"', label: "my file.ts" },
		{ value: "@src/", label: "src/" },
	]);
	assertStringIncludes(html, 'aria-label="Files"');
	assertStringIncludes(html, 'id="file-option-%40%22src%2Fmy%20file.ts%22"');
	assertStringIncludes(html, 'id="file-option-%40src%2F"');
	assertStringIncludes(html, 'role="option"');
	assertFalse(html.includes("<button"));
	assertFalse(html.includes("tabindex="));
});

test("slash picker filters and ranks pi fuzzy matches on command names", () => {
	const state = appRenderSnapshot({
		slashCommands: [
			{ name: "login", description: "Review code", source: "system" },
			{ name: "skill:review", description: "Review code", source: "skill" },
			{ name: "review", description: "Review", source: "prompt" },
		],
	});
	const html = renderSlashPicker(state, "rv");
	assertStringIncludes(html, 'id="slash-option-review"');
	assertStringIncludes(html, 'id="slash-option-skill%3Areview"');
	assertFalse(html.includes('id="slash-option-login"'));
	assertFalse(
		html.indexOf('id="slash-option-review"') >
			html.indexOf('id="slash-option-skill%3Areview"'),
	);
	assertFalse(renderSlashPicker(state, "nonexistent").includes('role="option"'));
	assertFalse(
		renderSlashPicker(appRenderSnapshot({ slashCommands: [] })).includes(
			'role="option"',
		),
	);
});

test("slash picker renders argument completions after a command space", () => {
	const state = appRenderSnapshot({
		slashCommands: [{ name: "docs", description: "Docs", source: "extension" }],
	});
	const html = renderSlashPicker(state, "docs od", [
		{ value: "Odin ", label: "Odin", description: "Odin docs" },
		{ value: "odin-cairo ", label: "odin-cairo" },
	]);
	assertStringIncludes(html, 'aria-label="Command arguments"');
	assertStringIncludes(html, 'data-show="$_slashPickerOpen && true"');
	assertStringIncludes(html, 'id="slash-option-Odin%20"');
	assertStringIncludes(html, "window.piUi.pickers.completeText(&#34;/docs Odin &#34;)");
	assertStringIncludes(html, "Odin docs");
	assertFalse(html.includes('id="slash-option-docs"'));

	const emptyHtml = renderSlashPicker(state, "docs none", []);
	assertStringIncludes(emptyHtml, 'data-show="$_slashPickerOpen && false"');
	assertFalse(emptyHtml.includes('role="option"'));
});

test("session rows expose stable ids for resilient active descendants", () => {
	const path = `/sessions/a session.jsonl`;
	const html = renderSessionPicker(
		appRenderSnapshot({
			sessions: [
				{
					path,
					cwd: "/workspace",
					title: "Session",
					messageCount: 1,
					modified: "Today",
				},
			],
			currentSessionPath: undefined,
			sessionsHasMore: true,
		}),
	);
	assertStringIncludes(html, 'id="session-row-%2Fsessions%2Fa%20session.jsonl"');
	assertStringIncludes(html, "No matching sessions.");
	assertStringIncludes(html, "@post('/sessions/more'");
	assertFalse(html.includes("data-session-rename-title"));
});

test("current running session remains selected and exposes rename and abort", () => {
	const path = "/sessions/current.jsonl";
	const html = renderSessionPicker(
		appRenderSnapshot({
			sessions: [
				{
					path,
					cwd: "/workspace",
					title: "Current session",
					messageCount: 1,
					modified: "Now",
				},
			],
			currentSessionPath: path,
			activityText: "Working…",
		}),
	);

	assertStringIncludes(html, 'aria-selected="true"');
	assertStringIncludes(html, 'aria-label="Current session running"');
	assertStringIncludes(html, "@post('/sessions/rename'");
	assertStringIncludes(html, "@post('/abort'");
});

test("background sessions expose statuses and shortcuts", () => {
	const html = renderSessionPicker(
		appRenderSnapshot({
			sessions: [
				{
					path: "/sessions/running.jsonl",
					cwd: "/workspace",
					title: "Running session",
					messageCount: 1,
					modified: "Now",
					backgroundStatus: "running",
				},
				{
					path: "/sessions/completed.jsonl",
					cwd: "/workspace",
					title: "Completed session",
					messageCount: 2,
					modified: "Today",
					backgroundStatus: "completed",
				},
			],
			currentSessionPath: undefined,
		}),
	);

	assertStringIncludes(html, 'aria-label="Background session running"');
	assertStringIncludes(html, 'aria-label="Background session completed"');
	assertStringIncludes(html, '<kbd class="kbd">1</kbd>');
	assertStringIncludes(html, '<kbd class="kbd">2</kbd>');
	assertStringIncludes(html, "evt.code === 'Digit1'");
	// The picker owns ctrl+number while its dialog is open, using the filtered order.
	assertStringIncludes(
		html,
		"document.getElementById('session-dialog')?.matches(':popover-open') &&",
	);
});

test("current idle session exposes deletion", () => {
	const path = "/sessions/current.jsonl";
	const html = renderSessionPicker(
		appRenderSnapshot({
			sessions: [
				{
					path,
					cwd: "/workspace",
					title: "Current session",
					messageCount: 1,
					modified: "Now",
				},
			],
			currentSessionPath: path,
		}),
	);

	assertStringIncludes(html, 'aria-label="Delete session Current session"');
	assertStringIncludes(html, "$sessionDeletePath");
});

test("workspace picker shows only the workspace folder name", () => {
	const nested = renderWorkspacePicker(
		appRenderSnapshot({
			workspacePath: "/home/user/Documents/Blenderanimation",
		}),
	);
	assertStringIncludes(nested, ">Blenderanimation</span>");
	assertStringIncludes(nested, 'aria-label="/home/user/Documents/Blenderanimation"');
	assertStringIncludes(nested, "$_workspaceAction = 'open'");

	const home = renderWorkspacePicker(
		appRenderSnapshot({
			workspacePath: os.homedir(),
		}),
	);
	assertStringIncludes(home, ">~</span>");
});

test("worktree picker shows the current branch only for Git workspaces", () => {
	const git = renderWorktreePicker(
		appRenderSnapshot({
			workspaceReview: {
				branch: "feature/plain-name",
				changes: [],
				commits: [],
				isGitRepository: true,
				changeCount: 0,
				revision: "git",
			},
		}),
	);
	assertStringIncludes(git, 'class="middle-truncate-head">feature/</span>');
	assertStringIncludes(git, 'class="middle-truncate-tail">plain-name</span>');
	assertStringIncludes(git, 'aria-label="Branch: feature/plain-name"');

	const nonGit = renderWorktreePicker(appRenderSnapshot({}));
	assertFalse(nonGit.includes("worktree-picker"));
});

test("workspace rows show each collapsed path once", () => {
	const home = os.homedir();
	const html = renderWorkspaceDialogMenu(
		appRenderSnapshot({
			workspacePath: home,
			recentWorkspaces: [`${home}/projects/pi-ui`],
		}),
	);

	assertStringIncludes(html, ">~<");
	assertStringIncludes(html, ">~/projects/pi-ui<");
	assertStringIncludes(html, 'aria-selected="true"');
	assertFalse(
		new RegExp(`>\\s*${escapeRegExp(home)}(?:/projects/pi-ui)?\\s*<`).test(html),
	);
});

test("workspace dialog unifies recent and folder browser controls", () => {
	const dialogHtml = renderWorkspaceDialog(
		appRenderSnapshot({
			workspacePath: "/workspace",
			recentWorkspaces: ["/workspace"],
		}),
	);

	assertStringIncludes(dialogHtml, 'id="workspace-dialog"');
	assertStringIncludes(dialogHtml, 'id="workspace-dialog-body"');
	assertStringIncludes(dialogHtml, "Recent");
	assertStringIncludes(dialogHtml, "Browse");
	assertStringIncludes(dialogHtml, "/workspace/open");
	assertStringIncludes(dialogHtml, "/sessions/fork-to-workspace");
	assertStringIncludes(dialogHtml, "/workspace/browse");

	const browseHtml = renderWorkspaceBrowserContent({
		path: "C:\\",
		parent: WORKSPACE_DRIVES_PATH,
		directories: ["C:\\Projects"],
		drives: ["C:\\", "D:\\"],
		breadcrumbs: [
			{ label: "This PC", path: WORKSPACE_DRIVES_PATH },
			{ label: "C:", path: "C:\\" },
		],
		homePath: "C:\\Users\\igor",
		showHidden: false,
	});

	assertStringIncludes(browseHtml, 'id="workspace-dialog-body"');
	assertStringIncludes(browseHtml, "Show hidden");
	assertStringIncludes(browseHtml, "Open folder");
	assertStringIncludes(browseHtml, "Fork session");
	assertStringIncludes(browseHtml, ">This PC</button>");
	assertStringIncludes(browseHtml, ">D:</button>");
	assertStringIncludes(browseHtml, ">.. (This PC)</span>");
	assertStringIncludes(browseHtml, ">Projects</span>");
	assertStringIncludes(browseHtml, 'role="option"');
	assertStringIncludes(browseHtml, "data-keep-command-open");

	const homeBrowseHtml = renderWorkspaceBrowserContent({
		path: "/home/igor",
		parent: "/home",
		directories: ["/home/igor/Downloads", "/home/igor/docs"],
		drives: [],
		breadcrumbs: [{ label: "~", path: "/home/igor" }],
		homePath: "/home/igor",
		showHidden: false,
	});
	assertStringIncludes(homeBrowseHtml, 'href="#pi-icon-folder-down"');
	assertStringIncludes(homeBrowseHtml, 'href="#pi-icon-folder"');
});

test("workspace picker only opens existing workspace suggestions", () => {
	const html = renderWorkspaceDialogMenu(
		appRenderSnapshot({
			workspacePath: "/workspace",
			recentWorkspaces: [],
		}),
	);

	assertFalse(html.includes("Open typed path"));
	assertFalse(html.includes("data-empty"));
	assertStringIncludes(html, "Recent workspaces");
});

test("model picker distinguishes missing auth from an unselected model", () => {
	const withoutProvider = renderModelPicker(
		appRenderSnapshot({
			models: [],
			currentModel: undefined,
		}),
	);
	assertStringIncludes(withoutProvider, "no provider");
	assertStringIncludes(withoutProvider, "Log in to a provider");
	assertStringIncludes(withoutProvider, "/auth/open-login");
	assertFalse(withoutProvider.includes("dropdown-menu"));

	const withoutSelection = renderModelPicker(
		appRenderSnapshot({
			models: [
				{
					id: "claude-sonnet",
					provider: "anthropic",
					name: "Claude Sonnet",
					configured: true,
					scoped: false,
				},
			],
			currentModel: undefined,
		}),
	);
	assertStringIncludes(withoutSelection, "choose model");
	assertStringIncludes(withoutSelection, 'aria-label="Models"');
	assertStringIncludes(withoutSelection, "@post('/models/refresh', { payload: {} })");
	assertStringIncludes(withoutSelection, 'placeholder="Search models…"');
	const rows = renderModelOptions(
		[
			{
				id: "claude-sonnet",
				provider: "anthropic",
				name: "Claude Sonnet",
				configured: true,
				scoped: false,
			},
		],
		undefined,
	);
	assertStringIncludes(rows, ">claude-sonnet</span>");
	assertFalse(withoutSelection.includes("data-model-search-order"));
	assertFalse(withoutSelection.includes("window.piUi.modelSearch"));
	assertFalse(
		renderModelPicker(
			appRenderSnapshot({
				models: [
					{
						id: "claude-sonnet",
						provider: "anthropic",
						name: "Claude Sonnet",
						configured: true,
						scoped: false,
					},
				],
			}),
		).includes("No models found."),
	);
	assertStringIncludes(
		renderModelOptions([], undefined),
		'<p class="command-empty" role="status">No models found.</p>',
	);
});

test("model picker shows only the final model name in its trigger", () => {
	const html = renderModelPicker(
		appRenderSnapshot({
			models: [
				{
					id: "deepseek-ai/DeepSeek-R1",
					provider: "huggingface",
					name: "DeepSeek R1",
					configured: true,
					scoped: false,
				},
			],
			currentModel: "huggingface/deepseek-ai/DeepSeek-R1",
		}),
	);

	assertStringIncludes(html, ">DeepSeek-R1</span>");
	const rows = renderModelOptions(
		[
			{
				id: "deepseek-ai/DeepSeek-R1",
				provider: "huggingface",
				name: "DeepSeek R1",
				configured: true,
				scoped: false,
			},
		],
		"huggingface/deepseek-ai/DeepSeek-R1",
	);
	assertStringIncludes(rows, ">deepseek-ai/DeepSeek-R1</span>");
});

test("thinking picker describes every supported maximum level", () => {
	const html = renderThinkingPicker(
		appRenderSnapshot({
			thinkingLevel: "max",
			thinkingLevels: ["xhigh", "max"],
		}),
	);

	assertStringIncludes(html, "Extra-high reasoning");
	assertStringIncludes(html, "Maximum reasoning");
});

test("file picker renders single-line rows with icons, muted directory paths, no pills, and escaped values", () => {
	const html = renderFilePickerResults([
		{
			value: `@src/<dir>/"<unsafe>.ts`,
			label: `<unsafe>.ts`,
			description: `src/<dir>/<unsafe>.ts`,
		},
		{
			value: "@package.json",
			label: "package.json",
			description: "package.json",
		},
		{
			value: "@packaging/aur/pi-ui-git/",
			label: "pi-ui-git/",
			description: "packaging/aur/pi-ui-git",
		},
	]);
	assertStringIncludes(html, 'id="file-picker-results"');
	assertStringIncludes(html, 'role="listbox"');
	assertStringIncludes(html, 'role="option"');
	assertStringIncludes(html, "#pi-icon-file-code");
	assertStringIncludes(html, "#pi-icon-file-json");
	assertStringIncludes(html, "#pi-icon-folder");
	assertStringIncludes(
		html,
		'<span class="picker-row-file-name">&lt;unsafe&gt;.ts</span>',
	);
	assertStringIncludes(
		html,
		'<span class="picker-row-file-path">src/&lt;dir&gt;</span>',
	);
	assertStringIncludes(html, '<span class="picker-row-file-path">packaging/aur</span>');
	assertFalse(html.includes('class="badge"'));
	assertFalse(html.includes('<span class="picker-row-file-path">package.json</span>'));
});

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
