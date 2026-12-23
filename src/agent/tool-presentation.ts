import { contentToText, summarizeValue } from "#src/agent/content-text.ts";
import { fetchUrlToolName } from "#src/agent/fetch-url-extension.ts";
import { htmlToolName, parseHtmlPageEntry } from "#src/agent/html-extension.ts";
import type {
	TranscriptMessage,
	TranscriptMessageAttachment,
	TranscriptMessageTitlePart,
} from "#src/state/transcript-state.ts";
import {
	asRecord,
	isNumber,
	isRecord,
	isString,
	type JsonObject,
	type JsonValue,
} from "#src/utils/type-guards.ts";
import { formatHomePath } from "#src/utils/workspace.ts";

type ToolPresentation = {
	text: string;
	format?: "pre" | "diff" | "code" | "output";
};

export function toolTitleParts(
	toolName: string,
	args: JsonValue,
): TranscriptMessageTitlePart[] {
	const record = asRecord(args);
	if (toolName === "bash" && record) {
		const command = stringValue(record.command).trim() || "…";
		const timeout = isNumber(record.timeout)
			? ` timeout\u00A0${record.timeout}s`
			: "";
		return [
			{ text: "$ ", tone: "accent", mono: true },
			{
				text: command,
				mono: true,
				highlight: "bash",
			},
			...(timeout ? [{ text: timeout, tone: "muted", mono: true } as const] : []),
		];
	}

	if (toolName === htmlToolName) {
		const title = stringValue(record?.title);
		return [
			{ text: "html" },
			...(title ? [{ text: title, tone: "accent" } as const] : []),
		];
	}
	if (toolName === fetchUrlToolName) {
		const url = stringValue(record?.url).trim();
		const selector = stringValue(record?.selector).trim();
		return [
			{ text: "fetch" },
			...(url ? [{ text: url, tone: "accent", mono: true } as const] : []),
			...(selector ? [{ text: selector, tone: "muted", mono: true } as const] : []),
		];
	}
	if (isCodeTool(toolName) && isString(record?.code)) {
		return [
			{ text: toolName },
			{ text: record.code, mono: true, highlight: "javascript" },
		];
	}
	const mcpTool = mcpToolLabel(toolName);
	if (mcpTool) {
		const lines = argumentLines(args);
		return [
			{ text: "mcp" },
			{ text: mcpTool, tone: "accent", mono: true },
			...(lines.length
				? [
						{
							text: lines.join("\n"),
							mono: true,
							highlight: "yaml",
							inline: lines.length === 1 && !lines[0]?.includes("\n"),
						} as const,
					]
				: []),
		];
	}
	const target = toolTarget(toolName, args);
	const range = toolRange(args);
	return [
		{ text: toolName },
		...(target ? [{ text: target, tone: "accent", mono: true } as const] : []),
		...(range ? [{ text: range, tone: "muted", mono: true } as const] : []),
	];
}

export function toolTitle(
	status: "running" | "success" | "error",
	toolName: string,
	args: JsonValue,
): string {
	const record = asRecord(args);
	if (toolName === "bash" && record) {
		const command = stringValue(record.command).trim() || "…";
		const timeout = isNumber(record.timeout) ? ` timeout ${record.timeout}s` : "";
		return `$ ${command}${timeout}`;
	}

	const mcpTool = mcpToolLabel(toolName);
	if (mcpTool) return `mcp ${mcpTool}`;
	if (toolName === htmlToolName) return `html ${stringValue(record?.title)}`.trimEnd();
	if (toolName === fetchUrlToolName)
		return `fetch ${stringValue(record?.url).trim()}`.trimEnd();
	const verb = toolName;
	const target = toolTarget(toolName, args);
	return target ? `${verb} ${target}${toolRange(args)}` : verb;
}

export function toolMeta(toolName: string, args: JsonValue): string | undefined {
	const edits = asRecord(args)?.edits;
	if (toolName !== "edit" || !Array.isArray(edits)) return undefined;
	return `${edits.length} edit${edits.length === 1 ? "" : "s"}`;
}

export function toolEndMeta<Result>(
	durationMs: number | undefined,
	result?: Result,
): string | undefined {
	const details = asRecord(asRecord(result)?.details);
	const effective =
		isNumber(details?.durationMs) && details.durationMs >= 0
			? details.durationMs
			: durationMs;
	if (effective === undefined) return undefined;
	return formatDuration(effective);
}

/** Reads extension-supplied nested tool calls from result.details.nestedCalls. */
export function toolNestedCalls<Result>(
	result?: Result,
): TranscriptMessage["nestedCalls"] {
	const nested = asRecord(asRecord(asRecord(result)?.details)?.nestedCalls);
	if (!nested || !Array.isArray(nested.calls) || nested.calls.length === 0) {
		return undefined;
	}
	const calls: NonNullable<TranscriptMessage["nestedCalls"]>["calls"] = [];
	for (const entry of nested.calls) {
		const record = asRecord(entry);
		if (
			!record ||
			!isString(record.id) ||
			!isString(record.name) ||
			(record.status !== "ok" &&
				record.status !== "error" &&
				record.status !== "unfinished")
		) {
			continue;
		}
		const call: NonNullable<TranscriptMessage["nestedCalls"]>["calls"][number] = {
			id: record.id,
			name: record.name,
			arguments: (asRecord(record.arguments) ?? {}) as JsonObject,
			status: record.status,
		};
		if (isNumber(record.durationMs)) call.durationMs = record.durationMs;
		if (isString(record.error)) call.error = record.error;
		calls.push(call);
	}
	return calls.length ? { calls, complete: nested.complete !== false } : undefined;
}

export function formatDuration(ms: number): string {
	if (ms < 1) return "0ms";
	if (ms < 1000) return `${Math.round(ms)}ms`;
	if (ms <= 60_000) return `${(ms / 1000).toFixed(1)}s`;

	const totalSeconds = Math.round(ms / 1000);
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return `${minutes}m ${seconds}s`;
}

function toolRange(args: JsonValue): string {
	const record = asRecord(args);
	if (!record || !isNumber(record.offset)) return "";
	if (!isNumber(record.limit)) return `:${record.offset}`;
	return `:${record.offset}-${record.offset + record.limit - 1}`;
}

function toolTarget(toolName: string, args: JsonValue): string {
	const record = asRecord(args);
	if (!record) return "";
	if (toolName === "bash") return stringValue(record.command);
	if (toolName === "grep") {
		const pattern = stringValue(record.pattern);
		const path = stringValue(record.path);
		return path ? `${pattern} in ${path}` : pattern;
	}
	if (toolName === "find") {
		const pattern = stringValue(record.pattern);
		const path = stringValue(record.path);
		return path ? `${pattern} in ${path}` : pattern;
	}
	return formatHomePath(stringValue(record.path) || stringValue(record.file_path));
}

export function formatToolStart(_toolName: string, args: JsonValue): ToolPresentation {
	const record = asRecord(args);
	if (!record) return { text: summarizeValue(args), format: "pre" };
	return { text: "", format: "pre" };
}

export function formatToolResult<Result>(
	toolName: string,
	result: Result,
	options: { args?: JsonValue; isError?: boolean } = {},
): ToolPresentation {
	const text = extractToolText(result);
	if (options.isError) {
		return { text: text.trimEnd(), format: "output" };
	}
	const record = asRecord(result);
	const details = asRecord(record?.details);
	if (toolName === "edit" && isString(details?.patch)) {
		return { text: details.patch, format: "diff" };
	}
	if (toolName === "edit" && isString(details?.diff)) {
		return { text: details.diff, format: "diff" };
	}
	if (/^\(no output\)$/i.test(text.trim())) {
		return { text: "", format: "pre" };
	}
	if (toolName === "read" || toolName === htmlToolName) {
		return { text: "", format: "pre" };
	}
	return { text: text.trimEnd(), format: "output" };
}

/** The page a successful render_html call shows. */
export function toolPage<Result>(
	toolName: string,
	args: JsonValue | undefined,
	isError: boolean,
	result?: Result,
): TranscriptMessage["page"] {
	if (toolName !== htmlToolName || isError) return undefined;
	return parseHtmlPageEntry(asRecord(result)?.details) ?? parseHtmlPageEntry(args);
}

function isCodeTool(toolName: string): boolean {
	return toolName === "codemode" || toolName.endsWith("browser_run_code");
}

/** Pi names MCP tools `mcp__<server>__<tool>` and labels them `<server>.<tool>`. */
function mcpToolLabel(toolName: string): string | undefined {
	const match = /^mcp__(.+?)__(.+)$/.exec(toolName);
	return match ? `${match[1]}.${match[2]}` : undefined;
}

/** One YAML `key: value` entry per argument, like pi's expanded view with highlighting. */
function argumentLines(args: JsonValue): string[] {
	if (args === null) return [];
	const record = asRecord(args);
	const entries = record ? Object.entries(record) : [["args", args] as const];
	return entries.map(([key, value]) => {
		// Multi-line text, such as code, keeps its lines as a block scalar.
		if (isString(value)) {
			const trimmed = value.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();
			if (trimmed.includes("\n")) {
				return `${Bun.YAML.stringify(key)}: |\n${trimmed
					.split("\n")
					.map((line) => `  ${line}`)
					.join("\n")}`;
			}
		}
		return Bun.YAML.stringify({ [key]: value }, null, 2);
	});
}

function extractToolText<Result>(result: Result): string {
	const record = asRecord(result);
	if (record?.content !== undefined) {
		const text = contentToText(record.content, false);
		if (text.trim() || Array.isArray(record.content)) return text;
	}
	if (isString(record?.text)) {
		return Bun.stripANSI(record.text);
	}
	if (Error.isError(result)) {
		return result.message;
	}
	if (isString(result)) {
		return Bun.stripANSI(result);
	}
	return summarizeValue(result);
}

function stringValue<Value>(value: Value): string {
	return isString(value) ? value : "";
}

export function toolResultImageAttachments<Result>(
	result: Result,
): TranscriptMessageAttachment[] {
	const content = asRecord(result)?.content;
	if (!Array.isArray(content)) return [];
	let index = 0;
	return content.flatMap((part) => {
		if (
			!isRecord(part) ||
			part.type !== "image" ||
			!isString(part.data) ||
			!isString(part.mimeType) ||
			!/^image\/[a-z0-9.+-]+$/i.test(part.mimeType)
		) {
			return [];
		}
		index += 1;
		return [
			{
				name: `Tool image ${index}`,
				mimeType: part.mimeType,
				image: { data: part.data, mimeType: part.mimeType },
			},
		];
	});
}
