import { $, type Child, ds, raw, render } from "frag";

import { activeKeybind, keybindAria } from "#src/keybinds.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";
import {
	defaultSessionSidebarConfig,
	sessionSidebarWidthMax,
	sessionSidebarWidthMin,
	sessionWorkspaceGroupId,
	sessionWorkspacePageSize,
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
	sessionListClickAction,
	sessionListShortcutAction,
} from "#src/ui/session-transition.tsx";
import { loaderIcon, StatusIcon } from "#src/ui/status-icon.tsx";
import { calendarDayDifference, formatCalendarDay } from "#src/utils/date-time-format.ts";
import { systemTimeLocale } from "#src/utils/locale.ts";
import { parentWorkspacesByName, resolveSessionWorkspace } from "#src/utils/workspace.ts";

const sidebarResizeFinish = ds(() => {
	document.documentElement.classList.remove("is-resizing");
	ds.post(endpoints.sessionSidebar, {
		payload: { sessionSidebar: { width: $._sessionSidebarWidth } },
	});
});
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
type SessionSidebarState = Pick<
	AppStateSnapshot,
	| "activityText"
	| "collapsedSessionWorkspaces"
	| "currentSessionPath"
	| "pinnedSessionPaths"
	| "sessionCatalogLoading"
	| "sessionSidebar"
	| "sessions"
	| "sessionsHasMore"
> &
	Partial<Pick<AppStateSnapshot, "allSessions" | "sessionWorkspaceLimits">>;

export function renderSessionSidebar(state: SessionSidebarState): string {
	const desktopOpen = state.sessionSidebar.open;
	const width = state.sessionSidebar.width;
	return render(
		<>
			<dialog
				id="session-sidebar"
				class="session-sidebar"
				style={`--session-sidebar-preferred-width: ${width}px;`}
				aria-label="Sessions"
				closedby="any"
				aria-keyshortcuts={keybindAria("toggle-sessions")}
				data-signals:_session-sidebar-open__ifmissing="el.open"
				data-on:toggle={(_, el) => ($._sessionSidebarOpen = el.open)}
				data-on:command={(evt, el) => {
					if (evt.command === "--toggle" && el.open) el.close();
					else if (evt.command === "--toggle" || evt.command === "--show") {
						el.toggleAttribute(
							"data-animate-open",
							evt.source !== null && !evt.source.matches(":focus-visible"),
						);
						if (!el.open) {
							if (el.closedBy === "any") el.showModal();
							else el.show();
						}
						const scroller = el.querySelector(".session-sidebar-scroller");
						if (scroller) scroller.scrollLeft = 0;
					}
					if (evt.command === "--toggle" && el.closedBy !== "any") {
						ds.post(endpoints.sessionSidebar, {
							payload: { sessionSidebar: { open: el.open } },
						});
					}
				}}
				data-on:resize={{
					window: true,
					run: (_, el) => {
						if (
							matchMedia("(width <= 48rem)").matches !==
							(el.closedBy === "any")
						) {
							el.removeAttribute("data-animate-open");
							el.close();
							const mobile = matchMedia("(width <= 48rem)").matches;
							el.closedBy = mobile ? "any" : "none";
							if (!mobile && desktopOpen) el.show();
							const scroller = el.querySelector(
								".session-sidebar-scroller",
							);
							if (scroller) scroller.scrollLeft = 0;
						}
					},
				}}
				data-on:click={(evt, el) => {
					if (!el.matches(":modal")) return;
					const row =
						evt.target instanceof Element
							? evt.target.closest(".session-sidebar-row-button")
							: null;
					if (row && $._sessionTransitionStatus !== "loading") el.close();
					if (
						!("closedBy" in HTMLDialogElement.prototype) &&
						evt.target === el
					) {
						el.close();
					}
				}}
				data-signals:_session-sidebar-width__ifmissing={width}
				data-style={{
					"--session-sidebar-preferred-width": () =>
						$._sessionSidebarWidth + "px",
				}}
				data-signals:_session-sidebar-pointer-x__ifmissing={0}
				data-keybind="toggle-sessions focus-sessions"
				data-on:pi-ui-keybind={(evt, el) => {
					if (evt.detail === "toggle-sessions") {
						el.dispatchEvent(
							new CommandEvent("command", { command: "--toggle" }),
						);
						return;
					}
					el.dispatchEvent(new CommandEvent("command", { command: "--show" }));
					const active = el.querySelector<HTMLElement>(
						'li > button[aria-current="true"], li > button[data-active="true"]',
					);
					const target = active?.checkVisibility()
						? active
						: (active
								?.closest("details:not([open])")
								?.querySelector<HTMLElement>(":scope > summary") ??
							[
								...el.querySelectorAll<HTMLElement>(
									"li > button:not(:disabled), summary",
								),
							].find((n) => n.checkVisibility()) ??
							el.querySelector<HTMLElement>("nav"));
					target?.focus({ preventScroll: true });
				}}
			>
				<div
					id="session-sidebar-separator"
					class="resize-handle session-sidebar-resize"
					aria-hidden="true"
					data-on:click__stop="true"
					data-on:pointerdown={{
						prevent: true,
						run: (evt, el) => {
							if (evt.button === 0) {
								$._sessionSidebarPointerX = evt.clientX;
								el.setPointerCapture(evt.pointerId);
								document.documentElement.classList.add("is-resizing");
							}
						},
					}}
					data-on:pointermove={{
						throttle: "8ms",
						run: (evt, el) => {
							if (el.hasPointerCapture(evt.pointerId)) {
								$._sessionSidebarWidth = Math.round(
									Math.min(
										Math.max(
											sessionSidebarWidthMin,
											Math.min(
												sessionSidebarWidthMax,
												innerWidth * 0.5,
											),
										),
										Math.max(
											sessionSidebarWidthMin,
											$._sessionSidebarWidth +
												$._sessionSidebarPointerX -
												evt.clientX,
										),
									),
								);
								$._sessionSidebarPointerX = evt.clientX;
							}
						},
					}}
					data-on:pointerup={sidebarResizeFinish}
					data-on:pointercancel={sidebarResizeFinish}
					data-on:dblclick={() => {
						$._sessionSidebarWidth = defaultSessionSidebarConfig.width;
						ds.post(endpoints.sessionSidebar, {
							payload: {
								sessionSidebar: {
									width: defaultSessionSidebarConfig.width,
								},
							},
						});
					}}
				/>
				<div
					class="session-sidebar-scroller"
					data-on:scrollend={(_, el) => {
						if (
							el.scrollLeft < -1 &&
							el.scrollWidth + el.scrollLeft <= el.clientWidth + 1
						) {
							el.closest("dialog")?.close();
						}
					}}
				>
					<nav
						class="raised-surface session-sidebar-nav"
						aria-label="Sessions"
						aria-keyshortcuts={keybindAria("focus-sessions")}
						tabindex="-1"
						autofocus
						data-on:keydown={(evt, el) => {
							if (
								!evt.altKey &&
								!evt.ctrlKey &&
								!evt.metaKey &&
								!evt.shiftKey &&
								["ArrowDown", "ArrowUp", "KeyJ", "KeyK"].includes(
									evt.code,
								)
							) {
								const rows = [
									...el.querySelectorAll<HTMLElement>(
										"summary, li > button:not(:disabled)",
									),
								].filter((row) => row.checkVisibility());
								const current =
									document.activeElement instanceof HTMLElement
										? rows.indexOf(document.activeElement)
										: -1;
								if (current >= 0) {
									evt.preventDefault();
									const direction = ["ArrowDown", "KeyJ"].includes(
										evt.code,
									)
										? 1
										: -1;
									const next = Math.max(
										0,
										Math.min(rows.length - 1, current + direction),
									);
									rows[next]?.focus({ preventScroll: true });
									rows[next]?.scrollIntoView({ block: "nearest" });
								}
							}
						}}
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
							data-attr:aria-busy={() =>
								$._sessionTransitionStatus === "loading"
									? "true"
									: "false"
							}
						>
							<div
								role="group"
								class="session-sidebar-group"
								aria-label="Recent sessions"
							>
								{raw(sessionSidebarContent(state).html)}
							</div>
						</section>
					</nav>
				</div>
				{renderSessionContextMenu()}
				<SessionSidebarRenameHost />
			</dialog>
			<script>
				{raw(
					`{ const el = document.getElementById('session-sidebar'); ${restoreSessionSidebar(desktopOpen)} }`,
				)}
			</script>
		</>,
	);
}

const workspaceCollator = new Intl.Collator(undefined, {
	sensitivity: "base",
	numeric: true,
});

function workspaceGroupLimit(id: string, state: SessionSidebarState): number {
	return state.sessionWorkspaceLimits?.[id] ?? sessionWorkspacePageSize(id);
}

/** Maps session paths to their active `ctrl 1..9` shortcut in the sidebar. */
export function sidebarSessionShortcuts(state: SessionSidebarState): Map<string, string> {
	let ordered: readonly AppSessionSummary[];
	if (state.sessionSidebar.groupByWorkspace) {
		const grouped = groupSessionsByWorkspace(state, { includeArchive: false });
		const collapsed = new Set(state.collapsedSessionWorkspaces);
		ordered = [
			...grouped.pinned,
			...grouped.inlineWorkspaces.flatMap((group) => {
				const id = sessionWorkspaceGroupId(group.key, false);
				const visible = group.sessions
					.slice(0, workspaceGroupLimit(id, state))
					.map(({ session }) => session);
				return collapsed.has(id)
					? visible.filter(
							(session) => sessionStatus(session, state) === "completed",
						)
					: visible;
			}),
		];
	} else {
		ordered = state.sessions;
	}
	return new Map(
		ordered.slice(0, 9).map((session, index) => [session.path, `ctrl ${index + 1}`]),
	);
}

/** The sidebar HTML, and a key that changes only when rendered headings or row order change. */
export function sessionSidebarContent(
	state: SessionSidebarState,
	options: {
		forceOpenGroupId?: string;
		previousWorkspaceIds?: ReadonlySet<string>;
	} = {},
) {
	if (state.sessionSidebar.groupByWorkspace) {
		const grouped = groupSessionsByWorkspace(state);
		return {
			html: renderWorkspaceGroups(state, grouped, options),
			layout: JSON.stringify([
				"workspace",
				grouped.pinned.map((session) => `p:${session.path}`),
				workspaceLayout(grouped.inlineWorkspaces, false, state),
				workspaceLayout(grouped.archiveWorkspaces, true, state),
			]),
			inlineWorkspaceIds: new Set(
				grouped.inlineWorkspaces.map((group) =>
					sessionWorkspaceGroupId(group.key, false),
				),
			),
		};
	}
	const groups = groupSessionsByDate(state);
	const archiveGroups = state.sessionSidebar.archive
		? groups.filter((group) => group.archived)
		: [];
	const inlineGroups =
		archiveGroups.length > 0 ? groups.filter((group) => !group.archived) : groups;
	const describe = (list: readonly SessionDateGroup[]) =>
		list.flatMap((group) => [
			...(group.label ? [`h:${group.label}`] : []),
			...group.sessions.map(({ session }) => `s:${session.path}`),
		]);
	return {
		html: renderDateGroups(state, inlineGroups, archiveGroups),
		layout: JSON.stringify(["date", describe(inlineGroups), describe(archiveGroups)]),
		inlineWorkspaceIds: new Set<string>(),
	};
}

function workspaceLayout(
	groups: readonly SessionWorkspaceGroup[],
	archived: boolean,
	state: SessionSidebarState,
) {
	return groups.flatMap((group) => {
		const id = sessionWorkspaceGroupId(group.key, archived);
		return [
			`w:${group.key}`,
			...group.sessions
				.slice(0, workspaceGroupLimit(id, state))
				.map(({ session }) => `s:${session.path}`),
		];
	});
}

function renderSidebarShell(
	state: SessionSidebarState,
	body: Child,
	archiveBody?: Child,
	pageTrigger?: Child,
): string {
	return render(
		<div
			id="session-sidebar-content"
			data-on:click={sessionListClickAction()}
			data-on:keydown__window={sessionListShortcutAction()}
			data-on:contextmenu={sessionContextMenuAction}
			data-on:dragstart={(evt, el) => {
				if (!(evt.target instanceof Element)) return;
				const row = evt.target.closest<HTMLElement>("[data-pinned-reorder]");
				if (!row) return;
				if (evt.target.closest("input, textarea, .row-action")) {
					evt.preventDefault();
					return;
				}
				const path = row.dataset.pinnedReorder ?? "";
				el.dataset.pinnedDragPath = path;
				row.dataset.dragging = "";
				if (evt.dataTransfer) {
					evt.dataTransfer.effectAllowed = "move";
					evt.dataTransfer.setData("text/plain", path);
				}
			}}
			data-on:dragover={(evt, el) => {
				const source = el.dataset.pinnedDragPath;
				if (!source || !(evt.target instanceof Element)) return;
				const row = evt.target.closest<HTMLElement>("[data-pinned-reorder]");
				if (!row) return;
				const path = row.dataset.pinnedReorder ?? "";
				if (source === path) return;
				const rect = row.getBoundingClientRect();
				const placement =
					evt.clientY < rect.top + rect.height / 2 ? "before" : "after";
				const prevPath =
					row.previousElementSibling instanceof HTMLElement
						? row.previousElementSibling.dataset.pinnedReorder
						: undefined;
				const nextPath =
					row.nextElementSibling instanceof HTMLElement
						? row.nextElementSibling.dataset.pinnedReorder
						: undefined;
				if (
					(placement === "before" && source === prevPath) ||
					(placement === "after" && source === nextPath)
				) {
					delete row.dataset.dropPosition;
					return;
				}
				evt.preventDefault();
				if (evt.dataTransfer) evt.dataTransfer.dropEffect = "move";
				const prevDrop = el.querySelector<HTMLElement>("[data-drop-position]");
				if (prevDrop && prevDrop !== row) delete prevDrop.dataset.dropPosition;
				row.dataset.dropPosition = placement;
			}}
			data-on:dragleave={(evt, el) => {
				if (!el.dataset.pinnedDragPath || !(evt.target instanceof Element))
					return;
				const row = evt.target.closest<HTMLElement>("[data-drop-position]");
				if (
					row &&
					!(
						evt.relatedTarget instanceof Node &&
						row.contains(evt.relatedTarget)
					)
				) {
					delete row.dataset.dropPosition;
				}
			}}
			data-on:drop={(evt, el) => {
				const source = el.dataset.pinnedDragPath;
				if (!source || !(evt.target instanceof Element)) return;
				const row = evt.target.closest<HTMLElement>("[data-pinned-reorder]");
				if (!row) return;
				const targetPath = row.dataset.pinnedReorder ?? "";
				if (source === targetPath) return;
				evt.preventDefault();
				const placement = row.dataset.dropPosition || "before";
				delete el.dataset.pinnedDragPath;
				const dragging = el.querySelector<HTMLElement>("[data-dragging]");
				if (dragging) delete dragging.dataset.dragging;
				const drop = el.querySelector<HTMLElement>("[data-drop-position]");
				if (drop) delete drop.dataset.dropPosition;
				ds.post(endpoints.sessionSidebarPinReorder, {
					payload: {
						sessionPath: source,
						targetSessionPath: targetPath,
						placement,
					},
					retry: "never",
				});
			}}
			data-on:dragend={(_, el) => {
				delete el.dataset.pinnedDragPath;
				const dragging = el.querySelector<HTMLElement>("[data-dragging]");
				if (dragging) delete dragging.dataset.dragging;
				const drop = el.querySelector<HTMLElement>("[data-drop-position]");
				if (drop) delete drop.dataset.dropPosition;
			}}
			data-on:keydown={(evt) => {
				if (
					!evt.altKey ||
					evt.ctrlKey ||
					evt.metaKey ||
					evt.shiftKey ||
					(evt.code !== "ArrowUp" && evt.code !== "ArrowDown") ||
					!(evt.target instanceof Element)
				) {
					return;
				}
				const row = evt.target.closest<HTMLElement>("[data-pinned-reorder]");
				if (!row) return;
				const sibling =
					evt.code === "ArrowUp"
						? row.previousElementSibling
						: row.nextElementSibling;
				const target =
					sibling instanceof HTMLElement
						? sibling.dataset.pinnedReorder
						: undefined;
				if (!target) return;
				evt.preventDefault();
				ds.post(endpoints.sessionSidebarPinReorder, {
					payload: {
						sessionPath: row.dataset.pinnedReorder ?? "",
						targetSessionPath: target,
						placement: evt.code === "ArrowUp" ? "before" : "after",
					},
					retry: "never",
				});
			}}
			data-indicator:_session-switching
		>
			{body}
			{archiveBody && (
				<details id="session-sidebar-archive" data-preserve-attr="open">
					<summary class="session-group-heading">
						<span>Archive</span>
						<span class="session-group-rule" aria-hidden="true" />
						<Icon name="chevron-left" />
					</summary>
					<div class="session-archive-body">
						{archiveBody}
						{pageTrigger}
					</div>
				</details>
			)}
			{!archiveBody && pageTrigger}
			{state.sessionCatalogLoading && (
				<div class="session-sidebar-loading">{loaderIcon()}</div>
			)}
		</div>,
	);
}

function renderWorkspaceGroups(
	state: SessionSidebarState,
	grouped: WorkspaceGroupedSessions,
	options: {
		forceOpenGroupId?: string;
		previousWorkspaceIds?: ReadonlySet<string>;
	},
): string {
	const collapsed = new Set(state.collapsedSessionWorkspaces);
	const reorderPinned = grouped.pinned.length > 1;
	let shortcutCursor = 0;
	const nextIndex = () => shortcutCursor++;
	const renderGroup = (group: SessionWorkspaceGroup, archived: boolean) => {
		const id = sessionWorkspaceGroupId(group.key, archived);
		const open = !archived && !collapsed.has(id);
		const visible = group.sessions.slice(0, workspaceGroupLimit(id, state));
		const remaining = group.sessions.length - visible.length;
		const peek: SessionWorkspaceGroup["sessions"] = [];
		const body: SessionWorkspaceGroup["sessions"] = [];
		for (const entry of visible) {
			(!archived && !open && sessionStatus(entry.session, state) === "completed"
				? peek
				: body
			).push(entry);
		}
		const hasActive = group.sessions.some(
			({ session }) => session.path === state.currentSessionPath,
		);
		const forceOpen =
			open &&
			(id === options.forceOpenGroupId ||
				(options.previousWorkspaceIds !== undefined &&
					!options.previousWorkspaceIds.has(id)));
		const faviconUrl = `${endpoints.sessionsFavicon}?cwd=${encodeURIComponent(group.faviconCwd)}`;
		return (
			<>
				<details
					id={id}
					class="session-workspace-group"
					data-active={hasActive && "true"}
					open={open}
					data-preserve-attr={forceOpen ? undefined : "open"}
					data-on:toggle={
						!archived
							? {
									// Wait for the 150ms ::details-content transition before morphing the sidebar.
									debounce: "200ms",
									run: (_, el) =>
										ds.post(endpoints.sessionSidebarGroupToggle, {
											payload: {
												groupId: id,
												open: el.open,
											},
											retry: "never",
										}),
								}
							: undefined
					}
				>
					<summary class="session-workspace-heading" title={group.path}>
						<span
							class="session-favicon session-workspace-favicon"
							style={`--favicon: url("${faviconUrl}"); --favicon-open: url("${faviconUrl}&open=1")`}
							aria-hidden="true"
						/>
						<span class="session-workspace-name">{group.label}</span>
						<Icon name="chevron-left" />
					</summary>
					<ul class="session-workspace-list">
						{body.map(({ session, branch }) =>
							renderSessionSidebarRow(
								session,
								open ? nextIndex() : undefined,
								state,
								false,
								{ compact: true, worktreeBranch: branch },
							),
						)}
						{remaining > 0 && (
							<li id={`${id}-more`}>
								<button
									type="button"
									class="session-workspace-more-button"
									data-on:click={(_, el) => {
										el.blur();
										ds.post(endpoints.sessionsMore, {
											payload: { groupId: id },
											retry: "never",
										});
									}}
								>
									<span>show more</span>
									<span class="session-workspace-more-count">
										{remaining}
									</span>
								</button>
							</li>
						)}
					</ul>
				</details>
				{peek.length > 0 && (
					<ul
						id={`${id}-completed`}
						class="session-workspace-list session-workspace-peek"
					>
						{peek.map(({ session, branch }) =>
							renderSessionSidebarRow(session, nextIndex(), state, false, {
								compact: true,
								worktreeBranch: branch,
							}),
						)}
					</ul>
				)}
			</>
		);
	};

	return renderSidebarShell(
		state,
		<>
			{grouped.pinned.length > 0 && (
				<ul id="session-sidebar-pinned-list">
					<li class="session-date-heading">
						<h3 id="session-sidebar-pinned" class="session-group-heading">
							<span>Pinned</span>
							<span class="session-group-rule" aria-hidden="true" />
						</h3>
					</li>
					{grouped.pinned.map((session) =>
						renderSessionSidebarRow(session, nextIndex(), state, true, {
							compact: true,
							showWorkspaceIcon: true,
							reorder: reorderPinned,
						}),
					)}
				</ul>
			)}
			<div id="session-sidebar-workspace-list" class="session-workspace-groups">
				{grouped.inlineWorkspaces.map((group) => renderGroup(group, false))}
			</div>
		</>,
		state.sessionSidebar.archive && grouped.archiveWorkspaces.length > 0 ? (
			<div id="session-sidebar-archive-list" class="session-workspace-groups">
				{grouped.archiveWorkspaces.map((group) => renderGroup(group, true))}
			</div>
		) : undefined,
	);
}

function renderDateGroups(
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
	return renderSidebarShell(
		state,
		<ul id="session-sidebar-recent-list">
			{inlineGroups.map((group) => renderSessionDateGroup(group, state))}
		</ul>,
		showArchive ? (
			<ul id="session-sidebar-archive-list">
				{archiveGroups.map((group) => renderSessionDateGroup(group, state))}
			</ul>
		) : undefined,
		pageTrigger,
	);
}

function renderSessionDateGroup(group: SessionDateGroup, state: SessionSidebarState) {
	const reorderPinned = group.key === "pinned" && group.sessions.length > 1;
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
			{group.sessions.map(({ session, index }) =>
				renderSessionSidebarRow(session, index, state, group.key === "pinned", {
					reorder: reorderPinned,
				}),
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
			data-on-intersect={{
				once: true,
				run: () => ds.post(endpoints.sessionsMore, { payload: {} }),
			}}
		>
			<span data-show={() => $._sessionPageLoading} style="display: none">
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

type SessionWorkspaceGroup = {
	key: string;
	label: string;
	path: string;
	faviconCwd: string;
	sessions: Array<{ session: AppSessionSummary; branch?: string }>;
};

type WorkspaceGroupedSessions = {
	pinned: AppSessionSummary[];
	inlineWorkspaces: SessionWorkspaceGroup[];
	archiveWorkspaces: SessionWorkspaceGroup[];
};

function groupSessionsByWorkspace(
	state: SessionSidebarState,
	options: { includeArchive?: boolean; now?: Date } = {},
): WorkspaceGroupedSessions {
	const { includeArchive = true, now = new Date() } = options;
	const { archive, archiveAfterDays, workspaceSort } = state.sessionSidebar;
	const pinnedPaths = new Set(state.pinnedSessionPaths);
	const pinned: AppSessionSummary[] = [];
	const source = state.allSessions ?? state.sessions;
	const parents = parentWorkspacesByName(source);
	const inlineMap = new Map<string, SessionWorkspaceGroup>();
	const archiveMap = new Map<string, SessionWorkspaceGroup>();

	for (const session of source) {
		if (pinnedPaths.has(session.path)) {
			pinned.push(session);
			continue;
		}
		const date = sessionDate(session.modifiedAt);
		const diff = date ? calendarDayDifference(date, now) : undefined;
		const archived =
			archive &&
			!sessionStatus(session, state) &&
			session.path !== state.currentSessionPath &&
			(diff === undefined || diff >= archiveAfterDays);
		if (archived && !includeArchive) continue;
		const workspace = resolveSessionWorkspace(session.cwd, parents);
		const target = archived ? archiveMap : inlineMap;
		let group = target.get(workspace.key);
		if (!group) {
			group = { ...workspace, sessions: [] };
			target.set(workspace.key, group);
		}
		group.sessions.push({ session, branch: workspace.branch });
	}

	const order = (map: Map<string, SessionWorkspaceGroup>) => {
		const groups = map.values().toArray();
		return workspaceSort === "recent"
			? groups
			: groups.toSorted(
					(a, b) =>
						workspaceCollator.compare(a.label, b.label) ||
						a.path.localeCompare(b.path) ||
						a.key.localeCompare(b.key),
				);
	};

	return {
		pinned,
		inlineWorkspaces: order(inlineMap),
		archiveWorkspaces: includeArchive ? order(archiveMap) : [],
	};
}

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
	index: number | undefined,
	state: SessionSidebarState,
	pinned: boolean,
	options: {
		compact?: boolean;
		showWorkspaceIcon?: boolean;
		worktreeBranch?: string;
		reorder?: boolean;
	} = {},
) {
	const {
		compact = false,
		showWorkspaceIcon = false,
		worktreeBranch,
		reorder = false,
	} = options;
	const current = session.path === state.currentSessionPath;
	const status = sessionStatus(session, state);
	const shortcutDigit = index !== undefined && index < 9 && String(index + 1);
	const deletable = status !== "running";
	const faviconUrl =
		showWorkspaceIcon &&
		`${endpoints.sessionsFavicon}?cwd=${encodeURIComponent(session.cwd)}`;
	const rowAction = (
		<SessionRowAction
			session={session}
			shortcut={!current && shortcutDigit && `ctrl ${shortcutDigit}`}
			deletable={deletable}
			pinned={pinned}
		/>
	);
	return (
		<li
			id={sessionSidebarRowId(session.path)}
			class={["session-sidebar-row", compact && "session-sidebar-row-compact"]}
			draggable={reorder ? "true" : undefined}
			data-pinned-reorder={reorder && session.path}
		>
			<button
				type="button"
				class="session-sidebar-row-button"
				data-size="lg"
				data-active={current && "true"}
				aria-current={current && "true"}
				aria-label={session.title}
				data-session-path={session.path}
				data-session-shortcut={shortcutDigit}
				data-session-pinned={pinned}
				data-session-running={status === "running"}
			/>
			<span class="session-sidebar-row-content">
				<span class="session-row-heading">
					{faviconUrl && (
						<span
							class="session-favicon"
							style={`--favicon: url("${faviconUrl}")`}
							aria-hidden="true"
						/>
					)}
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
					{compact && worktreeBranch && (
						<span class="session-worktree-branch" title={worktreeBranch}>
							{worktreeBranch}
						</span>
					)}
					{compact && rowAction}
				</span>
				{!compact && (
					<span class="session-row-meta">
						<SessionSubtitle
							session={session}
							class="fine-print session-row-subtitle"
							workspaceNameOnly
							showSubtitle={false}
						/>
						{rowAction}
					</span>
				)}
			</span>
		</li>
	);
}

const sessionContextMenuAction = ds<HTMLElement, MouseEvent>((evt, el) => {
	if (!(evt.target instanceof Element)) return;
	const row = evt.target.closest<HTMLElement>(".session-sidebar-row");
	const btn = row?.querySelector<HTMLElement>("[data-session-path]");
	if (!row || !btn || evt.target.closest("input, textarea")) return;
	const menu = $._sessionContextMenu;
	const anchor = $._sessionContextAnchor;
	if (!menu || !anchor) return;
	evt.preventDefault();
	menu.togglePopover(false);
	const openRow = el.querySelector<HTMLElement>("[data-context-open]");
	if (openRow) delete openRow.dataset.contextOpen;
	row.dataset.contextOpen = "";
	$.sessionContextPath = btn.dataset.sessionPath ?? "";
	$._sessionContextTitle = btn.ariaLabel ?? "";
	$._sessionContextPinned = btn.dataset.sessionPinned !== undefined;
	$._sessionContextRunning = btn.dataset.sessionRunning !== undefined;
	$._sessionContextCurrent = btn.ariaCurrent === "true";
	const rect = evt.clientX || evt.clientY ? null : row.getBoundingClientRect();
	anchor.style.left = `${rect ? rect.left + 16 : evt.clientX}px`;
	anchor.style.top = `${rect ? rect.bottom : evt.clientY}px`;
	menu.showPopover({ source: anchor });
});

function renderSessionContextMenu() {
	return (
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
				data-signals__ifmissing={{
					sessionContextPath: "",
					_sessionContextTitle: "",
					_sessionContextPinned: false,
					_sessionContextRunning: false,
					_sessionContextCurrent: false,
				}}
				data-on:click={(evt, el) =>
					evt.target instanceof Element &&
					evt.target.closest("[role=menuitem]:not(:disabled)") &&
					el.hidePopover()
				}
				data-on:toggle={(evt, el) =>
					evt.newState === "closed" &&
					!el.matches(":popover-open") &&
					el.parentElement
						?.querySelector("[data-context-open]")
						?.removeAttribute("data-context-open")
				}
			>
				<button
					type="button"
					role="menuitem"
					autofocus
					data-text={() => ($._sessionContextPinned ? "Unpin" : "Pin")}
					data-on:click={() =>
						ds.post(endpoints.sessionSidebarPin, {
							payload: { sessionPath: $.sessionContextPath },
							retry: "never",
						})
					}
				>
					Pin
				</button>
				<button
					type="button"
					role="menuitem"
					data-attr:disabled={() => $._sessionTransitionStatus === "loading"}
					data-on:click={() =>
						ds.post(endpoints.sessionsFork, {
							payload: { sessionPath: $.sessionContextPath },
							retry: "never",
						})
					}
				>
					Fork
				</button>
				<button
					type="button"
					role="menuitem"
					commandfor="workspace-dialog"
					command="show-popover"
					data-attr:disabled={() => $._sessionTransitionStatus === "loading"}
					data-on:click={() => ($._workspaceAction = "fork")}
				>
					Fork to workspace
				</button>
				<button
					type="button"
					role="menuitem"
					data-on:click={() => {
						$.sessionRenamePath = $.sessionContextPath;
						$.sessionRenameTitle = $._sessionContextTitle;
					}}
				>
					Rename
				</button>
				<button
					type="button"
					role="menuitem"
					data-on:click={() =>
						ds.post(endpoints.sessionsRegenerateTitle, {
							payload: { sessionPath: $.sessionContextPath },
							retry: "never",
						})
					}
				>
					Regenerate title
				</button>
				<button
					type="button"
					role="menuitem"
					style="display: none"
					data-show={() => $._sessionContextRunning}
					data-on:click={() =>
						$._sessionContextCurrent
							? ds.post(endpoints.abort, {
									payload: {},
									retry: "never",
								})
							: ds.post(endpoints.sessionsBackgroundAbort, {
									payload: {
										backgroundSessionPath: $.sessionContextPath,
									},
									retry: "never",
								})
					}
				>
					Stop
				</button>
				<button
					type="button"
					role="menuitem"
					data-on:click={() => window.piUi.copyText($.sessionContextPath)}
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
					data-attr:disabled={() => $._sessionContextRunning}
					data-on:click={() => {
						$.sessionDeletePath = $.sessionContextPath;
						$.sessionDeleteTitle = $._sessionContextTitle;
					}}
				>
					Delete
				</button>
			</div>
		</>
	);
}
