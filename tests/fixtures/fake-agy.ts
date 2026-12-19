#!/usr/bin/env bun
// Minimal stand-in for `agy acp`: two tool calls where the second finishes first.
export {};

const send = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);
let sessionSeq = 0;
let activeSessionId = "s1";
const update = (u: Record<string, unknown>) =>
	send({
		jsonrpc: "2.0",
		method: "session/update",
		params: { sessionId: activeSessionId, update: u },
	});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const command = (id: string, cmd: string, status: string, output?: string) =>
	update({
		sessionUpdate: status === "in_progress" ? "tool_call" : "tool_call_update",
		toolCallId: id,
		name: "call_mcp_tool",
		status,
		rawInput: {
			ServerName: "pi-ui",
			ToolName: "codemode",
			Arguments: {
				code: `return await tools.bash({ command: ${JSON.stringify(cmd)} });`,
			},
		},
		...(output
			? { content: [{ type: "content", content: { type: "text", text: output } }] }
			: {}),
	});

const isLive = process.argv.includes("--dangerously-skip-permissions");
let model = isLive ? "m" : "other";
let lastForkMessageId: string | undefined;
let stepCounter = 0;
let effort = isLive ? "medium" : "low";
const configOptions = () => [
	{ id: "model", type: "select", currentValue: model },
	{
		id: "thought_level",
		type: "select",
		currentValue: effort,
		options: [{ value: "medium" }, { value: "low" }],
	},
];

async function handle(msg: {
	id: number;
	method: string;
	params?: {
		sessionId?: string;
		configId?: string;
		value?: string;
		prompt?: Array<{ text?: string }>;
		_meta?: { jetbrains?: { air?: { fork?: { messageId?: string } } } };
	};
}) {
	const reply = (result: unknown) => send({ jsonrpc: "2.0", id: msg.id, result });
	switch (msg.method) {
		case "initialize":
			return reply({
				protocolVersion: 1,
				agentCapabilities: process.env.FAKE_AGY_FORK
					? { sessionCapabilities: { fork: {} } }
					: {},
			});
		case "session/new":
			sessionSeq += 1;
			activeSessionId = `s${sessionSeq}`;
			return reply({ sessionId: activeSessionId, configOptions: configOptions() });
		case "session/fork":
			lastForkMessageId = msg.params?._meta?.jetbrains?.air?.fork?.messageId;
			activeSessionId = `forked-${msg.params?.sessionId ?? "s1"}`;
			return reply({ sessionId: activeSessionId, configOptions: configOptions() });
		case "session/set_config_option":
			if (msg.params?.configId === "model" && msg.params.value)
				model = msg.params.value;
			if (msg.params?.configId === "thought_level" && msg.params.value)
				effort = msg.params.value;
			return reply({ configOptions: configOptions() });
		case "session/prompt":
			if (msg.params?.sessionId !== activeSessionId)
				return reply({ stopReason: "refusal" });
			if (msg.params.prompt?.some((b) => b.text?.includes("<conversation>"))) {
				update({
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: "## Goal\nKeep apricot" },
				});
				return reply({
					stopReason: "end_turn",
					usage: { inputTokens: 120, outputTokens: 30, totalTokens: 150 },
				});
			}
			if (msg.params.prompt?.[0]?.text === "report configuration") {
				update({
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: `${model}/${effort}` },
				});
				return reply({ stopReason: "end_turn" });
			}
			if (msg.params.prompt?.[0]?.text === "trigger refusal") {
				return reply({ stopReason: "refusal" });
			}
			if (msg.params.prompt?.[0]?.text === "stall on cancel") {
				update({
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: "partial" },
				});
				await sleep(5_000);
				return reply({ stopReason: "cancelled" });
			}
			if (msg.params.prompt?.some((b) => b.text === "echo prompt blocks")) {
				update({
					sessionUpdate: "agent_message_chunk",
					content: {
						type: "text",
						text: JSON.stringify(msg.params.prompt.map((b) => b.text)),
					},
				});
				return reply({ stopReason: "end_turn" });
			}
			if (msg.params.prompt?.[0]?.text === "report fork") {
				stepCounter += 1;
				update({
					sessionUpdate: "agent_message_chunk",
					messageId: `step-${stepCounter}`,
					content: {
						type: "text",
						text: JSON.stringify({
							sessionId: activeSessionId,
							forkMessageId: lastForkMessageId ?? null,
						}),
					},
				});
				return reply({ stopReason: "end_turn" });
			}
			if (msg.params.prompt?.[0]?.text === "remember apricot") {
				update({
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: "ok" },
				});
				return reply({ stopReason: "end_turn" });
			}
			update({ sessionUpdate: "usage_update", used: 18_000, size: 32_000 });
			command("slow", "sleep 1", "in_progress");
			command("fast", "date", "in_progress");
			await sleep(10);
			command("fast", "date", "completed", "now");
			await sleep(300);
			command("slow", "sleep 1", "completed", "slept");
			update({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: "done" },
			});
			update({ sessionUpdate: "usage_update", used: 11_007, size: 32_000 });
			return reply({
				stopReason: "end_turn",
				usage: {
					inputTokens: 14_599,
					outputTokens: 129,
					cachedReadTokens: 27_008,
					totalTokens: 41_736,
				},
			});
		default:
			return reply({});
	}
}

let buffer = "";
for await (const chunk of process.stdin) {
	buffer += Buffer.from(chunk).toString();
	let nl = buffer.indexOf("\n");
	while (nl >= 0) {
		const line = buffer.slice(0, nl).trim();
		buffer = buffer.slice(nl + 1);
		if (line) void handle(JSON.parse(line) as Parameters<typeof handle>[0]);
		nl = buffer.indexOf("\n");
	}
}
