import { test } from "bun:test";
import { rm } from "node:fs/promises";

import { toolTitleParts } from "#src/agent/tool-presentation.ts";
import { AppStore } from "#src/state/app-store.ts";
import { loadHighlighter } from "#src/ui/diffs.ts";
import { MessageRenderService } from "#src/ui/message-render-service.ts";
import { renderMessage, renderMessages } from "#src/ui/messages.tsx";
import type { AppMessage } from "#src/ui/render-state.ts";
import {
	assertEquals,
	assertStringExcludes,
	assertStringIncludes,
} from "#testing/assertions";
import { makeTempDir } from "#testing/temp";

function tool(overrides: Partial<AppMessage> = {}): AppMessage {
	return {
		id: "tool-1",
		role: "tool",
		state: "success",
		text: "",
		timestamp: new Date(0),
		title: "Read file",
		...overrides,
	};
}

test("user messages render attached images without placeholder text", () => {
	const html = renderMessage({
		id: "user-image",
		role: "user",
		text: "check this",
		attachments: [
			{
				name: "image.png",
				image: { data: "aW1hZ2U=", mimeType: "image/png" },
			},
			{ name: "notes.txt", mimeType: "text/plain", path: "/tmp/notes.txt" },
		],
		timestamp: new Date(0),
	});
	assertStringIncludes(html, 'src="data:image/png;base64,aW1hZ2U="');
	assertStringIncludes(
		renderMessage({
			id: "user-image-url",
			role: "user",
			text: "",
			attachments: [
				{
					name: "image.png",
					image: { url: "/sessions/image?id=one", mimeType: "image/png" },
				},
			],
			timestamp: new Date(0),
		}),
		'src="/sessions/image?id=one&thumb=1"',
	);
	const sized = renderMessage({
		id: "user-image-sized",
		role: "user",
		text: "",
		attachments: [
			{
				name: "image.png",
				image: {
					url: "/sessions/image?id=two",
					mimeType: "image/png",
					width: 1600,
					height: 1200,
				},
			},
		],
		timestamp: new Date(0),
	});
	// Thumbnail box is reserved from dimensions: no layout shift on load.
	assertStringIncludes(sized, 'width="384"');
	assertStringIncludes(sized, 'height="288"');
	assertStringIncludes(sized, 'data-full-width="1600"');
	assertStringIncludes(sized, 'data-full-height="1200"');
	assertStringIncludes(sized, 'href="/sessions/image?id=two"');
	assertStringIncludes(html, '<button type="button" class="message-image-frame"');
	assertStringIncludes(html, "notes.txt");
	assertStringIncludes(html, "check this");
	assertStringIncludes(html, 'loading="lazy"');
	assertStringIncludes(html, 'decoding="async"');
	assertStringExcludes(html, "[image:");
});

test("tool messages render generated images only in expanded mode", () => {
	const message = tool({
		text: "created",
		attachments: [
			{
				name: "Tool image 1",
				image: { data: "aW1hZ2U=", mimeType: "image/png" },
			},
		],
	});
	const expanded = renderMessage(message, false);
	assertStringIncludes(expanded, 'src="data:image/png;base64,aW1hZ2U="');
	assertStringIncludes(expanded, 'alt="Tool image 1"');
	assertStringExcludes(renderMessage(message), "aW1hZ2U=");
});

test("message projection replaces inline image data with stable URLs", () => {
	const store = new AppStore();
	let registrations = 0;
	const renderer = new MessageRenderService(store, () => {}, {
		registerImage: () => {
			registrations += 1;
			return "/sessions/image?id=one";
		},
	});
	// 1x1 png; projection probes the header to reserve the box.
	const data =
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
	store.transcript.replaceMessages([
		{
			role: "user",
			text: "",
			attachments: [{ name: "image.png", image: { data, mimeType: "image/png" } }],
			timestamp: new Date(0),
		},
	]);
	const message = renderer.projectMessages(store.transcript.messages)[0];
	assertEquals(message.attachments?.[0].image, {
		url: "/sessions/image?id=one",
		mimeType: "image/png",
		width: 1,
		height: 1,
	});
	renderer.projectMessages(store.transcript.messages);
	assertEquals(registrations, 1);
});

test("assistant messages summarize preceding tool activity", () => {
	const store = new AppStore();
	const renderer = new MessageRenderService(store, () => {});
	store.transcript.replaceMessages([
		{ role: "user", text: "fix it", timestamp: new Date(0) },
		{ role: "thought", text: "planning", timestamp: new Date(1_000) },
		{ role: "tool", text: "", timestamp: new Date(2_000), title: "read" },
		{ role: "thought", text: "editing", timestamp: new Date(3_000) },
		{ role: "tool", text: "", timestamp: new Date(4_000), title: "edit" },
		{ role: "assistant", text: "done", timestamp: new Date(65_000) },
	]);
	const assistant = renderer.projectMessages(store.transcript.messages).at(-1)!;
	assertEquals(assistant.activitySummary, {
		duration: "1m 4s",
		stepCount: 2,
		thoughtCount: 2,
		expanded: false,
	});
	const html = renderMessage(assistant);
	assertStringIncludes(html, "completed 2 steps in 1m 4s");
});

test("system messages make share URLs actionable and escape text", () => {
	const html = renderMessage({
		id: "share-1",
		role: "system",
		text: "Share <ready>: https://pi.dev/session/#gist-id",
		timestamp: new Date(0),
	});
	assertStringIncludes(html, "Share &lt;ready&gt;:");
	assertStringIncludes(html, 'href="https://pi.dev/session/#gist-id"');
	assertStringIncludes(html, 'target="_blank"');
});

test("notices show their level, and pi-ui notices default to warning", () => {
	const notice = (level?: AppMessage["level"]) =>
		renderMessage({
			id: "n",
			role: "notice",
			text: "65.0 tps",
			level,
			timestamp: new Date(0),
		});
	assertStringIncludes(notice("info"), 'data-state="info"');
	assertStringIncludes(notice("error"), 'data-state="error"');
	assertStringIncludes(notice(), 'data-state="warning"');
});

test("error messages expand only when details exceed the visible summary", () => {
	const plain = renderMessage({
		id: "err-plain",
		role: "system",
		state: "error",
		text: "Error: Provider unavailable",
		timestamp: new Date(0),
	});
	assertStringIncludes(plain, 'role="alert"');
	assertStringIncludes(plain, "Provider unavailable");
	assertStringExcludes(plain, "<details");

	const structured = renderMessage({
		id: "err-json",
		role: "system",
		state: "error",
		text: 'Error 429: {"error":{"message":"Rate limit exceeded","code":429}}',
		timestamp: new Date(0),
	});
	assertStringIncludes(structured, "<details");
	assertStringIncludes(structured, "Rate limit exceeded");
	assertStringIncludes(structured, "&quot;code&quot;: 429");
});

test("bodyless tools show only their title", () => {
	const html = renderMessage(tool());
	assertStringIncludes(html, "Read file");
	assertStringExcludes(html, "Working…");
	assertStringExcludes(html, "<details");
});

test("shell tools collapse settled output by default and escape expanded output", () => {
	const message = tool({
		format: "output",
		meta: "42ms",
		text: '<script>alert("output")</script>',
		titleParts: [
			{ text: "$ " },
			{ highlight: "bash", mono: true, text: "printf 'a very long command'" },
		],
	});
	const collapsed = renderMessage(message);
	assertStringIncludes(collapsed, "&#x27;a very long command&#x27;");
	assertStringIncludes(collapsed, "42ms");
	assertStringIncludes(collapsed, 'aria-expanded="false"');
	assertStringExcludes(collapsed, "&lt;script&gt;");

	const expanded = renderMessage({ ...message, toolExpanded: true });
	assertStringIncludes(expanded, 'aria-expanded="true"');
	assertStringIncludes(expanded, "&lt;script&gt;");
	assertStringExcludes(expanded, "<script>");
});

test("shell commands trim leading blank lines and trailing newlines so $ stays on the first line", async () => {
	await loadHighlighter();
	const html = renderMessage(
		tool({
			titleParts: toolTitleParts("bash", {
				command: "\n  \nadb devices\nsleep 1\n\n",
				timeout: 10,
			}),
		}),
	);
	assertStringExcludes(html, '<span class="shell-line"></span>');
	assertEquals(html.match(/class="shell-line"/g)?.length, 2);
	assertStringIncludes(html, 'adb devices</span>\n<span class="shell-line"');
	assertStringIncludes(
		html,
		'sleep 1<span class="tool-title-mono tool-title-muted"> timeout\u00A010s</span></span>',
	);
});

test("codemode shows nested calls inline in default mode and full script/output when expanded", async () => {
	await loadHighlighter();
	const code = '// preserve comments\ntext("<script>");';
	const message = tool({
		titleParts: toolTitleParts("codemode", { code }),
		text: "parent output",
		format: "output",
		nestedCalls: {
			calls: [
				{
					id: "code/1",
					name: "read",
					arguments: { path: "notes.txt" },
					status: "ok",
					durationMs: 0,
				},
				{
					id: "code/2",
					name: "read",
					status: "unfinished",
					argumentsBytes: 100_000,
				},
			],
			complete: false,
		},
	});
	const defaultHtml = renderMessage(message);
	assertEquals(defaultHtml.match(/id="message-tool-1"/g)?.length, 1);
	for (const text of [
		"Nested tool calls",
		"notes.txt",
		"0ms",
		"unfinished",
		"Nested call record is incomplete.",
	])
		assertStringIncludes(defaultHtml, text);
	assertStringExcludes(defaultHtml, "parent output");
	assertStringExcludes(defaultHtml, "// preserve comments");
	assertStringExcludes(defaultHtml, "arguments omitted: 100000 bytes");

	const expandedNested = renderMessage({
		...message,
		expandedNestedCallIds: ["tool-1-code/2"],
	});
	assertStringIncludes(expandedNested, "arguments omitted: 100000 bytes");

	const expanded = renderMessage({ ...message, toolExpanded: true });
	for (const text of [
		"parent output",
		"color:light-dark(",
		"// preserve comments",
		"&lt;script&gt;",
		"tool-input-surface",
	])
		assertStringIncludes(expanded, text);
	assertStringIncludes(expanded, 'id="message-tool-1-code/1"');
	assertStringExcludes(expanded, "<script>");
	assertStringExcludes(expanded, "tool-pre-output");

	const running = renderMessage({ ...message, state: "running" });
	assertStringIncludes(running, 'aria-label="Running"');
	assertStringIncludes(running, 'aria-expanded="false"');
	assertStringIncludes(running, "data-elapsed-start=");
	assertStringExcludes(running, "parent output");
	assertStringExcludes(running, "unfinished");
});

test.each(["bash", "codemode"])(
	"compact %s previews omit long source, later lines, and outputs while keeping nested calls visible",
	async (name) => {
		await loadHighlighter();
		const source = `text("${"😀".repeat(300)}hidden_tail");\ntext("hidden_line");`;
		const message = tool({
			titleParts: toolTitleParts(name, { command: source, code: source }),
			text: "hidden_output",
			format: "output",
			nestedCalls: {
				complete: true,
				calls: [
					{
						id: "nested_visible",
						name: "read",
						arguments: { path: "visible_path" },
						status: "ok",
					},
				],
			},
		});
		const compact = renderMessage(message, true);
		for (const hidden of ["hidden_tail", "hidden_line", "hidden_output", "\uFFFD"])
			assertStringExcludes(compact, hidden);
		assertStringIncludes(compact, "visible_path");
		assertStringIncludes(compact, 'aria-expanded="false"');
		assertStringIncludes(compact, "tool-row-toggle");
		const expanded = renderMessage({ ...message, toolExpanded: true });
		for (const full of [
			"hidden_tail",
			"hidden_line",
			"hidden_output",
			"visible_path",
		])
			assertStringIncludes(expanded, full);
		assertStringIncludes(expanded, 'aria-expanded="true"');
	},
);

test("compact plain input and fallback titles stay bounded and escaped", () => {
	const source = `<script>${"a".repeat(300)}hidden_tail`;
	for (const message of [
		tool({ title: source }),
		tool({ titleParts: [{ text: source, mono: true }] }),
	]) {
		const compact = renderMessage(message, true);
		assertStringIncludes(compact, "&lt;script&gt;");
		assertStringIncludes(compact, "…");
		assertStringExcludes(compact, "hidden_tail");
		assertStringIncludes(
			renderMessage({ ...message, toolExpanded: true }),
			"hidden_tail",
		);
	}
});

test("nested edits show tinted diff counts and compact codemode surfaces nested failures", async () => {
	await loadHighlighter();
	const store = new AppStore();
	const renderer = new MessageRenderService(store, () => {});
	store.transcript.replaceMessages([
		{
			role: "tool",
			title: "codemode",
			titleParts: toolTitleParts("codemode", { code: "await tools.edit(...)" }),
			text: "",
			state: "success",
			meta: "12ms",
			timestamp: new Date(0),
			nestedCalls: {
				complete: true,
				calls: [
					{
						id: "c1",
						name: "edit",
						arguments: {
							path: "src/app.ts",
							edits: [{ oldText: "a\nb\nc", newText: "a\nx\ny\nc" }],
						},
						status: "ok",
						durationMs: 3,
					},
					{
						id: "c2",
						name: "bash",
						arguments: { command: "bun test" },
						status: "error",
						error: "1 failed",
					},
				],
			},
		},
	]);
	const id = store.transcript.messages[0].id;
	const html = renderer.renderMessageElement(id)!;
	assertStringIncludes(html, '<span class="tool-meta-add">+2</span>');
	assertStringIncludes(html, '<span class="tool-meta-del">-1</span>');
	assertStringIncludes(html, '<span class="tool-meta-error">1 failed</span>');
	assertStringIncludes(html, "color:light-dark(");
});

test("older messages use one wrapper with a load spinner", () => {
	const message: AppMessage = {
		id: "user-1",
		role: "user",
		text: "hello",
		timestamp: new Date(0),
	};
	const html = renderMessages([message], true);
	assertStringIncludes(html, "data-indicator:_history-loading");
	assertStringIncludes(html, 'data-show="$_historyLoading"');
	assertStringIncludes(html, "@post('/messages/older'");
	assertStringIncludes(html, "data-on:pi-ui-older=");
	assertStringIncludes(html, "!$_historyLoading");
	assertStringIncludes(html, "Loading older messages");
	const idle = renderMessages([message], false);
	assertStringIncludes(idle, 'id="older-messages-trigger"');
	assertStringExcludes(idle, 'data-active="1"');
	assertStringExcludes(idle, "@post('/messages/older'");
});

test("thought visibility does not wait for per-row signal effects", () => {
	const html = renderMessage({
		id: "thought-1",
		role: "thought",
		text: "**reasoning**",
		timestamp: new Date(0),
	});
	assertStringIncludes(html, 'id="message-thought-1"');
	assertStringIncludes(html, 'class="thought-content"');
	assertStringIncludes(html, '<strong data-markdown="strong">reasoning</strong>');
	assertStringExcludes(html, "data-show");
	assertStringExcludes(html, "data-ignore-morph");
});

test("collapsed thinking renders expandable details with active and completed states", () => {
	const store = new AppStore();
	store.thinkingHidden = true;
	const renderer = new MessageRenderService(store, () => {});
	const thoughtId = store.transcript.appendMessage(
		"thought",
		"**Inspecting `tool_output` layout**\nChecking margins",
	);
	const streaming = renderer.renderMessageElement(thoughtId)!;
	assertStringIncludes(streaming, "thought-details");
	assertStringIncludes(streaming, 'data-state="running"');
	assertStringIncludes(streaming, '<span class="thought-summary-label">thought</span>');
	assertStringIncludes(
		streaming,
		'<span class="thought-preview">Inspecting tool_output layout</span>',
	);

	store.transcript.finishAssistant();
	const finished = renderer.renderMessageElement(thoughtId)!;
	assertStringIncludes(finished, 'data-state="thought"');
	assertStringIncludes(finished, '<span class="thought-summary-label">thought</span>');
});

test("compact tool output shows summary badges, collapses errors, and toggles one tool", () => {
	const store = new AppStore();
	const patched: string[] = [];
	const renderer = new MessageRenderService(
		store,
		(_html, selector) => {
			patched.push(selector);
		},
		{},
		{ schedule: () => {}, flush: () => renderer.patchChangedMessages(false) },
	);
	store.transcript.replaceMessages([
		{
			role: "tool",
			title: "edit app.ts",
			timestamp: new Date(0),
			text: "--- a/app.ts\n+++ b/app.ts\n-old\n+new\n+more",
			format: "diff",
			state: "success",
		},
		{
			role: "tool",
			title: "bash",
			timestamp: new Date(1_000),
			text: "command failed\nexit code 1",
			format: "output",
			state: "error",
		},
	]);
	const [editMsg, errorMsg] = store.transcript.messages;
	const compactEdit = renderer.renderMessageElement(editMsg.id)!;
	assertStringIncludes(compactEdit, "tool-row-toggle");
	assertStringIncludes(compactEdit, 'aria-expanded="false"');
	assertStringIncludes(compactEdit, '<span class="tool-meta-add">+2</span>');
	assertStringIncludes(compactEdit, '<span class="tool-meta-del">-1</span>');

	const collapsedError = renderer.renderMessageElement(errorMsg.id)!;
	assertStringIncludes(collapsedError, "tool-row-toggle");
	assertStringIncludes(collapsedError, 'aria-expanded="false"');
	assertStringExcludes(collapsedError, "command failed");

	renderer.toggleMessageExpand(editMsg.id);
	assertEquals(patched, [`#message-${editMsg.id}`]);
	const expandedEdit = renderer.renderMessageElement(editMsg.id)!;
	assertStringIncludes(expandedEdit, "tool-row-toggle");
	assertStringIncludes(expandedEdit, 'aria-expanded="true"');

	renderer.toggleMessageExpand(errorMsg.id);
	const expandedError = renderer.renderMessageElement(errorMsg.id)!;
	assertStringIncludes(expandedError, "tool-row-toggle");
	assertStringIncludes(expandedError, 'aria-expanded="true"');
	assertStringIncludes(expandedError, "command failed");
});

test("minimal mode summarizes thinking-only turns, skips hidden thought markdown, and expands turns", () => {
	const store = new AppStore();
	store.minimalMode = true;
	const patched: string[] = [];
	const renderer = new MessageRenderService(
		store,
		(_html, selector) => {
			patched.push(selector);
		},
		{},
		{ schedule: () => {}, flush: () => renderer.patchChangedMessages(false) },
	);
	store.transcript.replaceMessages([
		{ role: "user", text: "explain", timestamp: new Date(0) },
		{ role: "thought", text: "**secret reasoning**", timestamp: new Date(1_000) },
		{ role: "assistant", text: "answer", timestamp: new Date(5_000) },
	]);
	const [, thought, assistant] = store.transcript.messages;
	const hiddenThought = renderer.renderMessageElement(thought.id)!;
	assertStringExcludes(hiddenThought, "secret reasoning");
	assertStringIncludes(hiddenThought, "minimal-activity");

	const summaryHtml = renderer.renderMessageElement(assistant.id)!;
	assertStringIncludes(summaryHtml, "thought for 4s");
	assertStringIncludes(summaryHtml, 'aria-expanded="false"');

	renderer.toggleMessageExpand(assistant.id);
	assertEquals(patched, [`#message-${assistant.id}`, `#message-${thought.id}`]);
	const expandedSummary = renderer.renderMessageElement(assistant.id)!;
	assertStringIncludes(expandedSummary, 'aria-expanded="true"');
	const expandedThought = renderer.renderMessageElement(thought.id)!;
	assertStringIncludes(expandedThought, "minimal-turn-expanded");
	assertStringIncludes(
		expandedThought,
		'<strong data-markdown="strong">secret reasoning</strong>',
	);
});

test("minimal live tool rows keep errors collapsed, tick while active, and settle on stop", () => {
	const store = new AppStore();
	store.minimalMode = true;
	store.transcript.setActivityText("Working…");
	const renderer = new MessageRenderService(store, () => {});
	store.transcript.replaceMessages([
		{ role: "thought", text: "planning", timestamp: new Date(1_000) },
		{
			role: "tool",
			title: "html missing",
			text: "HTML file not found",
			format: "output",
			state: "error",
			timestamp: new Date(6_000),
		},
	]);
	const toolId = store.transcript.messages[1].id;
	const active = renderer.renderMessageElement(toolId)!;
	assertStringIncludes(active, 'data-state="running"');
	assertStringIncludes(active, 'data-elapsed-start="1000"');
	assertStringExcludes(active, "HTML file not found");

	store.transcript.setActivityText(undefined);
	const stopped = renderer.renderMessageElement(toolId)!;
	assertStringIncludes(stopped, 'data-state="error"');
	assertStringIncludes(stopped, "5s");
	assertStringExcludes(stopped, "data-elapsed-start=");
});

test.each([
	{
		name: "codemode",
		titleParts: toolTitleParts("codemode", {
			code: Array.from(
				{ length: 20 },
				(_, i) => `const line${i + 1} = ${i + 1};`,
			).join("\n"),
		}),
		first: "line1",
		last: "line20",
		text: "",
	},
	{
		name: "bash",
		titleParts: toolTitleParts("bash", {
			command: Array.from({ length: 12 }, (_, i) => `echo line_${i + 1}`).join(
				"\n",
			),
			timeout: 20,
		}),
		first: "echo line_1",
		last: "echo line_12",
		headerExtra: "timeout\u00A020s",
		text: "stdout line",
	},
])(
	"$name block input collapses to a 1-line preview and expands into tool-input-surface on toggle",
	({ name, titleParts, first, last, headerExtra, text }) => {
		const store = new AppStore();
		const patched: string[] = [];
		const renderer = new MessageRenderService(
			store,
			(_html, selector) => {
				patched.push(selector);
			},
			{},
			{ schedule: () => {}, flush: () => renderer.patchChangedMessages(false) },
		);
		store.transcript.replaceMessages([
			{
				role: "tool",
				title: name,
				titleParts,
				text,
				state: "success",
				timestamp: new Date(0),
			},
		]);
		const [tool] = store.transcript.messages;
		const collapsed = renderer.renderMessageElement(tool.id)!;
		assertStringIncludes(collapsed, first);
		assertStringExcludes(collapsed, last);
		assertStringIncludes(collapsed, 'aria-expanded="false"');

		renderer.toggleMessageExpand(tool.id);
		assertEquals(patched, [`#message-${tool.id}`]);
		const expanded = renderer.renderMessageElement(tool.id)!;
		const [expandedHeader = "", expandedBody = ""] = expanded.split("tool-body");
		assertStringIncludes(expandedHeader, name);
		assertStringExcludes(expandedHeader, first);
		if (headerExtra) assertStringIncludes(expandedHeader, headerExtra);
		assertStringIncludes(expandedBody, first);
		assertStringIncludes(expandedBody, last);
		assertStringIncludes(expandedBody, "tool-input-surface");
		if (text) assertStringIncludes(expandedBody, text);
		assertStringIncludes(expanded, 'aria-expanded="true"');
	},
);

test("nested tool call command expands independently on toggle", () => {
	const store = new AppStore();
	const patched: string[] = [];
	const renderer = new MessageRenderService(
		store,
		(_html, selector) => {
			patched.push(selector);
		},
		{},
		{ schedule: () => {}, flush: () => renderer.patchChangedMessages(false) },
	);
	const bashCmd = Array.from(
		{ length: 20 },
		(_, i) => `echo nested_line_${i + 1}`,
	).join("\n");
	store.transcript.replaceMessages([
		{
			role: "tool",
			title: "codemode",
			titleParts: [
				{ text: "codemode" },
				{
					text: "await tools.bash({ command })",
					mono: true,
					highlight: "javascript",
				},
			],
			nestedCalls: {
				complete: true,
				calls: [
					{
						id: "c1",
						name: "bash",
						arguments: { command: bashCmd },
						status: "ok",
					},
				],
			},
			text: "",
			state: "success",
			timestamp: new Date(0),
		},
	]);
	const [tool] = store.transcript.messages;
	const defaultHtml = renderer.renderMessageElement(tool.id)!;
	assertStringIncludes(defaultHtml, "nested_line_1");
	assertStringExcludes(defaultHtml, "nested_line_20");

	renderer.toggleMessageExpand(`${tool.id}-c1`);
	assertEquals(patched, [`#message-${tool.id}`]);
	const expanded = renderer.renderMessageElement(tool.id)!;
	assertStringIncludes(expanded, "nested_line_20");
	assertStringIncludes(expanded, "tool-input-surface");
});

test("user messages linkify only existing @file mentions and file attachments", async () => {
	const workspace = await makeTempDir();
	try {
		await Bun.write(`${workspace}/real.ts`, "");
		await Bun.write(`${workspace}/my file.ts`, "");
		const html = renderMessage(
			{
				id: "u1",
				role: "user",
				text: 'Review @real.ts, @"my file.ts", @missing.ts (not user@example.com) <script>',
				attachments: [
					{
						name: "notes.md",
						path: "/tmp/notes.md",
						mimeType: "text/markdown",
					},
				],
				timestamp: new Date(0),
			},
			false,
			{ workspacePath: workspace },
		);
		assertStringIncludes(
			html,
			'<a class="file-mention-link" href="#" data-pi-file-path="real.ts">@real.ts</a>',
		);
		assertStringIncludes(
			html,
			'<a class="file-mention-link" href="#" data-pi-file-path="my file.ts">@&quot;my file.ts&quot;</a>',
		);
		assertStringExcludes(html, 'data-pi-file-path="missing.ts"');
		assertStringIncludes(html, "(not user@example.com)");
		assertStringIncludes(html, "&lt;script&gt;");
		assertStringIncludes(
			html,
			'<a class="message-file message-file-link" href="#" data-pi-file-path="/tmp/notes.md">',
		);
	} finally {
		await rm(workspace, { recursive: true });
	}
});

test("user messages render inline video previews for existing files and fall back to file pills when missing", async () => {
	const workspace = await makeTempDir();
	try {
		const clipPath = `${workspace}/demo.mp4`;
		await Bun.write(clipPath, new Uint8Array([0, 1, 2, 3]));
		const store = new AppStore();
		store.setWorkspacePath(workspace);
		const renderer = new MessageRenderService(store, () => {});
		store.transcript.replaceMessages([
			{
				role: "user",
				text: "check these",
				attachments: [
					{ name: "demo.mp4", path: clipPath, mimeType: "video/mp4" },
					{
						name: "gone.mp4",
						path: `${workspace}/gone.mp4`,
						mimeType: "video/mp4",
					},
				],
				timestamp: new Date(0),
			},
		]);
		const user = store.transcript.allMessages[0];
		const html = renderer.renderMessageElement(user.id)!;
		assertStringIncludes(html, '<div class="message-video-frame">');
		assertStringIncludes(
			html,
			`src="/workspace/files/content?path=${encodeURIComponent(clipPath)}&preview=1"`,
		);
		assertStringIncludes(html, "controls");
		assertStringIncludes(html, 'preload="metadata"');
		assertStringIncludes(html, `data-pi-file-path="${workspace}/gone.mp4"`);
		assertStringExcludes(html, `data-pi-file-path="${clipPath}"`);
	} finally {
		await rm(workspace, { recursive: true });
	}
});

test("tool titles space adjacent inline parts while keeping attached line ranges tight", () => {
	const store = new AppStore();
	const renderer = new MessageRenderService(store, () => {});
	store.transcript.replaceMessages([
		{
			role: "tool",
			title: "fetch https://example.com",
			titleParts: [
				{ text: "fetch" },
				{ text: "https://example.com", tone: "accent", mono: true },
				{ text: "body", tone: "muted", mono: true },
			],
			text: "",
			state: "success",
			timestamp: new Date(0),
		},
		{
			role: "tool",
			title: "read src/app.ts:1-10",
			titleParts: [
				{ text: "read" },
				{ text: "src/app.ts", tone: "accent", mono: true },
				{ text: ":1-10", tone: "muted", mono: true },
			],
			text: "",
			state: "success",
			timestamp: new Date(0),
		},
		{
			role: "tool",
			title: "codemode",
			titleParts: [
				{ text: "codemode" },
				{ text: "await tools.write({});", mono: true, highlight: "javascript" },
			],
			text: "",
			state: "error",
			timestamp: new Date(0),
		},
	]);
	const [fetchMsg, readMsg, codemodeMsg] = store.transcript.allMessages;
	const fetchHtml = renderer.renderMessageElement(fetchMsg.id)!;
	const readHtml = renderer.renderMessageElement(readMsg.id)!;
	const codemodeHtml = renderer.renderMessageElement(codemodeMsg.id)!;
	assertStringIncludes(
		fetchHtml,
		'<span class="tool-title-gap">fetch</span><span class="tool-title-gap tool-title-mono tool-title-accent">https://example.com</span><span class="tool-title-mono tool-title-muted">body</span>',
	);
	assertStringIncludes(
		readHtml,
		'<span class="tool-title-gap">read</span><span class="tool-title-mono tool-title-accent">src/app.ts</span><span class="tool-title-mono tool-title-muted">:1-10</span>',
	);
	assertStringIncludes(
		codemodeHtml,
		'<span class="tool-title-gap">codemode</span><span class="tool-title-mono tool-title-javascript"',
	);
});
