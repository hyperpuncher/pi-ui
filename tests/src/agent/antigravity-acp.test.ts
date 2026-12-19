import { expect, spyOn, test } from "bun:test";
import { join } from "node:path";

import {
	type AssistantMessage,
	type AssistantMessageEvent,
	type AssistantMessageEventStream,
	type Context,
	isContextOverflow,
	type Message,
	type Model,
	type SimpleStreamOptions,
	type TextContent,
	type ToolCall,
} from "@earendil-works/pi-ai";
import {
	compact,
	DEFAULT_COMPACTION_SETTINGS,
	type ExtensionAPI,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";

const FAKE_AGY = join(import.meta.dir, "../../fixtures/fake-agy.ts");

type AnyTool = ToolDefinition<ToolDefinition["parameters"], unknown, unknown>;

type RegisteredProvider = {
	streamSimple: (
		model: Model<"antigravity-acp">,
		context: Context,
		options?: SimpleStreamOptions,
	) => AssistantMessageEventStream;
	refreshModels: (context?: {
		force?: boolean;
		allowNetwork?: boolean;
		signal?: AbortSignal;
	}) => Promise<unknown>;
};

type DoneEvent = Extract<AssistantMessageEvent, { type: "done" }>;
type ErrorEvent = Extract<AssistantMessageEvent, { type: "error" }>;

function expectDone(event: AssistantMessageEvent | undefined): DoneEvent {
	expect(event?.type).toBe("done");
	return event as DoneEvent;
}

function expectError(event: AssistantMessageEvent | undefined): ErrorEvent {
	expect(event?.type).toBe("error");
	return event as ErrorEvent;
}

function firstText(message: AssistantMessage): string {
	const part = message.content.find((c): c is TextContent => c.type === "text");
	return part?.text ?? "";
}

async function launchFakeAgy() {
	const { antigravityAcpExtension, createAntigravityReplayBridge } =
		await import("#src/agent/antigravity/extension.ts");

	const tools = new Map<string, AnyTool>();
	let provider: RegisteredProvider | undefined;
	const handlers = new Map<string, (...args: unknown[]) => unknown>();
	const appendedEntries: Array<{
		id: string;
		type: "custom";
		customType: string;
		data: unknown;
	}> = [];
	const pi = new Proxy({} as ExtensionAPI, {
		get: (_t, prop) => {
			if (prop === "registerTool")
				return (tool: AnyTool) => tools.set(tool.name, tool);
			if (prop === "registerProvider")
				return (_id: string, p: RegisteredProvider) => {
					provider = p;
				};
			if (prop === "on")
				return (name: string, fn: (...args: unknown[]) => unknown) =>
					handlers.set(name, fn);
			if (prop === "appendEntry")
				return (customType: string, data: unknown) =>
					appendedEntries.push({
						id: `e-${appendedEntries.length + 1}`,
						type: "custom",
						customType,
						data,
					});
			if (prop === "events") return { on: () => {} };
			if (prop === "getActiveTools") return () => [];
			return () => {};
		},
	});
	const replay = createAntigravityReplayBridge();
	tools.set(
		"codemode",
		replay.wrapTool<ToolDefinition["parameters"], unknown, unknown>({
			name: "codemode",
			label: "codemode",
			description: "codemode",
			parameters: { type: "object", properties: {} },
			execute: () =>
				Promise.resolve({
					content: [{ type: "text", text: "fallback" }],
					details: {},
				}),
		}),
	);
	antigravityAcpExtension(pi, replay, {
		agyBin: process.execPath,
		agyArgsPrefix: [FAKE_AGY],
	});
	if (!provider) throw new Error("provider was not registered");
	const registeredProvider = provider;

	const model = {
		id: "m",
		api: "antigravity-acp",
		provider: "antigravity",
	} as Model<"antigravity-acp">;
	const collect = async (
		messages: Message[],
		reasoning?: SimpleStreamOptions["reasoning"],
	): Promise<AssistantMessageEvent | undefined> => {
		const events: AssistantMessageEvent[] = [];
		for await (const event of registeredProvider.streamSimple(
			model,
			{ messages },
			{ reasoning },
		)) {
			events.push(event);
		}
		return events.at(-1);
	};

	return {
		tools,
		handlers,
		appendedEntries,
		model,
		collect,
		streamSimple: registeredProvider.streamSimple,
		refreshModels: (context?: {
			force?: boolean;
			allowNetwork?: boolean;
			signal?: AbortSignal;
		}) => registeredProvider.refreshModels(context ?? { force: true }),
	};
}

test("each parallel ACP tool finishes when agy reports it, not at turn end", async () => {
	const { tools, handlers, model, collect } = await launchFakeAgy();
	try {
		const first = expectDone(
			await collect([{ role: "user", content: "go", timestamp: 0 }]),
		);
		expect(first.reason).toBe("toolUse");
		const calls = first.message.content.filter(
			(c): c is ToolCall => c.type === "toolCall",
		);
		expect(calls.map((c) => c.id)).toEqual(["slow", "fast"]);

		// pi runs the tool calls in parallel; record when each one finishes.
		const finished: string[] = [];
		const codemode = tools.get("codemode")!;
		const results = await Promise.all(
			calls.map(async (call) => {
				const result = await codemode.execute(
					call.id,
					call.arguments,
					undefined,
					undefined,
					{ cwd: "/tmp" } as Parameters<typeof codemode.execute>[4],
				);
				finished.push(call.id);
				const firstContent = result.content[0];
				return firstContent?.type === "text" ? firstContent.text : "";
			}),
		);
		expect(finished).toEqual(["fast", "slow"]);
		expect(results).toEqual(["slept", "now"]);

		const last = expectDone(
			await collect([
				{ role: "user", content: "go", timestamp: 0 },
				first.message,
				{
					role: "toolResult",
					toolCallId: "fast",
					toolName: "codemode",
					content: [],
					isError: false,
					timestamp: 0,
				},
			]),
		);
		expect(last.reason).toBe("stop");
		expect(last.message.content).toEqual([{ type: "text", text: "done" }]);
		// Scale turn-wide prompt usage to latest measured occupancy so
		// input + cacheRead never trips pi-ai's silent-overflow check.
		expect(last.message.usage).toMatchObject({
			input: 3_862,
			output: 129,
			cacheRead: 7_144,
			totalTokens: 11_007,
		});
		expect(model.contextWindow).toBe(32_000);
		expect(isContextOverflow(last.message, model.contextWindow)).toBe(false);
	} finally {
		handlers.get("session_shutdown")?.();
	}
});

test("model discovery does not replace the live session's model or effort", async () => {
	const { handlers, model, collect, refreshModels } = await launchFakeAgy();
	const prompt: Message = {
		role: "user",
		content: "report configuration",
		timestamp: 0,
	};
	try {
		const first = expectDone(await collect([prompt], "medium"));
		await refreshModels();
		// These match the discovery probe's defaults, but not the live session's.
		model.id = "other";
		const second = expectDone(await collect([prompt, first.message, prompt], "low"));
		expect(second.message.content).toEqual([{ type: "text", text: "other/low" }]);
	} finally {
		handlers.get("session_shutdown")?.();
	}
});

test("pi native compact() runs in an isolated ACP session and session_compact resets the live session", async () => {
	const { tools, handlers, model, collect, streamSimple, appendedEntries } =
		await launchFakeAgy();
	try {
		// Mid-turn compaction must be deferred so activeRun is not killed.
		const midTurn = expectDone(
			await collect([{ role: "user", content: "go", timestamp: 0 }]),
		);
		expect(midTurn.reason).toBe("toolUse");
		expect(
			handlers.get("session_before_compact")?.({ reason: "threshold" }, { model }),
		).toEqual({ cancel: true });
		// Finish the turn, then compaction is allowed.
		const calls = midTurn.message.content.filter(
			(c): c is ToolCall => c.type === "toolCall",
		);
		const codemode = tools.get("codemode")!;
		await Promise.all(
			calls.map((c) =>
				codemode.execute(
					c.id,
					c.arguments,
					undefined,
					undefined,
					{} as Parameters<typeof codemode.execute>[4],
				),
			),
		);
		await collect([
			{ role: "user", content: "go", timestamp: 0 },
			midTurn.message,
			...calls.map((c): Message => ({
				role: "toolResult",
				toolCallId: c.id,
				toolName: "codemode",
				content: [{ type: "text", text: "ok" }],
				isError: false,
				timestamp: 0,
			})),
		]);
		expect(
			handlers.get("session_before_compact")?.({ reason: "threshold" }, { model }),
		).toBeUndefined();
		const result = await compact(
			{
				firstKeptEntryId: "keep",
				tokensBefore: 16_000,
				messagesToSummarize: [
					{ role: "user", content: "remember apricot", timestamp: 0 },
				],
				turnPrefixMessages: [],
				isSplitTurn: false,
				fileOps: {
					read: new Set(["src/a.ts"]),
					written: new Set(),
					edited: new Set(["src/b.ts"]),
				},
				settings: DEFAULT_COMPACTION_SETTINGS,
			},
			model,
			undefined,
			undefined,
			undefined,
			new AbortController().signal,
			"low",
			streamSimple as Parameters<typeof compact>[7],
		);
		expect(result).toMatchObject({
			summary:
				"## Goal\nKeep apricot\n\n<read-files>\nsrc/a.ts\n</read-files>\n\n<modified-files>\nsrc/b.ts\n</modified-files>",
			firstKeptEntryId: "keep",
			tokensBefore: 16_000,
			details: { readFiles: ["src/a.ts"], modifiedFiles: ["src/b.ts"] },
			usage: { input: 120, output: 30, totalTokens: 150 },
		});
		handlers.get("session_compact")?.({}, { model });
		// Live ACP session marker is cleared so the next turn creates a fresh session.
		const lastMarker = appendedEntries.findLast(
			(e) => e.customType === "antigravity-acp-session",
		);
		expect(lastMarker?.data).toMatchObject({ sessionId: "" });
	} finally {
		handlers.get("session_shutdown")?.();
	}
});

test("aborting a running turn ends the stream immediately without waiting on agy", async () => {
	const { handlers, model, streamSimple } = await launchFakeAgy();
	try {
		const controller = new AbortController();
		const startedAt = performance.now();
		let lastEvent: AssistantMessageEvent | undefined;
		for await (const event of streamSimple(
			model,
			{ messages: [{ role: "user", content: "stall on cancel", timestamp: 0 }] },
			{ signal: controller.signal },
		)) {
			lastEvent = event;
			if (event.type === "text_delta") {
				controller.abort();
			}
		}
		const err = expectError(lastEvent);
		expect(err.reason).toBe("aborted");
		expect(performance.now() - startedAt).toBeLessThan(2_000);
	} finally {
		handlers.get("session_shutdown")?.();
	}
});

test("stopReason refusal surfaces as a quota-exhausted error", async () => {
	const { handlers, collect } = await launchFakeAgy();
	try {
		const res = expectError(
			await collect([{ role: "user", content: "trigger refusal", timestamp: 0 }]),
		);
		expect(res.reason).toBe("error");
		expect(res.error.errorMessage).toContain("quota");
	} finally {
		handlers.get("session_shutdown")?.();
	}
});

test("forked session seeds fresh ACP session with prior conversation once", async () => {
	const { handlers, collect } = await launchFakeAgy();
	try {
		handlers.get("session_start")?.(
			{},
			{
				cwd: "/workspace-b",
				model: { provider: "antigravity" },
				sessionManager: {
					getSessionId: () => "pi-fork-2",
					getEntries: () => [
						{
							type: "custom",
							customType: "antigravity-acp-session",
							data: {
								sessionId: "old-acp-sess",
								cwd: "/workspace-a",
								piSessionId: "pi-orig-1",
							},
						},
					],
				},
			},
		);

		const priorAssistant: AssistantMessage = {
			role: "assistant",
			content: [{ type: "text", text: "earlier answer" }],
			api: "antigravity-acp",
			provider: "antigravity",
			model: "m",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: 2,
		};

		const first = expectDone(
			await collect([
				{ role: "user", content: "earlier question", timestamp: 1 },
				priorAssistant,
				{ role: "user", content: "echo prompt blocks", timestamp: 3 },
			]),
		);
		const firstBlocks = JSON.parse(firstText(first.message)) as string[];
		expect(firstBlocks.length).toBe(2);
		expect(firstBlocks[0]).toContain("<prior_conversation>");
		expect(firstBlocks[0]).toContain("[User]: earlier question");
		expect(firstBlocks[0]).toContain("[Assistant]: earlier answer");
		expect(firstBlocks[1]).toBe("echo prompt blocks");

		// Subsequent turn on the same fresh session must NOT re-send prior conversation.
		const second = expectDone(
			await collect([
				{ role: "user", content: "earlier question", timestamp: 1 },
				priorAssistant,
				{ role: "user", content: "echo prompt blocks", timestamp: 3 },
				first.message,
				{ role: "user", content: "echo prompt blocks", timestamp: 4 },
			]),
		);
		const secondBlocks = JSON.parse(firstText(second.message)) as string[];
		expect(secondBlocks).toEqual(["echo prompt blocks"]);
	} finally {
		handlers.get("session_shutdown")?.();
	}
});

test("native ACP session/fork branches at messageId on /tree and forks cross-session without prior_conversation", async () => {
	process.env.FAKE_AGY_FORK = "1";
	const { handlers, appendedEntries, collect } = await launchFakeAgy();
	try {
		let branch = appendedEntries;
		const ctx = {
			cwd: "/tmp",
			model: { provider: "antigravity" },
			sessionManager: {
				getSessionId: () => "pi-tree-1",
				getEntries: () => appendedEntries,
				getBranch: () => branch,
			},
		};
		handlers.get("session_start")?.({}, ctx);

		// Turn 1 and Turn 2 run linearly on s1 and record step-1 and step-2.
		const turn1 = expectDone(
			await collect([{ role: "user", content: "report fork", timestamp: 1 }]),
		);
		const entriesAfterTurn1 = [...appendedEntries];
		const turn2 = expectDone(
			await collect([
				{ role: "user", content: "report fork", timestamp: 1 },
				turn1.message,
				{ role: "user", content: "report fork", timestamp: 2 },
			]),
		);
		expect(JSON.parse(firstText(turn2.message))).toEqual({
			sessionId: "s1",
			forkMessageId: null,
		});

		// /tree back to Turn 1 forks s1 at step-1.
		branch = entriesAfterTurn1;
		handlers.get("session_tree")?.({}, ctx);
		const branched = expectDone(
			await collect([
				{ role: "user", content: "report fork", timestamp: 1 },
				turn1.message,
				{ role: "user", content: "report fork", timestamp: 3 },
			]),
		);
		expect(JSON.parse(firstText(branched.message))).toEqual({
			sessionId: "forked-s1",
			forkMessageId: "step-1",
		});

		// Cross-session /fork uses native session/fork without re-sending <prior_conversation>.
		handlers.get("session_start")?.(
			{},
			{
				cwd: "/tmp",
				model: { provider: "antigravity" },
				sessionManager: {
					getSessionId: () => "pi-fork-native",
					getEntries: () => entriesAfterTurn1,
				},
			},
		);
		const forked = expectDone(
			await collect([
				{ role: "user", content: "earlier question", timestamp: 1 },
				turn1.message,
				{ role: "user", content: "echo prompt blocks", timestamp: 4 },
			]),
		);
		expect(JSON.parse(firstText(forked.message))).toEqual(["echo prompt blocks"]);
	} finally {
		delete process.env.FAKE_AGY_FORK;
		handlers.get("session_shutdown")?.();
	}
});

test("refreshModels skips probe when allowNetwork is false and deduplicates concurrent probes", async () => {
	const { handlers, refreshModels } = await launchFakeAgy();
	const spawnSpy = spyOn(Bun, "spawn");
	try {
		await refreshModels({ allowNetwork: false });
		expect(spawnSpy).not.toHaveBeenCalled();

		const [first, second, third] = await Promise.all([
			refreshModels({ force: true, allowNetwork: true }),
			refreshModels({ force: true, allowNetwork: true }),
			refreshModels({ force: true, allowNetwork: true }),
		]);
		expect(spawnSpy).toHaveBeenCalledTimes(1);
		expect(second).toBe(first);
		expect(third).toBe(first);
	} finally {
		spawnSpy.mockRestore();
		handlers.get("session_shutdown")?.();
	}
});
