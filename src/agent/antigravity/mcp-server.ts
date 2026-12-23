import { tmpdir } from "node:os";
import { join } from "node:path";

import {
	createBashToolDefinition,
	createEditToolDefinition,
	createWriteToolDefinition,
	type ExtensionContext,
	type ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";

import { wrapToolDefinitions } from "#pi/core/tools/tool-definition-wrapper.js";
import { executeCodemode } from "#pi/extensions/codemode/execute.js";
import { createCodemodeToolDefinition } from "#pi/extensions/codemode/tool.js";
import { contentToText } from "#src/agent/content-text.ts";
import {
	createFetchUrlToolDefinition,
	fetchUrl,
	fetchUrlToolDescription,
	fetchUrlToolName,
	fetchUrlToolParameters,
	formatFetchUrlText,
	parseFetchUrlOptions,
} from "#src/agent/fetch-url-extension.ts";
import {
	htmlToolDescription,
	htmlToolName,
	htmlToolParameters,
	htmlToolResultText,
	loadValidatedHtmlPage,
} from "#src/agent/html-extension.ts";
import { createBunReadToolDefinition } from "#src/agent/read-tool.ts";
import { defaultToolsConfig, type ToolsConfig } from "#src/config-schema.ts";
import { errorMessage } from "#src/utils/errors.ts";
import { asRecord, isRecord } from "#src/utils/type-guards.ts";

/**
 * In-process HTTP MCP server exposing pi-ui's `render_html` and `codemode` tools to `agy acp`.
 * `codemode` delegates directly to pi's QuickJS sandbox (`executeCodemode`) and caps output
 * to stay under `agy`'s ~10 KB MCP spill limit.
 */

export const MAX_CODEMODE_OUTPUT_BYTES = 9_500;

interface RecordedNestedCall {
	id: string;
	name: string;
	arguments: Record<string, unknown>;
	status: "ok" | "error";
	durationMs: number;
	error?: string;
}

type McpContentBlock =
	{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

interface CodemodeTrace {
	durationMs: number;
	nestedCalls?: { calls: RecordedNestedCall[]; complete: true };
}

interface RenderedHtmlPage {
	title: string;
	html: string;
}

export interface PiUiMcpServer {
	readonly url: string;
	consumeCodemodeTrace(): CodemodeTrace | undefined;
	consumeRenderedHtmlPage(): RenderedHtmlPage | undefined;
	abortActive(): void;
	stop(): void;
}

function sliceUtf8Prefix(buf: Buffer, maxBytes: number): string {
	let end = Math.min(buf.length, maxBytes);
	while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
	return buf.subarray(0, end).toString("utf8");
}

function sliceUtf8Suffix(buf: Buffer, maxBytes: number): string {
	let start = Math.max(0, buf.length - maxBytes);
	while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
	return buf.subarray(start).toString("utf8");
}

export async function truncateCodemodeOutput(text: string): Promise<string> {
	const buf = Buffer.from(text, "utf8");
	if (buf.length <= MAX_CODEMODE_OUTPUT_BYTES) return text;
	let fullPath: string | undefined;
	try {
		fullPath = join(tmpdir(), `pi-codemode-${crypto.randomUUID()}.txt`);
		await Bun.write(fullPath, buf);
	} catch {
		fullPath = undefined;
	}
	const kb = Math.ceil(buf.length / 1024);
	const marker = fullPath
		? `\n\n… [output truncated to ~9.5 KB of ${kb} KB; full output saved to ${fullPath} — read with tools.read({ path, offset, limit })] …\n\n`
		: `\n\n… [output truncated to ~9.5 KB of ${kb} KB] …\n\n`;
	const budget = Math.max(
		512,
		MAX_CODEMODE_OUTPUT_BYTES - Buffer.byteLength(marker, "utf8"),
	);
	const half = Math.floor(budget / 2);
	const head = sliceUtf8Prefix(buf, half);
	const tail = sliceUtf8Suffix(buf, budget - Buffer.byteLength(head, "utf8"));
	return `${head}${marker}${tail}`;
}

async function runPiCodemode(
	cwd: string,
	ctx: ExtensionContext | undefined,
	appendEntry: ((customType: string, data?: unknown) => void) | undefined,
	code: string,
	signal: AbortSignal,
	toolsConfig: ToolsConfig,
	onTrace: (calls: RecordedNestedCall[]) => void,
): Promise<{ content: McpContentBlock[]; isError?: boolean }> {
	const calls: RecordedNestedCall[] = [];
	let callSeq = 0;

	const baseCtx = {
		...ctx,
		cwd,
		sessionManager: ctx?.sessionManager ?? {
			getBranch: () => [],
			getSessionId: () => "antigravity-mcp",
			getSessionFile: () => undefined,
		},
	};
	const tools = wrapToolDefinitions(
		[
			createBunReadToolDefinition(cwd),
			createBashToolDefinition(cwd),
			createWriteToolDefinition(cwd),
			createEditToolDefinition(cwd),
			...(toolsConfig.fetchUrl ? [createFetchUrlToolDefinition()] : []),
		],
		() => baseCtx as unknown as ExtensionToolContext,
	);
	const toolsByName = new Map(tools.map((tool) => [tool.name, tool]));

	const toolCtx = {
		...baseCtx,
		tools,
		executeTool: async (
			name: string,
			rawArgs: unknown,
			opts?: { signal?: AbortSignal },
		) => {
			const id = `cm-${++callSeq}`;
			const args = asRecord(rawArgs) ?? {};
			const startedAt = Date.now();
			const toolCall = { type: "toolCall" as const, id, name, arguments: args };
			try {
				const tool = toolsByName.get(name);
				if (!tool) throw new Error(`Unknown tool: ${name}`);
				const result = await tool.execute(
					id,
					args,
					opts?.signal ?? signal,
					undefined,
				);
				const durationMs = Math.max(0, Date.now() - startedAt);
				const isError = result.isError === true;
				const hasStructured = result.structuredContent !== undefined;
				const status = isError && !hasStructured ? "error" : "ok";
				calls.push({
					id,
					name,
					arguments: args,
					status,
					durationMs,
					...(status === "error"
						? { error: contentToText(result.content) }
						: {}),
				});
				return { toolCall, result, isError, durationMs };
			} catch (error) {
				const durationMs = Math.max(0, Date.now() - startedAt);
				const msg = errorMessage(error);
				calls.push({
					id,
					name,
					arguments: args,
					status: "error",
					durationMs,
					error: msg,
				});
				return {
					toolCall,
					result: {
						content: [{ type: "text" as const, text: msg }],
						details: {},
					},
					isError: true,
					durationMs,
				};
			}
		},
	} as unknown as ExtensionToolContext;

	let result: Awaited<ReturnType<typeof executeCodemode>>;
	try {
		result = await executeCodemode(
			`mcp-${crypto.randomUUID()}`,
			{ code },
			signal,
			undefined,
			toolCtx,
			{
				appendEntry: appendEntry
					? (customType, data) => appendEntry(customType, data)
					: undefined,
				models: Boolean(ctx?.modelRegistry),
			},
		);
	} finally {
		onTrace(calls);
	}

	const textParts: string[] = [];
	const blocks: McpContentBlock[] = [];
	for (const item of result.content) {
		if (item.type === "text" && item.text) {
			textParts.push(item.text);
		} else if (item.type === "image") {
			blocks.push({ type: "image", data: item.data, mimeType: item.mimeType });
		}
	}
	const combined = await truncateCodemodeOutput(textParts.join("").trim());
	if (combined || blocks.length === 0) {
		blocks.unshift({ type: "text", text: combined || "(no output)" });
	}
	return result.isError ? { isError: true, content: blocks } : { content: blocks };
}

const RENDER_HTML_TOOL = {
	name: htmlToolName,
	_meta: { "antigravity/alwaysLoad": true },
	description: htmlToolDescription,
	inputSchema: htmlToolParameters,
};

const FETCH_URL_TOOL = {
	name: fetchUrlToolName,
	_meta: { "antigravity/alwaysLoad": true },
	description: fetchUrlToolDescription,
	inputSchema: fetchUrlToolParameters,
};

const PI_CODEMODE_DEF = createCodemodeToolDefinition({ models: true });
function buildCodemodeTool(toolsConfig: ToolsConfig) {
	const available = [
		"`read({ path, offset?, limit? })`",
		"`bash({ command, timeout? })`",
		"`write({ path, content })`",
		"`edit({ path, edits: [{ oldText, newText }] })`",
		...(toolsConfig.fetchUrl
			? ["`fetch_url({ url, selector?, full?, timeout? })`"]
			: []),
	].join(", ");
	return {
		name: PI_CODEMODE_DEF.name,
		_meta: { "antigravity/alwaysLoad": true },
		description: `${PI_CODEMODE_DEF.description}\nAvailable tools: ${available}. Keep output under ~9.5 KB (larger output is middle-truncated with full text saved to a temp file). Each call times out after 3m; detach longer commands and poll across calls.`,
		inputSchema: PI_CODEMODE_DEF.parameters,
	};
}

function toolError(id: number | string, text: string) {
	return {
		jsonrpc: "2.0",
		id,
		result: { isError: true, content: [{ type: "text", text }] },
	};
}

export function startPiUiMcpServer(
	getCwd: () => string,
	getCtx: () => ExtensionContext | undefined,
	appendEntry?: (customType: string, data?: unknown) => void,
	toolsConfig: ToolsConfig = defaultToolsConfig,
): PiUiMcpServer {
	let lastCodemodeTrace: CodemodeTrace | undefined;
	let lastRenderedHtmlPage: RenderedHtmlPage | undefined;
	const activeAborts = new Set<AbortController>();
	const codemodeTool = buildCodemodeTool(toolsConfig);
	const advertisedTools = [
		...(toolsConfig.renderHtml ? [RENDER_HTML_TOOL] : []),
		...(toolsConfig.codemode ? [codemodeTool] : []),
		...(toolsConfig.fetchUrl ? [FETCH_URL_TOOL] : []),
	];

	const abortActive = () => {
		for (const controller of activeAborts) controller.abort();
		activeAborts.clear();
	};

	async function withAbort<T>(
		requestSignal: AbortSignal,
		run: (signal: AbortSignal) => Promise<T>,
	): Promise<T> {
		const controller = new AbortController();
		activeAborts.add(controller);
		try {
			return await run(AbortSignal.any([controller.signal, requestSignal]));
		} finally {
			activeAborts.delete(controller);
		}
	}

	async function handleToolCall(
		id: number | string,
		params: Record<string, unknown>,
		requestSignal: AbortSignal,
	): Promise<unknown> {
		const name = params.name;
		const args = isRecord(params.arguments) ? params.arguments : {};
		if (name === codemodeTool.name && toolsConfig.codemode) {
			const code = typeof args.code === "string" ? args.code : "";
			if (!code.trim()) return toolError(id, "Code must not be empty.");
			const startedAt = Date.now();
			const result = await withAbort(requestSignal, (signal) =>
				runPiCodemode(
					getCwd(),
					getCtx(),
					appendEntry,
					code,
					signal,
					toolsConfig,
					(calls) => {
						lastCodemodeTrace = {
							durationMs: Math.max(0, Date.now() - startedAt),
							...(calls.length
								? { nestedCalls: { calls, complete: true } }
								: {}),
						};
					},
				),
			);
			return { jsonrpc: "2.0", id, result };
		}
		if (name === fetchUrlToolName && toolsConfig.fetchUrl) {
			try {
				const text = await withAbort(requestSignal, async (signal) =>
					truncateCodemodeOutput(
						formatFetchUrlText(
							await fetchUrl(parseFetchUrlOptions(args, signal)),
						),
					),
				);
				return {
					jsonrpc: "2.0",
					id,
					result: { content: [{ type: "text", text }] },
				};
			} catch (error) {
				return toolError(id, errorMessage(error));
			}
		}
		if (name !== htmlToolName || !toolsConfig.renderHtml) {
			return toolError(id, `Unknown tool: ${String(name)}`);
		}
		try {
			lastRenderedHtmlPage = await loadValidatedHtmlPage(
				getCwd(),
				typeof args.title === "string" ? args.title : "",
				typeof args.path === "string" ? args.path : "",
			);
		} catch (error) {
			return toolError(id, errorMessage(error));
		}
		return {
			jsonrpc: "2.0",
			id,
			result: { content: [{ type: "text", text: htmlToolResultText }] },
		};
	}

	async function handleRpc(
		req: {
			id?: number | string;
			method?: string;
			params?: Record<string, unknown>;
		},
		requestSignal: AbortSignal,
	): Promise<unknown> {
		if (req.id === undefined) return undefined;
		switch (req.method) {
			case "initialize":
				return {
					jsonrpc: "2.0",
					id: req.id,
					result: {
						protocolVersion:
							typeof req.params?.protocolVersion === "string"
								? req.params.protocolVersion
								: "2024-11-05",
						capabilities: { tools: {} },
						serverInfo: { name: "pi-ui", version: "0.1.0" },
					},
				};
			case "tools/list":
				return {
					jsonrpc: "2.0",
					id: req.id,
					result: { tools: advertisedTools },
				};
			case "tools/call":
				return await handleToolCall(req.id, req.params ?? {}, requestSignal);
			default:
				return {
					jsonrpc: "2.0",
					id: req.id,
					error: { code: -32601, message: `Method not found: ${req.method}` },
				};
		}
	}

	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		idleTimeout: 0,
		async fetch(request) {
			if (request.method !== "POST") return new Response(null, { status: 405 });
			let body: unknown;
			try {
				body = await request.json();
			} catch {
				return Response.json(
					{
						jsonrpc: "2.0",
						id: null,
						error: { code: -32700, message: "Parse error" },
					},
					{ status: 400 },
				);
			}
			const reply = await handleRpc(
				body as {
					id?: number | string;
					method?: string;
					params?: Record<string, unknown>;
				},
				request.signal,
			);
			return reply === undefined
				? new Response(null, { status: 202 })
				: Response.json(reply);
		},
	});

	return {
		url: `http://127.0.0.1:${server.port}/mcp`,
		consumeCodemodeTrace() {
			const trace = lastCodemodeTrace;
			lastCodemodeTrace = undefined;
			return trace;
		},
		consumeRenderedHtmlPage() {
			const page = lastRenderedHtmlPage;
			lastRenderedHtmlPage = undefined;
			return page;
		},
		abortActive,
		stop() {
			abortActive();
			lastCodemodeTrace = undefined;
			lastRenderedHtmlPage = undefined;
			void server.stop(true);
		},
	};
}
