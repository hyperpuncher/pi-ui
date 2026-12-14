import { endpoints } from "#src/server/routes/endpoints.ts";
import type { AppSessionSummary } from "#src/state/app-store.ts";
import { syncHtml } from "#src/ui/sync-html.ts";

function startSessionRenameAction(session: AppSessionSummary): string {
	return `
		$sessionRenamePath = ${JSON.stringify(session.path)};
		$sessionRenameTitle = ${JSON.stringify(session.title)};
	`;
}

function finishSessionRenameAction(session: AppSessionSummary): string {
	const path = JSON.stringify(session.path);
	const title = JSON.stringify(session.title);
	return `
		if ($sessionRenamePath === ${path}) {
			const nextTitle = $sessionRenameTitle.trim();
			if (nextTitle && nextTitle !== ${title}) {
				@post('${endpoints.sessionsRename}', {
					payload: {
						sessionRenamePath: $sessionRenamePath,
						sessionRenameTitle: nextTitle,
					},
				});
			} else {
				$sessionRenamePath = '';
				$sessionRenameTitle = '';
			}
		}
	`;
}

export function SessionSidebarRenameTitle(props: {
	session: AppSessionSummary;
	current: boolean;
}): string {
	return syncHtml(
		<span
			class={["session-rename", !props.current && "session-rename-inactive"]}
			data-session-rename-title
			data-on:click__stop={props.current && "true"}
			data-on:dblclick__prevent__stop={
				props.current && startSessionRenameAction(props.session)
			}
		>
			<span class="session-rename-title" safe>
				{props.session.title}
			</span>
		</span>,
	);
}

export function SessionSidebarRenameHost(): string {
	return syncHtml(
		<div
			hidden
			data-ref:_session-rename-host
			data-effect={`
				const path = $sessionRenamePath;
				const input = $_sessionRenameInput;
				const host = $_sessionRenameHost;
				const prev = input.parentElement;
				if (prev && prev !== host) {
					prev.removeAttribute('data-ignore-morph');
					prev.querySelector('.session-rename-title')?.style.removeProperty('display');
					host.append(input);
				}
				if (!path || document.getElementById('session-dialog')?.matches(':popover-open')) return;
				const row = document
					.getElementById('session-sidebar-content')
					?.querySelector('[data-session-path="' + CSS.escape(path) + '"]')
					?.closest('.session-sidebar-row');
				const slot = row?.querySelector('.session-rename');
				if (!slot) return;
				slot.setAttribute('data-ignore-morph', '');
				const title = slot.querySelector('.session-rename-title');
				if (title) title.style.display = 'none';
				input.dataset.originalTitle = title?.textContent ?? '';
				input.setAttribute('aria-label', 'Rename session ' + input.dataset.originalTitle);
				slot.append(input);
				queueMicrotask(() => {
					if (input.checkVisibility()) {
						input.focus();
						input.select();
					}
				});
			`}
		>
			<input
				type="text"
				class="session-rename-input"
				maxlength="96"
				data-ref:_session-rename-input
				data-session-rename-input
				data-bind:session-rename-title
				data-indicator:_session-renaming
				data-attr:disabled="$_sessionRenaming"
				data-on:click__stop="true"
				data-on:dblclick__stop="true"
				data-on:keydown__stop={`if (evt.key === 'Enter' && !evt.isComposing) {
					evt.preventDefault();
					evt.currentTarget.blur();
				} else if (evt.key === 'Escape') {
					evt.preventDefault();
					$sessionRenamePath = '';
					$sessionRenameTitle = '';
					evt.currentTarget.blur();
				}`}
				data-on:blur={`if ($sessionRenamePath) {
					const nextTitle = $sessionRenameTitle.trim();
					if (nextTitle && nextTitle !== (el.dataset.originalTitle ?? '')) {
						@post('${endpoints.sessionsRename}', {
							payload: {
								sessionRenamePath: $sessionRenamePath,
								sessionRenameTitle: nextTitle,
							},
						});
					} else {
						$sessionRenamePath = '';
						$sessionRenameTitle = '';
					}
				}`}
			/>
		</div>,
	);
}

export function SessionRenameTitle(props: {
	session: AppSessionSummary;
	current?: boolean;
}): string {
	const current = props.current ?? true;
	const editing = `$sessionRenamePath === ${JSON.stringify(props.session.path)}`;
	return syncHtml(
		<span
			class={["session-rename", !current && "session-rename-inactive"]}
			data-session-rename-title
			data-on:click__stop={current && "true"}
			data-on:dblclick__prevent__stop={
				current && startSessionRenameAction(props.session)
			}
		>
			<span class="session-rename-title" data-show={`!(${editing})`} safe>
				{props.session.title}
			</span>
			<input
				type="text"
				class="session-rename-input"
				style="display: none"
				aria-label={`Rename session ${props.session.title}`}
				maxlength="96"
				data-session-rename-input
				data-show={editing}
				data-effect={`if (${editing}) queueMicrotask(() => { if (el.checkVisibility()) { el.focus(); el.select(); } })`}
				data-bind:session-rename-title
				data-indicator:_session-renaming
				data-attr:disabled="$_sessionRenaming"
				data-on:click__stop="true"
				data-on:dblclick__stop="true"
				data-on:keydown__stop={`if (evt.key === 'Enter' && !evt.isComposing) {
					evt.preventDefault();
					evt.currentTarget.blur();
				} else if (evt.key === 'Escape') {
					evt.preventDefault();
					$sessionRenamePath = '';
					$sessionRenameTitle = '';
					evt.currentTarget.blur();
				}`}
				data-on:blur={finishSessionRenameAction(props.session)}
			/>
		</span>,
	);
}
