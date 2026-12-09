import { activeKeybind, keybindActions, keybindAria } from "#src/keybinds.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";
import {
	defaultSessionSidebarConfig,
	sessionSidebarWidthMax,
	sessionSidebarWidthMin,
} from "#src/session-sidebar-types.ts";
import {
	type AppSessionSummary,
	type AppStateSnapshot,
	sessionStatus,
} from "#src/state/app-store.ts";
import { Icon } from "#src/ui/icon.tsx";
import { ShortcutKbd } from "#src/ui/keyboard.tsx";
import {
	SessionSidebarRenameHost,
	SessionSidebarRenameTitle,
} from "#src/ui/session-rename.tsx";
import { SessionRowAction } from "#src/ui/session-row-action.tsx";
import { sessionStatusLabel } from "#src/ui/session-status.ts";
import { SessionSubtitle } from "#src/ui/session-summary.tsx";
import {
	resumeSessionShortcutAction,
	sessionListClickAction,
} from "#src/ui/session-transition.tsx";
import { loaderIcon, StatusIcon } from "#src/ui/status-icon.tsx";
import { syncHtml } from "#src/ui/sync-html.ts";
import { calendarDayDifference, formatCalendarDay } from "#src/utils/date-time-format.ts";
import { systemTimeLocale } from "#src/utils/locale.ts";

const sidebarPointerWidthExpression = `Math.round(Math.min(
	Math.max(${sessionSidebarWidthMin}, Math.min(${sessionSidebarWidthMax}, innerWidth * 0.5)),
	Math.max(${sessionSidebarWidthMin}, $_sessionSidebarWidth + $_sessionSidebarPointerX - evt.clientX),
))`;
const sidebarResizeFinish = `document.documentElement.classList.remove('is-resizing');
@post('${endpoints.sessionSidebar}', { payload: { sessionSidebar: { width: $_sessionSidebarWidth } } });`;
// Shared by the inline restore script and the breakpoint-change handler.
function restoreSessionSidebar(desktopOpen: boolean): string {
	return `
	el.removeAttribute('data-animate-open');
	el.close();
	const mobile = matchMedia('(width <= 48rem)').matches;
	el.closedBy = mobile ? 'any' : 'none';
	if (!mobile && ${desktopOpen}) el.show();
	el.querySelector('.session-sidebar-scroller').scrollLeft = 0;
`;
}
const focusSessionSidebarShortcut = `el.dispatchEvent(new CommandEvent('command', { command: '--show' }));
	const target = el.querySelector(
		'li > button[aria-current="true"], li > button[data-active="true"], li > button',
	) ?? el.querySelector('nav');
	const group = target?.closest('details');
	if (group) group.open = true;
	target?.focus({ preventScroll: true });`;

type SessionSidebarState = Pick<
	AppStateSnapshot,
	| "activityText"
	| "currentSessionPath"
	| "pinnedSessionPaths"
	| "sessionCatalogLoading"
	| "sessionSidebar"
	| "sessions"
	| "sessionsHasMore"
>;

export function renderSessionSidebar(state: SessionSidebarState): string {
	const desktopOpen = state.sessionSidebar.open;
	const width = state.sessionSidebar.width;
	return syncHtml(
		<>
			<dialog
				id="session-sidebar"
				class="session-sidebar"
				style={`--session-sidebar-preferred-width: ${width}px;`}
				aria-label="Sessions"
				closedby="any"
				aria-keyshortcuts={keybindAria("toggle-sessions")}
				data-signals:_session-sidebar-open__ifmissing="el.open"
				data-on:toggle={`$_sessionSidebarOpen = el.open`}
				data-on:command={`
					if (evt.command === '--toggle' && el.open) el.close();
					else if (evt.command === '--toggle' || evt.command === '--show') {
						el.toggleAttribute(
							'data-animate-open',
							evt.source !== null && !evt.source.matches(':focus-visible'),
						);
						if (!el.open) el.closedBy === 'any' ? el.showModal() : el.show();
						el.querySelector('.session-sidebar-scroller').scrollLeft = 0;
					}
					if (evt.command === '--toggle' && el.closedBy !== 'any')
						@post('${endpoints.sessionSidebar}', {
							payload: { sessionSidebar: { open: el.open } },
						});
				`}
				data-on:resize__window={`if (matchMedia('(width <= 48rem)').matches !== (el.closedBy === 'any')) {
				${restoreSessionSidebar(desktopOpen)}
				}`}
				data-on:click={`
					if (!el.matches(':modal')) return;
					const row = evt.target.closest('.session-sidebar-row-button');
					if (row && $_sessionTransitionStatus !== 'loading') el.close();
					if (!('closedBy' in HTMLDialogElement.prototype) && evt.target === el) el.close();
				`}
				data-signals:_session-sidebar-width__ifmissing={String(width)}
				data-style={`{ '--session-sidebar-preferred-width': $_sessionSidebarWidth + 'px' }`}
				data-signals:_session-sidebar-pointer-x__ifmissing="0"
				data-on:keydown__window={keybindActions(
					[
						"toggle-sessions",
						"el.dispatchEvent(new CommandEvent('command', { command: '--toggle' }));",
					],
					["focus-sessions", focusSessionSidebarShortcut],
				)}
			>
				<div
					id="session-sidebar-separator"
					class="resize-handle session-sidebar-resize"
					aria-hidden="true"
					data-on:click__stop="true"
					data-on:pointerdown__prevent={`if (evt.button === 0) {
						$_sessionSidebarPointerX = evt.clientX;
						el.setPointerCapture(evt.pointerId);
						document.documentElement.classList.add('is-resizing');
					}`}
					{...{
						"data-on:pointermove__throttle.8ms": `if (el.hasPointerCapture(evt.pointerId)) {
						$_sessionSidebarWidth = ${sidebarPointerWidthExpression};
						$_sessionSidebarPointerX = evt.clientX;
					}`,
					}}
					data-on:pointerup={sidebarResizeFinish}
					data-on:pointercancel={sidebarResizeFinish}
					data-on:dblclick={`
						$_sessionSidebarWidth = ${defaultSessionSidebarConfig.width};
						@post('${endpoints.sessionSidebar}', { payload: { sessionSidebar: { width: ${defaultSessionSidebarConfig.width} } } });
					`}
				/>
				<div
					class="session-sidebar-scroller"
					data-on:scrollend={`if (el.scrollLeft < -1 && el.scrollWidth + el.scrollLeft <= el.clientWidth + 1) {
						el.closest('dialog').close();
					}`}
				>
					<nav
						class="raised-surface session-sidebar-nav"
						aria-label="Sessions"
						aria-keyshortcuts={keybindAria("focus-sessions")}
						tabindex="-1"
						autofocus
						data-on:keydown={`if (
							!evt.altKey &&
							!evt.ctrlKey &&
							!evt.metaKey &&
							!evt.shiftKey &&
							['ArrowDown', 'ArrowUp', 'KeyJ', 'KeyK'].includes(evt.code)
						) {
							const rows = [...el.querySelectorAll('li > button:not(:disabled)')].filter((row) =>
								row.checkVisibility(),
							);
							const current = rows.indexOf(document.activeElement);
							if (current >= 0) {
								evt.preventDefault();
								const direction = ['ArrowDown', 'KeyJ'].includes(evt.code) ? 1 : -1;
								const next = Math.max(0, Math.min(rows.length - 1, current + direction));
								rows[next]?.focus({ preventScroll: true });
								rows[next]?.scrollIntoView({ block: 'nearest' });
							}
						}`}
					>
						<header class="session-sidebar-header">
							<div class="session-sidebar-heading">
								<span>Sessions</span>
								<ShortcutKbd shortcut={activeKeybind("focus-sessions")} />
								<button
									type="button"
									class="btn session-sidebar-close"
									data-variant="ghost"
									data-size="icon-xs"
									commandfor="session-sidebar"
									command="close"
									aria-label="Close sessions"
								>
									<Icon name="x" />
								</button>
							</div>
						</header>
						<section
							id="session-sidebar-viewport"
							data-attr:aria-busy="$_sessionTransitionStatus === 'loading' ? 'true' : 'false'"
						>
							<div
								role="group"
								class="session-sidebar-group"
								aria-label="Recent sessions"
							>
								{sessionSidebarContent(state).html}
							</div>
						</section>
					</nav>
				</div>
				{renderSessionContextMenu()}
				<SessionSidebarRenameHost />
			</dialog>
			<script>{`{ const el = document.getElementById('session-sidebar'); ${restoreSessionSidebar(desktopOpen)} }`}</script>
		</>,
	);
}

/** The sidebar HTML, and a key that changes only when rendered headings or row order change. */
export function sessionSidebarContent(state: SessionSidebarState) {
	const groups = groupSessionsByDate(state);
	const archiveGroups = state.sessionSidebar.archive
		? groups.filter((group) => group.archived)
		: [];
	const inlineGroups =
		archiveGroups.length > 0 ? groups.filter((group) => !group.archived) : groups;
	return {
		html: renderGroups(state, inlineGroups, archiveGroups),
		layout: sidebarLayoutKey(inlineGroups, archiveGroups),
	};
}

function sidebarLayoutKey(
	inlineGroups: readonly SessionDateGroup[],
	archiveGroups: readonly SessionDateGroup[],
): string {
	const describe = (groups: readonly SessionDateGroup[]) =>
		groups.flatMap((group) => [
			...(group.label ? [`h:${group.label}`] : []),
			...group.sessions.map(({ session }) => `s:${session.path}`),
		]);
	return JSON.stringify([describe(inlineGroups), describe(archiveGroups)]);
}

function renderGroups(
	state: SessionSidebarState,
	inlineGroups: SessionDateGroup[],
	archiveGroups: SessionDateGroup[],
): string {
	const pageTrigger = state.sessionsHasMore
		? renderSessionPageTrigger(`session-sidebar-page-${state.sessions.length}`)
		: undefined;
	const showArchive =
		state.sessionSidebar.archive &&
		(archiveGroups.length > 0 || state.sessionsHasMore);
	return syncHtml(
		<div
			id="session-sidebar-content"
			data-signals__ifmissing={JSON.stringify({
				_pinnedDragPath: "",
				_pinnedDropPath: "",
				_pinnedDropPosition: "",
			})}
			data-on:click={sessionListClickAction()}
			data-on:contextmenu={sessionContextMenuAction()}
			data-indicator:_session-switching
		>
			<ul id="session-sidebar-recent-list">
				{inlineGroups.map((group) => renderSessionDateGroup(group, state))}
			</ul>
			{showArchive && (
				<details id="session-sidebar-archive" data-preserve-attr="open">
					<summary class="session-group-heading">
						<span>Archive</span>
						<span class="session-group-rule" aria-hidden="true" />
						<Icon name="chevron-left" />
					</summary>
					<ul id="session-sidebar-archive-list">
						{archiveGroups.map((group) =>
							renderSessionDateGroup(group, state),
						)}
					</ul>
					{pageTrigger}
				</details>
			)}
			{!showArchive && pageTrigger}
			{state.sessionCatalogLoading && (
				<div class="session-sidebar-loading">{loaderIcon()}</div>
			)}
		</div>,
	);
}

function renderSessionDateGroup(group: SessionDateGroup, state: SessionSidebarState) {
	return (
		<>
			{group.label && (
				<li class="session-date-heading">
					<h3 id={`session-sidebar-${group.key}`} class="session-group-heading">
						<span>{group.label}</span>
						<span class="session-group-rule" aria-hidden="true" />
					</h3>
				</li>
			)}
			{group.sessions.map(({ session, index }, position) =>
				renderSessionSidebarRow(
					session,
					index,
					state,
					group.key === "pinned",
					group.key === "pinned" && group.sessions.length > 1
						? {
								prevPath:
									group.sessions[position - 1]?.session.path ?? "",
								nextPath:
									group.sessions[position + 1]?.session.path ?? "",
							}
						: undefined,
				),
			)}
		</>
	);
}

function sessionSidebarRowId(path: string): string {
	return `session-sidebar-row-${encodeURIComponent(path)}`;
}

export function renderSessionPageTrigger(id: string) {
	return (
		<div
			id={id}
			class="session-page-trigger"
			data-indicator:_session-page-loading
			data-on-intersect__once={`@post('${endpoints.sessionsMore}', { payload: {} })`}
		>
			<span data-show="$_sessionPageLoading" style="display: none">
				{loaderIcon()}
			</span>
		</div>
	);
}

type SessionDateGroup = {
	key: string;
	label: string | undefined;
	archived: boolean;
	sessions: Array<{ session: AppSessionSummary; index: number }>;
};

function groupSessionsByDate(
	state: SessionSidebarState,
	now = new Date(),
): SessionDateGroup[] {
	const archiveAfterDays = state.sessionSidebar.archiveAfterDays;
	const pinnedPaths = new Set(state.pinnedSessionPaths);
	const pinned: Array<{ session: AppSessionSummary; index: number }> = [];
	const groups = new Map<string, SessionDateGroup>();
	for (const [index, session] of state.sessions.entries()) {
		if (pinnedPaths.has(session.path)) {
			pinned.push({ session, index });
			continue;
		}
		const status = sessionStatus(session, state);
		const date = sessionDate(session.modifiedAt);
		const key = status ?? (date ? localDateKey(date) : "unknown");
		let group = groups.get(key);
		if (!group) {
			const difference = date ? calendarDayDifference(date, now) : undefined;
			group = {
				key,
				label: status
					? undefined
					: date && difference !== undefined
						? sessionGroupLabel(date, difference, now)
						: "Unknown date",
				archived:
					!status &&
					(difference === undefined || difference >= archiveAfterDays),
				sessions: [],
			};
			groups.set(key, group);
		}
		if (session.path === state.currentSessionPath) group.archived = false;
		group.sessions.push({ session, index });
	}
	const dateGroups = groups.values().toArray();
	if (pinned.length === 0) return dateGroups;
	const firstInline = dateGroups.find(
		(group) => !(state.sessionSidebar.archive && group.archived),
	);
	if (firstInline && !firstInline.label) firstInline.label = "Recent";
	return [
		{
			key: "pinned",
			label: "Pinned",
			archived: false,
			sessions: pinned,
		},
		...dateGroups,
	];
}

function sessionDate(dateTime: string | undefined): Date | undefined {
	if (!dateTime) return undefined;
	const date = new Date(dateTime);
	return Number.isNaN(date.getTime()) ? undefined : date;
}

function localDateKey(date: Date): string {
	return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function sessionGroupLabel(
	date: Date,
	difference: number,
	now: Date,
): string | undefined {
	if (difference === 0) return undefined;
	if (difference === 1) return "Yesterday";
	return formatCalendarDay(date, now, systemTimeLocale);
}

function renderSessionSidebarRow(
	session: AppSessionSummary,
	index: number,
	state: SessionSidebarState,
	pinned: boolean,
	reorder?: { prevPath: string; nextPath: string },
): string {
	const current = session.path === state.currentSessionPath;
	const status = sessionStatus(session, state);
	const shortcut = index < 9 ? `ctrl ${index + 1}` : undefined;
	const deletable = status !== "running";
	const path = JSON.stringify(session.path);
	const prevPath = reorder ? JSON.stringify(reorder.prevPath) : "";
	const nextPath = reorder ? JSON.stringify(reorder.nextPath) : "";
	return syncHtml(
		<li
			id={sessionSidebarRowId(session.path)}
			class="session-sidebar-row"
			draggable={reorder ? "true" : undefined}
			data-attr={
				reorder &&
				`{ 'data-dragging': $_pinnedDragPath === ${path}, 'data-drop-position': $_pinnedDropPath === ${path} && $_pinnedDropPosition }`
			}
			data-on:dragstart={
				reorder &&
				`if (evt.target.closest('input, textarea, .row-action')) { evt.preventDefault(); return; }
				$_pinnedDragPath = ${path};
				evt.dataTransfer.effectAllowed = 'move';
				evt.dataTransfer.setData('text/plain', ${path});`
			}
			data-on:dragover={
				reorder &&
				`if (!$_pinnedDragPath || $_pinnedDragPath === ${path}) return;
				const rect = el.getBoundingClientRect();
				const placement = evt.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
				const noop = (placement === 'before' && $_pinnedDragPath === ${prevPath}) || (placement === 'after' && $_pinnedDragPath === ${nextPath});
				if (noop) {
					if ($_pinnedDropPath === ${path}) $_pinnedDropPath = '';
					return;
				}
				evt.preventDefault();
				evt.dataTransfer.dropEffect = 'move';
				$_pinnedDropPath = ${path};
				$_pinnedDropPosition = placement;`
			}
			data-on:dragleave={
				reorder &&
				`if ($_pinnedDropPath === ${path} && !el.contains(evt.relatedTarget)) $_pinnedDropPath = '';`
			}
			data-on:drop={
				reorder &&
				`if (!$_pinnedDragPath || $_pinnedDragPath === ${path}) return;
				evt.preventDefault();
				const source = $_pinnedDragPath;
				const placement = $_pinnedDropPosition || 'before';
				$_pinnedDragPath = $_pinnedDropPath = $_pinnedDropPosition = '';
				@post('${endpoints.sessionSidebarPinReorder}', {
					payload: { sessionPath: source, targetSessionPath: ${path}, placement },
					retry: 'never',
				});`
			}
			data-on:dragend={
				reorder &&
				"$_pinnedDragPath = $_pinnedDropPath = $_pinnedDropPosition = ''"
			}
			data-on:keydown={
				reorder &&
				`if (evt.altKey && !evt.ctrlKey && !evt.metaKey && !evt.shiftKey && (evt.code === 'ArrowUp' || evt.code === 'ArrowDown')) {
					const target = evt.code === 'ArrowUp' ? ${prevPath} : ${nextPath};
					if (target) {
						evt.preventDefault();
						@post('${endpoints.sessionSidebarPinReorder}', {
							payload: {
								sessionPath: ${path},
								targetSessionPath: target,
								placement: evt.code === 'ArrowUp' ? 'before' : 'after',
							},
							retry: 'never',
						});
					}
				}`
			}
		>
			<button
				type="button"
				class="session-sidebar-row-button"
				data-size="lg"
				data-active={current && "true"}
				aria-current={current && "true"}
				aria-label={session.title}
				data-session-path={session.path}
				data-session-pinned={pinned}
				data-session-running={status === "running"}
				data-on:keydown__window={
					shortcut
						? resumeSessionShortcutAction(session.path, index)
						: undefined
				}
			/>
			<span class="session-sidebar-row-content">
				<span class="session-row-heading">
					<span
						class={[
							"session-status-transition",
							!status && "session-status-empty",
						]}
						aria-hidden={!status && "true"}
					>
						{status && (
							<StatusIcon
								state={status === "running" ? "running" : "success"}
								label={sessionStatusLabel(status, current)}
							/>
						)}
					</span>
					<SessionSidebarRenameTitle session={session} current={current} />
				</span>
				<span class="session-row-meta">
					<SessionSubtitle
						session={session}
						class="fine-print session-row-subtitle"
						workspaceNameOnly
						showSubtitle={false}
					/>
					<SessionRowAction
						session={session}
						shortcut={current ? undefined : shortcut}
						deletable={deletable}
						pinned={pinned}
					/>
				</span>
			</span>
		</li>,
	);
}

function sessionContextMenuAction(): string {
	return `const row = evt.target.closest('.session-sidebar-row');
	const btn = row?.querySelector('[data-session-path]');
	if (!btn || evt.target.closest('input, textarea')) return;
	evt.preventDefault();
	el.querySelector('[data-context-open]')?.removeAttribute('data-context-open');
	row.dataset.contextOpen = '';
	$sessionContextPath = btn.dataset.sessionPath ?? '';
	$_sessionContextTitle = btn.getAttribute('aria-label') ?? '';
	$_sessionContextPinned = btn.hasAttribute('data-session-pinned');
	$_sessionContextRunning = btn.hasAttribute('data-session-running');
	$_sessionContextCurrent = btn.hasAttribute('aria-current');
	if ($_sessionContextMenu.matches(':popover-open')) $_sessionContextMenu.hidePopover();
	const rect = evt.clientX || evt.clientY ? null : row.getBoundingClientRect();
	$_sessionContextAnchor.style.left = (rect ? rect.left + 16 : evt.clientX) + 'px';
	$_sessionContextAnchor.style.top = (rect ? rect.bottom : evt.clientY) + 'px';
	$_sessionContextMenu.showPopover({ source: $_sessionContextAnchor });`;
}

function renderSessionContextMenu(): string {
	return syncHtml(
		<>
			<span
				class="session-context-anchor"
				data-ref:_session-context-anchor
				aria-hidden="true"
			/>
			<div
				id="session-context-menu"
				class="session-context-menu"
				popover
				role="menu"
				aria-label="Session actions"
				data-popover
				data-ref:_session-context-menu
				data-signals__ifmissing={JSON.stringify({
					sessionContextPath: "",
					_sessionContextTitle: "",
					_sessionContextPinned: false,
					_sessionContextRunning: false,
					_sessionContextCurrent: false,
				})}
				data-on:click="evt.target.closest('[role=menuitem]:not(:disabled)') && el.hidePopover()"
			>
				<button
					type="button"
					role="menuitem"
					autofocus
					data-text="$_sessionContextPinned ? 'Unpin' : 'Pin'"
					data-on:click={`@post('${endpoints.sessionSidebarPin}', {
						payload: { sessionPath: $sessionContextPath },
						retry: 'never',
					})`}
				>
					Pin
				</button>
				<button
					type="button"
					role="menuitem"
					data-attr:disabled="$_sessionTransitionStatus === 'loading'"
					data-on:click={`@post('${endpoints.sessionsFork}', {
						payload: { sessionPath: $sessionContextPath },
						retry: 'never',
					})`}
				>
					Fork
				</button>
				<button
					type="button"
					role="menuitem"
					commandfor="workspace-dialog"
					command="show-modal"
					data-attr:disabled="$_sessionTransitionStatus === 'loading'"
					data-on:click="$_workspaceAction = 'fork'"
				>
					Fork to workspace
				</button>
				<button
					type="button"
					role="menuitem"
					data-on:click="
						$sessionRenamePath = $sessionContextPath;
						$sessionRenameTitle = $_sessionContextTitle;
					"
				>
					Rename
				</button>
				<button
					type="button"
					role="menuitem"
					data-on:click={`@post('${endpoints.sessionsRegenerateTitle}', {
						payload: { sessionPath: $sessionContextPath },
						retry: 'never',
					})`}
				>
					Regenerate title
				</button>
				<button
					type="button"
					role="menuitem"
					style="display: none"
					data-show="$_sessionContextRunning"
					data-on:click={`$_sessionContextCurrent
						? @post('${endpoints.abort}', { payload: {}, retry: 'never' })
						: @post('${endpoints.sessionsBackgroundAbort}', {
								payload: { backgroundSessionPath: $sessionContextPath },
								retry: 'never',
							})`}
				>
					Stop
				</button>
				<button
					type="button"
					role="menuitem"
					data-on:click="window.piUi.copyText($sessionContextPath)"
				>
					Copy path
				</button>
				<hr />
				<button
					type="button"
					role="menuitem"
					data-variant="destructive"
					commandfor="session-delete-dialog"
					command="show-modal"
					data-attr:disabled="$_sessionContextRunning"
					data-on:click="
						$sessionDeletePath = $sessionContextPath;
						$sessionDeleteTitle = $_sessionContextTitle;
					"
				>
					Delete
				</button>
			</div>
		</>,
	);
}
