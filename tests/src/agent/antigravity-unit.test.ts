import { describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
	buildPriorConversationContext,
	ensureMinimalAgentConfig,
	extractLatestUserPrompt,
	loadConfiguredMcpServers,
} from "#src/agent/antigravity/extension.ts";
import {
	MAX_CODEMODE_OUTPUT_BYTES,
	startPiUiMcpServer,
	truncateCodemodeOutput,
} from "#src/agent/antigravity/mcp-server.ts";
import { modelsFromSession } from "#src/agent/antigravity/models.ts";
import {
	extractAgyToolResult,
	normalizeAgyToolCall,
} from "#src/agent/antigravity/tool-replay.ts";
import {
	describeAntigravityUsage,
	parseCliUsageBuckets,
} from "#src/agent/antigravity/usage.ts";

describe("modelsFromSession", () => {
	test("derives models, observed per-model thinking levels, and image capability", () => {
		const observed = new Map<string, readonly string[]>([
			["gemini-4-neon", ["low", "medium", "high", "xhigh"]],
			["gemini-4-argon", ["low", "high"]],
			["claude-opus-5-5", []],
		]);
		const models = modelsFromSession(
			{
				sessionId: "sess-1",
				configOptions: [
					{
						id: "model",
						name: "Model",
						category: "model",
						type: "select",
						currentValue: "gemini-4-neon",
						options: [
							{ value: "gemini-4-neon", name: "Gemini 4 Neon" },
							{ value: "gemini-4-argon", name: "Gemini 4 Argon" },
							{ value: "claude-opus-5-5", name: "Claude Opus 5.5" },
						],
					},
					{
						id: "thought_level",
						name: "Thinking Level",
						category: "thought_level",
						type: "select",
						currentValue: "high",
						options: [
							{ value: "low", name: "Low" },
							{ value: "high", name: "High" },
						],
					},
				],
			},
			true,
			observed,
		);

		expect(models.map((m) => m.id)).toEqual([
			"gemini-4-neon",
			"gemini-4-argon",
			"claude-opus-5-5",
		]);
		expect(models[0]?.thinkingLevelMap).toEqual({
			off: null,
			minimal: null,
			low: "low",
			medium: "medium",
			high: "high",
			xhigh: "xhigh",
		});
		expect(models[0]?.input).toEqual(["text", "image"]);
		expect(models[1]?.thinkingLevelMap?.medium).toBeNull();
		expect(models[2]?.reasoning).toBe(false);
		expect(models[2]?.thinkingLevelMap).toBeUndefined();
	});
});

function assistantReply(
	content: Array<
		{ type: "text"; text: string } | { type: "thinking"; thinking: string }
	>,
) {
	return {
		role: "assistant" as const,
		content,
		api: "antigravity-acp" as never,
		provider: "antigravity",
		model: "gemini-4-neon",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop" as const,
		timestamp: 2,
	};
}

describe("extractLatestUserPrompt", () => {
	test("extracts trailing user text and images while ignoring earlier turns", () => {
		const blocks = extractLatestUserPrompt([
			{ role: "user", content: "earlier turn", timestamp: 1 },
			assistantReply([{ type: "text", text: "earlier reply" }]),
			{ role: "user", content: "docs:\n- ~/docs/bun", timestamp: 3 },
			{
				role: "user",
				content: [
					{ type: "text", text: "check this image" },
					{ type: "image", data: "abc123", mimeType: "image/png" },
				],
				timestamp: 4,
			},
		]);

		expect(blocks).toEqual([
			{ type: "text", text: "docs:\n- ~/docs/bun" },
			{ type: "text", text: "check this image" },
			{ type: "image", data: "abc123", mimeType: "image/png" },
		]);
	});

	test("serializes prior conversation for fresh sessions and omits thinking", () => {
		expect(
			buildPriorConversationContext([
				{ role: "user", content: "first turn only", timestamp: 1 },
			]),
		).toBeUndefined();

		const context = buildPriorConversationContext([
			{ role: "user", content: "find the bug", timestamp: 1 },
			assistantReply([
				{ type: "thinking", thinking: "secret reasoning" },
				{ type: "text", text: "Found it in index.ts." },
			]),
			{ role: "user", content: "now fix it", timestamp: 3 },
		]);
		expect(context).toContain("<prior_conversation>");
		expect(context).toContain("[User]: find the bug");
		expect(context).toContain("[Assistant]: Found it in index.ts.");
		expect(context).not.toContain("secret reasoning");
		expect(context).not.toContain("now fix it");

		const truncated = buildPriorConversationContext(
			[
				{ role: "user", content: "a".repeat(200), timestamp: 1 },
				assistantReply([{ type: "text", text: "b".repeat(200) }]),
				{ role: "user", content: "current", timestamp: 3 },
			],
			80,
		);
		expect(truncated).toContain("[Earlier conversation truncated]");
	});
});

describe("tool replay normalization", () => {
	test("maps MCP and native replay tools and extracts results", () => {
		expect(
			normalizeAgyToolCall({
				sessionUpdate: "tool_call_update",
				toolCallId: "h1",
				name: "mcp_pi-ui_render_html",
				status: "completed",
				rawInput: { title: "Demo", path: "/tmp/demo.html" },
			}),
		).toEqual({
			id: "h1",
			name: "render_html",
			arguments: { title: "Demo", path: "/tmp/demo.html" },
		});
		expect(
			normalizeAgyToolCall({
				sessionUpdate: "tool_call",
				toolCallId: "c1",
				name: "call_mcp_tool",
				rawInput: {
					ServerName: "pi-ui",
					ToolName: "codemode",
					Arguments: { code: "return 42;" },
				},
			}),
		).toEqual({
			id: "c1",
			name: "codemode",
			arguments: { code: "return 42;" },
		});

		expect(
			normalizeAgyToolCall({
				sessionUpdate: "tool_call",
				toolCallId: "c2",
				name: "read_file",
				rawInput: { Path: "/tmp/shot.png" },
			}),
		).toEqual({
			id: "c2",
			name: "read",
			arguments: { path: "/tmp/shot.png" },
		});

		expect(
			normalizeAgyToolCall({
				sessionUpdate: "tool_call",
				toolCallId: "c3",
				name: "mcp_browse_status",
				rawInput: {},
			}),
		).toEqual({
			id: "c3",
			name: "mcp",
			arguments: { path: "browse.status" },
		});

		expect(
			normalizeAgyToolCall({
				sessionUpdate: "tool_call",
				toolCallId: "c4",
				name: "call_mcp_tool",
				rawInput: { ServerName: "browse", ToolName: "execute", Arguments: {} },
			}),
		).toEqual({
			id: "c4",
			name: "mcp",
			arguments: { path: "browse.execute" },
		});

		expect(
			normalizeAgyToolCall({
				sessionUpdate: "tool_call",
				toolCallId: "c5",
				name: "search_web",
				rawInput: { query: "bun serve" },
			}),
		).toEqual({
			id: "c5",
			name: "agy",
			arguments: { path: "search_web bun serve" },
		});

		expect(
			normalizeAgyToolCall({
				sessionUpdate: "tool_call",
				toolCallId: "c6",
				name: "update_steps",
				title: "Run update_steps",
				rawInput: {},
			}),
		).toEqual({
			id: "c6",
			name: "agy",
			arguments: { path: "update_steps" },
		});

		expect(
			extractAgyToolResult(
				{
					sessionUpdate: "tool_call_update",
					status: "completed",
					content: [{ type: "content", content: { type: "text", text: "ok" } }],
				},
				420,
			),
		).toEqual({ text: "ok", isError: false, details: { durationMs: 420 } });
	});
});

describe("pi-ui MCP codemode", () => {
	test("middle-truncates outputs over 9.5 KB and writes full text to a temp file", async () => {
		const payload = `START_MARKER\n${"αβγδε\n".repeat(1500)}END_MARKER`;
		const out = await truncateCodemodeOutput(payload);
		expect(Buffer.byteLength(out, "utf8")).toBeLessThanOrEqual(
			MAX_CODEMODE_OUTPUT_BYTES,
		);
		expect(out.startsWith("START_MARKER\n")).toBe(true);
		expect(out.endsWith("END_MARKER")).toBe(true);
		const match = /full output saved to (\S+)/.exec(out);
		expect(match?.[1]).toBeDefined();
		const fullPath = match![1]!;
		try {
			expect(existsSync(fullPath)).toBe(true);
			expect(readFileSync(fullPath, "utf8")).toBe(payload);
		} finally {
			unlinkSync(fullPath);
		}
	});

	test("runs codemode scripts inside pi's QuickJS sandbox and records nested tool calls", async () => {
		const mcp = startPiUiMcpServer(
			() => tmpdir(),
			() => undefined,
		);
		try {
			const res = await fetch(mcp.url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: {
						name: "codemode",
						arguments: {
							code: "const r = await tools.bash({ command: 'echo quickjs-ok' }); return r.output.trim();",
						},
					},
				}),
			});
			const json = (await res.json()) as {
				result: { isError?: boolean; content: Array<{ text?: string }> };
			};
			expect(json.result.isError).toBeUndefined();
			expect(json.result.content[0]?.text).toContain("quickjs-ok");
			const trace = mcp.consumeCodemodeTrace();
			expect(trace?.nestedCalls?.calls).toHaveLength(1);
			expect(trace?.nestedCalls?.calls[0]?.name).toBe("bash");
		} finally {
			mcp.stop();
		}
	});
});

describe("loadConfiguredMcpServers", () => {
	test("converts stdio and http entries via pi loadMcpConfig and skips disabled or reserved ones", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-agy-mcp-test-"));
		const cfgPath = join(dir, "mcp.json");
		try {
			writeFileSync(
				cfgPath,
				JSON.stringify({
					mcpServers: {
						browse: {
							command: "browse",
							args: ["mcp"],
							env: {
								OPENCODE_BROWSER_AUTO_UPDATE: "off",
								TOKEN: "${MY_TOK}",
							},
						},
						remote: {
							url: "https://example.com/mcp",
							headers: { Authorization: "Bearer ${MY_TOK:-fallback}" },
						},
						disabled: {
							command: "ignored",
							enabled: false,
						},
						"pi-ui": {
							command: "cannot-override-reserved",
						},
					},
				}),
			);

			expect(
				loadConfiguredMcpServers({
					agentDir: dir,
					cwd: dir,
					env: { MY_TOK: "secret" },
				}),
			).toEqual([
				{
					name: "browse",
					command: "browse",
					args: ["mcp"],
					env: [
						{ name: "OPENCODE_BROWSER_AUTO_UPDATE", value: "off" },
						{ name: "TOKEN", value: "secret" },
					],
				},
				{
					type: "http",
					name: "remote",
					url: "https://example.com/mcp",
					headers: [{ name: "Authorization", value: "Bearer secret" }],
				},
			]);
			expect(
				loadConfiguredMcpServers({ agentDir: join(dir, "missing"), cwd: dir }),
			).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("ensureMinimalAgentConfig", () => {
	test("creates and syncs managed pi-minimal agent.md without overwriting user-edited files", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-agy-agent-"));
		const agentPath = join(dir, "pi-minimal", "agent.md");
		try {
			expect(await ensureMinimalAgentConfig(["browse"], agentPath)).toBe(
				"pi-minimal",
			);
			const first = await Bun.file(agentPath).text();
			expect(first).toContain('    - name: "pi-ui"');
			expect(first).toContain('    - name: "browse"');

			// Adding a new MCP server updates the managed file.
			await ensureMinimalAgentConfig(["browse", "github"], agentPath);
			const updated = await Bun.file(agentPath).text();
			expect(updated).toContain('    - name: "github"');

			// Removing the marker turns it into a user-owned file that is preserved.
			await Bun.write(agentPath, "---\nname: pi-minimal\n---\nCustom prompt\n");
			await ensureMinimalAgentConfig(["other"], agentPath);
			expect(await Bun.file(agentPath).text()).toContain("Custom prompt");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("antigravity usage limits", () => {
	test("parses official agy usage --json buckets and omits epoch-zero resets", () => {
		const buckets = parseCliUsageBuckets({
			status: "SUCCESS",
			command: {
				name: "usage",
				data: {
					groups: [
						{
							name: "Gemini Models",
							buckets: [
								{
									id: "gemini-5h",
									window: "5h",
									remaining_fraction: 0.87,
									reset_time: "2026-12-02T11:42:03Z",
								},
								{
									id: "gemini-weekly",
									window: "weekly",
									remaining_fraction: 0.84,
									reset_time: "2026-12-08T06:05:13Z",
								},
							],
						},
						{
							name: "Claude and GPT models",
							buckets: [
								{
									id: "3p-5h",
									window: "5h",
									remaining_fraction: 1,
									reset_time: "1970-01-01T00:00:00Z",
								},
							],
						},
					],
				},
			},
		});

		const gemini = describeAntigravityUsage(buckets, "gemini-4-neon");
		expect(gemini).toHaveLength(2);
		expect(gemini[0]?.label).toBe("5 hours");
		expect(gemini[0]?.remainingPercent).toBe(87);
		expect(gemini[1]?.label).toBe("Weekly");
		expect(gemini[1]?.remainingPercent).toBe(84);

		const claude = describeAntigravityUsage(buckets, "claude-opus-5-5");
		expect(claude).toHaveLength(1);
		expect(claude[0]?.label).toBe("5 hours");
		expect(claude[0]?.remainingPercent).toBe(100);
		expect(claude[0]?.resetText).toBe("?");
	});
});
