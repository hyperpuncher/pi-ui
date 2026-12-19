import { $, ds, render } from "frag";

import { endpoints } from "#src/server/routes/endpoints.ts";
import type { AppStateSnapshot } from "#src/state/app-store.ts";
import { Icon } from "#src/ui/icon.tsx";
import { ShortcutTooltip } from "#src/ui/keyboard.tsx";
import { StatusIcon } from "#src/ui/status-icon.tsx";

export function renderPromptAction(state: AppStateSnapshot): string {
	if (state.activityText) {
		return render(
			<button
				id="prompt-action"
				class="btn prompt-action"
				data-variant="destructive"
				data-size="icon"
				type="button"
				data-on:click={() => {
					ds.post(endpoints.abort, { payload: {}, retry: "never" });
				}}
				data-on:keydown={{
					window: true,
					run: (evt) => {
						if (
							evt.code === "Escape" &&
							!evt.ctrlKey &&
							!evt.metaKey &&
							!evt.altKey &&
							!evt.shiftKey &&
							window.piUi.shouldAbortOnEscape(evt)
						) {
							evt.preventDefault();
							ds.post(endpoints.abort, {
								payload: {},
								retry: "never",
							});
						}
					},
				}}
				data-tooltip="Abort"
				data-align="end"
				aria-label="Abort"
			>
				<span class="prompt-action-icons">
					<Icon name="arrow-up" class="prompt-action-icon-exit" />
					<Icon name="square" class="prompt-action-icon-enter" />
				</span>
				<ShortcutTooltip label="Abort" shortcut="Esc" />
			</button>,
		);
	}

	return render(
		<button
			id="prompt-action"
			class="btn prompt-action"
			data-size="icon"
			type="button"
			disabled={state.promptEditorText.trim() === ""}
			data-send-trigger
			data-attr:disabled={() =>
				$._promptSubmitting || !window.piUi.fileTransfer.canSubmit($.prompt)
			}
			data-attr:data-submitting={() => $._promptSubmitting}
			data-attr:aria-label={() => ($._promptSubmitting ? "Sending" : "Send")}
			data-on:click={() => {
				window.piUi.notifications.requestPermission();
				window.piUi.messageScroll.scrollBottom();
				const submittedPrompt = $.prompt;
				$._promptSubmitting = true;
				window.piUi.prompt.clear();
				void window.piUi.fileTransfer.submit(endpoints.prompt, submittedPrompt);
			}}
			data-tooltip="Send"
			data-tooltip-delay
			data-align="end"
			aria-label="Send"
		>
			<span class="prompt-action-icons">
				<Icon name="arrow-up" class="prompt-action-icon-enter" />
				<StatusIcon state="running" class="prompt-action-spinner" />
				<Icon name="square" class="prompt-action-icon-exit" />
			</span>
			<ShortcutTooltip label="Send" shortcut="Enter" />
		</button>,
	);
}
