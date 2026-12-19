import { test } from "bun:test";

import type { AssistantMessage, SimpleStreamOptions } from "@earendil-works/pi-ai";

import {
	defaultAutoTitleConfig,
	generateAutoTitle,
	parseAutoTitleConfig,
	regenerateAutoTitle,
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

function titleRuntime(
	modelRuntime: TitleModelRuntime,
	recordedUsage?: RecordedUsage[],
	firstUserMessage = "Add session title generation",
) {
	return agentSessionRuntimeStub({
		session: {
			sessionManager: {
				isPersisted: () => true,
				getSessionId: () => "title-session",
				getSessionName: () => undefined,
				getCwd: () => "/home/igor/projects/pi-ui",
				getEntries: () => [
					{
						type: "message",
						message: {
							role: "user",
							content: firstUserMessage,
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
			completeSimple: (selected, context, options) => {
				calls++;
				assertEquals(selected, model);
				assertStringIncludes(context.systemPrompt, "use lowercase");
				assertStringIncludes(
					context.systemPrompt,
					'Never include the workspace name ("pi-ui")',
				);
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
				return Promise.resolve({
					provider: "test",
					model: "valid",
					stopReason: "stop",
					content: [{ type: "text", text: '"lowercase session titles"' }],
					usage,
				});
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

test("first user message strips skill blocks, skill commands, and temp transfers", async () => {
	const model = { provider: "test", id: "valid" };
	let sentContent = "";
	const longSkill = `<skill name="native" location="/x/SKILL.md">${"a".repeat(7_000)}</skill>`;
	const runtime = titleRuntime(
		{
			getAvailableSnapshot: () => [model],
			completeSimple: (_model, context) => {
				sentContent = context.messages[0]?.content ?? "";
				return Promise.resolve({
					stopReason: "stop",
					content: [{ type: "text", text: "fix caret close" }],
				});
			},
		},
		undefined,
		`${longSkill} /skill:native @/tmp/pi-ui-transfers-abc/file-1-img.png fix @src/picker.ts caret`,
	);
	await generateAutoTitle(runtime, {
		...defaultAutoTitleConfig,
		models: ["test/valid"],
	});
	assertEquals(sentContent.includes("<skill"), false);
	assertEquals(sentContent.includes("/skill:native"), false);
	assertEquals(sentContent.includes("pi-ui-transfers-"), false);
	assertStringIncludes(sentContent, "fix @src/picker.ts caret");
});

test("first user message falls back to raw text when stripping leaves nothing", async () => {
	const model = { provider: "test", id: "valid" };
	let sentContent = "";
	const runtime = titleRuntime(
		{
			getAvailableSnapshot: () => [model],
			completeSimple: (_model, context) => {
				sentContent = context.messages[0]?.content ?? "";
				return Promise.resolve({
					stopReason: "stop",
					content: [{ type: "text", text: "native skill" }],
				});
			},
		},
		undefined,
		"/skill:native",
	);
	await generateAutoTitle(runtime, {
		...defaultAutoTitleConfig,
		models: ["test/valid"],
	});
	assertStringIncludes(sentContent, "/skill:native");
});

test("regenerateAutoTitle uses last 10 substantive user messages and latest compaction summary without assistant turns", async () => {
	const model = { provider: "test", id: "valid" };
	let sentSystem = "";
	let sentUser = "";
	const entries = [
		{
			type: "compaction",
			summary: "Older compaction summary that should be ignored",
		},
		...Array.from({ length: 12 }, (_, index) => ({
			type: "message",
			message: {
				role: "user",
				content: `substantive topic message number ${index + 1} about sidebar work`,
			},
		})),
		{
			type: "compaction",
			summary: "Debugging odroid video dropouts and hdmi output",
		},
		{
			type: "message",
			message: {
				role: "assistant",
				content: "Assistant verbose reply that should not be sent",
			},
		},
		{
			type: "message",
			message: { role: "user", content: "yep" },
		},
		{
			type: "message",
			message: { role: "user", content: "nice, lets commit" },
		},
		{
			type: "message",
			message: {
				role: "user",
				content: "@/tmp/pi-ui-transfers-xyz/file-1-img.png",
			},
		},
	];
	const title = await regenerateAutoTitle(
		{
			getAvailableSnapshot: () => [model],
			completeSimple: (
				_model: unknown,
				context: { systemPrompt: string; messages: Array<{ content: string }> },
			) => {
				sentSystem = context.systemPrompt;
				sentUser = context.messages[0]?.content ?? "";
				return Promise.resolve({
					stopReason: "stop",
					content: [{ type: "text", text: "fix sidebar work" }],
				});
			},
		} as never,
		{
			getEntries: () => entries as never,
			getSessionId: () => "regen-session",
			getSessionName: () => "old title",
			getCwd: () => "/home/igor/projects/pi-ui",
			appendUsage: () => {},
		},
		{ ...defaultAutoTitleConfig, enabled: false, models: ["test/valid"] },
	);
	assertEquals(title, "fix sidebar work");
	assertStringIncludes(sentSystem, 'Never include the workspace name ("pi-ui")');
	assertStringIncludes(sentUser, "Current title: old title");
	assertStringIncludes(sentUser, "Debugging odroid video dropouts and hdmi output");
	assertEquals(sentUser.includes("Older compaction summary"), false);
	assertEquals(sentUser.includes("Assistant verbose reply"), false);
	assertEquals(sentUser.includes("substantive topic message number 2 "), false);
	assertStringIncludes(sentUser, "substantive topic message number 3 ");
	assertStringIncludes(sentUser, "substantive topic message number 12 ");
	assertEquals(sentUser.includes("nice, lets commit"), false);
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
			completeSimple: (model, _context, options) => {
				calls.push({ id: model.id, reasoning: options.reasoning });
				if (model.id === "throws")
					return Promise.reject(new Error("unavailable"));
				const [, stopReason, text] = responses.find(([id]) => id === model.id)!;
				return Promise.resolve({ stopReason, content: [{ type: "text", text }] });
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
