import type { JsonObject } from "@earendil-works/pi-ai";

import { asRecord, isString } from "#src/utils/type-guards.ts";

import type { AcpSessionUpdate } from "./acp-client.ts";

const RENDER_HTML_MCP_TOOL = "mcp_pi-ui_render_html";
export const RENDER_HTML_PI_TOOL = "render_html";
const CODEMODE_MCP_TOOL = "mcp_pi-ui_codemode";
export const CODEMODE_PI_TOOL = "codemode";
const FETCH_URL_MCP_TOOL = "mcp_pi-ui_fetch_url";
export const FETCH_URL_PI_TOOL = "fetch_url";
const READ_FILE_PI_TOOL = "read";
export const MCP_REPLAY_PI_TOOL = "mcp";
export const AGY_REPLAY_PI_TOOL = "agy";

type MappedPiToolName =
	| typeof CODEMODE_PI_TOOL
	| typeof FETCH_URL_PI_TOOL
	| typeof RENDER_HTML_PI_TOOL
	| typeof READ_FILE_PI_TOOL
	| typeof MCP_REPLAY_PI_TOOL
	| typeof AGY_REPLAY_PI_TOOL;

export const AGY_REPLAY_TOOL_SET: ReadonlySet<string> = new Set([
	CODEMODE_PI_TOOL,
	FETCH_URL_PI_TOOL,
	RENDER_HTML_PI_TOOL,
	READ_FILE_PI_TOOL,
	MCP_REPLAY_PI_TOOL,
	AGY_REPLAY_PI_TOOL,
]);

export interface NormalizedAgyToolCall {
	id: string;
	name: MappedPiToolName;
	arguments: JsonObject;
}

export interface ReplayToolResult {
	text: string;
	isError: boolean;
	details?: Record<string, unknown>;
}

const MAX_OUTPUT_CHARS = 16_000;
const MCP_TOOL_NAME_RE = /^mcp_([^_]+)_(.+)$/;

export function normalizeAgyToolCall(
	update: AcpSessionUpdate,
): NormalizedAgyToolCall | undefined {
	const id = update.toolCallId;
	if (!id || !update.name) return undefined;

	const renderHtml = extractMcpPayload(
		update,
		RENDER_HTML_MCP_TOOL,
		RENDER_HTML_PI_TOOL,
	);
	const htmlPath = isString(renderHtml?.path) ? renderHtml.path.trim() : "";
	if (htmlPath) {
		const title =
			isString(renderHtml?.title) && renderHtml.title.trim()
				? renderHtml.title
				: "HTML";
		return { id, name: RENDER_HTML_PI_TOOL, arguments: { title, path: htmlPath } };
	}

	const codemodePayload = extractMcpPayload(
		update,
		CODEMODE_MCP_TOOL,
		CODEMODE_PI_TOOL,
	);
	const code = typeof codemodePayload?.code === "string" ? codemodePayload.code : "";
	if (code.trim()) {
		return { id, name: CODEMODE_PI_TOOL, arguments: { code } };
	}

	const fetchUrlPayload = extractMcpPayload(
		update,
		FETCH_URL_MCP_TOOL,
		FETCH_URL_PI_TOOL,
	);
	const fetchUrl = isString(fetchUrlPayload?.url) ? fetchUrlPayload.url.trim() : "";
	if (fetchUrl) {
		const selector = isString(fetchUrlPayload?.selector)
			? fetchUrlPayload.selector.trim()
			: "";
		return {
			id,
			name: FETCH_URL_PI_TOOL,
			arguments: { url: fetchUrl, ...(selector ? { selector } : {}) },
		};
	}

	const raw = asRecord(update.rawInput ?? update.args);
	if (update.name === "read_file") {
		const path = stringField(raw, "Path", "path") ?? update.title?.trim() ?? "";
		return { id, name: READ_FILE_PI_TOOL, arguments: { path } };
	}

	if (update.name === "call_mcp_tool") {
		const server = stringField(raw, "ServerName");
		const tool = stringField(raw, "ToolName");
		const label =
			server && tool
				? `${server}.${tool}`
				: (tool ?? update.title?.trim() ?? "tool");
		return { id, name: MCP_REPLAY_PI_TOOL, arguments: { path: label } };
	}

	const mcpMatch = MCP_TOOL_NAME_RE.exec(update.name);
	if (mcpMatch) {
		return {
			id,
			name: MCP_REPLAY_PI_TOOL,
			arguments: { path: `${mcpMatch[1]}.${mcpMatch[2]}` },
		};
	}

	return {
		id,
		name: AGY_REPLAY_PI_TOOL,
		arguments: { path: formatNativeToolLabel(update.name, update.title, raw) },
	};
}

const NATIVE_TARGET_KEYS = [
	"CommandLine",
	"command",
	"Path",
	"path",
	"DirectoryPath",
	"SearchPath",
	"Query",
	"query",
	"Url",
	"url",
	"Action",
] as const;

function formatNativeToolLabel(
	name: string,
	rawTitle: string | undefined,
	raw: Record<string, unknown> | undefined,
): string {
	const title = rawTitle?.trim();
	const lower = title?.toLowerCase();
	const lowerName = name.toLowerCase();
	const redundant =
		!lower ||
		lower === lowerName ||
		lower === `run ${lowerName}` ||
		lower === `running ${lowerName}`;
	const target =
		stringField(raw, ...NATIVE_TARGET_KEYS) ?? (redundant ? undefined : title);
	return target ? `${name} ${target}` : name;
}

export function extractAgyToolResult(
	update: AcpSessionUpdate,
	durationMs?: number,
): ReplayToolResult {
	const isError = update.status === "failed";
	const details =
		durationMs !== undefined
			? { durationMs: Math.max(0, Math.round(durationMs)) }
			: undefined;

	let text =
		extractContentText(update.content) || extractRawOutputText(update.rawOutput);
	if (text.length > MAX_OUTPUT_CHARS) {
		text = `${text.slice(0, MAX_OUTPUT_CHARS)}\n… (truncated)`;
	}
	return { text, isError, ...(details ? { details } : {}) };
}

function extractMcpPayload(
	update: AcpSessionUpdate,
	directName: string,
	wrappedName: string,
): Record<string, unknown> | undefined {
	const raw = asRecord(update.rawInput ?? update.args);
	if (!raw) return undefined;
	if (update.name === directName) return raw;
	if (update.name === "call_mcp_tool" && raw.ToolName === wrappedName) {
		return asRecord(raw.Arguments);
	}
	return undefined;
}

function stringField(
	obj: Record<string, unknown> | undefined,
	...keys: string[]
): string | undefined {
	if (!obj) return undefined;
	for (const key of keys) {
		const val = obj[key];
		if (typeof val === "string" && val.trim()) return val.trim();
	}
	return undefined;
}

function extractContentText(content: unknown): string {
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const item of content) {
		const rec = asRecord(item);
		if (!rec) continue;
		if (typeof rec.text === "string" && rec.text) {
			parts.push(rec.text);
			continue;
		}
		const inner = asRecord(rec.content);
		if (inner && typeof inner.text === "string" && inner.text) {
			parts.push(inner.text);
		}
	}
	return parts.join("\n").trim();
}

function extractRawOutputText(rawOutput: unknown): string {
	if (isString(rawOutput)) return rawOutput.trim();
	const rec = asRecord(rawOutput);
	if (!rec) return "";
	if (isString(rec.output)) return rec.output.trim();
	if (isString(rec.text)) return rec.text.trim();
	return "";
}
