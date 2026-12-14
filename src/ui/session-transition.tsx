import { endpoints } from "#src/server/routes/endpoints.ts";
import type { AppStateSnapshot } from "#src/state/app-store.ts";
import { syncHtml } from "#src/ui/sync-html.ts";
import { primaryModifierExpression } from "#src/utils/keyboard.ts";

function resumeSessionAction(
	path: string,
	options: { closeDialog?: boolean } = {},
): string {
	return `if ($_sessionTransitionStatus !== 'loading') {
		${options.closeDialog ? "document.getElementById('session-dialog')?.togglePopover(false);" : ""}
		@post('${endpoints.sessionsResume}', {
			payload: { sessionPath: ${JSON.stringify(path)} },
			retry: 'never',
		});
	}`;
}

export function sessionListClickAction(options: { closeDialog?: boolean } = {}): string {
	return `const pin = evt.target.closest('[data-pin-session-path]');
	if (pin) {
		@post('${endpoints.sessionSidebarPin}', {
			payload: { sessionPath: pin.dataset.pinSessionPath },
			retry: 'never',
		});
		return;
	}
	const del = evt.target.closest('[data-delete-session-path]');
	if (del) {
		$sessionDeletePath = del.dataset.deleteSessionPath;
		$sessionDeleteTitle = del.dataset.deleteSessionTitle;
		return;
	}
	const target = evt.target.closest('[data-session-path]');
	if (target && $_sessionTransitionStatus !== 'loading') {
		${options.closeDialog ? "document.getElementById('session-dialog')?.togglePopover(false);" : ""}
		const archive = target.closest('#session-sidebar-archive');
		if (archive) {
			archive.querySelectorAll('details[open]').forEach((group) => (group.open = false));
			archive.open = false;
		}
		@post('${endpoints.sessionsResume}', {
			payload: { sessionPath: target.dataset.sessionPath },
			retry: 'never',
		});
	}`;
}

export function resumeSessionShortcutAction(
	path: string,
	index: number,
	options: { inDialog?: boolean } = {},
): string {
	const dialogOpen =
		"document.getElementById('session-dialog')?.matches(':popover-open')";
	const scope = options.inDialog ? dialogOpen : `!(${dialogOpen})`;
	return `if (!evt.defaultPrevented && ${scope} && ${primaryModifierExpression()} && !evt.shiftKey && evt.code === 'Digit${index + 1}') {
		evt.preventDefault();
		${resumeSessionAction(path, { closeDialog: options.inDialog })}
	}`;
}

export function previousSessionAction(): string {
	return `if ($_sessionTransitionStatus !== 'loading') {
		document.getElementById('session-dialog')?.togglePopover(false);
		@post('${endpoints.sessionsPrevious}', { payload: {}, retry: 'never' });
	}`;
}

export function renderSessionTransition(state: AppStateSnapshot): string {
	const transition = state.sessionTransition;
	const hasError = transition.status === "error";
	return syncHtml(
		<div
			id="session-transition"
			class="session-transition"
			style={hasError ? undefined : "display: none"}
			role={hasError ? "alert" : undefined}
			aria-live="polite"
		>
			{hasError && (
				<div class="session-transition-error">
					<p class="error-foreground session-transition-title">
						Session transition failed
					</p>
					<p class="session-transition-detail" safe>
						{transition.message}
					</p>
				</div>
			)}
		</div>,
	);
}
