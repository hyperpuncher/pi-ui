import {
	type AgentSessionEvent,
	type AgentSessionRuntime,
	parseSkillBlock,
	type SessionEntry,
} from "@earendil-works/pi-coding-agent";

import { bashTruncationNote } from "#pi/core/messages.js";
import { collectCacheMisses, formatCacheMissNotice } from "#src/agent/cache-miss.ts";
import { contentToText, textContent } from "#src/agent/content-text.ts";
import { htmlPageEntryType, parseHtmlPageEntry } from "#src/agent/html-extension.ts";
import {
	formatProviderErrorMessage,
	isAbortErrorMessage,
} from "#src/agent/provider-error-message.ts";
import type { ToolArguments } from "#src/agent/session-event-reducer.ts";
import {
	formatToolResult,
	toolEndMeta,
	toolNestedCalls,
	toolPage,
	toolResultImageAttachments,
	toolTitle,
	toolTitleParts,
} from "#src/agent/tool-presentation.ts";
import type {
	TranscriptMessageInput,
	TranscriptState,
} from "#src/state/transcript-state.ts";
import {
	attachmentDisplayName,
	splitLeadingAttachmentReferences,
} from "#src/utils/attachment-references.ts";
import { formatTokens } from "#src/utils/format.ts";
import { asRecord, isRecord, isString, type JsonObject } from "#src/utils/type-guards.ts";

export type ProjectedTranscript = Pick<TranscriptState, "replaceMessages">;
type AgentMessage = Extract<AgentSessionEvent, { type: "message_start" }>["message"];
type UserContent = Extract<AgentMessage, { role: "user" }>["content"];
type AssistantContent = Extract<AgentMessage, { role: "assistant" }>["content"];
type AssistantContentPart = Extract<AssistantContent, readonly object[]>[number];
type AgentToolCall = Extract<AssistantContentPart, { type: "toolCall" }>;

export class TranscriptProjector {
	load(runtime: AgentSessionRuntime, state: ProjectedTranscript): void {
		const pending = new Map<string, { name: string; args: ToolArguments }>();
		const entries = runtime.session.sessionManager.getBranch();
		const misses = runtime.session.settingsManager?.getNotices().cacheMisses
			? collectCacheMisses(entries, runtime.session.modelRuntime)
			: undefined;
		state.replaceMessages(
			entries.flatMap((entry: SessionEntry) => {
				const miss =
					entry.type === "message" && entry.message.role === "assistant"
						? misses?.get(entry.message)
						: undefined;
				return this.entry(
					entry,
					pending,
					miss ? formatCacheMissNotice(miss) : undefined,
				);
			}),
		);
	}

	entry(
		entry: SessionEntry,
		pending: Map<string, { name: string; args: ToolArguments }>,
		cacheMissNotice?: ReturnType<typeof formatCacheMissNotice>,
	): TranscriptMessageInput[] {
		const timestamp = new Date(entry.timestamp);
		if (entry.type === "message") {
			if (entry.message.role === "assistant") {
				for (const call of extractToolCalls(entry.message.content)) {
					pending.set(call.id, { name: call.name, args: call.arguments });
				}
			}
			if (entry.message.role === "toolResult") {
				const call = pending.get(entry.message.toolCallId);
				pending.delete(entry.message.toolCallId);
				return [toolResultToAppMessage(entry.message, timestamp, call)];
			}
			const messages = this.message(entry.message, timestamp);
			if (cacheMissNotice) {
				messages.push({ role: "notice", ...cacheMissNotice, timestamp });
			}
			return messages;
		}
		if (entry.type === "custom" && entry.customType === htmlPageEntryType) {
			const page = parseHtmlPageEntry(entry.data);
			return page
				? [
						{
							role: "tool",
							text: "",
							timestamp,
							title: `html ${page.title}`,
							state: "success",
							page,
						},
					]
				: [];
		}
		if (entry.type === "custom_message" && entry.display) {
			return [{ role: "system", text: contentToText(entry.content), timestamp }];
		}
		if (entry.type === "compaction") {
			return [
				{
					role: "compaction",
					text: entry.summary,
					timestamp,
					meta: `from ${formatTokens(entry.tokensBefore)} tokens`,
				},
			];
		}
		if (entry.type === "branch_summary") {
			return [{ role: "summary", text: entry.summary, timestamp }];
		}
		return [];
	}

	message(
		message: AgentMessage,
		timestamp: Date,
		options: { includeAssistantError?: boolean } = {},
	): TranscriptMessageInput[] {
		switch (message.role) {
			case "system":
				return [];
			case "user": {
				const text = userContentRawText(message.content);
				const { prompt, paths } = splitLeadingAttachmentReferences(text);
				return userContentToMessages(
					prompt,
					timestamp,
					userContentAttachments(paths, message.content),
				);
			}
			case "assistant": {
				const messages = assistantContentToMessages(message.content, timestamp);
				if (
					options.includeAssistantError !== false &&
					message.stopReason === "error" &&
					!isAbortErrorMessage(message.errorMessage)
				) {
					messages.push({
						role: "system",
						text: formatProviderErrorMessage(message.errorMessage),
						timestamp,
						state: "error",
					});
				}
				return messages;
			}
			case "toolResult":
				return [toolResultToAppMessage(message, timestamp)];
			case "bashExecution": {
				const output = message.output.trimEnd();
				const text = message.truncated
					? `${output ? `${output}\n\n` : ""}[${bashTruncationNote(message)}]`
					: output;
				return [
					{
						role: "tool",
						text,
						timestamp,
						title: `$ ${message.command}`,
						titleParts: toolTitleParts("bash", { command: message.command }),
						meta:
							message.exitCode === undefined
								? "cancelled"
								: `exit ${message.exitCode}`,
						state: message.exitCode === 0 ? "success" : "error",
						format: "output",
					},
				];
			}
			case "custom":
				return message.display
					? [
							{
								role: "system",
								text: contentToText(message.content),
								timestamp,
							},
						]
					: [];
			case "branchSummary":
				return [{ role: "summary", text: message.summary, timestamp }];
			case "compactionSummary":
				return [
					{
						role: "compaction",
						text: message.summary,
						timestamp,
						meta: `from ${formatTokens(message.tokensBefore)} tokens`,
					},
				];
		}
	}
}

export function userContentToMessages(
	text: string,
	timestamp: Date,
	attachments?: TranscriptMessageInput["attachments"],
): TranscriptMessageInput[] {
	const skill = parseSkillBlock(text);
	if (!skill) {
		const message: TranscriptMessageInput = { role: "user", text, timestamp };
		if (attachments?.length) message.attachments = attachments;
		return [message];
	}
	const messages: TranscriptMessageInput[] = [
		{
			role: "skill",
			text: skill.content,
			timestamp,
			meta: skill.name,
		},
	];
	if (skill.userMessage || attachments?.length)
		messages.push({
			role: "user",
			text: skill.userMessage ?? "",
			timestamp,
			attachments,
		});
	return messages;
}

function userContentRawText(content: UserContent): string {
	return Array.isArray(content)
		? Bun.stripANSI(textContent(content, "\n"))
		: contentToText(content);
}

function userContentAttachments(
	paths: readonly string[],
	content: UserContent,
): TranscriptMessageInput["attachments"] {
	const images = Array.isArray(content)
		? content.flatMap((part) =>
				isRecord(part) &&
				part.type === "image" &&
				isString(part.data) &&
				isString(part.mimeType) &&
				/^image\/[a-z0-9.+-]+$/i.test(part.mimeType)
					? [{ data: part.data, mimeType: part.mimeType }]
					: [],
			)
		: [];
	let imageIndex = 0;
	const attachments: NonNullable<TranscriptMessageInput["attachments"]> = paths.map(
		(path) => {
			const name = attachmentDisplayName(path);
			const image = isImageFileName(name) ? images[imageIndex++] : undefined;
			const attachment: NonNullable<TranscriptMessageInput["attachments"]>[number] =
				{
					name,
					path,
					mimeType: image?.mimeType ?? mimeTypeFromName(name),
				};
			if (image) attachment.image = image;
			return attachment;
		},
	);
	for (; imageIndex < images.length; imageIndex += 1) {
		attachments.push({
			name: `Image ${imageIndex + 1}`,
			mimeType: images[imageIndex].mimeType,
			image: images[imageIndex],
		});
	}
	return attachments.length > 0 ? attachments : undefined;
}

function isImageFileName(name: string): boolean {
	return /\.(?:jpe?g|png|gif|webp|bmp)$/i.test(name);
}

const mimeTypesByExtension = new Map<string, string>(
	Object.entries({
		txt: "text/plain",
		md: "text/markdown",
		json: "application/json",
		pdf: "application/pdf",
		ogg: "audio/ogg",
		mp3: "audio/mpeg",
		wav: "audio/wav",
		avi: "video/x-msvideo",
		m4v: "video/mp4",
		mkv: "video/x-matroska",
		mov: "video/quicktime",
		mp4: "video/mp4",
		webm: "video/webm",
	}),
);

function mimeTypeFromName(name: string): string | undefined {
	const extension = name.split(".").at(-1)?.toLowerCase();
	return extension ? mimeTypesByExtension.get(extension) : undefined;
}

function toolResultToAppMessage(
	message: AgentMessage & { role: "toolResult" },
	timestamp: Date,
	toolCall?: { name: string; args: ToolArguments },
): TranscriptMessageInput {
	const view = formatToolResult(message.toolName, message, {
		args: toolCall?.args,
		isError: message.isError,
	});
	const attachments = toolResultImageAttachments(message);
	return {
		role: "tool",
		text: view.text,
		timestamp,
		title: toolCall
			? toolTitle(
					message.isError ? "error" : "success",
					toolCall.name,
					toolCall.args,
				)
			: message.toolName,
		titleParts: toolCall ? toolTitleParts(toolCall.name, toolCall.args) : undefined,
		state: message.isError ? "error" : "success",
		format: view.format,
		attachments: attachments.length ? attachments : undefined,
		page:
			toolCall && toolPage(toolCall.name, toolCall.args, message.isError, message),
		nestedCalls: message.nestedCalls ?? toolNestedCalls(message),
		meta: toolEndMeta(message.durationMs, message),
	};
}

function extractToolCalls<Content>(
	content: Content,
): Array<Pick<AgentToolCall, "id" | "name" | "arguments">> {
	if (!Array.isArray(content)) return [];
	return content.flatMap((part) =>
		isRecord(part) &&
		part.type === "toolCall" &&
		isString(part.id) &&
		isString(part.name)
			? [
					{
						id: part.id,
						name: part.name,
						arguments: (asRecord(part.arguments) ?? {}) as JsonObject,
					},
				]
			: [],
	);
}

export function assistantContentToMessages(
	content: Extract<AgentMessage, { role: "assistant" }>["content"],
	timestamp: Date,
): TranscriptMessageInput[] {
	if (!Array.isArray(content))
		return [{ role: "assistant", text: contentToText(content), timestamp }];
	const messages: TranscriptMessageInput[] = [];
	let assistantText = "";
	let thoughtText = "";
	for (const part of content) {
		if (isRecord(part) && part.type === "thinking" && isString(part.thinking)) {
			thoughtText += `${thoughtText ? "\n\n" : ""}${part.thinking}`;
		} else if (isRecord(part) && part.type === "text" && isString(part.text)) {
			assistantText += part.text;
		}
	}
	if (thoughtText.trim())
		messages.push({ role: "thought", text: thoughtText, timestamp });
	if (assistantText.trim())
		messages.push({
			role: "assistant",
			text: Bun.stripANSI(assistantText),
			timestamp,
		});
	return messages;
}
