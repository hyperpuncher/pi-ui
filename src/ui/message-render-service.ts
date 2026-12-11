import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

import { codeThemeKey } from "#src/pierre-theme.ts";
import type { PatchElementsOptions } from "#src/server/datastar.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";
import { workspaceFilePreview } from "#src/server/workspace-files.ts";
import type { AppStateSnapshot, AppStore } from "#src/state/app-store.ts";
import type {
	TranscriptMessage,
	TranscriptMessageAttachment,
} from "#src/state/transcript-state.ts";
import { renderPierreCode, renderPierreDiff } from "#src/ui/diffs.ts";
import {
	releaseMarkdownStreamingState,
	renderCodeFinal,
	renderMarkdownFinal,
	renderMarkdownStreaming,
	renderMarkdownStreamingParts,
} from "#src/ui/markdown.tsx";
import {
	renderMessage,
	renderMessages,
	renderStreamingPendingSlot,
} from "#src/ui/messages.tsx";
import { BoundedCache, deleteStringKeysWithPrefix } from "#src/ui/render-cache.ts";
import type { AppMessage } from "#src/ui/render-state.ts";
import { sidebarSessionShortcuts } from "#src/ui/session-sidebar.tsx";
import { formatElapsedSeconds } from "#src/utils/format.ts";
import { probeImageDimensions } from "#src/utils/image-dimensions.ts";
import { attachmentFileKind } from "#static/app/attachment-file.js";

export type MessageRenderServiceOptions = {
	registerImage?: (image: { data: string; mimeType: string }) => string;
	registerPage?: (html: string) => string;
	clearSessionAssets?: () => void;
};

type StreamSlotState = {
	pendingHtml: string;
	promotedMermaid?: string;
};

function isPendingMermaid(html: string): boolean {
	return /^\s*<div class="mermaid-diagram"/.test(html);
}

const markdownRoles = new Set<AppMessage["role"]>([
	"assistant",
	"thought",
	"compaction",
	"summary",
	"skill",
]);

// Tool output repeats across restores; bound it like the Markdown cache.
const toolOutputCache = new BoundedCache<string, string>(500, {
	maxWeight: 16 * 1024 * 1024,
	weight: (key, value) => 2 * (key.length + value.length),
});

function renderToolOutput(message: TranscriptMessage): string | undefined {
	const { format, text } = message;
	if ((format !== "diff" && format !== "code") || !text.trim()) return undefined;
	if (format === "code" && message.state === "running") return undefined;
	const key = `${codeThemeKey()}\0${format}\0${text}`;
	const cached = toolOutputCache.get(key);
	if (cached !== undefined) return cached;
	const html =
		format === "diff"
			? (renderPierreDiff(text) ?? renderCodeFinal(text, "diff", { chrome: false }))
			: renderPierreCode(text, "bash", { disableLineNumbers: true });
	if (html !== undefined) toolOutputCache.set(key, html);
	return html;
}

function formatActivityDuration(milliseconds: number): string {
	return formatElapsedSeconds(Math.max(1000, milliseconds), true);
}

function isActivityRole(role: TranscriptMessage["role"]): boolean {
	return role === "thought" || role === "tool";
}

function diffChangeCounts(diffText: string) {
	let additions = 0;
	let deletions = 0;
	for (let start = 0; start < diffText.length;) {
		const end = diffText.indexOf("\n", start);
		const lineEnd = end === -1 ? diffText.length : end;
		const first = diffText[start];
		if (first === "+" && !diffText.startsWith("+++", start)) additions += 1;
		else if (first === "-" && !diffText.startsWith("---", start)) deletions += 1;
		start = lineEnd + 1;
	}
	return { additions, deletions };
}

function outputLineCount(text: string): number {
	const trimmed = text.trimEnd();
	if (!trimmed) return 0;
	let count = 1;
	for (
		let index = trimmed.indexOf("\n");
		index >= 0;
		index = trimmed.indexOf("\n", index + 1)
	) {
		count += 1;
	}
	return count;
}

function compactToolMeta(message: TranscriptMessage): string | undefined {
	if (message.role !== "tool") return undefined;
	const parts: string[] = [];
	if (message.format === "diff" && message.text.trim()) {
		const { additions, deletions } = diffChangeCounts(message.text);
		const diffParts: string[] = [];
		if (additions > 0) diffParts.push(`+${additions}`);
		if (deletions > 0) diffParts.push(`-${deletions}`);
		if (diffParts.length) parts.push(diffParts.join(" "));
	}
	const nestedCalls = message.nestedCalls?.calls ?? [];
	const nestedCount = nestedCalls.length;
	if (nestedCount > 0) {
		parts.push(`${nestedCount} ${nestedCount === 1 ? "call" : "calls"}`);
		const failedCount = nestedCalls.filter(
			(call) =>
				call.status === "error" ||
				(call.status === "unfinished" && message.state !== "running"),
		).length;
		if (failedCount > 0) parts.push(`${failedCount} failed`);
	}
	const imageCount =
		message.attachments?.filter((attachment) => attachment.image).length ?? 0;
	if (imageCount > 0) {
		parts.push(`${imageCount} ${imageCount === 1 ? "image" : "images"}`);
	}
	if (
		message.format !== "diff" &&
		nestedCount === 0 &&
		imageCount === 0 &&
		message.text.trim()
	) {
		const lines = outputLineCount(message.text);
		if (lines > 1) parts.push(`${lines} lines`);
	}
	return parts.length ? parts.join(" · ") : undefined;
}

/** Projects transcript messages to HTML and patches the ones changed since the last frame. */
export class MessageRenderService {
	private readonly imageUrls = new Map<
		string,
		{ data: string; url: string; width?: number; height?: number }
	>();
	private readonly appendedIds = new Set<string>();
	private readonly liveMessageIds = new Set<string>();
	private readonly streamSlots = new Map<string, StreamSlotState>();
	private readonly dirtyIds = new Map<string, "full" | "stream">();
	private readonly toolExpansionOverrides = new Map<string, boolean>();
	private readonly expandedActivityIds = new Set<string>();

	constructor(
		private readonly store: AppStore,
		private readonly patchMessage: (
			html: string,
			selector: string,
			options?: PatchElementsOptions,
		) => void,
		private readonly options: MessageRenderServiceOptions = {},
		private readonly frames = { schedule: () => {}, flush: () => {} },
	) {}

	projectMessages(messages: readonly TranscriptMessage[]): AppMessage[] {
		return messages.map((message) => this.project(message));
	}
	get compactTools(): boolean {
		return this.store.minimalMode || this.store.toolOutputHidden;
	}
	renderTranscript(snapshot: AppStateSnapshot): string {
		return renderMessages(
			this.projectMessages(snapshot.messages),
			snapshot.emptyChatHint,
			snapshot.hasOlderMessages,
			snapshot.sessions,
			snapshot.models.some((model) => model.configured),
			snapshot.sessionCatalogLoading,
			snapshot.minimalMode || snapshot.toolOutputHidden,
			{
				thinkingHidden: snapshot.thinkingHidden,
				minimalMode: snapshot.minimalMode,
				agentActive: Boolean(snapshot.activityText),
				workspacePath: snapshot.projectRoot,
				sessionShortcuts:
					snapshot.messages.length === 0
						? sidebarSessionShortcuts(snapshot)
						: undefined,
			},
		);
	}
	renderMessageElement(id: string): string | undefined {
		const message = this.store.transcript.getMessage(id);
		if (!message) return undefined;
		return renderMessage(this.project(message), this.compactTools, {
			thinkingHidden: this.store.thinkingHidden,
			minimalMode: this.store.minimalMode,
			agentActive: Boolean(this.store.activityText),
			workspacePath: this.store.workspacePath,
		});
	}
	clearExpansions(): void {
		this.toolExpansionOverrides.clear();
		this.expandedActivityIds.clear();
	}
	clearLiveEntries(): void {
		this.liveMessageIds.clear();
	}
	toggleMessageExpand(id: string): void {
		const message = this.store.transcript.getMessage(id);
		if (message?.role === "assistant") {
			if (this.expandedActivityIds.has(id)) this.expandedActivityIds.delete(id);
			else this.expandedActivityIds.add(id);
			this.dirtyIds.set(id, "full");
			for (const activityId of this.activityMessageIds(id)) {
				this.dirtyIds.set(activityId, "full");
			}
			this.frames.flush();
			return;
		}
		if (message?.role === "tool") {
			this.toolExpansionOverrides.set(id, !this.isToolExpanded(message));
			this.dirtyIds.set(id, "full");
			this.frames.flush();
			return;
		}
		const parentId = id.match(/^m-\d+/)?.[0];
		const parent = parentId ? this.store.transcript.getMessage(parentId) : undefined;
		if (parent?.nestedCalls?.calls.some((call) => `${parent.id}-${call.id}` === id)) {
			this.toolExpansionOverrides.set(id, !this.toolExpansionOverrides.get(id));
			this.dirtyIds.set(parent.id, "full");
			this.frames.flush();
		}
	}
	messageAppended(id: string): void {
		this.liveMessageIds.add(id);
		this.appendedIds.add(id);
		const index = this.store.transcript.getMessageIndex(id);
		const previous =
			index !== undefined && index > 0
				? this.store.transcript.allMessages[index - 1]
				: undefined;
		if (previous?.role === "thought" && !this.appendedIds.has(previous.id)) {
			this.dirtyIds.set(previous.id, "full");
		}
		this.frames.schedule();
	}
	messageUpdated(id: string): void {
		releaseMarkdownStreamingState(id);
		this.streamSlots.delete(id);
		this.dirtyIds.set(id, "full");
		this.frames.schedule();
	}
	streamingMessageChanged(id: string): void {
		if (!this.dirtyIds.has(id)) this.dirtyIds.set(id, "stream");
		this.frames.schedule();
	}
	assistantFinished(ids: { assistantId?: string; thoughtId?: string }): void {
		for (const id of [ids.thoughtId, ids.assistantId]) {
			if (id !== undefined) this.dirtyIds.set(id, "full");
		}
		this.frames.flush();
		for (const id of [ids.thoughtId, ids.assistantId]) {
			if (id !== undefined) {
				this.streamSlots.delete(id);
				releaseMarkdownStreamingState(id);
			}
		}
	}
	/** Drops message state before the transcript changes wholesale or the theme changes. */
	reset(): void {
		this.appendedIds.clear();
		this.liveMessageIds.clear();
		this.streamSlots.clear();
		this.dirtyIds.clear();
		this.clearExpansions();
		for (const message of this.store.transcript.allMessages)
			releaseMarkdownStreamingState(message.id);
		this.imageUrls.clear();
		this.options.clearSessionAssets?.();
	}
	dropMessages(ids: readonly string[]): void {
		for (const id of ids) {
			this.appendedIds.delete(id);
			this.liveMessageIds.delete(id);
			this.streamSlots.delete(id);
			releaseMarkdownStreamingState(id);
			deleteStringKeysWithPrefix(this.imageUrls, `${id}:`);
			deleteStringKeysWithPrefix(this.toolExpansionOverrides, `${id}-`);
			this.toolExpansionOverrides.delete(id);
			this.expandedActivityIds.delete(id);
		}
	}
	/** Renders messages changed since the last frame. The renderer calls this once per frame. */
	patchChangedMessages(transcriptPatched: boolean): void {
		const appended = [...this.appendedIds];
		const dirty = [...this.dirtyIds];
		this.appendedIds.clear();
		this.dirtyIds.clear();
		if (transcriptPatched) return;
		const appendedSet = new Set(appended);
		for (const [id, kind] of dirty) {
			if (appendedSet.has(id)) continue;
			if (kind === "stream" && this.tryPatchStreamingIncrement(id)) continue;
			const html = this.renderMessageElement(id);
			if (html !== undefined) this.patchMessage(html, `#message-${id}`);
		}
		if (appended.length > 0) {
			let html = "";
			for (const id of appended) {
				const part = this.renderMessageElement(id);
				if (part !== undefined) html += part;
			}
			if (html) this.patchMessage(html, "#message-list", { mode: "append" });
		}
	}
	private canStreamIncrementally(message: TranscriptMessage): boolean {
		if (!this.isStreamingMessage(message.id) || !message.text.trim()) return false;
		if (message.role === "assistant") return true;
		return (
			message.role === "thought" &&
			!this.store.thinkingHidden &&
			!this.store.minimalMode
		);
	}
	private tryPatchStreamingIncrement(id: string): boolean {
		const message = this.store.transcript.getMessage(id);
		if (!message || !this.canStreamIncrementally(message)) return false;
		const parts = renderMarkdownStreamingParts(message.text, {
			cacheKey: id,
			workspacePath: this.store.workspacePath,
		});
		if (parts.reset) return false;
		const slot = this.streamSlots.get(id);
		const promoted = slot?.promotedMermaid;
		let additionHtml = parts.additionHtml;
		let nextPromoted = promoted;
		let pendingHtml = parts.pendingHtml;
		if (promoted) {
			if (additionHtml.startsWith(promoted)) {
				additionHtml = additionHtml.slice(promoted.length);
				nextPromoted = undefined;
			} else if (!additionHtml && pendingHtml === promoted) {
				pendingHtml = "";
			} else {
				return false;
			}
		}
		// Promote a completed Mermaid diagram straight into .markdown-content so
		// finishAssistant() morphs it in place without cancelling its fade-in.
		if (isPendingMermaid(pendingHtml)) {
			additionHtml += pendingHtml;
			nextPromoted = pendingHtml;
			pendingHtml = "";
		}
		if (!additionHtml && slot?.pendingHtml === pendingHtml) return true;
		this.streamSlots.set(id, { pendingHtml, promotedMermaid: nextPromoted });
		const pendingSlot = renderStreamingPendingSlot(id, pendingHtml);
		if (additionHtml) {
			this.patchMessage(additionHtml + pendingSlot, `#message-${id}-pending`, {
				mode: "replace",
			});
		} else {
			this.patchMessage(pendingSlot, `#message-${id}-pending`);
		}
		return true;
	}
	private isStreamingMessage(id: string): boolean {
		const { activeThoughtMessageId, activeAssistantMessageId } =
			this.store.transcript;
		return id === activeThoughtMessageId || id === activeAssistantMessageId;
	}
	private isToolExpanded(message: TranscriptMessage, minimalExpanded = false): boolean {
		const override = this.toolExpansionOverrides.get(message.id);
		if (override !== undefined) return override;
		if (this.store.minimalMode && !minimalExpanded) return false;
		return !this.compactTools;
	}
	private isMinimalExpanded(index: number | undefined): boolean {
		if (
			index === undefined ||
			!this.store.minimalMode ||
			this.expandedActivityIds.size === 0
		) {
			return false;
		}
		const messages = this.store.transcript.allMessages;
		let cursor = index + 1;
		while (cursor < messages.length && isActivityRole(messages[cursor]!.role)) {
			cursor += 1;
		}
		const next = messages[cursor];
		return next?.role === "assistant" && this.expandedActivityIds.has(next.id);
	}
	private activityMessageIds(assistantId: string): string[] {
		const messages = this.store.transcript.allMessages;
		const messageIndex = this.store.transcript.getMessageIndex(assistantId);
		if (messageIndex === undefined) return [];
		const ids: string[] = [];
		for (
			let cursor = messageIndex - 1;
			cursor >= 0 && isActivityRole(messages[cursor]!.role);
			cursor -= 1
		) {
			ids.push(messages[cursor]!.id);
		}
		return ids;
	}
	private activityProgress(message: TranscriptMessage, index: number | undefined) {
		if (index === undefined || !this.store.minimalMode) return {};
		if (!isActivityRole(message.role)) return {};
		const messages = this.store.transcript.allMessages;
		let stepCount = message.role === "tool" ? 1 : 0;
		let first = message;
		for (
			let cursor = index - 1;
			cursor >= 0 && isActivityRole(messages[cursor]!.role);
			cursor -= 1
		) {
			first = messages[cursor]!;
			if (first.role === "tool") stepCount += 1;
		}
		return {
			step: stepCount > 0 ? stepCount : undefined,
			startedAt: first.timestamp,
		};
	}
	private thoughtDuration(
		message: TranscriptMessage,
		index: number | undefined,
	): string | undefined {
		if (index === undefined || message.role !== "thought") return undefined;
		if (this.store.transcript.activeThoughtMessageId === message.id) return undefined;
		if (message.meta) return message.meta;
		const next = this.store.transcript.allMessages[index + 1];
		if (!next || next.role === "user") return undefined;
		const elapsedMs = next.timestamp.getTime() - message.timestamp.getTime();
		return elapsedMs >= 1000 ? formatActivityDuration(elapsedMs) : undefined;
	}
	private renderedHtml(
		message: TranscriptMessage,
		minimalExpanded: boolean,
		toolExpanded: boolean,
	): string | undefined {
		if (!markdownRoles.has(message.role)) {
			if (!toolExpanded) return undefined;
			return renderToolOutput(message);
		}
		if (message.role === "thought" && this.store.minimalMode && !minimalExpanded) {
			return undefined;
		}
		if (!message.text.trim()) return undefined;
		const options = {
			cacheKey: message.id,
			workspacePath: this.store.workspacePath,
		};
		if (this.canStreamIncrementally(message)) {
			const parts = renderMarkdownStreamingParts(message.text, options);
			const pendingMermaid = isPendingMermaid(parts.pendingHtml);
			const pendingHtml = pendingMermaid ? "" : parts.pendingHtml;
			this.streamSlots.set(message.id, {
				pendingHtml,
				promotedMermaid: pendingMermaid ? parts.pendingHtml : undefined,
			});
			return (
				parts.stableHtml +
				(pendingMermaid ? parts.pendingHtml : "") +
				renderStreamingPendingSlot(message.id, pendingHtml)
			);
		}
		return this.isStreamingMessage(message.id)
			? renderMarkdownStreaming(message.text, options)
			: renderMarkdownFinal(message.text, options);
	}
	private project(message: TranscriptMessage): AppMessage {
		const index = this.store.transcript.getMessageIndex(message.id);
		const minimalExpanded =
			isActivityRole(message.role) && this.isMinimalExpanded(index);
		const toolExpanded =
			message.role === "tool" && this.isToolExpanded(message, minimalExpanded);
		const progress = this.activityProgress(message, index);
		return {
			...message,
			activitySummary: this.activitySummary(message, index),
			activityStep: progress.step,
			activityStartedAt: !minimalExpanded ? progress.startedAt : undefined,
			entering: this.liveMessageIds.has(message.id),
			streaming: this.isStreamingMessage(message.id),
			thoughtDuration: this.thoughtDuration(message, index),
			minimalExpanded: minimalExpanded || undefined,
			toolExpanded: message.role === "tool" ? toolExpanded : undefined,
			expandedNestedCallIds:
				this.toolExpansionOverrides.size > 0
					? message.nestedCalls?.calls.flatMap((call) => {
							const nestedId = `${message.id}-${call.id}`;
							return this.toolExpansionOverrides.get(nestedId)
								? [nestedId]
								: [];
						})
					: undefined,
			compactMeta:
				message.role === "tool" && !toolExpanded
					? compactToolMeta(message)
					: undefined,
			attachments: message.attachments?.map((attachment, index) =>
				this.projectAttachment(message.id, index, attachment),
			),
			renderedHtml: this.renderedHtml(message, minimalExpanded, toolExpanded),
			pageUrl: message.page && this.options.registerPage?.(message.page.html),
		};
	}
	private projectAttachment(
		id: string,
		index: number,
		attachment: TranscriptMessageAttachment,
	): TranscriptMessageAttachment {
		const image = attachment.image;
		const registerImage = this.options.registerImage;
		if (!image?.data || !registerImage) {
			return this.projectVideoAttachment(attachment);
		}
		const key = `${id}:${index}`;
		let registered = this.imageUrls.get(key);
		if (!registered || registered.data !== image.data) {
			// Probe the header sync: Bun.Image.metadata is async and this
			// runs inside a sync projection.
			registered = {
				data: image.data,
				url: registerImage({ data: image.data, mimeType: image.mimeType }),
				...probeImageDimensions(image.data),
			};
			this.imageUrls.set(key, registered);
		}
		const renderedImage: NonNullable<TranscriptMessageAttachment["image"]> = {
			mimeType: image.mimeType,
			url: registered.url,
		};
		// A box needs both sides; a lone side reserves nothing.
		if (registered.width !== undefined && registered.height !== undefined) {
			renderedImage.width = registered.width;
			renderedImage.height = registered.height;
		}
		return { ...attachment, image: renderedImage };
	}
	private projectVideoAttachment(
		attachment: TranscriptMessageAttachment,
	): TranscriptMessageAttachment {
		if (
			attachment.image ||
			attachment.video ||
			!attachment.path ||
			attachmentFileKind(attachment.name, attachment.mimeType) !== "video"
		) {
			return attachment;
		}
		const resolvedPath = isAbsolute(attachment.path)
			? attachment.path
			: this.store.workspacePath
				? resolve(this.store.workspacePath, attachment.path)
				: "";
		if (!resolvedPath || !existsSync(resolvedPath)) return attachment;
		const preview = workspaceFilePreview(Bun.file(resolvedPath).type);
		if (preview?.kind !== "video") return attachment;
		return {
			...attachment,
			mimeType: preview.mimeType,
			video: {
				url: `${endpoints.workspaceFileContent}?path=${encodeURIComponent(attachment.path)}&preview=1`,
				mimeType: preview.mimeType,
			},
		};
	}
	private activitySummary(
		message: TranscriptMessage,
		messageIndex: number | undefined,
	): AppMessage["activitySummary"] {
		if (messageIndex === undefined || message.role !== "assistant") return undefined;
		const messages = this.store.transcript.allMessages;
		let activityStart = messageIndex;
		let stepCount = 0;
		let thoughtCount = 0;
		while (activityStart > 0 && isActivityRole(messages[activityStart - 1]!.role)) {
			activityStart -= 1;
			if (messages[activityStart]!.role === "tool") stepCount += 1;
			else thoughtCount += 1;
		}
		if (stepCount === 0 && thoughtCount === 0) return undefined;
		const elapsedMs =
			message.timestamp.getTime() - messages[activityStart]!.timestamp.getTime();
		const duration =
			stepCount > 0
				? formatActivityDuration(elapsedMs)
				: elapsedMs >= 1000
					? formatActivityDuration(elapsedMs)
					: undefined;
		return {
			stepCount,
			thoughtCount,
			duration,
			expanded: this.expandedActivityIds.has(message.id),
		};
	}
}
