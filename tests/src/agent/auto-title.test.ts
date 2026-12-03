import { test } from "bun:test";

import type { AssistantMessage, SimpleStreamOptions } from "@earendil-works/pi-ai";

import {
	defaultAutoTitleConfig,
	generateAutoTitle,
	parseAutoTitleConfig,
	sanitizeTitle,
} from "#src/agent/auto-title.ts";
import { assertEquals, assertStringIncludes } from "#testing/assertions";
import { agentSessionRuntimeStub } from "#tests/src/agent/test-fixtures.ts";

type TitleModelRuntime = {
	getAvailableSnapshot(): Array<{ provider: string; id: string }>;
	completeSimple(
		model: { provider: string; id: string },
		context: { systemPrompt: string; messages: Array<{ content: string }> },
		options: SimpleStreamOptions,
	): Promise<
		Pick<AssistantMessage, "stopReason" | "content"> &
			Partial<Pick<AssistantMessage, "provider" | "model" | "usage">>
	>;
};

type RecordedUsage = {
	kind: string;
	provider: string;
	model: string;
	usage: AssistantMessage["usage"];
};

function titleRuntime(modelRuntime: TitleModelRuntime, recordedUsage?: RecordedUsage[]) {
	return agentSessionRuntimeStub({
		session: {
			sessionManager: {
				isPersisted: () => true,
				getSessionId: () => "title-session",
				getSessionName: () => undefined,
				getEntries: () => [
					{
						type: "message",
						message: {
							role: "user",
							content: "Add session title generation",
						},
					},
				],
				appendUsage: (
					kind: string,
					provider: string,
					model: string,
					usage: AssistantMessage["usage"],
				) => {
					recordedUsage?.push({ kind, provider, model, usage });
				},
			},
			agent: {
				state: { messages: [{ role: "user", content: "Compacted context" }] },
			},
		},
		services: { modelRuntime },
	});
}

test("auto-title config accepts a custom model and prompt", () => {
	assertEquals(
		parseAutoTitleConfig({
			enabled: true,
			models: [" test/valid "],
			prompt: " use lowercase ",
		}),
		{
			enabled: true,
			models: ["test/valid"],
			prompt: "use lowercase",
		},
	);
});

test("titles use the persisted first message, record usage, and skip unavailable or invalid candidates", async () => {
	let calls = 0;
	const recorded: RecordedUsage[] = [];
	const model = { provider: "test", id: "valid" };
	const usage: AssistantMessage["usage"] = {
		input: 120,
		output: 12,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 132,
		cost: {
			input: 0.0001,
			output: 0.0002,
			cacheRead: 0,
			cacheWrite: 0,
			total: 0.0003,
		},
	};
	const runtime = titleRuntime(
		{
			// Unauthenticated models are absent from this snapshot.
			getAvailableSnapshot: () => [model],
			completeSimple: async (selected, context, options) => {
				calls++;
				assertEquals(selected, model);
				assertStringIncludes(context.systemPrompt, "use lowercase");
				assertStringIncludes(
					context.messages[0]?.content ?? "",
					"Add session title generation",
				);
				assertEquals(
					context.messages[0]?.content.includes("Compacted context"),
					false,
				);
				assertEquals(options.maxRetries, 0);
				assertEquals(options.sessionId, "title-session");
				return {
					provider: "test",
					model: "valid",
					stopReason: "stop",
					content: [{ type: "text", text: '"lowercase session titles"' }],
					usage,
				};
			},
		},
		recorded,
	);
	assertEquals(
		await generateAutoTitle(runtime, {
			...defaultAutoTitleConfig,
			models: ["test/unauthenticated:low", "test/valid:invalid", "test/valid"],
		}),
		"lowercase session titles",
	);
	assertEquals(calls, 1);
	assertEquals(recorded, [
		{ kind: "auto_title", provider: "test", model: "valid", usage },
	]);
});

test("generated titles are cleaned without losing content", () => {
	assertEquals(sanitizeTitle("Title: a useful title"), "a useful title");
	const longTitle =
		"a title that is much too long to fit in the narrow session sidebar";
	assertEquals(sanitizeTitle(longTitle), longTitle);
});

for (const level of ["off", "low", "high"] as const) {
	test(`title fallback preserves ${level} reasoning and rejects failed or invalid responses`, async () => {
		const responses = [
			["throws", "error", ""],
			["error", "error", "ignored"],
			["aborted", "aborted", "ignored"],
			["deferred", "deferred", "ignored"],
			["length", "length", "incomplete title"],
			["empty", "stop", ""],
			["question", "stop", "fix titles?"],
			["valid", "stop", "fix title generation"],
		] as const;
		const calls: Array<{ id: string; reasoning: string | undefined }> = [];
		const runtime = titleRuntime({
			getAvailableSnapshot: () =>
				responses.map(([id]) => ({ provider: "test", id })),
			completeSimple: async (model, _context, options) => {
				calls.push({ id: model.id, reasoning: options.reasoning });
				if (model.id === "throws") throw new Error("unavailable");
				const [, stopReason, text] = responses.find(([id]) => id === model.id)!;
				return { stopReason, content: [{ type: "text", text }] };
			},
		});
		assertEquals(
			await generateAutoTitle(runtime, {
				...defaultAutoTitleConfig,
				models: responses.map(([id]) => `test/${id}:${level}`),
			}),
			"fix title generation",
		);
		assertEquals(
			calls,
			responses.map(([id]) => ({
				id,
				reasoning: level === "off" ? undefined : level,
			})),
		);
	});
}
