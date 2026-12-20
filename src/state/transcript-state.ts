import type { NestedToolCalls } from "@earendil-works/pi-ai";

import { formatElapsedSeconds } from "#src/utils/format.ts";

export type TranscriptMessageRole =
	| "user"
	| "assistant"
	| "system"
	| "notice"
	| "tool"
	| "thought"
	| "compaction"
	| "summary"
	| "skill";

export type TranscriptMessageTitlePart = {
	text: string;
	tone?: "default" | "accent" | "warning" | "muted";
	mono?: boolean;
	highlight?: "bash" | "javascript" | "yaml";
	/** Keeps highlighted code on the title line instead of below it. */
	inline?: boolean;
};

export type TranscriptMessageAttachment = {
	name: string;
	path?: string;
	mimeType?: string;
	image?: {
		data?: string;
		url?: string;
		mimeType: string;
		width?: number;
		height?: number;
	};
	video?: {
		url: string;
		mimeType: string;
	};
};

export type TranscriptMessage = {
	id: string;
	role: TranscriptMessageRole;
	text: string;
	nestedCalls?: NestedToolCalls;
	attachments?: TranscriptMessageAttachment[];
	timestamp: Date;
	title?: string;
	titleParts?: TranscriptMessageTitlePart[];
	meta?: string;
	state?: "running" | "success" | "error";
	// Notice severity. Notices without a level are pi-ui warnings.
	level?: "info" | "warning" | "error";
	format?: "pre" | "diff" | "code" | "output";
	/** An HTML page the agent rendered with render_html. */
	page?: { title: string; html: string };
};

export type TranscriptMessageOptions = Pick<
	TranscriptMessage,
	| "page"
	| "title"
	| "titleParts"
	| "meta"
	| "state"
	| "level"
	| "format"
	| "attachments"
	| "nestedCalls"
>;

export type TranscriptMessageInput = Omit<TranscriptMessage, "id">;

export type TranscriptEmptyHint = {
	keys: string;
	description: string;
};

export type TranscriptSnapshot = {
	messageSeq: number;
	activeAssistantId: string | undefined;
	activeThoughtId: string | undefined;
	transcriptMessages: TranscriptMessage[];
	visibleMessageStart: number;
	emptyChatHint: TranscriptEmptyHint;
	activityText: string | undefined;
	queuedSteeringMessages: string[];
	queuedFollowUpMessages: string[];
};

const initialVisibleMessageCount = 30;
const olderMessageBatchSize = 30;
const trimmedMessageLimit = 50;

/** Renderer-independent, authoritative transcript state. */
export type FinishedAssistantIds = {
	assistantId?: string;
	thoughtId?: string;
};

export class TranscriptState {
	private messageSeq = 0;
	private activeAssistantId: string | undefined;
	private activeThoughtId: string | undefined;
	private transcriptMessages: TranscriptMessage[] = [];
	private messageIndexById = new Map<string, number>();
	private cachedPromptHistory: readonly string[] | undefined;
	promptHistoryRevision = 0;
	private visibleMessageStart = 0;
	emptyChatHint: TranscriptEmptyHint;
	activityText: string | undefined;
	queuedSteeringMessages: string[] = [];
	queuedFollowUpMessages: string[] = [];

	constructor(emptyChatHint: TranscriptEmptyHint) {
		this.emptyChatHint = { ...emptyChatHint };
	}

	get hasOlderMessages(): boolean {
		return this.visibleMessageStart > 0;
	}

	get activeAssistantMessageId(): string | undefined {
		return this.activeAssistantId;
	}

	get activeThoughtMessageId(): string | undefined {
		return this.activeThoughtId;
	}

	get messages(): readonly TranscriptMessage[] {
		return this.transcriptMessages.slice(this.visibleMessageStart);
	}

	get allMessages(): readonly TranscriptMessage[] {
		return this.transcriptMessages;
	}

	get promptHistory(): readonly string[] {
		if (this.cachedPromptHistory) return this.cachedPromptHistory;
		const history: string[] = [];
		const messages = this.transcriptMessages;
		for (let index = messages.length - 1; index >= 0; index -= 1) {
			const message = messages[index];
			if (message.role !== "user") continue;
			const text = message.text.trim();
			if (!text || history.at(-1) === text) continue;
			history.push(text);
			if (history.length === 20) break;
		}
		this.cachedPromptHistory = history;
		return history;
	}

	getMessage(id: string): TranscriptMessage | undefined {
		const index = this.messageIndexById.get(id);
		return index === undefined ? undefined : this.transcriptMessages[index];
	}

	getMessageIndex(id: string): number | undefined {
		return this.messageIndexById.get(id);
	}

	/** Whether the message is inside the currently visible window. */
	isMessageVisible(id: string): boolean {
		const index = this.messageIndexById.get(id);
		return index !== undefined && index >= this.visibleMessageStart;
	}

	appendMessage(
		role: TranscriptMessageRole,
		text: string,
		options: TranscriptMessageOptions = {},
	): string {
		this.messageSeq += 1;
		const id = `m-${this.messageSeq}`;
		this.transcriptMessages.push({
			id,
			role,
			text,
			timestamp: new Date(),
			...options,
		});
		this.messageIndexById.set(id, this.transcriptMessages.length - 1);
		if (role === "user") this.invalidatePromptHistory();
		if (role === "assistant") this.activeAssistantId = id;
		if (role === "thought") this.activeThoughtId = id;
		return id;
	}

	updateMessage(id: string, patch: Partial<Omit<TranscriptMessage, "id">>): boolean {
		const message = this.getMessage(id);
		if (!message) return false;
		const wasUser = message.role === "user";
		Object.assign(message, patch);
		if (wasUser || message.role === "user") this.invalidatePromptHistory();
		return true;
	}

	/**
	 * Sets the streaming row to the provider's current text. pi streams snapshots, so
	 * repeated chunks or a retried attempt replace the row instead of extending it.
	 */
	syncStreamingText(role: "thought" | "assistant", text: string): string {
		const id = role === "thought" ? this.activeThoughtId : this.activeAssistantId;
		const message = id ? this.getMessage(id) : undefined;
		if (!message) return this.appendMessage(role, text);
		message.text = text;
		return message.id;
	}

	finishThought(): string | undefined {
		const thoughtId = this.activeThoughtId;
		this.activeThoughtId = undefined;
		if (thoughtId) {
			const message = this.getMessage(thoughtId);
			if (message && !message.meta) {
				const duration = formatElapsedSeconds(
					Date.now() - message.timestamp.getTime(),
					true,
				);
				if (duration) message.meta = duration;
			}
		}
		return thoughtId;
	}

	finishAssistant(): FinishedAssistantIds {
		const result = {
			assistantId: this.activeAssistantId,
			thoughtId: this.activeThoughtId,
		};
		this.activeAssistantId = undefined;
		this.activeThoughtId = undefined;
		return result;
	}

	setActivityText(activityText: string | undefined): void {
		this.activityText = activityText;
	}

	setQueuedMessages(steering: readonly string[], followUp: readonly string[]): void {
		this.queuedSteeringMessages = [...steering];
		this.queuedFollowUpMessages = [...followUp];
	}

	snapshot(): TranscriptSnapshot {
		return {
			messageSeq: this.messageSeq,
			activeAssistantId: this.activeAssistantId,
			activeThoughtId: this.activeThoughtId,
			transcriptMessages: this.transcriptMessages.map(cloneMessage),
			visibleMessageStart: this.visibleMessageStart,
			emptyChatHint: { ...this.emptyChatHint },
			activityText: this.activityText,
			queuedSteeringMessages: [...this.queuedSteeringMessages],
			queuedFollowUpMessages: [...this.queuedFollowUpMessages],
		};
	}

	restore(snapshot: TranscriptSnapshot): void {
		this.messageSeq = snapshot.messageSeq;
		this.activeAssistantId = snapshot.activeAssistantId;
		this.activeThoughtId = snapshot.activeThoughtId;
		this.transcriptMessages = snapshot.transcriptMessages.map(cloneMessage);
		this.invalidatePromptHistory();
		this.rebuildMessageIndex();
		this.visibleMessageStart = snapshot.visibleMessageStart;
		this.emptyChatHint = { ...snapshot.emptyChatHint };
		this.activityText = snapshot.activityText;
		this.queuedSteeringMessages = [...snapshot.queuedSteeringMessages];
		this.queuedFollowUpMessages = [...snapshot.queuedFollowUpMessages];
	}

	reset(emptyChatHint?: TranscriptEmptyHint): void {
		this.transcriptMessages = [];
		this.messageIndexById.clear();
		this.invalidatePromptHistory();
		this.visibleMessageStart = 0;
		this.activeAssistantId = undefined;
		this.activeThoughtId = undefined;
		if (emptyChatHint) this.emptyChatHint = { ...emptyChatHint };
	}

	replaceMessages(
		messages: readonly TranscriptMessageInput[],
		emptyChatHint?: TranscriptEmptyHint,
	): void {
		const previousLength = this.transcriptMessages.length;
		const previousHiddenCount = this.visibleMessageStart;
		this.activeAssistantId = undefined;
		this.activeThoughtId = undefined;
		if (emptyChatHint) this.emptyChatHint = { ...emptyChatHint };
		this.transcriptMessages = messages.map((message) => {
			this.messageSeq += 1;
			return { ...message, id: `m-${this.messageSeq}` };
		});
		this.invalidatePromptHistory();
		this.rebuildMessageIndex();
		const recentStart = Math.max(
			0,
			this.transcriptMessages.length - initialVisibleMessageCount,
		);
		// Keep the loaded window, but a shorter transcript must still show its recent page.
		this.visibleMessageStart =
			previousLength === 0
				? recentStart
				: Math.min(previousHiddenCount, recentStart);
	}

	showRecentMessages(): boolean {
		const nextStart = Math.max(
			0,
			this.transcriptMessages.length - initialVisibleMessageCount,
		);
		if (nextStart <= this.visibleMessageStart) return false;
		this.visibleMessageStart = nextStart;
		return true;
	}

	loadOlderMessages(): readonly TranscriptMessage[] {
		if (!this.hasOlderMessages) return [];
		const previousStart = this.visibleMessageStart;
		this.visibleMessageStart = Math.max(0, previousStart - olderMessageBatchSize);
		return this.transcriptMessages.slice(this.visibleMessageStart, previousStart);
	}

	trimOldMessages(firstId: string, throughId: string): readonly string[] {
		// A history load changes the first row. Never trim that newly loaded page.
		if (this.transcriptMessages[this.visibleMessageStart]?.id !== firstId) return [];
		const through = this.messageIndexById.get(throughId);
		if (
			through === undefined ||
			through < this.visibleMessageStart ||
			through >= this.transcriptMessages.length - trimmedMessageLimit
		)
			return [];
		const removed = this.transcriptMessages
			.slice(this.visibleMessageStart, through + 1)
			.map(({ id }) => id);
		this.visibleMessageStart = through + 1;
		return removed;
	}

	private invalidatePromptHistory(): void {
		this.cachedPromptHistory = undefined;
		this.promptHistoryRevision += 1;
	}

	private rebuildMessageIndex(): void {
		this.messageIndexById = new Map(
			this.transcriptMessages.map((message, index) => [message.id, index]),
		);
	}
}

function cloneMessage(message: TranscriptMessage): TranscriptMessage {
	return {
		...message,
		attachments: message.attachments?.map((attachment) => ({
			...attachment,
			image: attachment.image ? { ...attachment.image } : undefined,
			video: attachment.video ? { ...attachment.video } : undefined,
		})),
		nestedCalls: message.nestedCalls
			? structuredClone(message.nestedCalls)
			: undefined,
		timestamp: new Date(message.timestamp),
		titleParts: message.titleParts?.map((part) => ({ ...part })),
	};
}
