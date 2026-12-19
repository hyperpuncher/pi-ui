import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";

import type { formatCacheMissNotice } from "#src/agent/cache-miss.ts";
import { contentToText } from "#src/agent/content-text.ts";
import { htmlPageEntryType, parseHtmlPageEntry } from "#src/agent/html-extension.ts";
import {
	formatProviderErrorMessage,
	isAbortErrorMessage,
} from "#src/agent/provider-error-message.ts";
import type {
	TranscriptMessage,
	TranscriptMessageInput,
	TranscriptMessageOptions,
} from "#src/state/transcript-state.ts";
import { formatTokens } from "#src/utils/format.ts";
import {
	asRecord,
	isString,
	type JsonObject,
	type JsonValue,
} from "#src/utils/type-guards.ts";

type EventOf<Type extends AgentSessionEvent["type"]> = Extract<
	AgentSessionEvent,
	{ type: Type }
>;
type AssistantEventMessage = Extract<
	EventOf<"message_end">["message"],
	{ role: "assistant" }
>;
export type ToolArguments = JsonValue;

export type SessionEventStateSink = {
	getMessage(id: string): Pick<TranscriptMessage, "nestedCalls" | "state"> | undefined;
	appendMessage(
		role: TranscriptMessage["role"],
		text: string,
		options?: TranscriptMessageOptions,
	): string;
	updateMessage(id: string, patch: Partial<Omit<TranscriptMessage, "id">>): void;
	syncStreamingText(
		role: "thought" | "assistant",
		text: string,
		targetId?: string,
	): string;
	finishThought?(targetId?: string): void;
	finishAssistant(): void;
	showRecentMessages(): void;
	setActivityText(activityText: string | undefined): void;
	setQueuedMessages(steering: readonly string[], followUp: readonly string[]): void;
};

export type SessionEventToolState = {
	messageIds: Map<string, string>;
	previewMessages: Map<number, { id: string; argumentPrefix: string | undefined }>;
	segmentMessages: Map<string, string>;
	callArgs: Map<string, ToolArguments>;
};

export function createSessionEventToolState(): SessionEventToolState {
	return {
		messageIds: new Map(),
		previewMessages: new Map(),
		segmentMessages: new Map(),
		callArgs: new Map(),
	};
}

export function clearSessionEventToolState(tools: SessionEventToolState): void {
	tools.messageIds.clear();
	tools.previewMessages.clear();
	tools.segmentMessages.clear();
	tools.callArgs.clear();
}

export function cloneSessionEventToolState(
	tools: SessionEventToolState,
): SessionEventToolState {
	return {
		messageIds: new Map(tools.messageIds),
		previewMessages: new Map(tools.previewMessages),
		segmentMessages: new Map(tools.segmentMessages),
		callArgs: new Map(tools.callArgs),
	};
}

function restoreMap<Key, Value>(
	target: Map<Key, Value>,
	source: ReadonlyMap<Key, Value>,
): void {
	target.clear();
	for (const [key, value] of source) target.set(key, value);
}

export function restoreSessionEventToolState(
	target: SessionEventToolState,
	source: SessionEventToolState,
): void {
	restoreMap(target.messageIds, source.messageIds);
	restoreMap(target.previewMessages, source.previewMessages);
	restoreMap(target.segmentMessages, source.segmentMessages);
	restoreMap(target.callArgs, source.callArgs);
}

type ToolMessageView = {
	text: string;
	options: TranscriptMessageOptions;
};

export type SessionEventReducerContext = {
	state: SessionEventStateSink;
	tools: SessionEventToolState;
	convertMessage: (
		message: EventOf<"message_start">["message"],
		timestamp: Date,
	) => readonly TranscriptMessageInput[];
	formatToolStart: (event: EventOf<"tool_execution_start">) => ToolMessageView;
	formatToolPreview: (toolName: string, args: ToolArguments) => ToolMessageView;
	formatToolUpdate: (
		event: EventOf<"tool_execution_update">,
	) => Partial<Omit<TranscriptMessage, "id">>;
	formatToolEnd: (
		event: EventOf<"tool_execution_end">,
		args: ToolArguments,
	) => ToolMessageView;
	syncUsage?: () => void;
	cacheMissNotice?: (
		message: AssistantEventMessage,
	) => ReturnType<typeof formatCacheMissNotice>;
	now?: () => Date;
};

export type SessionEventReducerOutcome = {
	agentCompleted: boolean;
};

const noOutcome: SessionEventReducerOutcome = { agentCompleted: false };
const previewArgumentPrefixLimit = 4096;

function earlyPreviewArgs(prefix: string): Record<string, string> | undefined {
	const match = prefix.match(/"(path|file_path|command)"\s*:\s*"((?:\\.|[^"\\])*)"/);
	if (!match) return undefined;
	try {
		const value: unknown = JSON.parse(`"${match[2]}"`);
		return isString(value) ? { [match[1]]: value } : undefined;
	} catch {
		return undefined;
	}
}

/** Segment bounds and text around contentIndex from the authoritative partial snapshot. */
function segmentSnapshot(
	content: AssistantEventMessage["content"],
	contentIndex: number,
	type: "thinking" | "text",
): { start: number; text: string } {
	const clampedIndex = Math.max(0, Math.min(contentIndex, content.length));
	let start = clampedIndex;
	while (start > 0 && content[start - 1]?.type !== "toolCall") start -= 1;
	let end = clampedIndex;
	while (end < content.length && content[end]?.type !== "toolCall") end += 1;
	const parts: string[] = [];
	for (let index = start; index < end; index += 1) {
		const block = content[index];
		if (type === "thinking" && block?.type === "thinking" && block.thinking) {
			parts.push(block.thinking);
		} else if (type === "text" && block?.type === "text" && block.text) {
			parts.push(block.text);
		}
	}
	return {
		start,
		text: parts.join(type === "thinking" ? "\n\n" : ""),
	};
}

export function reduceSessionEvent(
	event: AgentSessionEvent,
	context: SessionEventReducerContext,
): SessionEventReducerOutcome {
	const { state, tools } = context;
	if ("parentToolCallId" in event && event.parentToolCallId) {
		if (event.type === "tool_execution_update") return noOutcome;
		const id = tools.messageIds.get(event.parentToolCallId);
		if (event.type === "tool_execution_end") {
			tools.messageIds.delete(event.toolCallId);
		}
		const parent = id ? state.getMessage(id) : undefined;
		if (!id || parent?.state !== "running") return noOutcome;
		const nestedCalls = parent.nestedCalls ?? { calls: [], complete: true };
		if (event.type === "tool_execution_start") {
			tools.messageIds.set(event.toolCallId, id);
			nestedCalls.calls.push({
				id: event.toolCallId,
				name: event.toolName,
				arguments: asRecord(event.args) as JsonObject | undefined,
				status: "unfinished",
			});
		} else if (event.type === "tool_execution_end") {
			const call = nestedCalls.calls.find((call) => call.id === event.toolCallId);
			if (call) {
				call.status = event.isError ? "error" : "ok";
				if (event.durationMs !== undefined) call.durationMs = event.durationMs;
				if (event.isError)
					call.error = contentToText(asRecord(event.result)?.content).slice(
						0,
						500,
					);
			}
		}
		state.updateMessage(id, { nestedCalls });
		return noOutcome;
	}
	switch (event.type) {
		case "agent_start":
			state.setActivityText("Working…");
			break;
		case "message_start":
			if (event.message.role === "assistant") {
				tools.segmentMessages.clear();
			}
			if (event.message.role === "toolResult") {
				const id = tools.messageIds.get(event.message.toolCallId);
				if (id && event.message.nestedCalls) {
					state.updateMessage(id, { nestedCalls: event.message.nestedCalls });
					tools.messageIds.delete(event.message.toolCallId);
				}
				break;
			}
			for (const message of context.convertMessage(
				event.message,
				context.now?.() ?? new Date(),
			)) {
				const options: TranscriptMessageOptions = {
					title: message.title,
					titleParts: message.titleParts,
					meta: message.meta,
					state: message.state,
					format: message.format,
				};
				if (message.attachments?.length) {
					options.attachments = message.attachments;
				}
				state.appendMessage(message.role, message.text, options);
			}
			break;
		case "message_update": {
			const assistantEvent = event.assistantMessageEvent;
			if (
				assistantEvent.type === "toolcall_start" ||
				assistantEvent.type === "toolcall_delta"
			) {
				const call = assistantEvent.partial.content[assistantEvent.contentIndex];
				if (call?.type === "toolCall" && call.name) {
					let preview = tools.previewMessages.get(assistantEvent.contentIndex);
					if (!preview) {
						state.finishAssistant();
						const view = context.formatToolPreview(call.name, {});
						preview = {
							id: state.appendMessage("tool", view.text, view.options),
							argumentPrefix: "",
						};
						tools.previewMessages.set(assistantEvent.contentIndex, preview);
					}
					if (
						assistantEvent.type === "toolcall_delta" &&
						preview.argumentPrefix !== undefined
					) {
						const prefix =
							preview.argumentPrefix +
							assistantEvent.delta.slice(
								0,
								previewArgumentPrefixLimit -
									preview.argumentPrefix.length,
							);
						const args = earlyPreviewArgs(prefix);
						if (args) {
							const view = context.formatToolPreview(call.name, args);
							state.updateMessage(preview.id, {
								text: view.text,
								...view.options,
							});
						}
						preview.argumentPrefix =
							!args && prefix.length < previewArgumentPrefixLimit
								? prefix
								: undefined;
					}
				}
			}
			if (assistantEvent.type === "toolcall_end") {
				const call = assistantEvent.toolCall;
				const view = context.formatToolPreview(call.name, call.arguments);
				const preview = tools.previewMessages.get(assistantEvent.contentIndex);
				const id =
					preview?.id ?? state.appendMessage("tool", view.text, view.options);
				if (preview)
					state.updateMessage(id, { text: view.text, ...view.options });
				tools.previewMessages.delete(assistantEvent.contentIndex);
				tools.messageIds.set(call.id, id);
				tools.callArgs.set(call.id, call.arguments);
			}
			if (
				assistantEvent.type === "thinking_delta" ||
				assistantEvent.type === "thinking_end" ||
				assistantEvent.type === "text_delta" ||
				assistantEvent.type === "text_end"
			) {
				const block =
					assistantEvent.type === "thinking_delta" ||
					assistantEvent.type === "thinking_end"
						? "thinking"
						: "text";
				const role = block === "thinking" ? "thought" : "assistant";
				const { start, text } = segmentSnapshot(
					assistantEvent.partial.content,
					assistantEvent.contentIndex,
					block,
				);
				const key = `${start}:${role}`;
				const existingId = tools.segmentMessages.get(key);
				const id = text
					? state.syncStreamingText(role, text, existingId)
					: existingId;
				if (id && !existingId) tools.segmentMessages.set(key, id);
				if (assistantEvent.type === "thinking_end") {
					state.finishThought?.(id);
				}
			}
			break;
		}
		case "message_end":
			if (event.message.role === "assistant") {
				state.finishAssistant();
				tools.segmentMessages.clear();
				if (
					event.message.stopReason === "error" &&
					!isAbortErrorMessage(event.message.errorMessage)
				) {
					state.appendMessage(
						"system",
						formatProviderErrorMessage(event.message.errorMessage),
						{ state: "error" },
					);
				}
				const cacheMissNotice = context.cacheMissNotice?.(event.message);
				if (cacheMissNotice)
					state.appendMessage("notice", cacheMissNotice.text, {
						title: cacheMissNotice.title,
					});
				for (const preview of tools.previewMessages.values()) {
					state.updateMessage(preview.id, {
						state: "error",
						meta: "Cancelled",
					});
				}
				tools.previewMessages.clear();
			}
			context.syncUsage?.();
			break;
		case "tool_execution_start": {
			state.finishAssistant();
			tools.callArgs.set(event.toolCallId, event.args as JsonValue);
			const view = context.formatToolStart(event);
			const existingId = tools.messageIds.get(event.toolCallId);
			const id = existingId ?? state.appendMessage("tool", view.text, view.options);
			if (existingId) state.updateMessage(id, { text: view.text, ...view.options });
			tools.messageIds.set(event.toolCallId, id);
			break;
		}
		case "tool_execution_update": {
			const id = tools.messageIds.get(event.toolCallId);
			if (id) state.updateMessage(id, context.formatToolUpdate(event));
			break;
		}
		case "tool_execution_end": {
			const id = tools.messageIds.get(event.toolCallId);
			const args = tools.callArgs.get(event.toolCallId) ?? {};
			const view = context.formatToolEnd(event, args);
			if (id) state.updateMessage(id, { text: view.text, ...view.options });
			else state.appendMessage("tool", view.text, view.options);
			// Keep the parent association until its persisted result supplies the bounded record.
			if (!id || !state.getMessage(id)?.nestedCalls)
				tools.messageIds.delete(event.toolCallId);
			tools.callArgs.delete(event.toolCallId);
			break;
		}
		case "entry_appended":
			if (event.entry.type === "usage") context.syncUsage?.();
			else if (
				event.entry.type === "custom" &&
				event.entry.customType === htmlPageEntryType
			) {
				const page = parseHtmlPageEntry(event.entry.data);
				if (page) {
					state.appendMessage("tool", "", {
						title: `html ${page.title}`,
						state: "success",
						page,
					});
				}
			}
			break;
		case "queue_update":
			state.setQueuedMessages(event.steering, event.followUp);
			break;
		case "agent_end":
			break;
		case "agent_settled":
			state.setActivityText(undefined);
			return { agentCompleted: true };
		case "auto_retry_start":
			state.setActivityText(`Retrying (${event.attempt}/${event.maxAttempts})…`);
			break;
		case "auto_retry_end":
			state.setActivityText(undefined);
			break;
		case "compaction_start":
			state.setActivityText(
				event.reason === "manual" ? "Compacting context…" : "Auto compaction…",
			);
			break;
		case "compaction_end":
			state.setActivityText(undefined);
			if (event.result) {
				state.appendMessage("compaction", event.result.summary, {
					meta: `from ${formatTokens(event.result.tokensBefore)} tokens`,
				});
				state.showRecentMessages();
			}
			if (event.errorMessage) state.appendMessage("system", event.errorMessage);
			context.syncUsage?.();
			break;
	}
	return noOutcome;
}
