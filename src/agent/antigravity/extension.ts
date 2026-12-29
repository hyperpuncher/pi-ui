import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import {
	type Api,
	type AssistantMessage,
	createAssistantMessageEventStream,
	type Message,
	type Model,
	type SimpleStreamOptions,
	type TextContent,
	type ThinkingContent,
	type ToolCall,
	type TranscriptContext,
	type Usage,
} from "@earendil-works/pi-ai";
import {
	getCurrentSystemPrompt,
	getCurrentTools,
} from "@earendil-works/pi-ai/utils/transcript";
import {
	type ExtensionAPI,
	type ExtensionContext,
	type ExtensionFactory,
	type InlineExtension,
	type ProviderModelConfig,
	serializeConversation,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { obj, opt, str } from "@earendil-works/pi-schema";

import { getAgentDir } from "#pi/config.js";
import { loadMcpConfig } from "#pi/extensions/mcp/config.js";
import { htmlToolGuideline } from "#src/agent/html-extension.ts";
import { piUiSection } from "#src/agent/prompt-extension.ts";
import { defaultToolsConfig, type ToolsConfig } from "#src/config-schema.ts";
import { errorMessage } from "#src/utils/errors.ts";

import {
	AcpClient,
	type AcpConfigOption,
	type AcpMcpServer,
	type AcpPromptBlock,
	type AcpPromptResult,
	type AcpSessionUpdate,
	isAuthRequiredError,
} from "./acp-client.ts";
import { type PiUiMcpServer, startPiUiMcpServer } from "./mcp-server.ts";
import {
	ANTIGRAVITY_API,
	ANTIGRAVITY_PROVIDER_ID,
	extractThoughtLevels,
	mapThinkingLevelToAcp,
	modelsFromSession,
	readCachedModels,
	writeCachedModels,
} from "./models.ts";
import {
	AGY_REPLAY_PI_TOOL,
	AGY_REPLAY_TOOL_SET,
	CODEMODE_PI_TOOL,
	extractAgyToolResult,
	FETCH_URL_PI_TOOL,
	MCP_REPLAY_PI_TOOL,
	normalizeAgyToolCall,
	type NormalizedAgyToolCall,
	RENDER_HTML_PI_TOOL,
	type ReplayToolResult,
} from "./tool-replay.ts";
import { expireAntigravityQuota, refreshAntigravityQuotaInBackground } from "./usage.ts";

const SESSION_ENTRY_TYPE = "antigravity-acp-session";
const MAX_PRIOR_CONTEXT_CHARS = 120_000;
const RESERVED_MCP_SERVER_NAME = "pi-ui";
const MINIMAL_AGENT_NAME = "pi-minimal";
const MANAGED_AGENT_MARKER = "<!-- managed-by: pi-ui -->";
const DEFAULT_MINIMAL_AGENT_PATH = join(
	homedir(),
	".gemini",
	"config",
	"agents",
	MINIMAL_AGENT_NAME,
	"agent.md",
);

export async function ensureMinimalAgentConfig(
	mcpServerNames: readonly string[],
	agentPath = DEFAULT_MINIMAL_AGENT_PATH,
): Promise<string | undefined> {
	const uniqueNames = [...new Set([RESERVED_MCP_SERVER_NAME, ...mcpServerNames])];
	const mcpYaml = uniqueNames
		.map((name) => `    - name: ${JSON.stringify(name)}`)
		.join("\n");
	const desired = `---
name: ${MINIMAL_AGENT_NAME}
description: Minimal coding agent for pi-ui.
tools:
    - read_file
    - generate_image
mcpServers:
${mcpYaml}
mainAgent: true
subagent: false
---

${MANAGED_AGENT_MARKER}
You are a minimal coding assistant operating inside pi-ui.
`;
	try {
		const file = Bun.file(agentPath);
		if (await file.exists()) {
			const existing = await file.text();
			if (existing.includes(MANAGED_AGENT_MARKER) && existing !== desired) {
				await Bun.write(agentPath, desired);
			}
			return MINIMAL_AGENT_NAME;
		}
		await Bun.write(agentPath, desired);
		return MINIMAL_AGENT_NAME;
	} catch {
		return undefined;
	}
}

function expandEnvRefs(value: string, env: NodeJS.ProcessEnv): string {
	return value.replace(
		/\${([A-Za-z_][A-Za-z0-9_]*)(?::-(.*?))?}/g,
		(_, name: string, fallback?: string) => env[name] ?? fallback ?? "",
	);
}

function toNameValueList(
	record: unknown,
	env: NodeJS.ProcessEnv,
): Array<{ name: string; value: string }> {
	if (!record || typeof record !== "object" || Array.isArray(record)) return [];
	const pairs: Array<{ name: string; value: string }> = [];
	for (const [name, raw] of Object.entries(record)) {
		if (typeof raw === "string") {
			pairs.push({ name, value: expandEnvRefs(raw, env) });
		}
	}
	return pairs;
}

export function loadConfiguredMcpServers(options?: {
	agentDir?: string;
	cwd?: string;
	projectTrusted?: boolean;
	env?: NodeJS.ProcessEnv;
}): AcpMcpServer[] {
	const env = options?.env ?? process.env;
	const loaded = loadMcpConfig({
		agentDir: options?.agentDir ?? getAgentDir(),
		cwd: options?.cwd ?? process.cwd(),
		projectTrusted: options?.projectTrusted ?? false,
	});
	const result: AcpMcpServer[] = [];
	for (const { name, config } of loaded.servers) {
		if (!name || name === RESERVED_MCP_SERVER_NAME || config.enabled === false) {
			continue;
		}
		if ("command" in config) {
			result.push({
				name,
				command: expandEnvRefs(config.command.trim(), env),
				args: (config.args ?? []).map((arg) => expandEnvRefs(arg, env)),
				env: toNameValueList(config.env, env),
			});
		} else if ("url" in config) {
			result.push({
				type: "http",
				name,
				url: expandEnvRefs(config.url.trim(), env),
				headers: toNameValueList(config.headers, env),
			});
		}
	}
	return result;
}

function buildPiUiSystemPromptAppend(toolsConfig: ToolsConfig): string {
	const hints: string[] = [];
	if (toolsConfig.codemode) {
		hints.push(
			"Prefer `mcp_pi-ui_codemode` for shell, file, and search work (batches with `Promise.all`).",
		);
	}
	if (toolsConfig.renderHtml) {
		hints.push(`${htmlToolGuideline("`mcp_pi-ui_render_html`")}.`);
	}
	if (toolsConfig.fetchUrl) {
		hints.push("Use `mcp_pi-ui_fetch_url` to read web pages as clean Markdown.");
	}
	if (toolsConfig.codemode) {
		hints.push(
			"Use `read_file` for viewing images, PDFs, documents, spreadsheets, audio, and video files on disk.",
		);
	}
	return hints.length > 0 ? `${piUiSection}\n${hints.join(" ")}` : piUiSection;
}

interface PersistedAcpSession {
	sessionId: string;
	cwd: string;
	piSessionId?: string;
	messageId?: string;
}

/** One pi assistant message. An ACP run spans several when tools are called. */
interface StreamSegment {
	stream: ReturnType<typeof createAssistantMessageEventStream>;
	partial: AssistantMessage;
	signal: AbortSignal | undefined;
	activeBlockType: "thinking" | "text" | undefined;
	activeBlockIndex: number;
	hasToolCalls: boolean;
	emittedToolIds: Set<string>;
	detach: () => void;
}

interface QueuedUpdate {
	update: AcpSessionUpdate;
	tool?: NormalizedAgyToolCall;
}

type RunOutcome =
	{ kind: "done"; result: AcpPromptResult } | { kind: "error"; error: unknown };

/**
 * One `session/prompt` call. Updates queue until a segment is attached. Tool
 * results resolve as soon as agy reports them, so pi's replay tools finish one by one.
 */
interface AcpRun {
	model: Model<Api>;
	sessionId: string;
	stateless?: boolean;
	queue: QueuedUpdate[];
	segment: StreamSegment | undefined;
	results: Map<string, PromiseWithResolvers<ReplayToolResult>>;
	emittedToolIds: Set<string>;
	toolNamesById: Map<string, string>;
	toolStartMs: Map<string, number>;
	latestContextUsed: number | undefined;
	lastMessageId: string | undefined;
	outcome: RunOutcome | undefined;
}

function trailingUserStartIndex(messages: readonly Message[]): number {
	let i = messages.length;
	while (i > 0) {
		const msg = messages[i - 1];
		if (msg?.role === "assistant" || msg?.role === "toolResult") break;
		i -= 1;
	}
	return i;
}

/**
 * Extracts all consecutive trailing user messages since the last assistant/toolResult message.
 * Preserves pi extension injections (such as `/docs` nextTurn messages) while never replaying
 * earlier cross-model conversation history.
 */
export function extractLatestUserPrompt(messages: readonly Message[]): AcpPromptBlock[] {
	const blocks: AcpPromptBlock[] = [];
	for (let i = trailingUserStartIndex(messages); i < messages.length; i++) {
		const msg = messages[i];
		if (!msg || msg.role !== "user") continue;
		if (typeof msg.content === "string") {
			if (msg.content.trim()) blocks.push({ type: "text", text: msg.content });
		} else if (Array.isArray(msg.content)) {
			for (const part of msg.content) {
				if (part.type === "text" && part.text) {
					blocks.push({ type: "text", text: part.text });
				} else if (part.type === "image" && part.data && part.mimeType) {
					blocks.push({
						type: "image",
						data: part.data,
						mimeType: part.mimeType,
					});
				}
			}
		}
	}
	return blocks;
}

/**
 * Serializes prior turns before the current user prompt for seeding a fresh ACP
 * session after a fork, workspace change, or mid-chat provider switch.
 */
export function buildPriorConversationContext(
	messages: readonly Message[],
	maxChars = MAX_PRIOR_CONTEXT_CHARS,
): string | undefined {
	const prior = messages.slice(0, trailingUserStartIndex(messages));
	if (prior.length === 0) return undefined;
	const serialized = serializeConversation(prior).trim();
	if (!serialized) return undefined;
	const body =
		serialized.length > maxChars
			? `[Earlier conversation truncated]\n\n${serialized.slice(-maxChars)}`
			: serialized;
	return `<prior_conversation>\nThe conversation below took place earlier in this chat (before a fork, workspace change, or provider switch). Continue seamlessly from it.\n\n${body}\n</prior_conversation>`;
}

const REPLAY_TOOL_PARAMETERS = obj({ path: opt(str()) }, { open: true });

function emptyUsage(): Usage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function buildFinalUsage(
	usage: AcpPromptResult["usage"],
	latestContextUsed: number | undefined,
): Usage {
	if (!usage) {
		const base = emptyUsage();
		if (latestContextUsed !== undefined) base.totalTokens = latestContextUsed;
		return base;
	}
	let input = usage.inputTokens ?? 0;
	const output = usage.outputTokens ?? 0;
	let cacheRead = usage.cachedReadTokens ?? 0;
	let cacheWrite = usage.cachedWriteTokens ?? 0;
	// ACP prompt usage sums every LLM step in a multi-tool turn, so scale prompt
	// fields to actual context occupancy while preserving cache-hit ratio.
	const promptTokens = input + cacheRead + cacheWrite;
	if (latestContextUsed !== undefined && promptTokens > latestContextUsed) {
		const scale = latestContextUsed / promptTokens;
		input = Math.floor(input * scale);
		cacheRead = Math.floor(cacheRead * scale);
		cacheWrite = Math.floor(cacheWrite * scale);
	}
	return {
		...emptyUsage(),
		input,
		output,
		cacheRead,
		cacheWrite,
		totalTokens:
			latestContextUsed ??
			usage.totalTokens ??
			input + output + cacheRead + cacheWrite,
	};
}

function isReplayContinuation(messages: readonly Message[]): boolean {
	const last = messages[messages.length - 1];
	return last?.role === "toolResult" && AGY_REPLAY_TOOL_SET.has(last.toolName);
}

type ReplayResolver = (
	toolCallId: string,
	signal: AbortSignal | undefined,
) => Promise<ReplayToolResult | undefined>;

type ToolSchema = ToolDefinition["parameters"];

export interface AntigravityReplayBridge {
	attach(resolver: ReplayResolver | undefined): void;
	wrapTool<TParams extends ToolSchema, TDetails, TState>(
		tool: ToolDefinition<TParams, TDetails, TState>,
	): ToolDefinition<TParams, TDetails, TState>;
	wrapExtension(factory: ExtensionFactory): ExtensionFactory;
}

function toReplayOutput(toolName: string, recorded: ReplayToolResult) {
	return {
		content: [
			{
				type: "text" as const,
				text: recorded.isError
					? recorded.text || `${toolName} failed`
					: recorded.text,
			},
		],
		details: recorded.details,
		...(recorded.isError ? { isError: true as const } : {}),
	};
}

export function createAntigravityReplayBridge(): AntigravityReplayBridge {
	let resolver: ReplayResolver | undefined;
	const wrapTool = <TParams extends ToolSchema, TDetails, TState>(
		tool: ToolDefinition<TParams, TDetails, TState>,
	): ToolDefinition<TParams, TDetails, TState> => ({
		...tool,
		async execute(toolCallId, params, signal, onUpdate, ctx) {
			const recorded = await resolver?.(toolCallId, signal);
			if (recorded)
				return toReplayOutput(tool.name, recorded) as Awaited<
					ReturnType<typeof tool.execute>
				>;
			return await tool.execute(toolCallId, params, signal, onUpdate, ctx);
		},
	});
	return {
		attach(next) {
			resolver = next;
		},
		wrapTool,
		wrapExtension(factory) {
			return (pi: ExtensionAPI) =>
				factory({
					...pi,
					registerTool<
						TParams extends ToolSchema = ToolSchema,
						TDetails = unknown,
						TState = unknown,
					>(tool: ToolDefinition<TParams, TDetails, TState>) {
						pi.registerTool(wrapTool(tool));
					},
				});
		},
	};
}

export function createAntigravityExtension(
	replay?: AntigravityReplayBridge,
	toolsConfig: ToolsConfig = defaultToolsConfig,
): InlineExtension {
	return {
		name: ANTIGRAVITY_PROVIDER_ID,
		builtin: true,
		hidden: true,
		factory: (pi: ExtensionAPI) =>
			antigravityAcpExtension(pi, replay, { toolsConfig }),
	};
}

export function antigravityAcpExtension(
	pi: ExtensionAPI,
	replay?: AntigravityReplayBridge,
	options?: {
		agyBin?: string;
		agyArgsPrefix?: readonly string[];
		toolsConfig?: ToolsConfig;
	},
): void {
	const toolsConfig = options?.toolsConfig ?? defaultToolsConfig;
	const hasPiUiMcpTools =
		toolsConfig.codemode || toolsConfig.renderHtml || toolsConfig.fetchUrl;
	const agyBin = options?.agyBin || process.env.AGY_BIN || "agy";
	const agyArgsPrefix = options?.agyArgsPrefix ?? [];
	if (!options?.agyBin && !process.env.AGY_BIN && !Bun.which(agyBin)) return;
	let currentCtx: ExtensionContext | undefined;
	let currentCwd = process.cwd();
	let acpSessionId: string | undefined;
	let currentModelValue: string | undefined;
	let currentThoughtValue: string | undefined;
	let availableThoughtLevels: string[] = [];
	let activeRun: AcpRun | undefined;
	let savedNonAgyTools: string[] | undefined;
	let agyToolsActive = false;

	/**
	 * Waits for the result agy reports for an ACP tool call. Returns undefined for
	 * calls that did not come from the active ACP run (non-Antigravity providers).
	 */
	async function awaitReplayResult(
		toolCallId: string,
		signal: AbortSignal | undefined,
	): Promise<ReplayToolResult | undefined> {
		const run = activeRun;
		const pending = run?.results.get(toolCallId);
		if (!run || !pending) return undefined;
		return await new Promise<ReplayToolResult>((resolve, reject) => {
			const onAbort = () => {
				cancelRun(run);
				reject(new Error("Operation aborted"));
			};
			if (signal?.aborted) return onAbort();
			signal?.addEventListener("abort", onAbort, { once: true });
			void pending.promise.then((result) => {
				signal?.removeEventListener("abort", onAbort);
				resolve(result);
			});
		});
	}

	replay?.attach(awaitReplayResult);

	for (const toolName of [MCP_REPLAY_PI_TOOL, AGY_REPLAY_PI_TOOL]) {
		pi.registerTool({
			name: toolName,
			label: toolName,
			description: `Antigravity ACP ${toolName} replay`,
			defaultActive: false,
			parameters: REPLAY_TOOL_PARAMETERS,
			async execute(toolCallId, _params, signal) {
				const recorded = await awaitReplayResult(toolCallId, signal);
				return toReplayOutput(toolName, recorded ?? { text: "", isError: false });
			},
		});
	}

	function syncActiveToolsForModel(provider: string | undefined): void {
		const isAgy = provider === ANTIGRAVITY_PROVIDER_ID;
		if (isAgy && !agyToolsActive) {
			const current = pi.getActiveTools();
			savedNonAgyTools = current;
			const next = new Set(current);
			if (toolsConfig.codemode) next.add(CODEMODE_PI_TOOL);
			if (toolsConfig.renderHtml) next.add(RENDER_HTML_PI_TOOL);
			if (toolsConfig.fetchUrl) next.add(FETCH_URL_PI_TOOL);
			for (const toolName of [MCP_REPLAY_PI_TOOL, AGY_REPLAY_PI_TOOL]) {
				next.add(toolName);
			}
			pi.setActiveTools([...next]);
			agyToolsActive = true;
		} else if (!isAgy && agyToolsActive) {
			if (savedNonAgyTools) {
				pi.setActiveTools(savedNonAgyTools);
			}
			agyToolsActive = false;
		}
	}

	let mcpServer: PiUiMcpServer | undefined;
	let client: AcpClient | undefined;

	const configuredMcpServers = (): AcpMcpServer[] =>
		toolsConfig.mcp
			? loadConfiguredMcpServers({
					cwd: currentCwd,
					projectTrusted: currentCtx?.isProjectTrusted?.() ?? false,
				})
			: [];

	const buildMcpServers = (): AcpMcpServer[] => [
		...(hasPiUiMcpTools
			? [
					{
						type: "http" as const,
						name: RESERVED_MCP_SERVER_NAME,
						url: (mcpServer ??= startPiUiMcpServer(
							() => currentCwd,
							() => currentCtx,
							(customType, data) => pi.appendEntry(customType, data),
							toolsConfig,
						)).url,
						headers: [],
					},
				]
			: []),
		...configuredMcpServers(),
	];

	async function ensureClient(): Promise<AcpClient> {
		if (client) return client;
		const agentName =
			process.env.AGY_AGENT !== undefined
				? process.env.AGY_AGENT || undefined
				: options?.agyBin || !toolsConfig.codemode
					? undefined
					: await ensureMinimalAgentConfig(
							configuredMcpServers().map((s) => s.name),
						);
		client = new AcpClient({
			command: agyBin,
			args: [
				...agyArgsPrefix,
				"acp",
				"--dangerously-skip-permissions",
				...(agentName ? ["--agent", agentName] : []),
			],
			onUpdate: (sessionId, update) => {
				if (activeRun && sessionId && sessionId !== activeRun.sessionId) return;
				handleSessionUpdate(update);
			},
		});
		return client;
	}

	function syncConfigMetadata(
		configOptions: readonly AcpConfigOption[] | undefined,
	): void {
		if (!configOptions?.length) return;
		const modelOpt = configOptions.find(
			(o) => o.id === "model" || o.category === "model",
		);
		if (modelOpt?.currentValue) currentModelValue = modelOpt.currentValue;

		const thoughtOpt = configOptions.find(
			(o) => o.id === "thought_level" || o.category === "thought_level",
		);
		if (thoughtOpt?.currentValue) currentThoughtValue = thoughtOpt.currentValue;
		if (thoughtOpt?.options?.length) {
			availableThoughtLevels = thoughtOpt.options.map((o) => o.value);
		}
	}

	function closeActiveBlock(seg: StreamSegment): void {
		if (seg.activeBlockType === "thinking") {
			const block = seg.partial.content[seg.activeBlockIndex] as
				ThinkingContent | undefined;
			seg.stream.push({
				type: "thinking_end",
				contentIndex: seg.activeBlockIndex,
				content: block?.thinking ?? "",
				partial: seg.partial,
			});
		} else if (seg.activeBlockType === "text") {
			const block = seg.partial.content[seg.activeBlockIndex] as
				TextContent | undefined;
			seg.stream.push({
				type: "text_end",
				contentIndex: seg.activeBlockIndex,
				content: block?.text ?? "",
				partial: seg.partial,
			});
		}
		seg.activeBlockType = undefined;
	}

	function pushContentDelta(
		seg: StreamSegment,
		kind: "thinking" | "text",
		delta: string,
	): void {
		if (seg.activeBlockType !== kind) {
			closeActiveBlock(seg);
			seg.activeBlockIndex = seg.partial.content.length;
			seg.partial.content.push(
				kind === "thinking"
					? { type: "thinking", thinking: "" }
					: { type: "text", text: "" },
			);
			seg.activeBlockType = kind;
			seg.stream.push({
				type: kind === "thinking" ? "thinking_start" : "text_start",
				contentIndex: seg.activeBlockIndex,
				partial: seg.partial,
			});
		}
		const block = seg.partial.content[seg.activeBlockIndex];
		if (kind === "thinking") (block as ThinkingContent).thinking += delta;
		else (block as TextContent).text += delta;
		seg.stream.push({
			type: kind === "thinking" ? "thinking_delta" : "text_delta",
			contentIndex: seg.activeBlockIndex,
			delta,
			partial: seg.partial,
		});
	}

	function emitToolCall(
		run: AcpRun,
		seg: StreamSegment,
		call: NormalizedAgyToolCall,
	): void {
		closeActiveBlock(seg);
		seg.hasToolCalls = true;
		seg.emittedToolIds.add(call.id);
		run.emittedToolIds.add(call.id);
		const toolCall: ToolCall = {
			type: "toolCall",
			id: call.id,
			name: call.name,
			arguments: call.arguments,
		};
		const contentIndex = seg.partial.content.length;
		seg.partial.content.push(toolCall);
		seg.stream.push({ type: "toolcall_start", contentIndex, partial: seg.partial });
		const serialized = JSON.stringify(call.arguments);
		if (serialized && serialized !== "{}") {
			seg.stream.push({
				type: "toolcall_delta",
				contentIndex,
				delta: serialized,
				partial: seg.partial,
			});
		}
		seg.stream.push({
			type: "toolcall_end",
			contentIndex,
			toolCall,
			partial: seg.partial,
		});
	}

	function errorText(error: unknown): string {
		if (isAuthRequiredError(error)) {
			return "Antigravity CLI is not signed in. Run `agy` or `agy acp --login` in your terminal.";
		}
		return errorMessage(error);
	}

	/** Ends the current pi assistant message so pi starts executing its tool calls. */
	function endSegmentForTools(run: AcpRun): void {
		const seg = run.segment;
		if (!seg) return;
		closeActiveBlock(seg);
		seg.partial.stopReason = "toolUse";
		seg.stream.push({ type: "done", reason: "toolUse", message: seg.partial });
		seg.detach();
		run.segment = undefined;
	}

	/** Ends the last pi assistant message of a finished ACP run. */
	function finalizeRun(run: AcpRun): void {
		const seg = run.segment;
		const outcome = run.outcome;
		if (!seg || !outcome) return;
		closeActiveBlock(seg);
		const { partial } = seg;
		const aborted =
			seg.signal?.aborted === true ||
			(outcome.kind === "done" && outcome.result.stopReason === "cancelled");
		const refused =
			outcome.kind === "done" && outcome.result.stopReason === "refusal";

		if (aborted || refused || outcome.kind === "error") {
			partial.stopReason = aborted ? "aborted" : "error";
			if (outcome.kind === "error") partial.errorMessage = errorText(outcome.error);
			else if (refused)
				partial.errorMessage =
					"You have reached your Antigravity quota for this period.";
			seg.stream.push({
				type: "error",
				reason: partial.stopReason,
				error: partial,
			});
		} else if (seg.hasToolCalls) {
			// pi runs these tools, then calls streamSimple again for the final message.
			endSegmentForTools(run);
			return;
		} else {
			partial.usage = buildFinalUsage(outcome.result.usage, run.latestContextUsed);
			if (!run.stateless && run.lastMessageId) {
				persistAcpSession(run.sessionId, run.lastMessageId);
			}
			expireAntigravityQuota();
			refreshAntigravityQuotaInBackground(agyBin);
			const doneReason =
				outcome.result.stopReason === "max_tokens" ? "length" : "stop";
			partial.stopReason = doneReason;
			seg.stream.push({ type: "done", reason: doneReason, message: partial });
		}
		seg.detach();
		run.segment = undefined;
		if (activeRun === run) activeRun = undefined;
	}

	/**
	 * Moves queued ACP updates into the attached pi message. The message ends
	 * (so pi executes its tools) when a tool completes or when text follows tools.
	 */
	function drainRun(run: AcpRun): void {
		let toolCompleted = false;
		while (run.segment && run.queue.length > 0) {
			const seg = run.segment;
			const { update, tool } = run.queue[0];
			if (!tool) {
				if (seg.hasToolCalls) {
					endSegmentForTools(run);
					return;
				}
				run.queue.shift();
				const text = !Array.isArray(update.content)
					? update.content?.text
					: undefined;
				if (!text) continue;
				pushContentDelta(
					seg,
					update.sessionUpdate === "agent_thought_chunk" ? "thinking" : "text",
					text,
				);
				continue;
			}
			run.queue.shift();
			// render_html shows only after MCP validation passes.
			if (
				!run.emittedToolIds.has(tool.id) &&
				(tool.name !== RENDER_HTML_PI_TOOL || update.status === "completed")
			) {
				emitToolCall(run, seg, tool);
			}
			if (
				(update.status === "completed" || update.status === "failed") &&
				seg.emittedToolIds.has(tool.id)
			) {
				toolCompleted = true;
			}
		}
		if (!run.segment) return;
		if (toolCompleted) {
			endSegmentForTools(run);
		} else if (run.outcome && run.queue.length === 0) {
			finalizeRun(run);
		}
	}

	function recordToolResult(
		run: AcpRun,
		tool: NormalizedAgyToolCall,
		update: AcpSessionUpdate,
	): void {
		const toolName = run.toolNamesById.get(tool.id) ?? tool.name;
		const trace =
			toolName === CODEMODE_PI_TOOL ? mcpServer?.consumeCodemodeTrace() : undefined;
		const renderedPage =
			toolName === RENDER_HTML_PI_TOOL
				? mcpServer?.consumeRenderedHtmlPage()
				: undefined;
		const startedAt = run.toolStartMs.get(tool.id);
		const durationMs =
			trace?.durationMs ??
			(startedAt !== undefined ? Date.now() - startedAt : undefined);
		const result = extractAgyToolResult(update, durationMs);
		if (trace?.nestedCalls) {
			result.details = { ...result.details, nestedCalls: trace.nestedCalls };
		}
		if (renderedPage) {
			result.details = { ...result.details, ...renderedPage };
		}
		run.results.get(tool.id)?.resolve(result);
	}

	function finishRun(run: AcpRun, outcome: RunOutcome): void {
		if (run.outcome) return;
		run.outcome = outcome;
		const cancelled =
			outcome.kind === "done" && outcome.result.stopReason === "cancelled";
		for (const pending of run.results.values()) {
			pending.resolve({
				text: cancelled
					? "Operation aborted"
					: "Antigravity turn ended before the tool reported a result.",
				isError: true,
			});
		}
		if (cancelled) {
			run.queue.length = 0;
			if (run.segment) finalizeRun(run);
			else if (activeRun === run) activeRun = undefined;
			return;
		}
		drainRun(run);
	}

	function cancelRun(run: AcpRun): void {
		if (run.outcome) return;
		mcpServer?.abortActive();
		client?.cancel(run.sessionId);
		finishRun(run, { kind: "done", result: { stopReason: "cancelled" } });
	}

	function attachSegment(
		run: AcpRun,
		stream: StreamSegment["stream"],
		partial: AssistantMessage,
		signal: AbortSignal | undefined,
	): void {
		const onAbort = () => cancelRun(run);
		run.segment = {
			stream,
			partial,
			signal,
			activeBlockType: undefined,
			activeBlockIndex: -1,
			hasToolCalls: false,
			emittedToolIds: new Set(),
			detach: () => signal?.removeEventListener("abort", onAbort),
		};
		stream.push({ type: "start", partial });
		if (signal?.aborted) {
			onAbort();
			return;
		}
		signal?.addEventListener("abort", onAbort, { once: true });
		drainRun(run);
	}

	function handleSessionUpdate(update: AcpSessionUpdate): void {
		if (update.sessionUpdate === "config_option_update") {
			syncConfigMetadata(update.configOptions);
			return;
		}

		const run = activeRun;
		if (!run || run.outcome) return;

		switch (update.sessionUpdate) {
			case "agent_thought_chunk":
			case "agent_message_chunk":
				if (typeof update.messageId === "string" && update.messageId) {
					run.lastMessageId = update.messageId;
				}
				run.queue.push({ update });
				break;
			case "tool_call":
			case "tool_call_update": {
				const tool = normalizeAgyToolCall(update);
				if (!tool) return;
				if (!run.results.has(tool.id)) {
					run.results.set(tool.id, Promise.withResolvers());
					run.toolStartMs.set(tool.id, Date.now());
					run.toolNamesById.set(tool.id, tool.name);
				}
				// Record results right away: pi may already wait on this call.
				if (update.status === "completed" || update.status === "failed") {
					recordToolResult(run, tool, update);
				}
				run.queue.push({ update, tool });
				break;
			}
			case "usage_update":
				if (
					typeof update.used === "number" &&
					Number.isSafeInteger(update.used) &&
					update.used > 0
				) {
					run.latestContextUsed = update.used;
				}
				if (typeof update.size === "number" && update.size > 0) {
					run.model.contextWindow = update.size;
				}
				return;
			default:
				return;
		}
		drainRun(run);
	}

	function persistAcpSession(sessionId: string, messageId?: string): void {
		const piSessionId = currentCtx?.sessionManager.getSessionId?.();
		pi.appendEntry<PersistedAcpSession>(SESSION_ENTRY_TYPE, {
			sessionId,
			cwd: currentCwd,
			...(piSessionId ? { piSessionId } : {}),
			...(messageId ? { messageId } : {}),
		});
	}

	function readPersistedSessionState(
		ctx: ExtensionContext,
	): { persisted: PersistedAcpSession; diverged: boolean } | undefined {
		type Entry = ReturnType<ExtensionContext["sessionManager"]["getEntries"]>[number];
		type CustomEntry = Extract<Entry, { type: "custom" }>;
		const isSessionEntry = (entry: Entry): entry is CustomEntry =>
			entry?.type === "custom" && entry.customType === SESSION_ENTRY_TYPE;

		const branchEntries =
			ctx.sessionManager.getBranch?.() ?? ctx.sessionManager.getEntries();
		const branchEntry = branchEntries.findLast(isSessionEntry);
		const data = branchEntry?.data as Partial<PersistedAcpSession> | undefined;
		if (!branchEntry || typeof data?.sessionId !== "string" || !data.sessionId) {
			return undefined;
		}

		const persisted: PersistedAcpSession = {
			sessionId: data.sessionId,
			cwd: typeof data.cwd === "string" ? data.cwd : ctx.cwd,
			...(typeof data.piSessionId === "string" && data.piSessionId
				? { piSessionId: data.piSessionId }
				: {}),
			...(typeof data.messageId === "string" && data.messageId
				? { messageId: data.messageId }
				: {}),
		};
		const lastForSession = ctx.sessionManager
			.getEntries()
			.findLast(
				(entry): entry is CustomEntry =>
					isSessionEntry(entry) &&
					(entry.data as Partial<PersistedAcpSession> | undefined)
						?.sessionId === persisted.sessionId,
			);
		const diverged = Boolean(
			lastForSession &&
			branchEntry !== lastForSession &&
			!(branchEntry.id && branchEntry.id === lastForSession.id),
		);
		return { persisted, diverged };
	}

	async function ensureAcpSession(): Promise<{ sessionId: string; isFresh: boolean }> {
		const activeClient = await ensureClient();
		if (acpSessionId && activeClient.isRunning) {
			return { sessionId: acpSessionId, isFresh: false };
		}

		const sessionOptions = {
			systemPromptAppend: buildPiUiSystemPromptAppend(toolsConfig),
			mcpServers: buildMcpServers(),
			eagerMcpServers: hasPiUiMcpTools ? [RESERVED_MCP_SERVER_NAME] : [],
		};

		const state = currentCtx ? readPersistedSessionState(currentCtx) : undefined;
		const persisted = state?.persisted;
		const diverged = state?.diverged === true;
		const currentPiSessionId = currentCtx?.sessionManager.getSessionId?.();
		const isCrossSessionFork = Boolean(
			persisted?.piSessionId &&
			currentPiSessionId &&
			persisted.piSessionId !== currentPiSessionId,
		);
		const canResume =
			persisted?.sessionId &&
			persisted.cwd === currentCwd &&
			!isCrossSessionFork &&
			!diverged;
		if (canResume) {
			try {
				const resumed = await activeClient.resumeSession(
					persisted.sessionId,
					currentCwd,
					sessionOptions,
				);
				acpSessionId = resumed.sessionId || persisted.sessionId;
				syncConfigMetadata(resumed.configOptions);
				return { sessionId: acpSessionId, isFresh: false };
			} catch {
				// Persisted ACP session may have been pruned; create a fresh one.
			}
		}

		const canFork =
			persisted?.sessionId &&
			persisted.cwd === currentCwd &&
			(isCrossSessionFork || (diverged && Boolean(persisted.messageId)));
		if (canFork) {
			try {
				await activeClient.ensureStarted();
				if (activeClient.supportsFork) {
					const forked = await activeClient.forkSession(
						persisted.sessionId,
						currentCwd,
						{
							...sessionOptions,
							...(persisted.messageId
								? { forkMessageId: persisted.messageId }
								: {}),
						},
					);
					acpSessionId = forked.sessionId;
					syncConfigMetadata(forked.configOptions);
					persistAcpSession(acpSessionId);
					return { sessionId: acpSessionId, isFresh: false };
				}
			} catch {
				// Fall back to session/new with serialized prior conversation.
			}
		}

		const created = await activeClient.newSession(currentCwd, sessionOptions);
		acpSessionId = created.sessionId;
		syncConfigMetadata(created.configOptions);
		persistAcpSession(acpSessionId);
		return { sessionId: acpSessionId, isFresh: true };
	}

	let inflightDiscovery: Promise<ProviderModelConfig[]> | undefined;

	async function runModelDiscovery(): Promise<ProviderModelConfig[]> {
		const probeDir = await mkdtemp(join(tmpdir(), "pi-agy-probe-"));
		const probe = new AcpClient({
			command: agyBin,
			args: [...agyArgsPrefix, "acp"],
		});
		try {
			const session = await probe.newSession(probeDir);
			const observedThoughtLevels = new Map<string, readonly string[]>();
			const modelOption = session.configOptions?.find(
				(o) => o.id === "model" || o.category === "model",
			);
			const initialLevels = extractThoughtLevels(session.configOptions);
			if (modelOption?.currentValue) {
				observedThoughtLevels.set(modelOption.currentValue, initialLevels);
			}
			// Thinking levels differ per model and are reported only for the selected one.
			for (const opt of modelOption?.options ?? []) {
				if (!opt.value || observedThoughtLevels.has(opt.value)) continue;
				try {
					const updated = await probe.setConfigOption(
						session.sessionId,
						"model",
						opt.value,
					);
					observedThoughtLevels.set(
						opt.value,
						extractThoughtLevels(updated.configOptions),
					);
				} catch {
					// keep fallback inference if switching fails
				}
			}
			const models = modelsFromSession(
				session,
				probe.supportsImageInput,
				observedThoughtLevels,
			);
			writeCachedModels(models);
			return models;
		} catch {
			return readCachedModels(true) ?? [];
		} finally {
			probe.dispose();
			try {
				await rm(probeDir, { recursive: true, force: true });
			} catch {
				// ignore temp cleanup failures
			}
		}
	}

	async function discoverModels(force = false): Promise<ProviderModelConfig[]> {
		if (!force) {
			const cached = readCachedModels();
			if (cached?.length) return cached;
		}
		return (inflightDiscovery ??= runModelDiscovery().finally(() => {
			inflightDiscovery = undefined;
		}));
	}

	function streamSimple(
		model: Model<Api>,
		context: TranscriptContext,
		options?: SimpleStreamOptions,
	) {
		const stream = createAssistantMessageEventStream();

		void (async () => {
			const partial: AssistantMessage = {
				role: "assistant",
				content: [],
				api: model.api,
				provider: model.provider,
				model: model.id,
				usage: emptyUsage(),
				stopReason: "stop",
				timestamp: Date.now(),
			};

			// pi finished the replayed tools: continue the same ACP run in a new message.
			if (isReplayContinuation(context.messages)) {
				if (activeRun) {
					attachSegment(activeRun, stream, partial, options?.signal);
				} else {
					stream.push({ type: "start", partial });
					stream.push({ type: "done", reason: "stop", message: partial });
				}
				return;
			}

			const promptBlocks = extractLatestUserPrompt(context.messages);
			if (promptBlocks.length === 0) {
				partial.stopReason = "error";
				partial.errorMessage = "No user prompt found to send to Antigravity ACP.";
				stream.push({ type: "error", reason: "error", error: partial });
				return;
			}

			// One-off pi calls (compaction, branch summaries) pass cacheRetention="none"
			// with no tools; run them in an isolated tool-less ACP session so they do
			// not pollute or overflow the live session.
			const stateless =
				options?.cacheRetention === "none" &&
				getCurrentTools(context.messages).length === 0;

			let sessionId: string;
			let isFresh = false;
			let activeClient: AcpClient;
			try {
				options?.signal?.throwIfAborted();
				activeClient = await ensureClient();
				if (stateless) {
					const created = await activeClient.newSession(currentCwd, {
						systemPromptAppend:
							getCurrentSystemPrompt(context.messages) || undefined,
						mcpServers: [],
					});
					sessionId = created.sessionId;
					let configOptions = created.configOptions;
					const modelOpt = configOptions?.find(
						(o) => o.id === "model" || o.category === "model",
					);
					if (modelOpt?.currentValue !== model.id) {
						const updated = await activeClient.setConfigOption(
							sessionId,
							"model",
							model.id,
						);
						configOptions = updated.configOptions;
					}
					const thoughtOpt = configOptions?.find(
						(o) => o.id === "thought_level" || o.category === "thought_level",
					);
					const targetThought = mapThinkingLevelToAcp(
						options?.reasoning,
						extractThoughtLevels(configOptions),
					);
					if (targetThought && thoughtOpt?.currentValue !== targetThought) {
						await activeClient.setConfigOption(
							sessionId,
							"thought_level",
							targetThought,
						);
					}
				} else {
					syncActiveToolsForModel(model.provider);
					({ sessionId, isFresh } = await ensureAcpSession());

					if (currentModelValue !== model.id) {
						const updated = await activeClient.setConfigOption(
							sessionId,
							"model",
							model.id,
						);
						syncConfigMetadata(updated.configOptions);
						currentModelValue = model.id;
					}

					const targetThought = mapThinkingLevelToAcp(
						options?.reasoning,
						availableThoughtLevels,
					);
					if (targetThought && currentThoughtValue !== targetThought) {
						const updated = await activeClient.setConfigOption(
							sessionId,
							"thought_level",
							targetThought,
						);
						syncConfigMetadata(updated.configOptions);
						currentThoughtValue = targetThought;
					}
				}
				options?.signal?.throwIfAborted();
			} catch (error) {
				const aborted = options?.signal?.aborted === true;
				partial.stopReason = aborted ? "aborted" : "error";
				partial.errorMessage = errorText(error);
				stream.push({
					type: "error",
					reason: partial.stopReason,
					error: partial,
				});
				return;
			}

			if (activeRun) {
				finishRun(activeRun, {
					kind: "error",
					error: new Error("Superseded by a new prompt."),
				});
			}
			const run: AcpRun = {
				model,
				sessionId,
				stateless,
				queue: [],
				segment: undefined,
				results: new Map(),
				emittedToolIds: new Set(),
				toolNamesById: new Map(),
				toolStartMs: new Map(),
				latestContextUsed: undefined,
				lastMessageId: undefined,
				outcome: undefined,
			};
			const prior = isFresh
				? buildPriorConversationContext(context.messages)
				: undefined;
			if (prior) promptBlocks.unshift({ type: "text", text: prior });
			activeRun = run;
			attachSegment(run, stream, partial, options?.signal);
			activeClient.prompt(sessionId, promptBlocks).then(
				(result) => finishRun(run, { kind: "done", result }),
				(error) => finishRun(run, { kind: "error", error }),
			);
		})();

		return stream;
	}

	refreshAntigravityQuotaInBackground(agyBin);

	pi.registerProvider(ANTIGRAVITY_PROVIDER_ID, {
		name: "Antigravity (ACP)",
		baseUrl: "stdio://agy-acp",
		// Placeholder so pi/pi-ui treats the provider as configured without requiring /login.
		// Actual authentication is handled exclusively by `agy acp`.
		apiKey: "agy-managed",
		api: ANTIGRAVITY_API,
		models: readCachedModels(true) ?? [],
		refreshModels: async (context) => {
			if (context?.signal?.aborted || context?.allowNetwork === false) {
				return readCachedModels(true) ?? [];
			}
			return discoverModels(Boolean(context?.force));
		},
		streamSimple,
	});

	// Defer auto-compaction while an ACP turn is mid-flight so pi's
	// mid-turn _compactBeforeNextAssistantResponse does not kill activeRun
	// and stop tool replay; pi re-runs _checkCompaction at turn end.
	pi.on("session_before_compact", (event, ctx) => {
		if (ctx.model?.provider !== ANTIGRAVITY_PROVIDER_ID) return;
		if (!activeRun) return;
		if (event.reason === "manual") {
			ctx.ui.notify(
				"Wait for the current turn to finish before compacting.",
				"warning",
			);
		}
		return { cancel: true };
	});

	pi.on("session_compact", (_event, ctx) => {
		if (ctx.model?.provider !== ANTIGRAVITY_PROVIDER_ID) return;
		resetSessionHandle(ctx);
		pi.appendEntry<PersistedAcpSession>(SESSION_ENTRY_TYPE, {
			sessionId: "",
			cwd: currentCwd,
		});
	});

	function resetSessionHandle(ctx: ExtensionContext): void {
		currentCtx = ctx;
		if (ctx.cwd) currentCwd = ctx.cwd;
		acpSessionId = undefined;
		activeRun = undefined;
	}

	pi.on("session_start", (_event, ctx) => {
		resetSessionHandle(ctx);
		syncActiveToolsForModel(ctx.model?.provider);
		refreshAntigravityQuotaInBackground(agyBin);
	});

	pi.on("session_tree", (_event, ctx) => {
		resetSessionHandle(ctx);
	});

	pi.on("model_select", (event, ctx) => {
		currentCtx = ctx;
		syncActiveToolsForModel(event.model.provider);
	});

	pi.on("session_shutdown", () => {
		replay?.attach(undefined);
		activeRun = undefined;
		acpSessionId = undefined;
		mcpServer?.stop();
		mcpServer = undefined;
		client?.dispose();
		client = undefined;
	});
}
