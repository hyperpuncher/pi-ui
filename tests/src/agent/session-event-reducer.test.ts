import { test } from "bun:test";

import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";

import {
	createSessionEventToolState,
	reduceSessionEvent,
	type SessionEventReducerContext,
	type SessionEventStateSink,
} from "#src/agent/session-event-reducer.ts";
import { AppStore } from "#src/state/app-store.ts";
import type {
	TranscriptMessage,
	TranscriptMessageOptions,
} from "#src/state/transcript-state.ts";
import { assertEquals, assertStringIncludes } from "#testing/assertions";
import { agentSessionEventStub } from "#tests/src/agent/test-fixtures.ts";

class FakeState implements SessionEventStateSink {
	readonly appended: Array<{
		id: string;
		role: TranscriptMessage["role"];
		text: string;
		options: TranscriptMessageOptions;
	}> = [];
	readonly updates: Array<{
		id: string;
		patch: Partial<Omit<TranscriptMessage, "id">>;
	}> = [];
	readonly thoughts: string[] = [];
	readonly assistant: string[] = [];
	readonly activity: Array<string | undefined> = [];
	readonly queues: Array<{ steering: readonly string[]; followUp: readonly string[] }> =
		[];
	finishCount = 0;
	recentMessagesCount = 0;

	appendMessage(
		role: TranscriptMessage["role"],
		text: string,
		options: TranscriptMessageOptions = {},
	): string {
		const id = `message-${this.appended.length + 1}`;
		this.appended.push({ id, role, text, options });
		return id;
	}

	getMessage(id: string): TranscriptMessageOptions | undefined {
		const message = this.appended.find((message) => message.id === id);
		if (!message) return undefined;
		const value = { ...message.options };
		for (const update of this.updates)
			if (update.id === id) Object.assign(value, update.patch);
		return value;
	}

	updateMessage(id: string, patch: Partial<Omit<TranscriptMessage, "id">>): void {
		this.updates.push({ id, patch });
	}

	syncStreamingText(role: "thought" | "assistant", text: string): string {
		(role === "thought" ? this.thoughts : this.assistant).push(text);
		return `streaming-${role}-${this.thoughts.length + this.assistant.length}`;
	}

	finishAssistant(): void {
		this.finishCount += 1;
	}

	showRecentMessages(): void {
		this.recentMessagesCount += 1;
	}

	setActivityText(activityText: string | undefined): void {
		this.activity.push(activityText);
	}

	setQueuedMessages(steering: readonly string[], followUp: readonly string[]): void {
		this.queues.push({ steering, followUp });
	}
}

function fixture(options: { syncUsage?: () => void } = {}) {
	const state = new FakeState();
	const tools = createSessionEventToolState();
	const context: SessionEventReducerContext = {
		state,
		tools,
		convertMessage: (_message, timestamp) => [
			{ role: "user", text: `converted:${timestamp.getTime()}`, timestamp },
		],
		formatToolStart: (event) => ({
			text: `start:${event.toolName}`,
			options: { title: "running", state: "running", format: "pre" },
		}),
		formatToolPreview: (toolName, args) => ({
			text: `preview:${toolName}`,
			options: {
				title: JSON.stringify(args),
				state: "running",
				format: "pre",
			},
		}),
		formatToolUpdate: (event) => ({
			text: `update:${String(event.partialResult)}`,
			meta: "partial",
		}),
		formatToolEnd: (event, args) => ({
			text: `end:${String(event.result)}`,
			options: {
				title: JSON.stringify(args),
				meta: String(event.durationMs),
				state: event.isError ? "error" : "success",
				format: "code",
			},
		}),
		syncUsage: options.syncUsage,
		now: () => new Date(123),
	};
	return { state, tools, context };
}

function event<Event extends { type: AgentSessionEvent["type"] }>(
	value: Event,
): AgentSessionEvent {
	return agentSessionEventStub(value);
}

function userMessage() {
	return { role: "user" as const, content: "hello", timestamp: 1 };
}

test("syncs the current segment snapshot across multiple blocks and after tool calls", () => {
	const { state, context } = fixture();
	reduceSessionEvent(
		event({
			type: "message_update",
			message: userMessage(),
			assistantMessageEvent: {
				type: "thinking_delta",
				contentIndex: 1,
				delta: "second",
				partial: {
					content: [
						{ type: "thinking", thinking: "first" },
						{ type: "thinking", thinking: "second" },
					],
				},
			},
		}),
		context,
	);
	reduceSessionEvent(
		event({
			type: "message_update",
			message: userMessage(),
			assistantMessageEvent: {
				type: "text_end",
				contentIndex: 3,
				content: "after tool",
				partial: {
					content: [
						{ type: "thinking", thinking: "first" },
						{ type: "toolCall", id: "call-1", name: "read", arguments: {} },
						{ type: "text", text: "after " },
						{ type: "text", text: "tool" },
					],
				},
			},
		}),
		context,
	);
	assertEquals(state.thoughts, ["first\n\nsecond"]);
	assertEquals(state.assistant, ["after tool"]);
});

test("updates existing segment rows in place on late or interleaved block events", () => {
	const store = new AppStore();
	const { context: baseContext } = fixture();
	const tools = createSessionEventToolState();
	const context: SessionEventReducerContext = {
		...baseContext,
		state: store,
		tools,
		convertMessage: () => [],
	};
	const assistantStart = { role: "assistant" as const, content: [], timestamp: 1 };
	const thinking = { type: "thinking" as const, thinking: "think" };
	const text = { type: "text" as const, text: "answer" };

	reduceSessionEvent(
		event({ type: "message_start", message: assistantStart }),
		context,
	);
	reduceSessionEvent(
		event({
			type: "message_update",
			message: assistantStart,
			assistantMessageEvent: {
				type: "thinking_delta",
				contentIndex: 0,
				delta: "think",
				partial: { content: [thinking] },
			},
		}),
		context,
	);
	reduceSessionEvent(
		event({
			type: "message_update",
			message: assistantStart,
			assistantMessageEvent: {
				type: "text_delta",
				contentIndex: 1,
				delta: "answer",
				partial: { content: [thinking, text] },
			},
		}),
		context,
	);
	// Interleaved thinking_delta and late thinking_end (as in openai-completions) update
	// the existing thought row in place instead of appending a duplicate after the reply.
	const updatedThinking = { type: "thinking" as const, thinking: "think more" };
	reduceSessionEvent(
		event({
			type: "message_update",
			message: assistantStart,
			assistantMessageEvent: {
				type: "thinking_delta",
				contentIndex: 0,
				delta: " more",
				partial: { content: [updatedThinking, text] },
			},
		}),
		context,
	);
	reduceSessionEvent(
		event({
			type: "message_update",
			message: assistantStart,
			assistantMessageEvent: {
				type: "thinking_end",
				contentIndex: 0,
				content: "think more",
				partial: { content: [updatedThinking, text] },
			},
		}),
		context,
	);
	const withToolCall = {
		content: [
			updatedThinking,
			{ type: "text" as const, text: "answer final" },
			{ type: "toolCall" as const, id: "call-1", name: "read", arguments: {} },
		],
	};
	reduceSessionEvent(
		event({
			type: "message_update",
			message: assistantStart,
			assistantMessageEvent: {
				type: "toolcall_start",
				contentIndex: 2,
				partial: withToolCall,
			},
		}),
		context,
	);
	reduceSessionEvent(
		event({
			type: "message_update",
			message: assistantStart,
			assistantMessageEvent: {
				type: "text_end",
				contentIndex: 1,
				content: "answer final",
				partial: withToolCall,
			},
		}),
		context,
	);
	reduceSessionEvent(
		event({
			type: "message_end",
			message: { ...assistantStart, stopReason: "toolUse" as const },
		}),
		context,
	);
	assertEquals(
		store.transcript.allMessages.map(({ role, text }) => ({ role, text })),
		[
			{ role: "thought", text: "think more" },
			{ role: "assistant", text: "answer final" },
			{ role: "tool", text: "preview:read" },
		],
	);
});

test("merges multiple thinking blocks in the same segment without duplicating after thinking_end", () => {
	const store = new AppStore();
	const { context: baseContext } = fixture();
	const context: SessionEventReducerContext = {
		...baseContext,
		state: store,
		convertMessage: () => [],
	};
	const assistantStart = { role: "assistant" as const, content: [], timestamp: 1 };
	const first = { type: "thinking" as const, thinking: "first" };
	const second = { type: "thinking" as const, thinking: "second" };

	reduceSessionEvent(
		event({
			type: "message_update",
			message: assistantStart,
			assistantMessageEvent: {
				type: "thinking_delta",
				contentIndex: 0,
				delta: "first",
				partial: { content: [first] },
			},
		}),
		context,
	);
	reduceSessionEvent(
		event({
			type: "message_update",
			message: assistantStart,
			assistantMessageEvent: {
				type: "thinking_end",
				contentIndex: 0,
				content: "first",
				partial: { content: [first] },
			},
		}),
		context,
	);
	reduceSessionEvent(
		event({
			type: "message_update",
			message: assistantStart,
			assistantMessageEvent: {
				type: "thinking_delta",
				contentIndex: 1,
				delta: "second",
				partial: { content: [first, second] },
			},
		}),
		context,
	);
	assertEquals(
		store.transcript.allMessages.map(({ role, text }) => ({ role, text })),
		[{ role: "thought", text: "first\n\nsecond" }],
	);
});

test("reduces agent, message, queue, and completion events", () => {
	let usageSyncs = 0;
	const { state, context } = fixture({ syncUsage: () => usageSyncs++ });

	reduceSessionEvent(event({ type: "agent_start" }), context);
	reduceSessionEvent(event({ type: "message_start", message: userMessage() }), context);
	reduceSessionEvent(
		event({
			type: "message_update",
			message: userMessage(),
			assistantMessageEvent: {
				type: "thinking_delta",
				contentIndex: 0,
				delta: "think",
				partial: { content: [{ type: "thinking", thinking: "think" }] },
			},
		}),
		context,
	);
	reduceSessionEvent(
		event({
			type: "message_update",
			message: userMessage(),
			assistantMessageEvent: {
				type: "text_delta",
				contentIndex: 1,
				delta: "answer",
				partial: {
					content: [
						{ type: "thinking", thinking: "think" },
						{ type: "text", text: "answer" },
					],
				},
			},
		}),
		context,
	);
	reduceSessionEvent(
		event({
			type: "message_end",
			message: { ...userMessage(), role: "assistant" },
		}),
		context,
	);
	reduceSessionEvent(
		event({ type: "queue_update", steering: ["now"], followUp: ["later"] }),
		context,
	);
	const attemptOutcome = reduceSessionEvent(
		event({ type: "agent_end", messages: [], willRetry: false }),
		context,
	);
	const outcome = reduceSessionEvent(event({ type: "agent_settled" }), context);

	assertEquals(attemptOutcome, { agentCompleted: false });
	assertEquals(state.activity, ["Working…", undefined]);
	assertEquals(state.appended[0], {
		id: "message-1",
		role: "user",
		text: "converted:123",
		options: {
			title: undefined,
			titleParts: undefined,
			meta: undefined,
			state: undefined,
			format: undefined,
		},
	});
	assertEquals(state.thoughts, ["think"]);
	assertEquals(state.assistant, ["answer"]);
	assertEquals(state.finishCount, 1);
	assertEquals(state.queues, [{ steering: ["now"], followUp: ["later"] }]);
	assertEquals(usageSyncs, 1);
	assertEquals(outcome, { agentCompleted: true });
});

test("refreshes usage for idle cache warming without changing the transcript", () => {
	let usageSyncs = 0;
	const { state, context } = fixture({ syncUsage: () => usageSyncs++ });
	const entry = {
		id: "warm-1",
		parentId: null,
		timestamp: new Date(0).toISOString(),
	};
	reduceSessionEvent(
		{
			type: "entry_appended",
			entry: {
				...entry,
				type: "usage",
				kind: "cache_warm",
				provider: "anthropic",
				model: "claude-opus-5-5",
				usage: {
					input: 0,
					output: 1,
					cacheRead: 100_000,
					cacheWrite: 0,
					totalTokens: 100_001,
					cost: {
						input: 0,
						output: 0.000025,
						cacheRead: 0.05,
						cacheWrite: 0,
						total: 0.050025,
					},
				},
			},
		},
		context,
	);
	assertEquals(usageSyncs, 1);
	assertEquals(state.appended, []);
	assertEquals(state.activity, []);

	reduceSessionEvent(
		{
			type: "entry_appended",
			entry: { ...entry, type: "custom", customType: "test" },
		},
		context,
	);
	assertEquals(usageSyncs, 1);
});

test("surfaces the provider error when an assistant message fails", () => {
	const { state, context } = fixture();
	reduceSessionEvent(
		event({
			type: "message_end",
			message: {
				role: "assistant",
				content: [],
				stopReason: "error",
				errorMessage:
					'403: {"type":"RegionError","message":"This model requires explicit opt in."}',
			},
		}),
		context,
	);

	assertEquals(state.finishCount, 1);
	assertEquals(state.appended[0]?.role, "system");
	assertEquals(state.appended[0]?.options.state, "error");
	assertStringIncludes(state.appended[0]?.text ?? "", "403");
	assertStringIncludes(
		state.appended[0]?.text ?? "",
		"This model requires explicit opt in.",
	);
});

test("does not surface a canonical abort as a provider error", () => {
	const { state, context } = fixture();
	reduceSessionEvent(
		event({
			type: "message_end",
			message: {
				role: "assistant",
				content: [],
				stopReason: "error",
				errorMessage: "The operation was aborted.",
			},
		}),
		context,
	);

	assertEquals(state.finishCount, 1);
	assertEquals(state.appended, []);
});

test("uses a fallback when a provider omits its error message", () => {
	const { state, context } = fixture();
	reduceSessionEvent(
		event({
			type: "message_end",
			message: { role: "assistant", content: [], stopReason: "error" },
		}),
		context,
	);

	assertEquals(state.appended[0]?.text, "Error: Unknown error");
});

test("skips tool-result message starts", () => {
	const { state, context } = fixture();
	reduceSessionEvent(
		event({
			type: "message_start",
			message: {
				role: "toolResult",
				toolCallId: "call",
				toolName: "read",
				content: [],
				isError: false,
				timestamp: 1,
			},
		}),
		context,
	);
	assertEquals(state.appended, []);
});

test("previews a custom tool path early and uses final arguments before execution", () => {
	const { state, context } = fixture();
	const partial = {
		role: "assistant",
		content: [
			{
				type: "toolCall",
				id: "call",
				name: "custom_tool",
				arguments: {},
			},
		],
	};
	reduceSessionEvent(
		event({
			type: "message_update",
			message: partial,
			assistantMessageEvent: {
				type: "toolcall_start",
				contentIndex: 0,
				partial,
			},
		}),
		context,
	);
	assertEquals(state.appended[0], {
		id: "message-1",
		role: "tool",
		text: "preview:custom_tool",
		options: {
			title: "{}",
			state: "running",
			format: "pre",
		},
	});

	const updatedPartial = {
		...partial,
		content: [{ ...partial.content[0], arguments: { path: "file.ts" } }],
	};
	reduceSessionEvent(
		event({
			type: "message_update",
			message: updatedPartial,
			assistantMessageEvent: {
				type: "toolcall_delta",
				contentIndex: 0,
				delta: '"path":"file.ts"',
				partial: updatedPartial,
			},
		}),
		context,
	);
	assertEquals(state.updates.at(-1), {
		id: "message-1",
		patch: {
			text: "preview:custom_tool",
			title: '{"path":"file.ts"}',
			state: "running",
			format: "pre",
		},
	});
	reduceSessionEvent(
		event({
			type: "message_update",
			message: updatedPartial,
			assistantMessageEvent: {
				type: "toolcall_delta",
				contentIndex: 0,
				delta: ',"content":"ignored payload',
				partial: updatedPartial,
			},
		}),
		context,
	);
	assertEquals(state.updates.length, 1);

	const finalCall = {
		...updatedPartial.content[0],
		arguments: { path: "file.ts", content: "finished payload" },
	};
	const finalPartial = { ...updatedPartial, content: [finalCall] };
	reduceSessionEvent(
		event({
			type: "message_update",
			message: finalPartial,
			assistantMessageEvent: {
				type: "toolcall_end",
				contentIndex: 0,
				toolCall: finalCall,
				partial: finalPartial,
			},
		}),
		context,
	);
	assertEquals(
		state.getMessage("message-1")?.title,
		JSON.stringify(finalCall.arguments),
	);
	reduceSessionEvent(
		event({
			type: "tool_execution_start",
			toolCallId: "call",
			toolName: "custom_tool",
			args: { path: "file.ts" },
		}),
		context,
	);

	assertEquals(state.appended.length, 1);
	assertEquals(state.updates.at(-1), {
		id: "message-1",
		patch: {
			text: "start:custom_tool",
			title: "running",
			state: "running",
			format: "pre",
		},
	});
});

test("reduces a complete tool lifecycle into one message", () => {
	const { state, context } = fixture();
	reduceSessionEvent(
		event({
			type: "tool_execution_start",
			toolCallId: "call",
			toolName: "bash",
			args: { command: "pwd" },
		}),
		context,
	);

	reduceSessionEvent(
		event({
			type: "tool_execution_update",
			toolCallId: "call",
			toolName: "bash",
			args: { command: "pwd" },
			partialResult: "partial output",
		}),
		context,
	);
	reduceSessionEvent(
		event({
			type: "tool_execution_end",
			toolCallId: "call",
			toolName: "bash",
			result: "done",
			isError: false,
			durationMs: 456,
		}),
		context,
	);

	assertEquals(state.appended[0], {
		id: "message-1",
		role: "tool",
		text: "start:bash",
		options: { title: "running", state: "running", format: "pre" },
	});
	assertEquals(state.updates, [
		{
			id: "message-1",
			patch: { text: "update:partial output", meta: "partial" },
		},
		{
			id: "message-1",
			patch: {
				text: "end:done",
				title: '{"command":"pwd"}',
				meta: "456",
				state: "success",
				format: "code",
			},
		},
	]);
});

test("nested calls stay under their parent until the persisted summary arrives", () => {
	const { state, context } = fixture();
	const emit = (
		type: "tool_execution_start" | "tool_execution_update" | "tool_execution_end",
		toolCallId: string,
		parentToolCallId?: string,
		isError = false,
		durationMs?: number,
	) =>
		reduceSessionEvent(
			event({
				type,
				toolCallId,
				parentToolCallId,
				toolName: "read",
				args: {},
				result: { content: [] },
				partialResult: { content: [] },
				isError,
				durationMs,
			}),
			context,
		);
	emit("tool_execution_start", "parent");
	emit("tool_execution_start", "other");
	emit("tool_execution_start", "child", "parent");
	emit("tool_execution_start", "grandchild", "child");
	emit("tool_execution_start", "other-child", "other");
	assertEquals(state.appended.length, 2);
	const before = state.updates.length;
	emit("tool_execution_update", "child", "parent");
	assertEquals(state.updates.length, before);
	emit("tool_execution_end", "grandchild", "child", true, 2);
	emit("tool_execution_end", "child", "parent", false, 4);
	assertEquals(
		state.getMessage("message-1")?.nestedCalls?.calls.map((call) => call.durationMs),
		[4, 2],
	);
	assertEquals(
		state.getMessage("message-1")?.nestedCalls?.calls.map((call) => call.status),
		["ok", "error"],
	);
	assertEquals(
		state.getMessage("message-2")?.nestedCalls?.calls[0]?.status,
		"unfinished",
	);
	emit("tool_execution_end", "parent");
	const nestedCalls = {
		calls: [{ id: "child", name: "read", status: "ok" as const }],
		complete: false,
	};
	reduceSessionEvent(
		event({
			type: "message_start",
			message: {
				role: "toolResult",
				toolCallId: "parent",
				toolName: "read",
				content: [],
				isError: false,
				timestamp: 0,
				nestedCalls,
			},
		}),
		context,
	);
	assertEquals(state.updates.at(-1), { id: "message-1", patch: { nestedCalls } });
	emit("tool_execution_start", "late-child", "parent");
	emit("tool_execution_end", "orphan", "missing");
	assertEquals(state.appended.length, 2);
});

test("appends a failed orphan tool result with its saved arguments", () => {
	const { state, tools, context } = fixture();
	tools.callArgs.set("call", { path: "file" });
	reduceSessionEvent(
		event({
			type: "tool_execution_end",
			toolCallId: "call",
			toolName: "read",
			result: "contents",
			isError: true,
			durationMs: 12,
		}),
		context,
	);
	assertEquals(state.appended[0], {
		id: "message-1",
		role: "tool",
		text: "end:contents",
		options: {
			title: '{"path":"file"}',
			meta: "12",
			state: "error",
			format: "code",
		},
	});
});

test("reduces retry and compaction lifecycle events", () => {
	const cases: Array<{ input: AgentSessionEvent; expected: string | undefined }> = [
		{
			input: event({
				type: "auto_retry_start",
				attempt: 2,
				maxAttempts: 4,
				delayMs: 10,
				errorMessage: "failed",
			}),
			expected: "Retrying (2/4)…",
		},
		{
			input: event({ type: "auto_retry_end", success: true, attempt: 2 }),
			expected: undefined,
		},
		{
			input: event({ type: "compaction_start", reason: "manual" }),
			expected: "Compacting context…",
		},
		{
			input: event({ type: "compaction_start", reason: "threshold" }),
			expected: "Auto compaction…",
		},
		{
			input: event({ type: "compaction_start", reason: "overflow" }),
			expected: "Auto compaction…",
		},
	];
	for (const testCase of cases) {
		const { state, context } = fixture();
		reduceSessionEvent(testCase.input, context);
		assertEquals(state.activity, [testCase.expected], testCase.input.type);
	}
});

test("successful compaction appends its timeline entry", () => {
	const { state, context } = fixture();
	reduceSessionEvent(
		event({
			type: "compaction_end",
			reason: "manual",
			result: {
				summary: "shorter",
				firstKeptEntryId: "entry-1",
				tokensBefore: 12_345,
			},
			aborted: false,
			willRetry: false,
		}),
		context,
	);
	assertEquals(state.appended, [
		{
			id: "message-1",
			role: "compaction",
			text: "shorter",
			options: { meta: "from 12k tokens" },
		},
	]);
	assertEquals(state.activity, [undefined]);
	assertEquals(state.recentMessagesCount, 1);
});

test("failed compaction appends the error", () => {
	const { state, context } = fixture();
	reduceSessionEvent(
		event({
			type: "compaction_end",
			reason: "threshold",
			aborted: false,
			willRetry: false,
			errorMessage: "Compaction failed",
		}),
		context,
	);
	assertEquals(state.appended[0], {
		id: "message-1",
		role: "system",
		text: "Compaction failed",
		options: {},
	});
});

test("entry_appended for a nested html page appends a page message", () => {
	const { state, context } = fixture();
	reduceSessionEvent(
		event({
			type: "entry_appended",
			entry: {
				type: "custom",
				id: "entry-1",
				parentId: null,
				timestamp: new Date().toISOString(),
				customType: "pi-ui-html-page",
				data: { title: "Demo", html: "<p>hi</p>" },
			},
		}),
		context,
	);
	assertEquals(state.appended[0], {
		id: "message-1",
		role: "tool",
		text: "",
		options: {
			title: "html Demo",
			state: "success",
			page: { title: "Demo", html: "<p>hi</p>" },
		},
	});
});
