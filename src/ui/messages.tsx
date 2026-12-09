import { type ThemedToken, tokenStyle } from "@pierre/diffs";

import { htmlToolName } from "#src/agent/html-extension.ts";
import { providerErrorPresentation } from "#src/agent/provider-error-message.ts";
import { formatDuration, toolTitleParts } from "#src/agent/tool-presentation.ts";
import { authDialogAction } from "#src/commands/actions.ts";
import { keybindActions, keybindAria } from "#src/keybinds.ts";
import { codeThemeKey } from "#src/pierre-theme.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";
import type { AppKeybindHint, AppSessionSummary } from "#src/state/app-store.ts";
import type { TranscriptMessageTitlePart } from "#src/state/transcript-state.ts";
import {
	type CodeSnippet,
	codeSnippets,
	highlightArguments,
	highlightBash,
	highlightCodemode,
} from "#src/ui/bash-highlight.ts";
import { createHighlightPalette, encodeHighlightLines } from "#src/ui/code-highlights.ts";
import { DateTime } from "#src/ui/date-time.tsx";
import { Icon } from "#src/ui/icon.tsx";
import { ShortcutKbd } from "#src/ui/keyboard.tsx";
import { renderMarkdownStreaming } from "#src/ui/markdown.tsx";
import { BoundedCache } from "#src/ui/render-cache.ts";
import { type AppMessage, isSignalTool } from "#src/ui/render-state.ts";
import { SessionSubtitle } from "#src/ui/session-summary.tsx";
import { resumeSessionAction } from "#src/ui/session-transition.tsx";
import { loaderIcon, StatusIcon } from "#src/ui/status-icon.tsx";
import { syncHtml } from "#src/ui/sync-html.ts";
import { splitFileMentions } from "#src/utils/file-mentions.ts";
import { formatElapsedSeconds } from "#src/utils/format.ts";
import { asRecord, isString, type JsonValue } from "#src/utils/type-guards.ts";
import { existingMentionPath } from "#src/utils/workspace.ts";
import {
	attachmentFileExtension,
	attachmentFileIcons,
	attachmentFileKind,
} from "#static/app/attachment-file.js";

type InlineCodeResult = { html: string; palette: string };

const inlineCodeCache = new BoundedCache<string, InlineCodeResult>(500, {
	maxWeight: 8 * 1024 * 1024,
	weight: (key, value) => 2 * (key.length + value.html.length + value.palette.length),
});

// Matches the 18rem cap on .message-image. Both sides must agree or the
// reserved box and the rendered box differ and the image shifts on load.
const imageDisplayMaxHeight = 288;

/** Display box for a chat image: cap height, let max-width handle width. */
function displayImageSize(width?: number, height?: number) {
	if (width === undefined || height === undefined) return undefined;
	const scale = height > imageDisplayMaxHeight ? imageDisplayMaxHeight / height : 1;
	return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

export type MessageRenderOptions = {
	thinkingHidden?: boolean;
	minimalMode?: boolean;
	agentActive?: boolean;
	workspacePath?: string;
};

export function renderMessages(
	messages: readonly AppMessage[],
	emptyHint: AppKeybindHint,
	hasOlderMessages = false,
	sessions: readonly AppSessionSummary[] = [],
	authenticated = true,
	sessionCatalogLoading = false,
	compactTools = false,
	options: MessageRenderOptions = {},
): string {
	return syncHtml(
		<main
			id="messages"
			class={messages.length === 0 ? "messages-empty" : undefined}
			data-compact-tools={compactTools}
			data-class:messages-loading="$_sessionSwitching || $_sessionTransitionStatus === 'loading'"
			data-attr:aria-busy="$_sessionSwitching || $_sessionTransitionStatus === 'loading' ? 'true' : 'false'"
			aria-live="polite"
			aria-keyshortcuts={keybindAria("focus-conversation")}
			tabindex="-1"
			data-init="window.piUi.messageScroll.bindResize()"
			data-preserve-attr="style"
			data-indicator:_history-trimming
			data-on:pi-ui-trim={`if (!$_historyLoading && !$_historyTrimming && $_sessionTransitionStatus !== 'loading') {
				@post('${endpoints.messagesTrim}', { payload: evt.detail, retry: 'never' });
			}`}
			data-on:keydown__window={keybindActions(
				[
					"toggle-thinking",
					`@post('${endpoints.thinkingVisibilityToggle}', { payload: {}, retry: 'never' });`,
				],
				["focus-conversation", "el.focus({ preventScroll: true });"],
			)}
		>
			<div class="messages-stack">
				<div id="message-list">
					<div
						class="older-messages-loading"
						data-show="$_historyLoading"
						style="display: none"
					>
						{loaderIcon("Loading older messages")}
					</div>
					{renderOlderMessagesTrigger(hasOlderMessages)}
					{messages.length === 0
						? renderEmptyMessages(
								emptyHint,
								sessions.slice(0, 3),
								authenticated,
								sessionCatalogLoading,
							)
						: messages.map((message) =>
								renderMessage(message, compactTools, options),
							)}
				</div>

				{messages.length > 0 && (
					<div
						id="messages-prompt-spacer"
						class="messages-prompt-spacer"
						data-preserve-attr="style"
						aria-hidden="true"
					/>
				)}
			</div>
		</main>,
	);
}

export function renderOlderMessagesTrigger(active: boolean): string {
	const loadOlder = `if (!$_historyLoading && !$_sessionSwitching && $_sessionTransitionStatus !== 'loading') { @post('${endpoints.messagesOlder}', { payload: {}, retry: 'never' }) }`;
	return syncHtml(
		<div
			id="older-messages-trigger"
			data-active={active && "1"}
			data-indicator:_history-loading
			data-on:pi-ui-older={active && loadOlder}
			hidden
			aria-hidden="true"
		/>,
	);
}

function renderEmptyMessages(
	emptyHint: AppKeybindHint,
	sessions: readonly AppSessionSummary[],
	authenticated: boolean,
	sessionCatalogLoading: boolean,
) {
	return (
		<div class="messages-empty-state">
			<div class="messages-empty-content">
				<p class="messages-empty-title">What can I help with?</p>
				<p class="messages-empty-hint" data-keybind-hint>
					<ShortcutKbd shortcut={emptyHint.keys} />
					<span safe>{emptyHint.description}</span>
				</p>
				{!authenticated ? (
					<p class="messages-empty-login">
						<button
							type="button"
							class="btn messages-login-button"
							data-variant="link"
							data-on:click={authDialogAction("login")}
						>
							/login
						</button>{" "}
						to connect a provider and start chatting
					</p>
				) : (
					(sessionCatalogLoading || sessions.length > 0) && (
						<div class="recent-sessions">
							<p class="recent-sessions-heading">Recent sessions</p>
							{sessionCatalogLoading && sessions.length === 0 ? (
								<div
									class="recent-sessions-loading"
									role="status"
									aria-label="Loading recent sessions"
								>
									{loaderIcon()}
								</div>
							) : (
								<div class="recent-sessions-list">
									{sessions.map((session, index) =>
										renderRecentSession(session, index),
									)}
								</div>
							)}
						</div>
					)
				)}
			</div>
		</div>
	);
}

function renderRecentSession(session: AppSessionSummary, index: number) {
	const shortcut = `ctrl ${index + 1}`;
	return (
		<button
			type="button"
			class="recent-session"
			data-attr:disabled="$_sessionTransitionStatus === 'loading'"
			data-on:click={resumeSessionAction(session.path)}
			data-indicator:_session-switching
		>
			<span class="recent-session-main">
				<span class="recent-session-title" safe>
					{session.title}
				</span>
				<SessionSubtitle session={session} class="recent-session-subtitle" />
			</span>
			<span class="recent-session-meta">
				<DateTime dateTime={session.modifiedAt} label={session.modified} />
				<ShortcutKbd shortcut={shortcut} />
			</span>
		</button>
	);
}

function renderPreOutput(text: string) {
	return (
		<div class="tool-output-surface tool-pre-output">
			<pre class="tool-pre">
				<code safe>{text}</code>
			</pre>
		</div>
	);
}

function renderDiffOutput(message: AppMessage) {
	return (
		<div class="diff-output tool-output-surface tool-rendered-output">
			{message.renderedHtml ??
				renderPendingToolOutput(
					stripDiffMetadata(message.text),
					"tool-output-diff-padding",
				)}
		</div>
	);
}

function renderCodeOutput(message: AppMessage) {
	return (
		<div class="code-output tool-output-surface tool-rendered-output">
			{message.renderedHtml ?? renderPendingCodeOutput(message.text)}
		</div>
	);
}

function renderPlainOutput(message: AppMessage) {
	return (
		<div
			class="tool-output tool-output-surface tool-plain-output"
			data-error={message.state === "error" || undefined}
		>
			{renderPendingToolOutput(message.text, "tool-output-padding")}
		</div>
	);
}

function renderPendingCodeOutput(text: string) {
	const rendered = renderInlineCode(text);
	return (
		<pre class="tool-pending-output tool-pending-code">
			<code data-hl-palette={rendered.palette || undefined}>{rendered.html}</code>
		</pre>
	);
}

function renderPendingToolOutput(text: string, paddingClass: string) {
	return (
		<pre class={["tool-pending-output", paddingClass]}>
			<code safe>{text}</code>
		</pre>
	);
}

function stripDiffMetadata(text: string): string {
	return text
		.split("\n")
		.filter(
			(line) =>
				!line.startsWith("--- ") &&
				!line.startsWith("+++ ") &&
				!line.startsWith("@@ "),
		)
		.join("\n");
}

function renderToolTitle(
	title: string,
	parts: TranscriptMessageTitlePart[] | undefined,
	snippets: CodeSnippet[] = [],
) {
	if (!parts?.length) return <span safe>{title}</span>;
	if (parts[0]?.text === "$ " && parts[1]?.highlight === "bash") {
		return (
			<span class="tool-command-title">
				<span class="tool-command-prompt" safe>
					{parts[0].text.trimEnd()}
				</span>
				<span class="tool-command-content">
					{renderToolTitlePart(
						parts[1],
						1,
						parts
							.slice(2)
							.map((part, index) => renderToolTitlePart(part, index + 2))
							.join(""),
					)}
				</span>
			</span>
		);
	}
	return (
		<>{parts.map((part, index) => renderToolTitlePart(part, index, "", snippets))}</>
	);
}

function renderToolTitlePart(
	part: TranscriptMessageTitlePart,
	index: number,
	suffix = "",
	snippets: CodeSnippet[] = [],
) {
	if (!part.highlight) {
		return (
			<span class={toolTitlePartClass(part, index)} safe>
				{part.text}
			</span>
		);
	}
	const rendered = renderInlineCode(
		part.highlight === "javascript" ? part.text.trimEnd() : part.text,
		suffix,
		part.highlight,
		snippets,
	);
	return (
		<span
			class={toolTitlePartClass(part, index)}
			data-hl-palette={rendered.palette || undefined}
		>
			{rendered.html}
		</span>
	);
}

function renderInlineCode(
	command: string,
	suffix = "",
	language = "bash",
	snippets: CodeSnippet[] = [],
): InlineCodeResult {
	const hintsKey = snippets
		.map(({ field, language, value }) => `${field}:${language}:${Bun.hash(value)}`)
		.join("\0");
	const cacheKey = `${codeThemeKey()}\0${language}\0${command}\0${suffix}\0${hintsKey}`;
	const cached = inlineCodeCache.get(cacheKey);
	if (cached !== undefined) return cached;

	try {
		const result =
			language === "bash"
				? highlightBash(command, { format: true })
				: language === "yaml"
					? highlightArguments(command)
					: highlightCodemode(command, snippets);
		if (!result) return { html: Bun.escapeHTML(command) + suffix, palette: "" };
		const palette = createHighlightPalette();
		const html = result.tokens
			.map((line, index) => {
				const indent = lineIndentWidth(line);
				const indentStyle =
					indent > 0
						? ` style="padding-inline-start:${indent + 2}ch;text-indent:-${indent + 2}ch"`
						: "";
				const { text, runs } = encodeHighlightLines(
					[line],
					palette,
					(token) => tokenStyle(token, true) ?? "",
				);
				const hlAttr = runs ? ` data-hl="${runs}"` : "";
				return `<span class="shell-line"${indentStyle}${hlAttr}>${Bun.escapeHTML(text)}${index === result.tokens.length - 1 ? suffix : ""}</span>`;
			})
			.join("\n");
		const entry = { html, palette: palette.styles.join("|") };
		inlineCodeCache.set(cacheKey, entry);
		return entry;
	} catch {
		return { html: Bun.escapeHTML(command) + suffix, palette: "" };
	}
}

function lineIndentWidth(line: readonly ThemedToken[]): number {
	let width = 0;
	for (const token of line) {
		for (let index = 0; index < token.content.length; index += 1) {
			const ch = token.content[index];
			if (ch === " ") width += 1;
			else if (ch === "\t") width += 4;
			else return width;
		}
	}
	return width;
}

function renderUserFileAttachment(
	attachment: NonNullable<AppMessage["attachments"]>[number],
) {
	const extension = attachmentFileExtension(attachment.name);
	const kind = attachmentFileKind(attachment.name, attachment.mimeType);
	const content = (
		<>
			<span class="fine-print message-file-icon">
				<AttachmentFileIcon kind={kind} />
				{extension && (
					<span class="message-file-extension" safe>
						{extension}
					</span>
				)}
			</span>
			<span class="message-file-content">
				<span class="message-file-name" safe>
					{attachment.name}
				</span>
				<span class="fine-print message-file-kind">{kind}</span>
			</span>
		</>
	);
	return attachment.path ? (
		<a
			class="message-file message-file-link"
			href="#"
			data-pi-file-path={attachment.path}
		>
			{content}
		</a>
	) : (
		<div class="message-file">{content}</div>
	);
}

type AttachmentFileKind = keyof typeof attachmentFileIcons;

function AttachmentFileIcon(props: { kind: AttachmentFileKind }) {
	const icon = attachmentFileIcons[props.kind];
	return (
		<Icon>
			<>
				{icon.paths.map((path) => (
					<path d={path} />
				))}
				{"circle" in icon && <circle {...icon.circle} />}
			</>
		</Icon>
	);
}

function toolTitlePartClass(part: TranscriptMessageTitlePart, index: number): string {
	const classes = [];
	if (index === 0 && !part.mono) classes.push("tool-title-gap");
	if (part.mono) classes.push("tool-title-mono");
	if (part.highlight) classes.push(`tool-title-${part.highlight}`);
	if (part.inline) classes.push("tool-title-inline");
	if (part.tone === "accent") classes.push("tool-title-accent");
	if (part.tone === "warning") classes.push("warning-foreground");
	if (part.tone === "muted") classes.push("tool-title-muted");
	return classes.join(" ");
}

export function renderFileMentionText(text: string, workspacePath?: string): string {
	if (!workspacePath || !text.includes("@")) return Bun.escapeHTML(text);
	return splitFileMentions(text, (path) => existingMentionPath(path, workspacePath))
		.map((segment) =>
			segment.type === "file"
				? syncHtml(
						<a
							class="file-mention-link"
							href="#"
							data-pi-file-path={segment.path}
							safe
						>
							{segment.text}
						</a>,
					)
				: Bun.escapeHTML(segment.text),
		)
		.join("");
}

function renderPlainTextLinks(text: string): string {
	const parts = text.split(/(https?:\/\/\S+)/gu);
	return syncHtml(
		<>
			{parts.filter(Boolean).map((part) =>
				part.startsWith("http://") || part.startsWith("https://") ? (
					<a
						class="message-link"
						href={part}
						target="_blank"
						rel="noreferrer"
						safe
					>
						{part}
					</a>
				) : (
					<span safe>{part}</span>
				),
			)}
		</>,
	);
}

export function renderMessage(
	message: AppMessage,
	compactTools = false,
	options: MessageRenderOptions = {},
): string {
	if (message.role === "user") return renderUserMessage(message, options.workspacePath);
	if (message.role === "assistant" || message.role === "thought") {
		return renderNarrativeMessage(message, options);
	}
	if (message.role === "system" || message.role === "notice") {
		return renderSystemMessage(message);
	}
	if (
		message.role === "compaction" ||
		message.role === "summary" ||
		message.role === "skill"
	) {
		return renderContextMessage(message);
	}
	if (message.page && message.pageUrl)
		return renderPageMessage(message, message.pageUrl);
	return renderToolMessage(message, compactTools, options);
}

function renderImageAttachments(
	attachments: AppMessage["attachments"],
	className?: string,
) {
	const images = attachments?.filter((attachment) => attachment.image) ?? [];
	if (!images.length) return "";
	return (
		<div class={["message-attachments", className]}>
			{images.map((attachment, index) => renderImageAttachment(attachment, index))}
		</div>
	);
}

function renderImageAttachment(
	attachment: NonNullable<AppMessage["attachments"]>[number],
	index: number,
) {
	const image = attachment.image!;
	const full = image.url ?? `data:${image.mimeType};base64,${image.data}`;
	// Thumbnails only exist for store URLs; data URLs and animated GIFs load
	// as-is (still lazy). Width/height reserve the box before bytes arrive.
	const thumb =
		image.url && image.mimeType !== "image/gif" ? `${image.url}&thumb=1` : undefined;
	const src = thumb ?? full;
	const alt = attachment.name || `Attached image ${index + 1}`;
	// Reserve the exact displayed box so decode cannot shift layout. The
	// browser honors max-width before load, so a narrow container shrinks the
	// reserved box the same way it shrinks the image.
	const size = displayImageSize(image.width, image.height);
	const content = (
		<img
			class="message-image"
			src={src}
			alt={alt}
			loading="lazy"
			decoding="async"
			width={size?.width}
			height={size?.height}
			data-full-width={image.width}
			data-full-height={image.height}
		/>
	);
	return image.url ? (
		<a class="message-image-frame" href={full}>
			{content}
		</a>
	) : (
		<button type="button" class="message-image-frame" aria-label={`View ${alt}`}>
			{content}
		</button>
	);
}

function renderUserMediaAttachments(attachments: AppMessage["attachments"]): string {
	const media =
		attachments?.filter((attachment) => attachment.image || attachment.video) ?? [];
	if (!media.length) return "";
	return syncHtml(
		<div class="message-attachments">
			{media.map((attachment, index) =>
				attachment.image
					? renderImageAttachment(attachment, index)
					: renderVideoAttachment(attachment),
			)}
		</div>,
	);
}

function renderVideoAttachment(
	attachment: NonNullable<AppMessage["attachments"]>[number],
) {
	const video = attachment.video!;
	return (
		<div class="message-video-frame">
			<video
				class="message-video"
				src={video.url}
				controls
				playsinline
				preload="metadata"
				aria-label={attachment.name}
			/>
		</div>
	);
}

function renderUserMessage(message: AppMessage, workspacePath?: string): string {
	const fileAttachments =
		message.attachments?.filter(
			(attachment) => !attachment.image && !attachment.video,
		) ?? [];
	return syncHtml(
		<article
			class="message message-user"
			id={`message-${message.id}`}
			data-enter={message.entering}
		>
			{renderUserMediaAttachments(message.attachments)}
			{fileAttachments.length ? (
				<div class="message-attachments">
					{fileAttachments.map(renderUserFileAttachment)}
				</div>
			) : (
				""
			)}
			{message.text && (
				<p class="message-user-text">
					{renderFileMentionText(message.text, workspacePath)}
				</p>
			)}
		</article>,
	);
}

function toggleMessageExpandAction(id: string): string {
	return `@post('${endpoints.messagesToggleExpand}', { payload: { messageId: ${JSON.stringify(id)} }, retry: 'never' })`;
}

function thoughtPreview(text: string): string | undefined {
	for (let start = 0; start < text.length;) {
		const end = text.indexOf("\n", start);
		const lineEnd = end === -1 ? text.length : end;
		const line = text
			.slice(start, lineEnd)
			.trim()
			.replace(/^[#>*\-`\s]+/, "")
			.replace(/\s+/g, " ")
			.trim();
		if (line) {
			const clipped = line.match(/^[\s\S]{0,80}/u)?.[0] ?? "";
			return clipped === line ? line : `${clipped}…`;
		}
		start = lineEnd + 1;
	}
	return undefined;
}

function formatActivitySummaryLabel(
	summary: NonNullable<AppMessage["activitySummary"]>,
): string {
	if (summary.stepCount > 0) {
		return `completed ${summary.stepCount} ${summary.stepCount === 1 ? "step" : "steps"} in ${summary.duration}`;
	}
	return summary.duration ? `thought for ${summary.duration}` : "thought";
}

function renderElapsedMeta(timestamp: Date, className: string) {
	return (
		<span
			class={className}
			data-elapsed-start={String(timestamp.getTime())}
			data-init="window.piUi.elapsed.track(el)"
		>
			{formatElapsedSeconds(Math.max(0, Date.now() - timestamp.getTime()))}
		</span>
	);
}

function renderMinimalActivityRow(
	message: AppMessage,
	props: {
		className: string;
		live: boolean;
		state: "running" | "success" | "error" | "thought";
		label: string;
		step?: number;
		content: JSX.Element | string;
		settledMeta?: string;
	},
): string {
	const startedAt = message.activityStartedAt ?? message.timestamp;
	const settled =
		props.settledMeta ??
		(message.activityStartedAt
			? formatElapsedSeconds(
					Math.max(0, message.timestamp.getTime() - startedAt.getTime()),
					true,
				) || message.meta
			: message.meta);
	return syncHtml(
		<article
			class={props.className}
			id={`message-${message.id}`}
			data-enter={message.entering}
		>
			<StatusIcon
				class="tool-state-dot"
				state={props.live ? "running" : props.state}
				label={props.label}
			/>
			<div class="tool-row-header tool-row-static minimal-live-row minimal-activity">
				<span class="tool-row-main">
					<span class="tool-title-compact-content minimal-activity-label">
						{props.step && props.step > 0 ? (
							<span class="minimal-step-prefix">step {props.step} · </span>
						) : (
							""
						)}
						{props.content}
					</span>
				</span>
				{props.live
					? renderElapsedMeta(startedAt, "tool-meta")
					: settled && (
							<span class="tool-meta" safe>
								{settled}
							</span>
						)}
			</div>
		</article>,
	);
}

function renderNarrativeMessage(
	message: AppMessage,
	options: MessageRenderOptions = {},
): string {
	if (message.role === "thought") {
		const thoughtState = message.streaming ? "running" : "thought";
		const isMinimalRow = Boolean(options.minimalMode) && !message.minimalExpanded;
		if (isMinimalRow) {
			const live = Boolean(options.agentActive) || Boolean(message.streaming);
			return renderMinimalActivityRow(message, {
				className:
					"message message-narrative message-thought tool-timeline-item thought-foreground",
				live,
				state: "thought",
				label: live ? "Thinking" : "Thought",
				step:
					message.activityStep && message.activityStep > 0
						? message.activityStep + 1
						: undefined,
				content: live ? "thinking…" : "thought",
				settledMeta: message.thoughtDuration,
			});
		}
		const content =
			message.renderedHtml ??
			renderMarkdownStreaming(message.text, {
				workspacePath: options.workspacePath,
			});
		const isCollapsible =
			Boolean(options.thinkingHidden) ||
			(Boolean(options.minimalMode) && Boolean(message.minimalExpanded));
		if (isCollapsible) {
			const preview = thoughtPreview(message.text);
			return syncHtml(
				<article
					class={[
						"message message-narrative message-thought message-context tool-timeline-item thought-foreground",
						message.minimalExpanded && "minimal-turn-expanded",
					]}
					id={`message-${message.id}`}
					data-enter={message.entering}
				>
					<details
						class="context-details thought-details"
						data-preserve-attr="open"
					>
						<summary class="context-summary thought-summary">
							<StatusIcon
								class="tool-state-dot"
								state={thoughtState}
								label={message.streaming ? "Thinking" : "Thought"}
							/>
							<span class="tool-row-main thought-summary-main">
								<span class="thought-summary-title">
									<span class="thought-summary-label">thought</span>
									{preview && (
										<span class="thought-preview" safe>
											{preview}
										</span>
									)}
								</span>
								<span class="context-chevron tool-row-chevron">
									<Icon name="chevron-right" />
								</span>
							</span>
							{message.streaming
								? renderElapsedMeta(message.timestamp, "tool-meta")
								: message.thoughtDuration && (
										<span class="tool-meta" safe>
											{message.thoughtDuration}
										</span>
									)}
						</summary>
						<div class="thought-details-content">
							<div class="markdown-content" data-ignore>
								{content}
							</div>
						</div>
					</details>
				</article>,
			);
		}
		return syncHtml(
			<article
				class="message message-narrative message-thought tool-timeline-item thought-foreground"
				id={`message-${message.id}`}
				data-enter={message.entering}
			>
				<StatusIcon
					class="tool-state-dot"
					state={thoughtState}
					label={message.streaming ? "Thinking" : "Thought"}
				/>
				<div class="thought-content">
					<div
						class="markdown-content"
						data-ignore
						data-streaming={message.streaming || undefined}
					>
						{content}
					</div>
				</div>
			</article>,
		);
	}
	const content =
		message.renderedHtml ??
		renderMarkdownStreaming(message.text, {
			workspacePath: options.workspacePath,
		});
	return syncHtml(
		<article
			class="message message-narrative message-assistant"
			id={`message-${message.id}`}
			data-enter={message.entering}
		>
			{message.activitySummary && (
				<button
					type="button"
					class="activity-summary tool-timeline-item minimal-activity"
					aria-expanded={message.activitySummary.expanded ? "true" : "false"}
					data-on:click={toggleMessageExpandAction(message.id)}
				>
					<StatusIcon
						class="tool-state-dot"
						state="success"
						label="Completed"
					/>
					<span class="tool-row-main">
						<span class="minimal-activity-label">
							{formatActivitySummaryLabel(message.activitySummary)}
						</span>
						<span class="context-chevron tool-row-chevron">
							<Icon name="chevron-right" />
						</span>
					</span>
				</button>
			)}
			<div
				class="markdown-content"
				data-ignore
				data-streaming={message.streaming || undefined}
			>
				{content}
			</div>
		</article>,
	);
}

export function renderStreamingPendingSlot(id: string, pendingHtml: string): string {
	return syncHtml(
		<div id={`message-${id}-pending`} class="markdown-stream-pending">
			{pendingHtml}
		</div>,
	);
}

const noticeLabels = { info: "Info: ", warning: "Warning: ", error: "Error: " };

function renderSystemMessage(message: AppMessage): string {
	if (message.state === "error") return renderErrorMessage(message);
	const hasStatus = message.role === "notice";
	const level = message.level ?? "warning";
	return syncHtml(
		<article
			class={[
				"message message-narrative message-system-row",
				hasStatus && "message-status-row tool-timeline-item",
				hasStatus ? "message-notice" : "message-system message-muted",
			]}
			id={`message-${message.id}`}
			role={hasStatus ? "status" : undefined}
			data-enter={message.entering}
		>
			{hasStatus && <StatusIcon class="tool-state-dot" state={level} />}
			<p class={["message-system-text", hasStatus && "tool-header"]}>
				<span class={hasStatus ? "tool-title" : undefined}>
					{hasStatus && <span class="sr-only">{noticeLabels[level]}</span>}
					{message.title ? (
						<>
							<span safe>{message.title}</span>
							<span class="context-meta">
								{renderPlainTextLinks(message.text)}
							</span>
						</>
					) : (
						renderPlainTextLinks(message.text)
					)}
				</span>
			</p>
		</article>,
	);
}

function renderErrorMessage(message: AppMessage): string {
	const { summary, details } = providerErrorPresentation(message.text);
	return syncHtml(
		<article
			class="message message-narrative message-system message-system-row message-status-row tool-timeline-item"
			id={`message-${message.id}`}
			role="alert"
			data-enter={message.entering}
		>
			<details class="context-details" data-preserve-attr="open">
				<summary class="context-summary">
					<StatusIcon class="tool-state-dot" state="error" />
					<span class="context-title">
						error
						<span class="context-meta" safe>
							{summary}
						</span>
					</span>
					<span class="context-chevron">
						<Icon name="chevron-right" />
					</span>
				</summary>
				{renderPreOutput(details)}
			</details>
		</article>,
	);
}

function renderContextMessage(message: AppMessage): string {
	const label =
		message.role === "compaction"
			? "compaction"
			: message.role === "summary"
				? "summarize"
				: "skill";
	return syncHtml(
		<article
			class={[
				"message message-context tool-timeline-item",
				message.role === "compaction"
					? "message-compaction"
					: message.role === "skill"
						? "message-skill"
						: undefined,
			]}
			id={`message-${message.id}`}
			data-enter={message.entering}
		>
			<details class="context-details" data-preserve-attr="open">
				<summary class="context-summary">
					<StatusIcon class="tool-state-dot" state="success" />
					<span class="context-title">
						<span safe>{label}</span>
						{message.meta && (
							<span class="context-meta" safe>
								{message.meta}
							</span>
						)}
					</span>
					<span class="context-chevron">
						<Icon name="chevron-right" />
					</span>
				</summary>
				<div class="tool-output-surface context-output">
					<div class="markdown-content" data-ignore>
						<div>
							{message.renderedHtml ??
								renderMarkdownStreaming(message.text)}
						</div>
					</div>
				</div>
			</details>
		</article>,
	);
}

/** A finished render_html call shows only its page, like any other reply content. */
function renderPageMessage(message: AppMessage, pageUrl: string): string {
	return syncHtml(
		<article
			class="message message-narrative message-page"
			id={`message-${message.id}`}
			data-enter={message.entering}
		>
			<iframe
				id={`page-${message.id}`}
				class="html-page"
				src={pageUrl}
				title={message.page?.title ?? "HTML"}
				sandbox="allow-scripts allow-forms"
				allow="fullscreen"
				referrerpolicy="no-referrer"
				loading="lazy"
				data-ignore-morph
			></iframe>
		</article>,
	);
}

function renderToolOutput(message: AppMessage) {
	if (!message.text.trim()) return "";
	if (message.format === "diff") return renderDiffOutput(message);
	if (message.format === "code") return renderCodeOutput(message);
	if (message.format === "output") return renderPlainOutput(message);
	return renderPreOutput(message.text);
}

type ToolMessageStatus = {
	state: "running" | "error" | "success";
	label: "Running" | "Failed" | "Completed";
};

function toolMessageStatus(message: AppMessage): ToolMessageStatus {
	if (message.state === "running") return { state: "running", label: "Running" };
	if (message.state === "error") return { state: "error", label: "Failed" };
	return { state: "success", label: "Completed" };
}

function nestedEditDiffCounts(args: JsonValue | undefined): string | undefined {
	const root = asRecord(args);
	if (!root) return undefined;
	const edits = Array.isArray(root.edits)
		? root.edits
		: isString(root.oldText) && isString(root.newText)
			? [{ oldText: root.oldText, newText: root.newText }]
			: undefined;
	if (!edits?.length) return undefined;
	let additions = 0;
	let deletions = 0;
	for (const entry of edits) {
		const record = asRecord(entry);
		if (!record || !isString(record.oldText) || !isString(record.newText)) {
			continue;
		}
		const oldLines = record.oldText.split("\n");
		const newLines = record.newText.split("\n");
		let start = 0;
		while (
			start < oldLines.length &&
			start < newLines.length &&
			oldLines[start] === newLines[start]
		) {
			start += 1;
		}
		let oldEnd = oldLines.length;
		let newEnd = newLines.length;
		while (
			oldEnd > start &&
			newEnd > start &&
			oldLines[oldEnd - 1] === newLines[newEnd - 1]
		) {
			oldEnd -= 1;
			newEnd -= 1;
		}
		deletions += oldEnd - start;
		additions += newEnd - start;
	}
	const parts: string[] = [];
	if (additions > 0) parts.push(`+${additions}`);
	if (deletions > 0) parts.push(`-${deletions}`);
	return parts.length ? parts.join(" ") : undefined;
}

function renderNestedToolCalls(message: AppMessage, compactTools = false) {
	const nested = message.nestedCalls;
	if (!nested?.calls.length) return "";
	const visibleCalls = nested.calls.filter(
		(call) => !(call.name === htmlToolName && call.status === "ok"),
	);
	const showIncomplete =
		!nested.complete &&
		(visibleCalls.length === nested.calls.length ||
			visibleCalls.some(
				(call) =>
					call.status === "unfinished" || call.argumentsBytes !== undefined,
			));
	if (!visibleCalls.length && !showIncomplete) return "";
	return (
		<div class="nested-tool-calls" aria-label="Nested tool calls">
			{visibleCalls.map((call) => {
				const nestedId = `${message.id}-${call.id}`;
				const isErr =
					call.status === "error" ||
					(call.status === "unfinished" && message.state !== "running");
				const text =
					call.error ??
					(call.argumentsBytes !== undefined
						? `arguments omitted: ${call.argumentsBytes} bytes`
						: "");
				const explicit = message.expandedNestedCallIds?.includes(nestedId);
				const compactMeta =
					call.name === "edit" && call.status === "ok"
						? nestedEditDiffCounts(call.arguments)
						: undefined;
				return renderToolMessage(
					{
						id: nestedId,
						toolExpanded:
							explicit !== undefined && explicit
								? true
								: isErr && Boolean(text),
						role: "tool",
						timestamp: message.timestamp,
						title: call.name,
						titleParts: toolTitleParts(call.name, call.arguments ?? {}),
						state:
							call.status === "ok"
								? "success"
								: call.status === "unfinished" &&
									  message.state === "running"
									? "running"
									: "error",
						text,
						format: "output",
						compactMeta,
						meta:
							call.status === "unfinished" && message.state !== "running"
								? "unfinished"
								: call.durationMs !== undefined
									? formatDuration(call.durationMs)
									: undefined,
					},
					compactTools,
				);
			})}
			{showIncomplete && (
				<p class="fine-print">Nested call record is incomplete.</p>
			)}
		</div>
	);
}

// Compact rows show one line, not a clipped copy of the full syntax tree.
function compactToolTitlePart(part: TranscriptMessageTitlePart) {
	const source = part.highlight ? part.text.trim() : part.text;
	const firstLine = source.split(/[\r\n\u2028\u2029]/, 1)[0] ?? "";
	const preview = firstLine.match(/^[\s\S]{0,256}/u)?.[0] ?? "";
	const truncated = preview !== source;
	return {
		part: { ...part, text: preview + (truncated ? "…" : "") },
		truncated,
	};
}

function isBlockInputPart(part: TranscriptMessageTitlePart): boolean {
	return part.highlight === "javascript" || (part.highlight === "yaml" && !part.inline);
}

function nestedCallsSummaryParts(
	message: AppMessage,
): TranscriptMessageTitlePart[] | undefined {
	const calls = message.nestedCalls?.calls.filter(
		(call) => !(call.name === htmlToolName && call.status === "ok"),
	);
	if (!calls?.length) return undefined;
	const summaryParts: TranscriptMessageTitlePart[] = [];
	for (const [callIndex, call] of calls.slice(0, 3).entries()) {
		const raw = toolTitleParts(call.name, call.arguments ?? {});
		if (!raw.length) continue;
		if (callIndex > 0) {
			summaryParts.push({ text: " · ", tone: "muted", mono: true });
		}
		let remaining = 48;
		for (const [partIndex, part] of raw.entries()) {
			if (remaining <= 0) break;
			const compacted = compactToolTitlePart(part).part;
			const needsSpace =
				partIndex > 0 &&
				!compacted.text.startsWith(" ") &&
				!compacted.text.startsWith(":") &&
				!raw[partIndex - 1]?.text.endsWith(" ");
			if (needsSpace) {
				summaryParts.push({ text: " ", mono: true });
				remaining -= 1;
			}
			if (remaining <= 0) break;
			const text =
				compacted.text.length > remaining
					? `${compacted.text.slice(0, Math.max(1, remaining - 1))}…`
					: compacted.text;
			remaining -= text.length;
			summaryParts.push({
				...compacted,
				text,
				mono: true,
			});
		}
	}
	if (!summaryParts.length) return undefined;
	if (calls.length > 3) {
		summaryParts.push({
			text: ` +${calls.length - 3}`,
			tone: "muted",
			mono: true,
		});
	}
	return summaryParts;
}

function isDefaultExpandedTool(message: AppMessage, compactTools: boolean): boolean {
	if (message.toolExpanded !== undefined) return message.toolExpanded;
	return compactTools ? message.state === "error" : isSignalTool(message);
}

function renderMetaSegment(segment: string) {
	if (/^\+\d+(?: -\d+)?$|^-\d+$/.test(segment)) {
		const tokens = segment.split(" ");
		return (
			<span class="tool-meta-diff">
				{tokens.map((token, index) => (
					<>
						{index > 0 ? " " : ""}
						<span
							class={
								token.startsWith("+") ? "tool-meta-add" : "tool-meta-del"
							}
							safe
						>
							{token}
						</span>
					</>
				))}
			</span>
		);
	}
	if (/^\d+ failed$/.test(segment)) {
		return (
			<span class="tool-meta-error" safe>
				{segment}
			</span>
		);
	}
	return <span safe>{segment}</span>;
}

function renderToolMeta(message: AppMessage, expanded: boolean) {
	if (message.state === "running") {
		return (
			<span class="tool-meta">
				{message.meta && <span safe>{message.meta}</span>}
				{renderElapsedMeta(message.timestamp, "tool-elapsed")}
			</span>
		);
	}
	if (expanded || !message.compactMeta) {
		return message.meta ? (
			<span class="tool-meta" safe>
				{message.meta}
			</span>
		) : (
			""
		);
	}
	const segments = [
		...message.compactMeta.split(" · "),
		...(message.meta ? [message.meta] : []),
	];
	return (
		<span class="tool-meta">
			{segments.map((segment, index) => (
				<>
					{index > 0 ? " · " : ""}
					{renderMetaSegment(segment)}
				</>
			))}
		</span>
	);
}

function resolveToolHeaderParts(
	message: AppMessage,
	options: { compactTools: boolean; expanded: boolean; hasBlockInput: boolean },
) {
	const rawParts = message.titleParts;
	if (!rawParts?.length) return { parts: rawParts, truncated: false };
	const { compactTools, expanded, hasBlockInput } = options;
	if (expanded) {
		return {
			parts: hasBlockInput
				? rawParts.filter((part) => !isBlockInputPart(part))
				: rawParts,
			truncated: false,
		};
	}
	if (hasBlockInput) {
		const hasNested = Boolean(message.nestedCalls?.calls.length);
		if (!compactTools && (hasNested || message.state === "running")) {
			return {
				parts: rawParts.filter((part) => !isBlockInputPart(part)),
				truncated: true,
			};
		}
		const summaryParts = nestedCallsSummaryParts(message);
		if (summaryParts) {
			return { parts: [rawParts[0]!, ...summaryParts], truncated: true };
		}
	} else if (!compactTools) {
		return { parts: rawParts, truncated: false };
	}
	const compacted = rawParts.map(compactToolTitlePart);
	return {
		parts: compacted.map((entry) => entry.part),
		truncated: compacted.some((entry) => entry.truncated),
	};
}

function renderToolMessage(
	message: AppMessage,
	compactTools = false,
	options: MessageRenderOptions = {},
): string {
	if (options.minimalMode && !message.minimalExpanded) {
		const status = toolMessageStatus(message);
		const live = Boolean(options.agentActive) || message.state === "running";
		const parts = message.titleParts?.map((part) => compactToolTitlePart(part).part);
		return renderMinimalActivityRow(message, {
			className: "message message-tool tool-timeline-item minimal-live-tool",
			live,
			state: status.state,
			label: live ? "Working" : status.label,
			step: message.activityStep,
			content: renderToolTitle(
				compactToolTitlePart({ text: message.title ?? "Tool" }).part.text,
				parts,
			),
		});
	}
	const status = toolMessageStatus(message);
	const expanded = isDefaultExpandedTool(message, compactTools);
	const rawParts = message.titleParts;
	const blockInputParts = rawParts?.filter(isBlockInputPart) ?? [];
	const hasBlockInput = blockInputParts.length > 0;
	const hasNested = Boolean(message.nestedCalls?.calls.length);
	const showInlineNested = !expanded && !compactTools && hasNested;
	const compactTitle = !expanded && (compactTools || hasBlockInput);
	const resolved = resolveToolHeaderParts(message, {
		compactTools,
		expanded,
		hasBlockInput,
	});
	const fallbackTitle = message.title ?? "Tool";
	const compactedFallback = compactTitle
		? compactToolTitlePart({ text: fallbackTitle })
		: undefined;
	const headerParts = resolved.parts;
	const titleTruncated = resolved.truncated || Boolean(compactedFallback?.truncated);

	const title = renderToolTitle(
		compactedFallback ? compactedFallback.part.text : fallbackTitle,
		headerParts,
	);

	const hasOutput = Boolean(message.text.trim());
	const hasImages = Boolean(
		message.attachments?.some((attachment) => attachment.image),
	);
	const isExpandable =
		hasOutput || hasNested || hasImages || hasBlockInput || titleTruncated;

	const codePart = expanded
		? blockInputParts.find((part) => part.highlight === "javascript")
		: undefined;
	const snippets = codePart
		? codeSnippets(message.nestedCalls, codePart.text.length)
		: [];

	const meta = renderToolMeta(message, expanded);
	const rowContent = (
		<>
			<span class="tool-row-main">
				<span
					class={
						compactTitle ? "tool-title-compact-content" : "tool-row-content"
					}
				>
					{title}
				</span>
				{isExpandable && (
					<span class="context-chevron tool-row-chevron">
						<Icon name="chevron-right" />
					</span>
				)}
			</span>
			{meta}
		</>
	);

	return syncHtml(
		<article
			class={[
				"message message-tool tool-timeline-item",
				message.minimalExpanded && "minimal-turn-expanded",
			]}
			id={`message-${message.id}`}
			data-tool-running={message.state === "running" || undefined}
			data-enter={message.entering}
		>
			<StatusIcon
				class="tool-state-dot"
				state={status.state}
				label={status.label}
			/>
			{isExpandable ? (
				<button
					type="button"
					class="tool-row-header tool-row-toggle"
					aria-expanded={expanded ? "true" : "false"}
					data-on:click={toggleMessageExpandAction(message.id)}
				>
					{rowContent}
				</button>
			) : (
				<div class="tool-row-header tool-row-static">{rowContent}</div>
			)}
			{showInlineNested && renderNestedToolCalls(message, compactTools)}
			{expanded && (
				<div class="tool-body">
					{hasBlockInput && (
						<div class="tool-output-surface tool-input-surface">
							<pre class="tool-input-code">
								{blockInputParts.map((part, index) =>
									renderToolTitlePart(part, index, "", snippets),
								)}
							</pre>
						</div>
					)}
					{renderNestedToolCalls(message, compactTools)}
					{renderImageAttachments(
						message.attachments,
						"tool-image-attachments",
					)}
					{renderToolOutput(message)}
				</div>
			)}
		</article>,
	);
}
