import { onTestFinished, test } from "bun:test";

import { attributesToString } from "@kitajs/html";

import { DatastarClientHub } from "#src/server/datastar-client-hub.ts";
import { AppStore } from "#src/state/app-store.ts";
import {
	type TranscriptMessageInput,
	TranscriptState,
} from "#src/state/transcript-state.ts";
import { projectBackendSignals, promptPlaceholder } from "#src/ui/backend-signals.ts";
import { loadHighlighter } from "#src/ui/diffs.ts";
import { renderPage } from "#src/ui/page.tsx";
import { UiRenderer } from "#src/ui/ui-renderer.ts";
import {
	assertEquals as assertEqual,
	assertStringExcludes as assertNotIncludes,
	assertStringIncludes as assertIncludes,
} from "#testing/assertions";
import { readUntil, responseReader } from "#testing/streams.ts";

const timestamp = new Date("2026-01-01T00:00:00.000Z");
const configuredModel = {
	id: "fixture-model",
	provider: "fixture",
	name: "Fixture model",
	configured: true,
	scoped: true,
};

test("restored messages render final Markdown in the transcript patch only", async () => {
	await loadHighlighter();
	const state = createState();
	state.toolOutputHidden = false;
	const reader = await openInitializedStateStream(state, connection().signal);
	state.replaceMessages([
		markdownMessage("```ts\nconst restored = true;\n```"),
		{
			role: "tool",
			text: "--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-old\n+new\n",
			timestamp,
			format: "diff",
		},
	]);
	const transcript = await readUntil(reader, (output) =>
		output.includes("data: selector #messages"),
	);
	assertIncludes(transcript, "color:light-dark(");
	assertIncludes(transcript, "pierre-diff");
	state.setActivityText("after restore");
	const tail = await readUntil(reader, (output) => output.includes("after restore"));
	assertNotIncludes(tail, "data: selector #message");
});

test("asynchronous state changes send one latest view instead of intermediate transcripts", async () => {
	const state = stateWithMessages(1);
	state.setSessionCatalog([
		{
			path: "/sessions/batch.jsonl",
			cwd: "/workspace",
			title: "Batch fixture",
			messageCount: 1,
			modified: "now",
		},
	]);
	const reader = await openInitializedStateStream(state, connection().signal);
	for (let index = 0; index < 4; index += 1) {
		state.appendMessage("tool", `batch output ${index}`, {
			title: `batch tool ${index}`,
			format: "pre",
		});
		state.updateSessionSummary("/sessions/batch.jsonl", (session) => ({
			...session,
			messageCount: index + 2,
		}));
		state.setUsage({ text: `batch usage ${index}`, costText: "$0.000" });
		state.setPromptEditorText(`batch draft ${index}`);
		await Promise.resolve();
	}
	const output = await readUntil(
		reader,
		(text) =>
			text.includes("batch usage 3") && text.includes('"prompt":"batch draft 3"'),
	);
	assertEqual(count(output, "data: selector #messages\n"), 0);
	assertEqual(count(output, "data: selector #message-list\n"), 1);
	const appendEvent = output
		.split("\n\n")
		.find((event) => event.includes("data: selector #message-list\n"))!;
	assertIncludes(appendEvent, "data: mode append\n");
	assertNotIncludes(appendEvent, "message 0");
	for (let index = 0; index < 4; index += 1)
		assertIncludes(appendEvent, `batch tool ${index}`);
	assertNotIncludes(output, "batch usage 0");
});

test("empty chat refreshes login on auth and updates placeholder on first message", async () => {
	const state = createState();
	const reader = responseReader(state.createStream(connection().signal));
	const initial = await readUntil(reader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	assertIncludes(initial, "messages-empty-login");
	assertIncludes(initial, '"_promptPlaceholder":"ask pi anything…"');

	state.setModels([configuredModel], "fixture/fixture-model");
	const authenticated = await readUntil(reader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	assertIncludes(authenticated, "data: selector #messages");
	assertNotIncludes(authenticated, "messages-empty-login");
	assertIncludes(authenticated, '"_promptPlaceholder":"ask fixture anything…"');

	state.appendMessage("user", "hello");
	const started = await readUntil(reader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	assertIncludes(started, "data: selector #messages");
	assertNotIncludes(started, "messages-empty-login");
	assertIncludes(started, '"_promptPlaceholder":"@ for files, / for commands…"');
});

test("promptPlaceholder normalizes model ids and follows chat state", () => {
	const msg = [{ id: "m-1", role: "user" as const, text: "hi", timestamp }];
	const cases = [
		[
			{ isTemporarySession: true, currentModel: "google/gemini-4-neon" },
			"temporary chat…",
		],
		[{ currentModel: "google/gemini-4-neon" }, "ask gemini anything…"],
		[
			{ currentModel: "amazon-bedrock/us.anthropic.claude-sonnet-4-v1:0" },
			"ask claude anything…",
		],
		[
			{ currentModel: "openrouter/meta-llama/llama-3.3-70b-instruct:free" },
			"ask llama anything…",
		],
		[{ currentModel: "custom/12345" }, "ask pi anything…"],
		[{ messages: msg, activityText: "Working" }, "steer or queue a follow-up…"],
		[{ messages: msg }, "@ for files, / for commands…"],
	] as const;
	for (const [overrides, expected] of cases) {
		assertEqual(
			promptPlaceholder({
				isTemporarySession: false,
				messages: [],
				activityText: undefined,
				currentModel: undefined,
				...overrides,
			}),
			expected,
		);
	}
});

test("tool display changes rerender only the active presentation", async () => {
	const state = createState();
	state.replaceMessages([
		{
			role: "tool",
			title: "edit app.ts",
			timestamp,
			text: "--- a/app.ts\n+++ b/app.ts\n-old_line\n+new_line",
			format: "diff",
			state: "success",
		},
	]);
	const controller = connection();
	const reader = responseReader(state.createStream(controller.signal));
	const initial = await readUntil(reader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	assertIncludes(initial, 'aria-expanded="false"');
	assertNotIncludes(initial, "diff-output");
	assertIncludes(initial, '<span class="tool-meta-add">+1</span>');
	assertIncludes(initial, '<span class="tool-meta-del">-1</span>');

	const id = state.messages[0]!.id;
	state.updateMessage(id, {
		text: "--- a/app.ts\n+++ b/app.ts\n-old_line\n+updated_line",
		meta: "9ms",
	});
	const update = await readUntil(reader, (text) => text.includes("9ms"));
	assertIncludes(update, 'aria-expanded="false"');
	assertNotIncludes(update, "updated_line");

	state.appendMessage("tool", "appended_output", {
		title: "append_preview",
		format: "output",
	});
	const appended = await readUntil(reader, (text) => text.includes("append_preview"));
	assertIncludes(appended, 'aria-expanded="false"');
	assertNotIncludes(appended, "appended_output");

	const older = state.renderer.messages.renderTranscript(state);
	assertNotIncludes(older, "updated_line");

	const reconnected = await readStateOutput(state, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	assertNotIncludes(reconnected, "updated_line");

	state.update(() => {
		state.toolOutputHidden = false;
	});
	const expanded = await readUntil(
		reader,
		(text) =>
			text.includes("data: selector #messages") &&
			text.includes('aria-expanded="true"'),
	);
	assertIncludes(expanded, "diff-output");
	assertIncludes(expanded, "appended_output");

	state.update(() => {
		state.minimalMode = true;
	});
	await readUntil(reader, (text) => text.includes('"_minimalMode":true'));
	assertIncludes(
		state.renderer.messages.renderMessageElement(id)!,
		"minimal-live-tool",
	);

	state.update(() => {
		state.minimalMode = false;
	});
	const restored = await readUntil(reader, (text) => text.includes("diff-output"));
	assertIncludes(restored, 'aria-expanded="true"');
});

test("parallel message updates all reach their final state", async () => {
	const state = createState();
	const controller = connection();
	const reader = await openInitializedStateStream(state, controller.signal);
	state.appendMessage("user", "first");
	await readUntil(reader, (text) => text.includes("first"));
	const firstId = state.appendMessage("tool", "", {
		title: "read",
		format: "pre",
		state: "running",
	});
	const secondId = state.appendMessage("tool", "", {
		title: "read",
		format: "pre",
		state: "running",
	});
	await readUntil(reader, (text) => text.includes(firstId) && text.includes(secondId));

	state.updateMessage(firstId, { title: "read first.ts", state: "success" });
	state.updateMessage(secondId, { title: "read second.ts", state: "success" });
	const updates = await readUntil(
		reader,
		(text) => text.includes("read first.ts") && text.includes("read second.ts"),
	);

	assertEqual(count(updates, "data: selector #message-"), 2);
	assertEqual(count(updates, 'data-state="success"'), 2);
});

test("older history patches only the loaded page and the trigger", async () => {
	const state = stateWithMessages(130);
	const controller = connection();
	const reader = await openInitializedStateStream(state, controller.signal);
	const older = state.loadOlderMessages();
	assertEqual(older.length, 30);
	state.renderer.patchOlderMessages(older);
	const output = await readUntil(reader, (text) => text.includes("restorePosition()"));
	assertEqual(output.indexOf("holdPosition()") >= 0, true);
	assertEqual(output.indexOf("holdPosition()") < output.indexOf("message 70"), true);
	assertEqual(output.indexOf("message 70") < output.indexOf("restorePosition()"), true);
	assertIncludes(output, "data: selector #older-messages-trigger");
	assertIncludes(output, "data: mode after");
	assertIncludes(output, "message 70");
	assertNotIncludes(output, "message 69");
	assertNotIncludes(output, "data: selector #messages");

	while (state.hasOlderMessages) {
		state.renderer.patchOlderMessages(state.loadOlderMessages());
	}
	const complete = await readUntil(reader, (text) =>
		text.includes('data: elements <div id="older-messages-trigger"'),
	);
	assertIncludes(complete, "message 0");
	assertNotIncludes(complete, 'data-active="1"');

	state.trimOldMessages(state.messages[0].id, state.messages[29].id);
	const trimmed = await readUntil(reader, (text) => text.includes('data-active="1"'));
	assertIncludes(trimmed, "data: mode remove");
	assertNotIncludes(trimmed, "data: selector #messages");
});

test("repaging morphs the transcript and moves to the recent page", async () => {
	const state = createState();
	state.replaceMessages(
		Array.from({ length: 80 }, (_, index) => ({
			role: "user" as const,
			text: `message ${index}`,
			timestamp,
		})),
	);
	state.loadOlderMessages();
	const controller = connection();
	const reader = await openInitializedStateStream(state, controller.signal);

	state.showRecentMessages();
	const output = await readUntil(reader, (text) =>
		text.includes("window.piUi.messageScroll.scrollBottom()"),
	);

	assertIncludes(output, 'id="messages"');
	assertIncludes(output, 'data-active="1"');
	assertIncludes(output, "message 50");
});

test("skill and compaction instructions render Markdown", () => {
	const state = createState();
	state.replaceMessages([
		{ role: "skill", text: "**Skill instructions**", timestamp },
		{ role: "compaction", text: "**Compaction summary**", timestamp },
	]);
	assertIncludes(
		projectedMessages(state)[0].renderedHtml ?? "",
		'<strong data-markdown="strong">',
	);
	assertIncludes(
		projectedMessages(state)[1].renderedHtml ?? "",
		'<strong data-markdown="strong">',
	);
});

test("background activation resumes streaming and highlights completed messages", async () => {
	await loadHighlighter();
	const background = new TranscriptState({ keys: "N", description: "New" });
	background.syncStreamingText("assistant", "```ts\nconst partial = true");
	background.appendMessage("tool", "still running", {
		state: "running",
		format: "code",
	});
	background.setActivityText("Working…");
	background.setQueuedMessages(["steer"], ["follow"]);

	const foreground = createState();
	foreground.toolOutputHidden = false;
	connect(foreground);
	foreground.restoreChat(background.snapshot());

	assertIncludes(projectedMessages(foreground)[0].renderedHtml ?? "", "partial");
	assertEqual(projectedMessages(foreground)[1].renderedHtml, undefined);
	assertEqual(foreground.activityText, "Working…");
	assertEqual(foreground.queuedSteeringMessages, ["steer"]);
	assertEqual(foreground.queuedFollowUpMessages, ["follow"]);

	background.finishAssistant();
	background.updateMessage(foreground.messages[1].id, { state: "success" });
	foreground.restoreChat(background.snapshot());
	assertIncludes(projectedMessages(foreground)[0].renderedHtml ?? "", "partial");
	assertIncludes(projectedMessages(foreground)[1].renderedHtml ?? "", "pierre-code");
});

test("a thrown update still commits its completed mutations", async () => {
	const state = createState();
	const controller = connection();
	const reader = await openInitializedStateStream(state, controller.signal);
	try {
		state.update(() => {
			state.setWorkspacePath("/tmp/committed-before-throw");
			throw new Error("stop");
		});
	} catch {
		// The mutator error is expected; already-applied state remains authoritative.
	}
	assertEqual(state.workspacePath, "/tmp/committed-before-throw");
	await readUntil(reader, (text) => text.includes("/tmp/committed-before-throw"));
});

test("messages added while offline appear on reconnect", async () => {
	const state = createState();
	state.toolOutputHidden = false;
	state.syncStreamingText("assistant", "offline answer");
	state.finishAssistant();
	const toolId = state.appendMessage("tool", "running", {
		format: "code",
		state: "running",
	});
	state.updateMessage(toolId, { text: "finished tool", state: "success" });
	state.setActivityText("disconnected");
	const restored = await readElementAndSignalPatches(
		responseReader(state.createStream(connection().signal)),
	);
	assertIncludes(restored, "offline answer");
	assertIncludes(restored, "pierre-code");
	assertIncludes(restored, "disconnected");
});

test("reconnecting during a turn resumes incremental streaming", async () => {
	const state = createState();
	state.syncStreamingText("assistant", "Before reconnect.\n\nPending");
	const id = state.messages[0]!.id;
	const reader = responseReader(state.createStream(connection().signal));
	const initial = await readElementAndSignalPatches(reader);
	assertIncludes(initial, "Before reconnect.");
	assertIncludes(initial, `id="message-${id}-pending"`);

	state.syncStreamingText(
		"assistant",
		"Before reconnect.\n\nPending closed.\n\nAfter reconnect",
	);
	const resumed = await readUntil(reader, (text) => text.includes("After reconnect"));
	assertIncludes(resumed, "data: mode replace");
	assertIncludes(resumed, "Pending closed.");
	assertNotIncludes(resumed, "Before reconnect.");
});

test("workspace switches stream prepared content and restore it on reconnect", async () => {
	const state = createState();
	const reader = await openInitializedStateStream(state, connection().signal);
	state.setWorkspacePath("/prepared", {
		branch: "main",
		changes: ["new/a.txt", "new/b.txt"].map((path) => ({
			path,
			status: "untracked",
			additions: 0,
			deletions: 0,
		})),
		commits: [],
		isGitRepository: true,
		changeCount: 1,
		revision: "review-1",
		initialView: { path: "new/a.txt", patch: "prepared diff contents" },
	});
	const output = await readUntil(reader, (text) => text.includes("review-1"));
	assertIncludes(output, "prepared diff contents");
	assertNotIncludes(output, "git-unloaded");
	const reconnect = await readStateOutput(state, (text) => text.includes("review-1"));
	assertIncludes(reconnect, "prepared diff contents");
	assertIncludes(output, '"branch":"main"');
	assertIncludes(output, 'id="workspace-review-data"');
	assertNotIncludes(output, 'id="workspace-review-data-region"');
});

test("title changes render escaped HTML on updates and reconnect, never executable scripts", async () => {
	const state = createState();
	const controller = connection();
	const reader = await openInitializedStateStream(state, controller.signal);
	state.setDocumentTitle("</title><script>globalThis.titleInjected = true</script>");
	const updated = await readUntil(reader, (text) =>
		text.includes('id="document-title"'),
	);
	assertIncludes(updated, "&lt;/title&gt;&lt;script&gt;");
	assertNotIncludes(updated, "<script>");
	assertNotIncludes(updated, "document.title =");
	const reconnect = await readStateOutput(state, (text) =>
		text.includes('id="document-title"'),
	);
	assertIncludes(reconnect, "&lt;/title&gt;&lt;script&gt;");
	assertNotIncludes(reconnect, "document.title =");
});

test("app stream refreshes current and background session statuses", async () => {
	const state = createState();
	const controller = connection();
	const nowIso = new Date().toISOString();
	const first = {
		path: "/sessions/first.jsonl",
		cwd: "/workspace",
		title: "First session",
		messageCount: 1,
		modified: "now",
		modifiedAt: nowIso,
	};
	const second = {
		path: "/sessions/second.jsonl",
		cwd: "/workspace",
		title: "Second session",
		messageCount: 2,
		modified: "earlier",
		modifiedAt: nowIso,
	};
	const response = state.renderer.createStream(controller.signal);
	const reader = responseReader(response);
	await readUntil(reader, (text) => text.includes("event: datastar-patch-signals"));

	state.update(() => {
		state.setCurrentSessionPath(first.path);
		state.setActivityText("Working…");
		state.setSessionCatalog([first, second]);
	});
	const running = await readUntil(reader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	assertIncludes(running, 'id="session-sidebar-content"');
	assertIncludes(running, 'aria-current="true"');
	assertIncludes(running, "First session");
	assertIncludes(running, 'aria-label="Current session running"');
	assertIncludes(running, "data: useViewTransition true");
	assertIncludes(running, "data: viewTransitionSelector #session-sidebar-viewport");

	state.updateSessionSummary(first.path, (session) => ({
		...session,
		title: "Renamed session",
	}));
	const renamed = await readUntil(reader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	assertIncludes(renamed, "Renamed session");
	assertNotIncludes(renamed, "data: useViewTransition true");

	// Ending the stream without changing visual row order skips the view transition.
	state.update(() => {
		state.setCurrentSessionPath(second.path);
		state.setActivityText(undefined);
		state.setSessionCatalog([{ ...first, backgroundStatus: "completed" }, second]);
	});
	const completed = await readUntil(reader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	assertIncludes(completed, 'aria-label="Background session completed"');
	assertIncludes(completed, 'id="session-sidebar-content"');
	assertIncludes(completed, 'aria-current="true"');
	assertNotIncludes(completed, 'aria-label="Current session running"');
	assertNotIncludes(completed, "data: useViewTransition true");

	// Reordering rows still triggers the scoped view transition.
	state.update(() => {
		state.setActivityText("Working…");
		state.setSessionCatalog([second, first]);
	});
	const reordered = await readUntil(reader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	assertIncludes(reordered, "data: useViewTransition true");
});

test("slash search is shared across connections and survives reconnect", async () => {
	const state = createState();
	state.setModels(
		["deepseek-v4", "claude-sonnet"].map((id) => ({
			id,
			provider: "fixture",
			name: id,
			configured: true,
			scoped: false,
		})),
		"fixture/deepseek-v4",
	);
	state.setSlashCommands([
		{ name: "login", description: "Log in", source: "system" },
		{ name: "skill:review", description: "Review code", source: "skill" },
	]);
	const first = connection();
	const second = connection();
	const reconnect = connection();
	const firstReader = responseReader(state.renderer.createStream(first.signal));
	const secondReader = responseReader(state.renderer.createStream(second.signal));
	await readUntil(firstReader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	await readUntil(secondReader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	state.renderer.setSlashSearch("review");
	const firstFiltered = await readUntil(firstReader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	const secondFiltered = await readUntil(secondReader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	for (const filtered of [firstFiltered, secondFiltered]) {
		assertIncludes(filtered, 'id="model-select-options"');
		assertNotIncludes(filtered, 'id="model-option-fixture%2Fdeepseek-v4"');
		assertIncludes(filtered, 'id="slash-option-skill%3Areview"');
		assertNotIncludes(filtered, 'id="slash-option-login"');
	}

	state.setThinking("high", ["off", "high"]);
	const update = await readUntil(firstReader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	assertNotIncludes(update, 'id="slash-option-login"');
	first.abort();
	const restored = await readUntil(
		responseReader(state.renderer.createStream(reconnect.signal, "", "review")),
		(text) => text.includes("event: datastar-patch-signals"),
	);
	assertIncludes(restored, 'id="model-select-options"');
	assertNotIncludes(restored, 'id="model-option-fixture%2Fdeepseek-v4"');
	assertIncludes(restored, 'id="slash-option-skill%3Areview"');
	assertNotIncludes(restored, 'id="slash-option-login"');
});

test("setSlashSearch resolves async argument completions and drops stale results", async () => {
	const state = createState();
	state.setSlashCommands([{ name: "docs", description: "Docs", source: "extension" }]);
	const client = connection();
	const reader = responseReader(state.renderer.createStream(client.signal));
	await readUntil(reader, (text) => text.includes("event: datastar-patch-signals"));

	let resolveStale!: (items: Array<{ value: string; label: string }>) => void;
	const staleCall = state.renderer.setSlashSearch(
		"docs o",
		() =>
			new Promise((resolve) => {
				resolveStale = resolve;
			}),
	);
	await state.renderer.setSlashSearch("docs cl", async (cmd, prefix) =>
		cmd === "docs" && prefix === "cl" ? [{ value: "clay ", label: "clay" }] : [],
	);
	const fresh = await readUntil(reader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	assertIncludes(fresh, 'id="slash-option-clay%20"');

	resolveStale([{ value: "Odin ", label: "Odin" }]);
	await staleCall;
	state.setThinking("high", ["off", "high"]);
	const afterStale = await readUntil(reader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	assertNotIncludes(afterStale, 'id="slash-option-Odin%20"');
	assertNotIncludes(afterStale, 'id="slash-option-clay%20"');
	client.abort();
});

test("initial page signals match live state after activity and session transitions", async () => {
	const state = createState();
	const cases = [
		() => {},
		() => state.setActivityText("Working…"),
		() =>
			state.setSessionTransition({
				status: "loading",
				generation: 1,
				targetPath: "/session.jsonl",
			}),
		() => {
			state.setModels([], "provider/model");
			state.setThinking("high", ["off", "high"]);
			state.setWorkspacePath("/tmp/workspace");
			state.setActivityText(undefined);
			state.setSessionTransition({ status: "idle", generation: 1 });
		},
	];
	for (const mutate of cases) {
		mutate();
		let initialSignals: string | null = null;
		await new HTMLRewriter()
			.on("body", {
				element: (element) => {
					initialSignals = element.getAttribute("data-signals");
				},
			})
			.transform(new Response(renderPage(state, "")))
			.text();
		// HTMLRewriter returns the encoded attribute, not its DOM-decoded value.
		assertEqual(
			` data-signals="${initialSignals}"`,
			attributesToString({
				"data-signals": state.renderer.renderSignals(state),
			}),
		);
	}
});

test("stream skips duplicate initial replay when revision matches and replays when stale", async () => {
	const state = createState();
	state.replaceMessages([{ role: "user", text: "Hello", timestamp: new Date(1) }]);
	state.setThinking("high", ["off", "high"]);
	const initial = state.renderer.prepareInitialPage();

	const freshClient = connection();
	const freshReader = responseReader(
		state.renderer.createStream(freshClient.signal, "", "", initial.revision),
	);
	state.setThinking("off", ["off", "high"]);
	const nextPatch = await readUntil(freshReader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	assertIncludes(nextPatch, "thinking off");
	assertNotIncludes(nextPatch, 'id="messages"');
	freshClient.abort();

	const staleClient = connection();
	const staleReader = responseReader(
		state.renderer.createStream(staleClient.signal, "", "", initial.revision),
	);
	const replay = await readUntil(staleReader, (text) =>
		text.includes("event: datastar-patch-signals"),
	);
	assertIncludes(replay, 'id="messages"');
	staleClient.abort();
});

test("streaming assistant inserts completed blocks before pending, keeps incremental streaming across mermaid, and cleans up on finish", async () => {
	const state = createState();
	const reader = await openInitializedStateStream(state, connection().signal);

	state.syncStreamingText("assistant", "First paragraph.\n\nSecond");
	const id = state.messages[0]!.id;
	const firstPatch = await readUntil(reader, (text) =>
		text.includes(`id="message-${id}-pending"`),
	);
	assertIncludes(firstPatch, "data-streaming");
	assertIncludes(firstPatch, "data-ignore");
	assertIncludes(firstPatch, "First paragraph.");
	assertIncludes(firstPatch, "Second");

	state.syncStreamingText(
		"assistant",
		"First paragraph.\n\nSecond paragraph.\n\nThird",
	);
	const incrementalPatch = await readUntil(reader, (text) => text.includes("Third"));
	assertEqual(count(incrementalPatch, "event: datastar-patch-elements"), 1);
	assertIncludes(incrementalPatch, `data: selector #message-${id}-pending`);
	assertIncludes(incrementalPatch, "data: mode replace\n");
	assertIncludes(incrementalPatch, "Second paragraph.");
	assertNotIncludes(incrementalPatch, "First paragraph.");

	state.syncStreamingText(
		"assistant",
		"First paragraph.\n\nSecond paragraph.\n\nThird updated",
	);
	const inBlockPatch = await readUntil(reader, (text) =>
		text.includes("Third updated"),
	);
	assertIncludes(inBlockPatch, `data: selector #message-${id}-pending`);
	assertNotIncludes(inBlockPatch, "data: mode replace");

	state.syncStreamingText(
		"assistant",
		"First paragraph.\n\nSecond paragraph.\n\n```mermaid\ngraph TD\nA-->B\n",
	);
	const mermaidReset = await readUntil(reader, (text) =>
		text.includes(`data: selector #message-${id}\n`),
	);
	assertIncludes(mermaidReset, `id="message-${id}-pending"`);

	state.syncStreamingText(
		"assistant",
		"First paragraph.\n\nSecond paragraph.\n\n```mermaid\ngraph TD\nA-->B\n```",
	);
	const mermaidCompleted = await readUntil(reader, (text) =>
		text.includes(`id="message-${id}-pending"`),
	);
	assertEqual(count(mermaidCompleted, "event: datastar-patch-elements"), 1);
	assertIncludes(mermaidCompleted, 'class="mermaid-diagram"');
	assertIncludes(mermaidCompleted, "data: mode replace\n");
	assertIncludes(mermaidCompleted, `data: selector #message-${id}-pending`);
	assertNotIncludes(mermaidCompleted, `data: selector #message-${id}\n`);

	// Follow-up text after a promoted Mermaid diagram must not duplicate the diagram.
	state.syncStreamingText(
		"assistant",
		"First paragraph.\n\nSecond paragraph.\n\n```mermaid\ngraph TD\nA-->B\n```\n\nAfter diagram.",
	);
	const afterDiagram = await readUntil(reader, (text) =>
		text.includes("After diagram."),
	);
	assertNotIncludes(afterDiagram, 'class="mermaid-diagram"');
	assertIncludes(afterDiagram, `data: selector #message-${id}-pending`);

	state.finishAssistant();
	const finalPatch = await readUntil(reader, (text) =>
		text.includes(`data: selector #message-${id}\n`),
	);
	assertIncludes(finalPatch, "First paragraph.");
	assertIncludes(finalPatch, 'class="mermaid-diagram"');
	assertIncludes(finalPatch, "After diagram.");
	assertNotIncludes(finalPatch, "data-streaming");
	assertNotIncludes(finalPatch, `id="message-${id}-pending"`);
});

test("live appends morph empty transcript once, then append to message-list with data-enter", async () => {
	const state = createState();
	const reader = await openInitializedStateStream(state, connection().signal);

	state.appendMessage("user", "First prompt");
	const first = await readUntil(reader, (text) => text.includes("First prompt"));
	assertIncludes(first, "data: selector #messages\n");
	assertIncludes(first, "data-enter");

	state.appendMessage("tool", "", {
		title: "read src/app.ts",
		state: "running",
		format: "pre",
	});
	const tool = await readUntil(reader, (text) => text.includes("read src/app.ts"));
	assertNotIncludes(tool, "data: selector #messages\n");
	assertIncludes(tool, "data: selector #message-list\n");
	assertIncludes(tool, "data: mode append\n");
	assertIncludes(tool, "data-enter");
	assertNotIncludes(tool, "First prompt");

	state.update(() => {
		state.toolOutputHidden = false;
	});
	const toggled = await readUntil(reader, (text) =>
		text.includes("data: selector #messages\n"),
	);
	assertNotIncludes(toggled, "data-enter");
});

test("server-owned view signals are transport-private", () => {
	const signals = projectBackendSignals(createState());
	assertEqual(
		Object.keys(signals).filter((name) => !name.startsWith("_")),
		[],
	);
});

type TestStore = AppStore & {
	readonly renderer: UiRenderer;
	createStream(signal: AbortSignal): Response;
};

function createState(): TestStore {
	const store = new AppStore();
	const renderer = new UiRenderer(store, new DatastarClientHub());
	return Object.assign(store, {
		renderer,
		createStream: (signal: AbortSignal) => renderer.createStream(signal),
	});
}

function stateWithMessages(count: number): TestStore {
	const state = createState();
	state.replaceMessages(
		Array.from({ length: count }, (_, index) => ({
			role: "user" as const,
			text: `message ${index}`,
			timestamp,
		})),
	);
	return state;
}

function connection(): AbortController {
	const controller = new AbortController();
	onTestFinished(() => controller.abort());
	return controller;
}

function connect(state: TestStore): AbortController {
	const controller = connection();
	state.createStream(controller.signal);
	return controller;
}

function projectedMessages(state: TestStore) {
	return state.renderer.messages.projectMessages(state.messages);
}

function markdownMessage(text: string): TranscriptMessageInput {
	return { role: "assistant", text, timestamp };
}

async function openInitializedStateStream(
	state: TestStore,
	signal: AbortSignal,
): Promise<ReadableStreamDefaultReader<Uint8Array>> {
	const reader = responseReader(state.createStream(signal));
	await readUntil(reader, (text) => text.includes("event: datastar-patch-signals"));
	return reader;
}

async function readStateOutput(
	state: TestStore,
	complete: (text: string) => boolean,
): Promise<string> {
	return readUntil(responseReader(state.createStream(connection().signal)), complete);
}

async function readElementAndSignalPatches(
	reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<string> {
	const output = await readUntil(
		reader,
		(text) =>
			text.includes("event: datastar-patch-elements") &&
			text.includes("event: datastar-patch-signals"),
	);
	return output;
}

function count(value: string, search: string): number {
	return value.split(search).length - 1;
}
