import { type AutocompleteItem, fuzzyFilter } from "@earendil-works/pi-tui";

import { endpoints } from "#src/server/routes/endpoints.ts";
import type {
	WorkspaceDirectoryListing,
	WorkspaceSuggestion,
} from "#src/server/workspace-search.ts";
import {
	type AppSessionSummary,
	type AppSlashCommand,
	type AppStateSnapshot,
	type BackgroundSessionStatus,
	sessionStatus,
} from "#src/state/app-store.ts";
import { DateTime } from "#src/ui/date-time.tsx";
import { Icon } from "#src/ui/icon.tsx";
import { PickerList, PickerMetadata, PickerRow } from "#src/ui/picker-components.tsx";
import { SessionRenameTitle } from "#src/ui/session-rename.tsx";
import { SessionRowAction } from "#src/ui/session-row-action.tsx";
import { renderSessionPageTrigger } from "#src/ui/session-sidebar.tsx";
import { sessionStatusLabel } from "#src/ui/session-status.ts";
import { SessionSubtitle } from "#src/ui/session-summary.tsx";
import {
	resumeSessionShortcutAction,
	sessionListClickAction,
} from "#src/ui/session-transition.tsx";
import { StatusIcon } from "#src/ui/status-icon.tsx";
import { syncHtml } from "#src/ui/sync-html.ts";
import { uniqueStrings } from "#src/utils/format.ts";
import { formatHomePath, workspaceDisplayName } from "#src/utils/workspace.ts";

const bottomAnchoredPickerClass = "picker-list picker-list-bottom";

export function renderSlashPicker(
	state: AppStateSnapshot,
	query = "",
	argumentCompletions: readonly AutocompleteItem[] = [],
): string {
	const spaceIndex = query.indexOf(" ");
	const isArgumentMode = spaceIndex !== -1;
	const commandName = isArgumentMode ? query.slice(0, spaceIndex) : "";
	const commands = isArgumentMode
		? []
		: fuzzyFilter([...state.slashCommands], query, slashCommandName);
	const count = isArgumentMode ? argumentCompletions.length : commands.length;
	const hashInput = isArgumentMode
		? argumentCompletions.map((item) => item.value)
		: commands.map(slashCommandName);
	return syncHtml(
		<div
			id="prompt-slash-popover"
			class="prompt-picker-popover"
			style="display: none;"
			data-show={`$_slashPickerOpen && ${count > 0}`}
		>
			<div
				id="slash-picker"
				data-effect={`
					${Bun.hash(JSON.stringify(hashInput))}n;
					window.piUi.pickers.sync(true);
				`}
			>
				<PickerList
					id="slash-picker-list"
					label={isArgumentMode ? "Command arguments" : "Commands"}
					class={bottomAnchoredPickerClass}
				>
					{isArgumentMode
						? argumentCompletions.map((item, index) =>
								renderSlashArgumentRow(commandName, item, index),
							)
						: commands.map((item, index) => renderSlashRow(item, index))}
				</PickerList>
			</div>
		</div>,
	);
}

function renderSlashArgumentRow(
	commandName: string,
	item: AutocompleteItem,
	index: number,
): string {
	const completion = `/${commandName} ${item.value}`;
	return syncHtml(
		<li
			id={`slash-option-${encodeURIComponent(item.value)}`}
			role="option"
			class="picker-row"
			aria-selected={index === 0 ? "true" : "false"}
			data-preserve-attr="aria-selected"
			data-slash-row
			data-picker-kind="slash"
			data-on:click={`window.piUi.pickers.completeText(${JSON.stringify(completion)});`}
		>
			<div class="picker-row-button">
				<span class="picker-row-content">
					<span class="slash-command-title">
						<span class="slash-command-name" safe>
							{item.label}
						</span>
					</span>
					{item.description && (
						<span class="picker-row-description" safe>
							{item.description}
						</span>
					)}
				</span>
			</div>
		</li>,
	);
}

function slashCommandName(item: AppSlashCommand): string {
	return item.name.toLowerCase();
}

function renderSlashRow(item: AppSlashCommand, index: number): string {
	const label = `/${item.name}`;
	const name = slashCommandName(item);
	const runsImmediately = item.source === "system" && !item.argumentHint;
	const clickAction = runsImmediately
		? `window.piUi.messageScroll.scrollBottom();
			$prompt = '';
			@post('${endpoints.prompt}', { payload: { prompt: ${JSON.stringify(label)} }, retry: 'never' });`
		: `window.piUi.pickers.complete(${JSON.stringify(item.name)});`;
	return syncHtml(
		<li
			id={`slash-option-${encodeURIComponent(name)}`}
			role="option"
			class="picker-row"
			aria-selected={index === 0 ? "true" : "false"}
			data-preserve-attr="aria-selected"
			data-slash-row
			data-picker-kind="slash"
			data-on:click={clickAction}
		>
			<div class="picker-row-button">
				<span class="picker-row-content">
					<span class="slash-command-title">
						<span class="slash-command-name" safe>
							{label}
						</span>
						{item.argumentHint && (
							<span class="slash-command-argument" safe>
								{item.argumentHint}
							</span>
						)}
					</span>
					<span class="picker-row-description" safe>
						{item.description || item.source}
					</span>
				</span>
				<PickerMetadata text={item.source} />
			</div>
		</li>,
	);
}

export function renderWorkspaceDialogMenu(
	state: AppStateSnapshot,
	query = "",
	results: readonly WorkspaceSuggestion[] = [],
): string {
	const workspaces = uniqueStrings([
		state.projectRoot,
		...state.recentWorkspaces,
	]).filter((workspacePath) =>
		`${formatHomePath(workspacePath)} ${workspacePath}`
			.toLowerCase()
			.includes(query.toLowerCase()),
	);
	return syncHtml(
		<div
			role="listbox"
			id="workspace-menu"
			data-attr:aria-busy="$_sessionTransitionStatus === 'loading' ? 'true' : 'false'"
			class="command-menu"
			aria-orientation="vertical"
		>
			{renderWorkspaceSearchResults(workspaces, results, state.projectRoot)}
		</div>,
	);
}

export function renderFilePickerResults(items: readonly AutocompleteItem[]): string {
	return syncHtml(
		<div
			id="file-picker-results"
			aria-live="polite"
			data-init="window.piUi.pickers.sync(true)"
		>
			<PickerList
				id="file-picker-list"
				label="Files"
				class={bottomAnchoredPickerClass}
			>
				{items.map((item, index) => (
					<PickerRow
						kind="file"
						value={item.value}
						label={item.label}
						description={item.description ?? ""}
						metadata={item.label.endsWith("/") ? "dir" : "file"}
						selected={index === 0}
					/>
				))}
			</PickerList>
		</div>,
	);
}

export function renderWorkspaceBrowserContent(
	listing: WorkspaceDirectoryListing,
): string {
	const createFolderAction = `if (!$_workspaceFolderSaving && document.getElementById('workspace-folder-name').reportValidity()) {
		@post('${endpoints.workspaceCreateFolder}', {
			payload: { workspacePath: ${JSON.stringify(listing.path)}, folderName: $_workspaceFolderName, showHidden: $_workspaceBrowserShowHidden },
			retry: 'never',
		});
	}`;
	return syncHtml(
		<div
			id="workspace-browser-content"
			class="dialog-panel workspace-browser-panel"
			data-signals__ifmissing="{
				_workspaceFolderCreating: false,
				_workspaceFolderName: '',
				_workspaceFolderError: '',
				_workspaceFolderSaving: false,
			}"
		>
			<header>
				<div class="workspace-browser-heading">
					<h2 id="workspace-browser-title">
						<span data-show="$_workspaceAction !== 'fork'">
							Select folder
						</span>
						<span data-show="$_workspaceAction === 'fork'">
							Fork session to folder
						</span>
					</h2>
					<button
						type="button"
						class="btn"
						data-variant={listing.showHidden ? "secondary" : "ghost"}
						data-size="xs"
						data-attr:data-variant="$_workspaceBrowserShowHidden ? 'secondary' : 'ghost'"
						aria-label={
							listing.showHidden
								? "Hide hidden folders"
								: "Show hidden folders"
						}
						aria-pressed={listing.showHidden ? "true" : "false"}
						data-attr:aria-label="$_workspaceBrowserShowHidden ? 'Hide hidden folders' : 'Show hidden folders'"
						data-attr:aria-pressed="$_workspaceBrowserShowHidden ? 'true' : 'false'"
						data-on:click={`
							$_workspaceBrowserShowHidden = !$_workspaceBrowserShowHidden;
							${browseWorkspaceAction(JSON.stringify(listing.path))};
						`}
					>
						<span data-show="!$_workspaceBrowserShowHidden">Show hidden</span>
						<span data-show="$_workspaceBrowserShowHidden">Hide hidden</span>
					</button>
				</div>
				<p class="workspace-browser-path" title={listing.path} safe>
					{formatHomePath(listing.path)}
				</p>
			</header>
			<div class="dialog-body workspace-browser-list">
				{listing.parent && renderWorkspaceBrowserDirectory(listing.parent, "..")}
				{listing.directories.map((directory) =>
					renderWorkspaceBrowserDirectory(
						directory,
						workspaceDisplayName(directory),
					),
				)}
				{listing.directories.length === 0 && (
					<p class="workspace-browser-empty">No folders found.</p>
				)}
			</div>
			<div
				id="workspace-folder-create"
				class="workspace-folder-create"
				data-show="$_workspaceFolderCreating"
				style="display: none"
			>
				<label for="workspace-folder-name">Folder name</label>
				<div
					class="workspace-folder-controls"
					data-indicator:_workspace-folder-saving
				>
					<input
						id="workspace-folder-name"
						class="input"
						type="text"
						required
						autocomplete="off"
						spellcheck="false"
						data-bind:_workspace-folder-name
						aria-describedby="workspace-folder-error"
						data-attr:aria-invalid="Boolean($_workspaceFolderError)"
						data-attr:disabled="$_workspaceFolderSaving"
						data-on:input="$_workspaceFolderError = ''"
						data-on:keydown={`if (evt.key === 'Enter' && !evt.isComposing) { evt.preventDefault(); ${createFolderAction} }`}
					/>
					<button
						type="button"
						class="btn"
						data-attr:disabled="$_workspaceFolderSaving"
						data-on:click={createFolderAction}
					>
						Create
					</button>
				</div>
				<p
					id="workspace-folder-error"
					class="workspace-folder-error"
					role="alert"
					data-text="$_workspaceFolderError"
				/>
			</div>
			<footer>
				<button
					type="button"
					class="btn workspace-new-folder"
					data-variant="ghost"
					aria-controls="workspace-folder-create"
					data-attr:aria-expanded="$_workspaceFolderCreating"
					data-attr:disabled="$_workspaceFolderSaving"
					data-on:click="
						$_workspaceFolderCreating = !$_workspaceFolderCreating;
						$_workspaceFolderError = '';
						if ($_workspaceFolderCreating)
							requestAnimationFrame(() => document.getElementById('workspace-folder-name').focus());
					"
				>
					New folder
				</button>
				<button
					type="button"
					class="btn"
					data-variant="outline"
					commandfor="workspace-browser-dialog"
					command="close"
				>
					Cancel
				</button>
				<button
					type="button"
					class="btn"
					data-attr:disabled="$_sessionTransitionStatus === 'loading'"
					data-on:click={openWorkspaceAction(
						JSON.stringify(listing.path),
						true,
					)}
				>
					<span data-show="$_workspaceAction !== 'fork'">Open folder</span>
					<span data-show="$_workspaceAction === 'fork'">Fork session</span>
				</button>
			</footer>
		</div>,
	);
}

export function renderWorkspaceBrowserError(path: string): string {
	return syncHtml(
		<div
			id="workspace-browser-content"
			class="dialog-panel workspace-browser-panel workspace-browser-error"
		>
			<header>
				<h2 id="workspace-browser-title">Select folder</h2>
			</header>
			<p class="dialog-body workspace-browser-error-message">
				Could not read{" "}
				<span class="workspace-browser-error-path" safe>
					{formatHomePath(path)}
				</span>
				.
			</p>
			<footer>
				<button
					type="button"
					class="btn"
					commandfor="workspace-browser-dialog"
					command="close"
				>
					Close
				</button>
			</footer>
		</div>,
	);
}

function renderWorkspaceBrowserDirectory(path: string, label: string): string {
	return syncHtml(
		<button
			type="button"
			class="workspace-browser-directory"
			data-indicator:_workspace-browser-loading
			data-attr:disabled="$_workspaceBrowserLoading"
			data-on:click={browseWorkspaceAction(JSON.stringify(path))}
		>
			<Icon name="folder" />
			<span class="workspace-browser-directory-name" safe>
				{label}
			</span>
		</button>,
	);
}

function renderWorkspaceSearchResults(
	recentWorkspaces: readonly string[],
	searchWorkspaces: readonly WorkspaceSuggestion[],
	currentWorkspacePath: string,
): string {
	const recent = uniqueStrings(recentWorkspaces);
	const search = uniqueStrings(
		searchWorkspaces.map((workspace) => workspace.path),
	).filter((workspacePath) => !recent.includes(workspacePath));
	return syncHtml(
		<div
			id="workspace-search-results"
			data-effect={`
				${Bun.hash(JSON.stringify([recent, search]))}n;
				queueMicrotask(() => window.piUi.controls.refresh(el.closest('.command')));
			`}
		>
			{recent.length > 0 &&
				renderWorkspaceGroup("Recent workspaces", recent, currentWorkspacePath)}
			{search.length > 0 &&
				renderWorkspaceGroup("Search results", search, currentWorkspacePath)}
		</div>,
	);
}

function renderWorkspaceGroup(
	heading: string,
	workspaces: readonly string[],
	currentWorkspacePath: string,
): string {
	const id =
		heading === "Recent workspaces"
			? "workspace-recent-heading"
			: "workspace-search-heading";
	return syncHtml(
		<div role="group" aria-labelledby={id}>
			<span id={id} class="workspace-group-heading command-group-label">
				{heading}
			</span>
			{workspaces.map((workspacePath) =>
				renderWorkspaceRow(workspacePath, workspacePath === currentWorkspacePath),
			)}
		</div>,
	);
}

function renderWorkspaceRow(workspacePath: string, current: boolean): string {
	const label = formatHomePath(workspacePath);
	const faviconUrl = `${endpoints.sessionsFavicon}?cwd=${encodeURIComponent(workspacePath)}`;
	return syncHtml(
		<div
			id={`workspace-option-${encodeURIComponent(workspacePath)}`}
			role="option"
			class="workspace-row"
			data-preserve-attr="class"
			tabindex="-1"
			aria-selected={current ? "true" : "false"}
			data-on:click={openWorkspaceAction(JSON.stringify(workspacePath))}
		>
			<span
				class="workspace-favicon"
				style={`--favicon: url("${faviconUrl}")`}
				aria-hidden="true"
			/>
			<span class="workspace-row-label" safe>
				{label}
			</span>
			{current && <span class="selection-dot" aria-hidden="true" />}
		</div>,
	);
}

function openWorkspaceAction(
	valueExpression: string,
	closeBrowserDialog = false,
): string {
	return `if ($_sessionTransitionStatus !== 'loading') {
		${
			closeBrowserDialog
				? "document.getElementById('workspace-browser-dialog')?.close();\n\t\t"
				: ""
		}if ($_workspaceAction === 'fork') {
			@post('${endpoints.sessionsForkToWorkspace}', {
				payload: {
					workspacePath: ${valueExpression},
					sessionPath: $sessionContextPath,
				},
				retry: 'never',
			});
			$sessionContextPath = '';
		} else {
			@post('${endpoints.workspaceOpen}', {
				payload: { workspacePath: ${valueExpression} },
				retry: 'never',
			});
		}
	}`;
}

function browseWorkspaceAction(
	valueExpression: string,
	showHiddenExpression = "$_workspaceBrowserShowHidden",
): string {
	return `@get('${endpoints.workspaceBrowse}', {
		payload: {
			workspacePath: ${valueExpression},
			showHidden: ${showHiddenExpression},
		},
		requestCancellation: 'cleanup',
	})`;
}

export function renderSessionPicker(state: AppStateSnapshot): string {
	return syncHtml(
		<>
			<div
				role="listbox"
				id="session-menu"
				data-attr:aria-busy="$_sessionTransitionStatus === 'loading' ? 'true' : 'false'"
				class="session-menu"
				aria-orientation="vertical"
				data-signals:background-session-path__ifmissing="''"
			>
				{renderSessionPickerContent(state)}
			</div>
			<p class="command-empty" role="status">
				No matching sessions.
			</p>
		</>,
	);
}

type SessionPickerState = Pick<
	AppStateSnapshot,
	"activityText" | "currentSessionPath" | "sessions" | "sessionsHasMore"
>;

export function renderSessionPickerContent(
	state: SessionPickerState,
	query = "",
): string {
	return syncHtml(
		<div
			id="session-menu-content"
			class="session-menu-content"
			data-on:click={sessionListClickAction({ closeDialog: true })}
			data-indicator:_session-switching
			data-effect={`
				${Bun.hash(JSON.stringify([query, ...state.sessions.map((session) => session.path)]))}n;
				queueMicrotask(() => window.piUi.controls.refresh(el.closest('.command'), { resetScroll: ${query.trim() !== ""} }));
			`}
		>
			{state.sessions.map((session, index) => {
				const current = session.path === state.currentSessionPath;
				return renderSessionRow(
					session,
					index,
					current,
					sessionStatus(session, state),
				);
			})}
			{state.sessionsHasMore &&
				renderSessionPageTrigger(`session-menu-page-${state.sessions.length}`)}
		</div>,
	);
}

function sessionRowId(path: string): string {
	return `session-row-${encodeURIComponent(path)}`;
}

function renderSessionRow(
	session: AppSessionSummary,
	index: number,
	current: boolean,
	displayStatus: BackgroundSessionStatus | undefined,
): string {
	const shortcut = index < 9 ? `ctrl ${index + 1}` : undefined;
	const deletable = displayStatus !== "running";
	return syncHtml(
		<div
			id={sessionRowId(session.path)}
			role="option"
			tabindex="-1"
			aria-selected={current ? "true" : "false"}
			data-preserve-attr="class"
			data-keep-command-open
			data-session-path={session.path}
			data-on:keydown__window={
				shortcut
					? resumeSessionShortcutAction(session.path, index, { inDialog: true })
					: undefined
			}
		>
			<span class="session-row-heading">
				<span
					class={[
						"session-status-transition",
						!displayStatus && "session-status-empty",
					]}
					aria-hidden={displayStatus ? undefined : "true"}
				>
					{displayStatus && (
						<StatusIcon
							state={displayStatus === "running" ? "running" : "success"}
							label={sessionStatusLabel(displayStatus, current)}
						/>
					)}
				</span>
				{current ? (
					<SessionRenameTitle session={session} />
				) : (
					<span class="session-row-title session-menu-title" safe>
						{session.title}
					</span>
				)}
				{current && <span class="selection-dot" aria-hidden="true" />}
				<DateTime dateTime={session.modifiedAt} label={session.modified} />
				{displayStatus === "running" && (
					<button
						type="button"
						class="btn session-menu-abort"
						data-variant="destructive"
						data-size="icon-xs"
						aria-label={`Abort ${current ? "current" : "background"} session ${session.title}`}
						data-on:click__stop={
							current
								? `@post('${endpoints.abort}', { payload: {}, retry: 'never' })`
								: `
						$backgroundSessionPath = ${JSON.stringify(session.path)};
						@post('${endpoints.sessionsBackgroundAbort}', {
						retry: 'never',
						payload: { backgroundSessionPath: $backgroundSessionPath },
						});
						`
						}
					>
						<Icon name="square" />
					</button>
				)}
			</span>
			<span class="session-row-meta">
				<SessionSubtitle
					session={session}
					class="fine-print session-row-subtitle"
				/>
				<SessionRowAction
					session={session}
					shortcut={current ? undefined : shortcut}
					deletable={deletable}
				/>
			</span>
		</div>,
	);
}
