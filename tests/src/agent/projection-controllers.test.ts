import { test } from "bun:test";
import { mkdir, rm, utimes } from "node:fs/promises";

import type { SessionTreeNode } from "@earendil-works/pi-coding-agent";

import { contentToText, summarizeValue } from "#src/agent/content-text.ts";
import { compareModelPickerOrder } from "#src/agent/model-controller.ts";
import {
	formatSessionSummary,
	listCachedSessions,
	type PreparedSessionList,
	recentSessionWorkspaces,
	SessionCatalog,
} from "#src/agent/session-catalog.ts";
import {
	formatDuration,
	formatToolResult,
	formatToolStart,
	toolTitleParts,
} from "#src/agent/tool-presentation.ts";
import {
	assistantContentToMessages,
	TranscriptProjector,
	userContentToMessages,
} from "#src/agent/transcript-projector.ts";
import { flattenTree, TreeProjector } from "#src/agent/tree-projector.ts";
import { formatStats } from "#src/agent/usage-controller.ts";
import { AppStore } from "#src/state/app-store.ts";
import { formatTokens } from "#src/utils/format.ts";
import { assertEquals } from "#testing/assertions";
import { makeTempDir } from "#testing/temp";
import {
	agentSessionEventStub,
	agentSessionRuntimeStub,
	assistantMessageStub,
	sessionEntryStub,
	sessionStatsStub,
} from "#tests/src/agent/test-fixtures.ts";

test("tool presentation preserves representative and malformed values", () => {
	for (const [ms, expected] of [
		[0, "0ms"],
		[0.42, "0ms"],
		[0.99, "0ms"],
		[1, "1ms"],
		[999, "999ms"],
		[1000, "1.0s"],
		[4148, "4.1s"],
		[90_000, "1m 30s"],
	] as const)
		assertEquals(formatDuration(ms), expected);
	assertEquals(formatToolStart("edit", { edits: [{}, {}] }), {
		text: "",
		format: "pre",
	});
	assertEquals(formatToolResult("edit", { details: { patch: "@@ -1 +1 @@" } }), {
		text: "@@ -1 +1 @@",
		format: "diff",
	});
	assertEquals(formatToolResult("edit", "oldText must be unique", { isError: true }), {
		text: "oldText must be unique",
		format: "output",
	});
	assertEquals(
		formatToolResult(
			"bash",
			{ content: [{ type: "text", text: "a\nb\n" }] },
			{
				args: { command: "rg pattern" },
			},
		),
		{ text: "a\nb", format: "output" },
	);
	assertEquals(
		formatToolResult("codemode", {
			content: [{ type: "image", data: "aW1hZ2U=", mimeType: "image/png" }],
		}),
		{ text: "", format: "output" },
	);
	assertEquals(
		formatToolResult("codemode", {
			content: [{ type: "text", text: "1\n2\n3\n4\n5\n6\n7\n8" }],
		}),
		{ text: "1\n2\n3\n4\n5\n6\n7\n8", format: "output" },
	);
	assertEquals(toolTitleParts("read", { path: "/tmp/file", offset: 3, limit: 2 }), [
		{ text: "read" },
		{ text: "/tmp/file", tone: "accent", mono: true },
		{ text: ":3-4", tone: "muted", mono: true },
	]);
	const command = `echo ${"x".repeat(90)} && bun - <<'JS'\nimport { read } from 'example';\nconst data = { value: 1 };\nJS`;
	assertEquals(toolTitleParts("bash", { command, timeout: 10 })[1]?.text, command);
	assertEquals(toolTitleParts("mcp__time__get_current_time", { timezone: "UTC" }), [
		{ text: "mcp" },
		{ text: "time.get_current_time", tone: "accent", mono: true },
		{ text: "timezone: UTC", mono: true, highlight: "yaml", inline: true },
	]);
	assertEquals(
		contentToText([
			{ type: "thinking", thinking: "hidden" },
			{ type: "image", mimeType: "image/png" },
		]),
		"[image: image/png]",
	);
	type CircularToolValue = { self?: object };
	const circular: CircularToolValue = {};
	circular.self = circular;
	assertEquals(summarizeValue(circular), "[object Object]");
});

test("transcript projection preserves user, skill, thought, and assistant roles", () => {
	const timestamp = new Date(0);
	assertEquals(userContentToMessages("hello", timestamp), [
		{ role: "user", text: "hello", timestamp },
	]);
	const assistant = assistantContentToMessages(
		[
			{ type: "thinking", thinking: "reason" },
			{ type: "text", text: "answer\u001b[31m" },
		],
		timestamp,
	);
	assertEquals(
		assistant.map(({ role, text }) => ({ role, text })),
		[
			{ role: "thought", text: "reason" },
			{ role: "assistant", text: "answer" },
		],
	);
});

test("transcript projection renders branch summaries as compact summaries", () => {
	const timestamp = new Date(0);
	const messages = new TranscriptProjector().entry(
		sessionEntryStub({
			type: "branch_summary",
			fromId: "old-leaf",
			summary: "Work completed on the previous branch",
		}),
		new Map(),
	);

	assertEquals(messages, [
		{
			role: "summary",
			text: "Work completed on the previous branch",
			timestamp,
		},
	]);
});

test("bash tool previews keep save failures instead of hiding output behind a count", () => {
	const reason = "No space left on device";
	const text = `match\n\n[Showing lines 2-2 of 2. Could not save the full output: ${reason}]`;
	assertEquals(
		formatToolResult(
			"bash",
			{
				content: [{ type: "text", text }],
				details: { fullOutputError: reason },
			},
			{ args: { command: "rg pattern" } },
		),
		{ text, format: "output" },
	);
});

test("transcript projection restores the reason truncated bash output was not saved", () => {
	const [message] = new TranscriptProjector().message(
		{
			role: "bashExecution",
			command: "printf output",
			output: "last line",
			exitCode: 0,
			cancelled: false,
			truncated: true,
			fullOutputError: "No space left on device",
			timestamp: 0,
		},
		new Date(0),
	);
	assertEquals(
		message?.text,
		"last line\n\n[Output truncated. Could not save the full output: No space left on device]",
	);
	assertEquals(message?.state, "success");
});

test("transcript projection restores codemode source and nested calls as one message", () => {
	const code = 'text(await tools.read({ path: "notes.txt" }));';
	const nestedCalls = {
		calls: [{ id: "code/1", name: "read", status: "unfinished" as const }],
		complete: false,
	};
	const [message] = new TranscriptProjector().entry(
		sessionEntryStub({
			type: "message",
			message: {
				role: "toolResult",
				toolCallId: "code",
				toolName: "codemode",
				content: [
					{ type: "text", text: "output" },
					{ type: "image", data: "aW1hZ2U=", mimeType: "image/png" },
				],
				nestedCalls,
				isError: false,
				timestamp: 0,
				durationMs: 1500,
			},
		}),
		new Map([["code", { name: "codemode", args: { code } }]]),
	);
	assertEquals(message?.titleParts?.[1], {
		text: code,
		mono: true,
		highlight: "javascript",
	});
	assertEquals(message?.nestedCalls, nestedCalls);
	assertEquals(message?.text, "output");
	assertEquals(message?.meta, "1.5s");
	assertEquals(message?.attachments, [
		{
			name: "Tool image 1",
			mimeType: "image/png",
			image: { data: "aW1hZ2U=", mimeType: "image/png" },
		},
	]);
});

test("transcript projection restores persisted provider errors", () => {
	const timestamp = new Date(0);
	const projector = new TranscriptProjector();
	const message = assistantMessageStub({
		role: "assistant",
		content: [],
		stopReason: "error",
		errorMessage: "Provider unavailable",
	});

	assertEquals(projector.message(message, timestamp), [
		{
			role: "system",
			text: "Error: Provider unavailable",
			timestamp,
			state: "error",
		},
	]);
	assertEquals(
		projector.message(message, timestamp, { includeAssistantError: false }),
		[],
	);
});

test("transcript projection hides persisted canonical abort errors", () => {
	const message = assistantMessageStub({
		role: "assistant",
		content: [],
		stopReason: "error",
		errorMessage: "The operation was aborted.",
	});

	assertEquals(new TranscriptProjector().message(message, new Date(0)), []);
});

test("user projection keeps image data and hides transfer implementation text", () => {
	const [message] = new TranscriptProjector().message(
		{
			role: "user",
			content: [
				{
					type: "text",
					text: "@/tmp/pi-ui-transfers-id/file-a1b2-image.png\n@/tmp/pi-ui-transfers-id/file-c3d4-notes.txt\ncheck this",
				},
				{ type: "image", data: "aW1hZ2U=", mimeType: "image/png" },
			],
			timestamp: 0,
		},
		new Date(0),
	);
	assertEquals(message, {
		role: "user",
		text: "check this",
		timestamp: new Date(0),
		attachments: [
			{
				name: "image.png",
				path: "/tmp/pi-ui-transfers-id/file-a1b2-image.png",
				mimeType: "image/png",
				image: { data: "aW1hZ2U=", mimeType: "image/png" },
			},
			{
				name: "notes.txt",
				path: "/tmp/pi-ui-transfers-id/file-c3d4-notes.txt",
				mimeType: "text/plain",
			},
		],
	});
});

test("model picker keeps scoped models above the current model", () => {
	const models = [
		{ id: "a-draft", provider: "llama.cpp", rank: 3, scoped: false },
		{ id: "z-preset", provider: "llama.cpp", rank: 0, scoped: false },
		{ id: "current", provider: "anthropic", scoped: false },
		{ id: "starred-z", provider: "zeta", scoped: true },
		{ id: "starred-a", provider: "alpha", scoped: true },
	];

	assertEquals(
		models
			.toSorted((a, b) => compareModelPickerOrder(a, b, "anthropic/current"))
			.map((model) => model.id),
		["starred-a", "starred-z", "current", "z-preset", "a-draft"],
	);
});

test("tree projection orders the active branch first", () => {
	const entry = (id: string, parentId: string | null, text: string) =>
		sessionEntryStub({
			id,
			parentId,
			timestamp: "2026-01-01T00:00:00.000Z",
			type: "message",
			message: { role: "user", content: text },
		});
	const roots: SessionTreeNode[] = [
		{
			entry: entry("root", null, "root"),
			children: [
				{ entry: entry("inactive", "root", "inactive"), children: [] },
				{ entry: entry("active", "root", "active"), children: [] },
			],
		},
	];
	const rows = flattenTree(roots, "active", new Set(["root", "active"]));
	assertEquals(
		rows.map((row) => row.id),
		["root", "active", "inactive"],
	);
	assertEquals(rows[1].active, true);
	assertEquals(rows[1].prefix, "├─ ");
});

test("tree projection shows tool call details and hides tool-only assistants", () => {
	const assistant = sessionEntryStub({
		id: "assistant",
		parentId: null,
		timestamp: "2026-01-01T00:00:00.000Z",
		type: "message",
		message: {
			role: "assistant",
			content: [
				{
					type: "toolCall",
					id: "call",
					name: "read",
					arguments: { path: "src/ui/page.tsx", offset: 10, limit: 5 },
				},
			],
			stopReason: "toolUse",
			timestamp: 1,
		},
	});
	const result = sessionEntryStub({
		id: "result",
		parentId: "assistant",
		timestamp: "2026-01-01T00:00:01.000Z",
		type: "message",
		message: {
			role: "toolResult",
			toolCallId: "call",
			toolName: "read",
			content: [],
			isError: false,
			timestamp: 2,
		},
	});
	const rows = flattenTree(
		[
			{
				entry: assistant,
				children: [{ entry: result, children: [] }],
			},
		],
		"result",
		new Set(["assistant", "result"]),
	);

	assertEquals(
		rows.map((row) => row.id),
		["result"],
	);
	assertEquals(
		{ kind: rows[0]?.kind, role: rows[0]?.role, text: rows[0]?.text },
		{ kind: "tool", role: "read", text: "src/ui/page.tsx:10-14" },
	);
});

test("tree projection hides context edit bookkeeping", () => {
	const message = sessionEntryStub({
		id: "message",
		parentId: null,
		timestamp: "2026-01-01T00:00:00.000Z",
		type: "message",
		message: { role: "user", content: "hello" },
	});
	const edit = sessionEntryStub({
		id: "edit",
		parentId: "message",
		timestamp: "2026-01-01T00:00:01.000Z",
		type: "context_edit",
		targetId: "message",
		replacement: null,
	});
	const rows = flattenTree(
		[{ entry: message, children: [{ entry: edit, children: [] }] }],
		"message",
		new Set(["message", "edit"]),
	);

	assertEquals(
		rows.map((row) => row.id),
		["message"],
	);
});

test("tree navigation rejects overlap and can cancel summarization", async () => {
	let navigateCount = 0;
	let abortCount = 0;
	let finishNavigation = (_result: { cancelled: boolean }) => {};
	const navigation = new Promise<{ cancelled: boolean }>((resolve) => {
		finishNavigation = resolve;
	});
	const runtime = agentSessionRuntimeStub({
		session: {
			navigateTree: () => {
				navigateCount += 1;
				return navigation;
			},
			abortBranchSummary: () => {
				abortCount += 1;
				finishNavigation({ cancelled: true });
			},
			sessionManager: {
				getTree: () => [],
				getLeafId: () => null,
				getBranch: () => [],
			},
		},
	});
	const activities: Array<string | undefined> = [];
	const projector = new TreeProjector(() => runtime, {
		setActivityText: (activity) => activities.push(activity),
	});

	const first = projector.navigate("one", { summarize: true });
	assertEquals(activities, ["Summarizing branch…"]);
	assertEquals(await projector.navigate("two"), { status: "busy" });
	projector.entries();
	assertEquals(await first, { status: "cancelled" });
	assertEquals(activities, ["Summarizing branch…", undefined]);
	assertEquals({ navigateCount, abortCount }, { navigateCount: 1, abortCount: 1 });
});

test("stale tree navigation cannot mutate a reused session generation", async () => {
	let finishOld = (_result: { cancelled: boolean; editorText: string }) => {};
	const oldNavigation = new Promise<{ cancelled: boolean; editorText: string }>(
		(resolve) => (finishOld = resolve),
	);
	let navigateCount = 0;
	const session = {
		navigateTree: () => {
			navigateCount += 1;
			return navigateCount === 1
				? oldNavigation
				: Promise.resolve({ cancelled: false, editorText: "new" });
		},
		abortBranchSummary: () => {},
		sessionManager: {
			getTree: () => [],
			getLeafId: () => null,
			getBranch: () => [],
		},
	};
	const runtime = agentSessionRuntimeStub({ session });
	let generation = 1;
	let navigated = 0;
	const projector = new TreeProjector(
		() => runtime,
		{},
		() => (navigated += 1),
		() => generation,
	);

	const old = projector.navigate("old");
	generation += 1;
	assertEquals(await projector.navigate("new"), {
		status: "success",
		editorText: "new",
	});
	finishOld({ cancelled: false, editorText: "stale" });
	assertEquals(await old, { status: "cancelled" });
	assertEquals(navigated, 1);
});

test("tree navigation reports successful empty editor text explicitly", async () => {
	let navigated = 0;
	const runtime = agentSessionRuntimeStub({
		session: {
			navigateTree: () =>
				Promise.resolve({ cancelled: false, editorText: undefined }),
			sessionManager: {
				getTree: () => [],
				getLeafId: () => null,
				getBranch: () => [],
			},
		},
	});
	const projector = new TreeProjector(
		() => runtime,
		{},
		() => (navigated += 1),
	);

	assertEquals(await projector.navigate("one"), {
		status: "success",
		editorText: undefined,
	});
	assertEquals(navigated, 1);
});

test("session discovery indexes every candidate in newest-first order", async () => {
	const root = await makeTempDir();
	try {
		const workspace = `${root}/workspace`;
		await mkdir(workspace);
		for (let index = 1; index <= 4; index++) {
			const timestamp = new Date(index * 1_000);
			const path = `${workspace}/${index}.jsonl`;
			await Bun.write(
				path,
				`${JSON.stringify({
					type: "session",
					version: 3,
					id: `session-${index}`,
					timestamp: timestamp.toISOString(),
					cwd: `/workspace-${index}`,
				})}\n${JSON.stringify({
					type: "message",
					id: `message-${index}`,
					parentId: null,
					timestamp: timestamp.toISOString(),
					message: {
						role: "user",
						content: `Message ${index}`,
						timestamp: timestamp.getTime(),
					},
				})}\n`,
			);
			await utimes(path, timestamp, timestamp);
		}

		const sessions = await listCachedSessions(root, `${root}/session-index.json`);
		assertEquals(
			sessions.map((session) => session.id),
			["session-4", "session-3", "session-2", "session-1"],
		);
		assertEquals(sessions[0]?.firstMessage, "Message 4");
	} finally {
		await rm(root, { recursive: true });
	}
});

test("session catalog ignores an older refresh that finishes last", async () => {
	const state = new AppStore();
	const catalog = new SessionCatalog(state);
	let finishOlder = (_value: PreparedSessionList) => {};
	const older = catalog.refresh(
		() =>
			new Promise<PreparedSessionList>((resolve) => {
				finishOlder = resolve;
			}),
	);
	const newer = catalog.refresh(() =>
		Promise.resolve({ ok: true, sessions: [sessionInfo("/new", "New")] }),
	);
	await newer;
	finishOlder({ ok: true, sessions: [sessionInfo("/old", "Old")] });
	await older;

	assertEquals(
		state.sessions.map((session) => session.path),
		["/new"],
	);
});

for (const fails of [false, true]) {
	test(`session catalog ignores a refresh completed after disposal, failure: ${fails}`, async () => {
		const state = new AppStore();
		const catalog = new SessionCatalog(state);
		const pending = Promise.withResolvers<PreparedSessionList>();
		const refresh = catalog.refresh(() => pending.promise);
		catalog.dispose();
		const sessions = state.getSessionCatalog();
		if (fails) pending.reject(new Error("late failure"));
		else pending.resolve({ ok: true, sessions: [sessionInfo("/late", "Late")] });
		await refresh;
		assertEquals(state.getSessionCatalog(), sessions);
	});
}

for (const exists of [false, true]) {
	test(`session catalog ignores pending and new path refreshes after disposal, file exists: ${exists}`, async () => {
		const root = await makeTempDir({ prefix: "pi-ui-catalog-disposal-" });
		const path = `${root}/session.jsonl`;
		const state = new AppStore();
		const catalog = new SessionCatalog(state);
		catalog.applyPrepared({ ok: true, sessions: [sessionInfo(path, "Keep")] });
		try {
			if (exists) {
				await Bun.write(
					path,
					`${JSON.stringify({ type: "session", id: "late", cwd: root, timestamp: new Date(0).toISOString() })}\n`,
				);
			}
			const pending = catalog.refreshPath(path);
			catalog.dispose();
			const sessions = state.getSessionCatalog();
			await pending;
			await catalog.refreshPath(path);
			await catalog.refresh(() => Promise.resolve({ ok: true, sessions: [] }));
			assertEquals(state.getSessionCatalog(), sessions);
		} finally {
			catalog.dispose();
			await rm(root, { recursive: true });
		}
	});
}

test("immediate session refresh cancels a queued file refresh for a provisional row", async () => {
	const root = await makeTempDir({ prefix: "pi-ui-catalog-refresh-" });
	const path = `${root}/missing.jsonl`;
	const state = new AppStore();
	let changed = (_path: string) => {};
	const catalog = new SessionCatalog(state, {
		sessionDir: root,
		fileRefreshDebounceMs: 20,
		watch: (_sessionDir, onChange) => {
			changed = onChange;
			return () => {};
		},
	});
	catalog.applyPrepared({ ok: true, sessions: [sessionInfo(path, "Provisional")] });
	catalog.activate();
	try {
		changed(path);
		await catalog.refreshPath(path, { preserveMissing: true });
		await Bun.sleep(60);
		assertEquals(
			state.sessions.map((session) => session.path),
			[path],
		);
		// A later file notification must still be able to remove the missing row.
		changed(path);
		await Bun.sleep(60);
		assertEquals(state.sessions, []);
	} finally {
		catalog.dispose();
		await rm(root, { recursive: true });
	}
});

test("removing a session folder removes its sessions", async () => {
	const root = await makeTempDir({ prefix: "pi-ui-catalog-folder-" });
	const folder = `${root}/--workspace--`;
	const state = new AppStore();
	let changed = (_path: string) => {};
	const catalog = new SessionCatalog(state, {
		sessionDir: root,
		fileRefreshDebounceMs: 20,
		watch: (_sessionDir, onChange) => {
			changed = onChange;
			return () => {};
		},
	});
	catalog.applyPrepared({
		ok: true,
		sessions: [
			sessionInfo(`${folder}/a.jsonl`, "A"),
			sessionInfo(`${folder}/b.jsonl`, "B"),
			sessionInfo(`${root}/--other--/c.jsonl`, "C"),
		],
	});
	catalog.activate();
	try {
		changed(folder);
		await Bun.sleep(60);
		assertEquals(
			state.sessions.map((session) => session.path),
			[`${root}/--other--/c.jsonl`],
		);
	} finally {
		catalog.dispose();
		await rm(root, { recursive: true });
	}
});

function sessionInfo(
	path: string,
	name: string,
): Parameters<typeof formatSessionSummary>[0] {
	return {
		id: path,
		path,
		cwd: "/work",
		name,
		firstMessage: name,
		allMessagesText: name,
		messageCount: 1,
		created: new Date(0),
		modified: new Date(0),
	};
}

test("session catalog updates a streaming session incrementally", () => {
	const state = new AppStore();
	const catalog = new SessionCatalog(state);
	const empty = sessionInfo("/session", "Untitled session");
	empty.messageCount = 0;
	catalog.applyPrepared({ ok: true, sessions: [empty] });

	catalog.handleEvent(
		"/session",
		agentSessionEventStub({
			type: "message_start",
			message: { role: "user", content: "A newly submitted prompt" },
		}),
	);
	catalog.handleEvent(
		"/session",
		agentSessionEventStub({
			type: "message_update",
			message: { role: "assistant", content: [] },
			assistantMessageEvent: undefined,
		}),
	);

	assertEquals(state.sessions[0]?.title, "A newly submitted prompt");
	assertEquals(state.sessions[0]?.messageCount, 1);
});

test("session catalog shows a new session before pi creates its file", () => {
	const state = new AppStore();
	const catalog = new SessionCatalog(state);

	catalog.handleEvent(
		"/sessions/new.jsonl",
		agentSessionEventStub({
			type: "message_start",
			message: { role: "user", content: "Investigate delayed session rows" },
		}),
		"/workspace",
	);
	catalog.handleEvent(
		"/sessions/new.jsonl",
		agentSessionEventStub({
			type: "message_end",
			message: { role: "user", content: "Investigate delayed session rows" },
		}),
		"/workspace",
	);

	const session = state.sessions[0];
	assertEquals(
		session && {
			path: session.path,
			cwd: session.cwd,
			title: session.title,
			messageCount: session.messageCount,
		},
		{
			path: "/sessions/new.jsonl",
			cwd: "/workspace",
			title: "Investigate delayed session rows",
			messageCount: 1,
		},
	);
});

test("session catalog promotes user-relevant activity", () => {
	const state = new AppStore();
	const catalog = new SessionCatalog(state);
	catalog.applyPrepared({
		ok: true,
		sessions: [sessionInfo("/first", "First"), sessionInfo("/second", "Second")],
	});

	catalog.messageStarted("/second");
	catalog.touch("/second");
	assertEquals(
		state.sessions.map((session) => session.path),
		["/first", "/second"],
	);

	catalog.messageStarted("/second", "Continue this session");
	assertEquals(
		state.sessions.map((session) => session.path),
		["/second", "/first"],
	);

	catalog.agentCompleted("/first");
	assertEquals(
		state.sessions.map((session) => session.path),
		["/first", "/second"],
	);
});

test("session catalog status changes prioritize unopened completions without losing activity order", () => {
	const state = new AppStore();
	const statuses = new Map<string, "running" | "completed">();
	const catalog = new SessionCatalog(state, {
		sessionDir: "",
		backgroundStatuses: () => statuses,
	});
	catalog.applyPrepared({
		ok: true,
		sessions: [
			sessionInfo("/first", "First"),
			sessionInfo("/second", "Second"),
			sessionInfo("/third", "Third"),
		],
	});

	statuses.set("/third", "completed");
	catalog.mergeCurrentStatuses();
	catalog.touch("/second");
	assertEquals(
		state.sessions.map((session) => session.path),
		["/third", "/first", "/second"],
	);

	statuses.set("/second", "completed");
	catalog.mergeCurrentStatuses();
	statuses.delete("/second");
	catalog.mergeCurrentStatuses();
	statuses.delete("/third");
	catalog.mergeCurrentStatuses();
	assertEquals(
		state.sessions.map((session) => session.path),
		["/first", "/second", "/third"],
	);
});

test("session catalog owns watcher activation and cleanup", () => {
	const state = new AppStore();
	let watchCount = 0;
	let stopCount = 0;
	let changed = (_path: string) => {};
	const catalog = new SessionCatalog(state, {
		sessionDir: "/agent",
		watch: (_sessionDir, onChange) => {
			watchCount += 1;
			changed = onChange;
			return () => {
				stopCount += 1;
			};
		},
	});

	catalog.activate();
	catalog.activate();
	changed("/agent/sessions/session.jsonl");
	catalog.dispose();
	catalog.dispose();
	catalog.activate();
	changed("/agent/sessions/session.jsonl");

	assertEquals(watchCount, 1);
	assertEquals(stopCount, 1);
});

test("session catalog keeps every recent workspace", () => {
	const state = new AppStore();
	const catalog = new SessionCatalog(state);
	const sessions = Array.from({ length: 12 }, (_, index) => {
		const session = sessionInfo(`/session-${index}`, `Session ${index}`);
		session.cwd = `/work/project-${index}`;
		return session;
	});

	catalog.applyPrepared({ ok: true, sessions });

	assertEquals(
		state.recentWorkspaces.filter((workspace) =>
			workspace.startsWith("/work/project-"),
		),
		sessions.map((session) => session.cwd),
	);
});

test("session catalog pages rows while searching every session", () => {
	const state = new AppStore();
	const catalog = new SessionCatalog(state);
	const sessions = Array.from({ length: 51 }, (_, index) =>
		sessionInfo(`/session-${index}`, `Session ${index}`),
	);

	catalog.applyPrepared({ ok: true, sessions });

	assertEquals(state.sessions.length, 30);
	assertEquals(
		state.searchSessions("Session 50").map((session) => session.path),
		["/session-50"],
	);
	assertEquals(state.searchSessions("Session").length, 30);
});

test("session catalog increments numeric counts and keeps message-count search", () => {
	const state = new AppStore();
	const catalog = new SessionCatalog(state);
	const session = sessionInfo("/session", "Keep this title");
	session.messageCount = 11;
	catalog.applyPrepared({ ok: true, sessions: [session] });
	catalog.messageStarted(session.path, "A later prompt");
	assertEquals(state.sessions[0]?.messageCount, 12);
	assertEquals(state.sessions[0]?.title, "Keep this title");
	assertEquals(
		state.searchSessions("12 messages").map((item) => item.path),
		[session.path],
	);
});

test("catalog and usage formatting remain stable", () => {
	const sessions: Parameters<typeof recentSessionWorkspaces>[0] = [
		{
			...sessionInfo("/one", "first"),
			cwd: "/work/a",
			name: "Named",
		},
		{
			...sessionInfo("/two", "second"),
			cwd: "/work/a",
			name: "",
			messageCount: 2,
		},
	];
	assertEquals(recentSessionWorkspaces(sessions), ["/work/a"]);
	const summary = formatSessionSummary(sessions[0]);
	assertEquals(
		{ title: summary.title, messageCount: summary.messageCount, cwd: summary.cwd },
		{
			title: "Named",
			messageCount: 1,
			cwd: "/work/a",
		},
	);
	assertEquals(formatTokens(1_250), "1.3k");
	assertEquals(
		formatStats(
			sessionStatsStub({
				cost: 0.125,
				tokens: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					total: 1_250,
				},
				contextUsage: undefined,
			}),
		),
		{
			text: "$0.125 • 1.3k tokens",
			costText: "$0.125",
			cacheHitPercent: undefined,
			compactionCount: undefined,
			limits: undefined,
		},
	);
});
