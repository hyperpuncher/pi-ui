import { activeKeybind, keybindAction, keybindAria } from "#src/keybinds.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";
import type { AppStateSnapshot } from "#src/state/app-store.ts";
import { promptPlaceholder } from "#src/ui/backend-signals.ts";
import { renderExtensionWidgets } from "#src/ui/extension-widgets.tsx";
import { Icon } from "#src/ui/icon.tsx";
import { ShortcutKbd, ShortcutTooltip } from "#src/ui/keyboard.tsx";
import { renderFileMentionText } from "#src/ui/messages.tsx";
import { renderSlashPicker } from "#src/ui/pickers.tsx";
import { renderPromptAction } from "#src/ui/prompt-action.tsx";
import { renderModelPicker, renderThinkingPicker } from "#src/ui/prompt-pickers.tsx";
import { renderPromptStart } from "#src/ui/prompt-start.tsx";
import { renderPromptStatus } from "#src/ui/prompt-status.tsx";
import { syncHtml } from "#src/ui/sync-html.ts";

export function renderPromptBox(state: AppStateSnapshot): string {
	return syncHtml(
		<div
			id="prompt-box"
			class="prompt-box"
			data-signals__ifmissing={JSON.stringify({
				prompt: state.promptEditorText,
				_filePickerOpen: false,
				_fileSearchController: "",
				_slashPickerOpen: false,
				_promptSubmitting: false,
				fileQuery: "",
				slashSearch: "",
			})}
			data-on:pointerdown__outside="window.piUi.pickers.close()"
			data-effect="
				const draft = window.piUi.promptDrafts.sync($_promptSessionKey, $prompt);
				if (draft !== null) window.piUi.prompt.setValue(draft);
				window.piUi.prompt.syncMentions($_promptSessionKey);
				window.piUi.fileTransfer.syncSession($_promptSessionKey);
				$_filePickerOpen;
				$_slashPickerOpen;
				$slashSearch = window.piUi.pickers.slashQuery() ?? '';
				window.piUi.pickers.sync(true);
			"
			data-on:pi-ui-prompt-submit-finished="$_promptSubmitting = false"
		>
			<div class="prompt-popovers">
				{renderScrollControls()}
				{renderSlashPicker(state)}
				<div
					id="prompt-file-popover"
					class="prompt-picker-popover"
					style="display: none;"
					data-show="$_filePickerOpen"
				>
					<div id="file-picker-results" aria-live="polite" />
				</div>
			</div>
			{renderPromptQueue(state)}
			<div
				id="prompt-attachments"
				class="prompt-attachments"
				data-style:filter="$_promptSubmitting ? 'brightness(0.75)' : ''"
				aria-label="Attachments"
				data-attr:inert="$_promptSubmitting"
				data-attr:aria-busy="$_promptSubmitting ? 'true' : 'false'"
				data-ignore-morph
				hidden
			/>
			<div
				class="input-group raised-surface prompt-surface"
				data-orientation="vertical"
				data-prompt-initial
				data-init="el.removeAttribute('data-prompt-initial')"
			>
				{renderExtensionWidgets(state, "aboveEditor")}
				<div class="prompt-editor-row">
					<div class="prompt-input-stack">
						<div
							id="prompt-input-mirror"
							class="prompt-input-mirror"
							aria-hidden="true"
							data-ignore-morph
						/>
						<textarea
							id="prompt-input"
							class="prompt-input"
							placeholder={promptPlaceholder(state)}
							data-attr:placeholder="$_promptPlaceholder"
							aria-label="Message"
							aria-autocomplete="list"
							aria-haspopup="listbox"
							data-preserve-attr="aria-controls aria-activedescendant"
							aria-keyshortcuts={keybindAria("focus-prompt")}
							rows="1"
							data-bind:prompt
							attrs={{
								"data-on:input__debounce.150ms": `@post('${endpoints.extensionUiEditor}', { payload: { prompt: $prompt } })`,
								"data-on:pi-ui-file-query__debounce.20ms": `
								if (typeof evt.detail?.query === 'string') {
									$_fileSearchController?.abort?.();
									$_fileSearchController = new AbortController();
									$fileQuery = evt.detail.query;
									@get('${endpoints.filesSearch}', {
										payload: { fileQuery: $fileQuery },
										requestCancellation: $_fileSearchController,
									});
								}
							`,
								"data-on:keydown__window": keybindAction(
									"focus-prompt",
									`el.focus({ preventScroll: true });
							el.selectionStart = el.value.length;
							el.selectionEnd = el.value.length;`,
								),
							}}
							data-on:input="
								window.piUi.promptHistory.handleInput();
								$_slashPickerOpen = window.piUi.pickers.slashQuery() !== null;
							"
							data-on:selectionchange="
								window.piUi.pickers.syncSelection();
								if ($_slashPickerOpen && window.piUi.pickers.slashQuery() === null)
									$_slashPickerOpen = false;
							"
							data-on:pi-ui-picker-close="$_slashPickerOpen = false"
							data-on:pi-ui-file-close={`
								$_fileSearchController?.abort?.();
								$_fileSearchController = '';
								$_filePickerOpen = false;
							`}
							data-effect={`if ($_sessionTransitionStatus !== 'loading') {
								window.piUi.prompt.autofocus();
							}`}
							data-on:paste={`if (window.piUi.fileTransfer.hasFiles(evt.clipboardData)) {
								evt.preventDefault();
								window.piUi.fileTransfer.insert(evt.clipboardData);
							}`}
							data-on:keydown={`
								window.piUi.promptHistory.handleKeydown(evt, $_promptHistory);
								if (
									evt.code === 'Escape' &&
									!evt.ctrlKey &&
									!evt.metaKey &&
									!evt.altKey &&
									!evt.shiftKey &&
									!window.piUi.pickers.isOpen() &&
									document.querySelector('[data-send-trigger]')
								) {
									evt.preventDefault();
									el.blur();
								}
								if (evt.altKey && evt.code === 'ArrowUp') {
									evt.preventDefault();
									@post('${endpoints.promptDequeue}', { payload: {}, retry: 'never' });
								}
								if (
									evt.key === 'Enter' &&
									!evt.shiftKey &&
									!evt.isComposing &&
									window.piUi.fileTransfer.canSubmit($prompt) &&
									!window.piUi.pickers.isOpen()
								) {
									evt.preventDefault();
									window.piUi.notifications.requestPermission();
									window.piUi.messageScroll.scrollBottom();
									const submittedPrompt = $prompt;
									$_promptSubmitting = true;
									window.piUi.prompt.clear();
									window.piUi.fileTransfer.submit(
										evt.altKey ? '${endpoints.promptFollowUp}' : '${endpoints.prompt}',
										submittedPrompt,
									);
								}
							`}
						></textarea>
					</div>
					<div class="prompt-editor-actions">
						<div class="prompt-shortcut-hint">
							<ShortcutKbd shortcut={activeKeybind("focus-prompt")} />
						</div>
						<button
							type="button"
							class="btn prompt-file-button"
							data-variant="ghost"
							data-size="icon"
							data-on:click="window.piUi.fileTransfer.pick()"
							data-tooltip="Files"
							data-tooltip-delay
							data-align="center"
							aria-label="Files"
						>
							<Icon name="paperclip" />
							<ShortcutTooltip label="Files" shortcut="@" />
						</button>
						{renderPromptAction(state)}
					</div>
				</div>
				{renderExtensionWidgets(state, "belowEditor")}
			</div>
			<footer id="prompt-footer" class="raised-surface prompt-footer">
				{renderPromptStart(state)}
				{renderPromptStatus(state)}
				<div id="prompt-context" class="prompt-context">
					{renderModelPicker(state)}
					{renderThinkingPicker(state)}
				</div>
			</footer>
			{renderPromptEmptyHint(state)}
		</div>,
	);
}

export function renderPromptEmptyHint(state: AppStateSnapshot): string {
	return syncHtml(
		<p id="prompt-empty-hint" class="prompt-empty-hint" data-keybind-hint>
			<ShortcutKbd shortcut={state.emptyChatHint.keys} />
			<span safe>{state.emptyChatHint.description}</span>
		</p>,
	);
}

export function renderPromptQueue(state: AppStateSnapshot): string {
	return syncHtml(
		<div id="prompt-queue" class="prompt-queue" aria-live="polite">
			{renderQueuedMessages(state)}
		</div>,
	);
}

function renderScrollControls() {
	return (
		<div class="messages-scroll-controls">
			<button
				id="messages-previous-user"
				type="button"
				class="btn messages-scroll-button"
				data-variant="outline"
				data-size="icon"
				data-preserve-attr="inert"
				data-on:click="window.piUi.messageScroll.scrollPreviousUser()"
				aria-label="Jump to previous user message"
				aria-keyshortcuts="["
				inert
			>
				<Icon name="arrow-up" />
			</button>
			<button
				id="messages-latest"
				type="button"
				class="btn messages-scroll-button"
				data-variant="outline"
				data-size="icon"
				data-preserve-attr="inert"
				data-on:click="window.piUi.messageScroll.scrollBottom()"
				aria-label="Jump to latest message"
				inert
			>
				<Icon name="arrow-down" />
			</button>
		</div>
	);
}

function renderQueuedMessages(state: AppStateSnapshot): string {
	const items = [
		...state.queuedSteeringMessages.map((text, index) => ({
			behavior: "steer" as const,
			index,
			label: "Steering",
			text,
		})),
		...state.queuedFollowUpMessages.map((text, index) => ({
			behavior: "followUp" as const,
			index,
			label: "Follow-up",
			text,
		})),
	];
	if (items.length === 0) return "";
	return syncHtml(
		<section class="prompt-queue-list">
			{items.map(({ behavior, index, label, text }, itemIndex) => (
				<div class="prompt-queue-item raised-surface">
					<span
						class={[
							"prompt-queue-dot",
							label === "Steering"
								? "prompt-queue-dot-steer"
								: "prompt-queue-dot-follow-up",
						]}
						aria-hidden="true"
					/>
					<span
						class={[
							"prompt-queue-label",
							label === "Steering"
								? "warning-foreground prompt-queue-label-steer"
								: "fine-print prompt-queue-label-follow-up",
						]}
					>
						{label}
					</span>
					<span class="prompt-queue-text">
						{renderFileMentionText(text, state.projectRoot)}
					</span>
					{itemIndex === 0 ? (
						<button
							type="button"
							class="prompt-queue-restore"
							data-on:click={`@post('${endpoints.promptDequeue}', { payload: {}, retry: 'never' })`}
							aria-label="Restore all queued messages to the prompt"
						>
							<span>Restore all</span>
							<ShortcutKbd shortcut="alt ↑" />
						</button>
					) : (
						""
					)}
					<button
						type="button"
						class="prompt-queue-remove"
						data-on:click={`@post('${endpoints.promptQueueRemove}', { payload: { queueBehavior: '${behavior}', queueIndex: ${index} }, retry: 'never' })`}
						aria-label="Remove queued message"
					>
						<Icon name="x" />
					</button>
				</div>
			))}
		</section>,
	);
}
