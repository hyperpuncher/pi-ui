import { dirname } from "node:path";

import { type AutocompleteItem, fuzzyFilter } from "@earendil-works/pi-tui";

import { endpoints } from "#src/server/routes/endpoints.ts";
import {
	specialWorkspaceIcon,
	type WorkspaceIconName,
} from "#src/server/workspace-favicon.ts";
import {
	WORKSPACE_DRIVES_PATH,
	type WorkspaceDirectoryListing,
	type WorkspaceSuggestion,
} from "#src/server/workspace-search.ts";
import {
	type AppSessionSummary,
	type AppSlashCommand,
	type AppStateSnapshot,
	type BackgroundSessionStatus,
	sessionStatus,
} from "#src/state/app-store.ts";
import { resetCommandDialogOnOpen } from "#src/ui/command-menu.tsx";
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

export function renderWorkspaceDialog(state: AppStateSnapshot): string {
	const dialogClickAction = `
		const browse = evt.target.closest('[data-browse-path]');
		if (browse) {
			@get('${endpoints.workspaceBrowse}', {
				payload: {
					workspacePath: browse.dataset.browsePath,
					showHidden: browse.dataset.browseHidden === 'true',
				},
				requestCancellation: 'cleanup',
			});
			requestAnimationFrame(() => $_wsInput?.focus());
			return;
		}
		const open = evt.target.closest('[data-open-workspace]');
		if (open) {
			${openWorkspaceAction("open.dataset.openWorkspace", "open.hasAttribute('data-close-workspace-dialog')")}
		}
	`;

	return syncHtml(
		<dialog
			id="workspace-dialog"
			class="command-dialog command-medium workspace-dialog"
			aria-label="Change workspace"
			data-on:click={dialogClickAction}
			data-on:toggle={`if (evt.newState === 'closed' && el.querySelector('[data-workspace-mode="browse"]')) {
				@get('${endpoints.workspaceBrowse}', { payload: { mode: 'recent' }, requestCancellation: 'cleanup' });
			}
			${resetCommandDialogOnOpen}`}
			data-attr:aria-label="$_workspaceAction === 'fork' ? 'Fork session to workspace' : 'Change workspace'"
			data-preserve-attr="open"
			data-signals__ifmissing="{
				_workspaceAction: 'open',
				_workspaceFolderCreating: false,
				_workspaceFolderName: '',
				_workspaceFolderError: '',
			}"
			closedby="any"
		>
			{renderWorkspacePickerRecent(state)}
		</dialog>,
	);
}

type WorkspaceRecentState = Pick<AppStateSnapshot, "projectRoot" | "recentWorkspaces">;

export function renderWorkspacePickerRecent(state: WorkspaceRecentState): string {
	return syncHtml(
		<div
			id="workspace-dialog-body"
			class="command workspace-command"
			data-workspace-mode="recent"
			tabindex="-1"
			autofocus
		>
			{renderWorkspacePickerHeader("recent")}
			{renderWorkspaceSearchInput({
				label: "Search workspaces",
				placeholder: "Type a path or search workspaces…",
				dynamicPlaceholder:
					"$_workspaceAction === 'fork' ? 'Choose a destination workspace…' : 'Type a path or search workspaces…'",
				keydown:
					"if (!evt.isComposing && evt.key === 'Tab' && !evt.shiftKey && !evt.ctrlKey && !evt.metaKey && !evt.altKey) { evt.preventDefault(); $_wsBrowseTab?.click(); }",
				onInput: `@post('${endpoints.workspaceSearch}', { payload: { workspaceDraft: $workspaceDraft }, requestCancellation: 'cleanup' })`,
			})}
			<div
				role="listbox"
				id="workspace-menu"
				data-attr:aria-busy="$_sessionTransitionStatus === 'loading' ? 'true' : 'false'"
				class="command-menu workspace-menu"
				aria-orientation="vertical"
			>
				{renderWorkspaceDialogMenu(state)}
			</div>
		</div>,
	);
}

export function renderWorkspaceDialogMenu(
	state: WorkspaceRecentState,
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
	return renderWorkspaceSearchResults(workspaces, results, state.projectRoot);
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
						selected={index === 0}
					/>
				))}
			</PickerList>
		</div>,
	);
}

export function renderWorkspaceBrowserContent(
	listing: WorkspaceDirectoryListing,
	query = "",
): string {
	const trimmed = query.trim();
	const lower = trimmed.toLowerCase();
	const activeDrive =
		listing.drives.length > 0 && !listing.isDrivesRoot
			? listing.path.slice(0, 3).toUpperCase()
			: "";
	const directories = listing.directories
		.map((directory) => ({
			directory,
			label: listing.isDrivesRoot ? directory : workspaceDisplayName(directory),
		}))
		.filter(({ label }) => !lower || label.toLowerCase().includes(lower));
	const canGoToPath = /^([a-zA-Z]:|[~/\\])/.test(trimmed);

	return renderWorkspacePickerBrowseShell(
		listing.path,
		listing.showHidden,
		!listing.isDrivesRoot,
		<>
			<div class="workspace-browser-bar">
				<nav class="workspace-breadcrumbs" aria-label="Current path">
					{listing.breadcrumbs.map((crumb, index) => (
						<>
							{index > 0 && (
								<span class="workspace-breadcrumb-sep" aria-hidden="true">
									/
								</span>
							)}
							<button
								type="button"
								class={
									index === listing.breadcrumbs.length - 1
										? "workspace-breadcrumb current"
										: "workspace-breadcrumb"
								}
								data-browse-path={crumb.path}
								data-browse-hidden={String(listing.showHidden)}
								safe
							>
								{crumb.label}
							</button>
						</>
					))}
				</nav>
				<div class="workspace-quick-jumps">
					{listing.drives.map((drive) =>
						renderWorkspaceJumpPill(
							drive.slice(0, 2),
							drive,
							activeDrive === drive.toUpperCase(),
							listing.showHidden,
						),
					)}
					{renderWorkspaceJumpPill(
						"~ Home",
						listing.homePath,
						listing.path === listing.homePath,
						listing.showHidden,
					)}
					{listing.drives.length === 0 &&
						renderWorkspaceJumpPill(
							"/ Root",
							"/",
							listing.path === "/",
							listing.showHidden,
						)}
				</div>
			</div>
			<div
				role="listbox"
				id="workspace-menu"
				class="command-menu workspace-menu workspace-browser-list"
				aria-orientation="vertical"
				data-effect={`
					${Bun.hash(JSON.stringify([listing.path, directories, trimmed, listing.showHidden]))}n;
					queueMicrotask(() => window.piUi.controls.refresh(el.closest('.command')));
				`}
			>
				{listing.parent &&
					!trimmed &&
					renderWorkspaceBrowserOption(
						listing.parent,
						listing.parent === WORKSPACE_DRIVES_PATH ? ".. (This PC)" : "..",
						"parent",
						"arrow-up",
						listing.showHidden,
					)}
				{directories.map(({ directory, label }, index) =>
					renderWorkspaceBrowserOption(
						directory,
						label,
						`dir-${index}`,
						specialWorkspaceIcon(directory, { homeDir: listing.homePath }) ??
							"folder",
						listing.showHidden,
					),
				)}
				{canGoToPath && (
					<div
						id="workspace-browser-goto"
						role="option"
						class="workspace-browser-directory"
						data-keep-command-open=""
						data-preserve-attr="class"
						data-browse-path={trimmed}
						data-browse-hidden={String(listing.showHidden)}
						tabindex="-1"
					>
						<Icon name="folder-open" />
						<span class="workspace-browser-directory-name" safe>
							Go to {trimmed}
						</span>
					</div>
				)}
				{directories.length === 0 && !canGoToPath && (
					<p class="workspace-browser-empty">
						{trimmed ? "No matching folders." : "No folders found."}
					</p>
				)}
			</div>
		</>,
	);
}

export function renderWorkspaceBrowserError(path: string, fallbackHome = "~"): string {
	const parent = dirname(path);
	return renderWorkspacePickerBrowseShell(
		path,
		false,
		false,
		<>
			<div class="workspace-browser-bar">
				<div class="workspace-quick-jumps">
					{parent &&
						parent !== path &&
						renderWorkspaceJumpPill("Go up", parent, false, false)}
					{renderWorkspaceJumpPill("~ Home", fallbackHome, false, false)}
					{process.platform === "win32" &&
						renderWorkspaceJumpPill(
							"This PC",
							WORKSPACE_DRIVES_PATH,
							false,
							false,
						)}
				</div>
			</div>
			<div
				role="listbox"
				id="workspace-menu"
				class="command-menu workspace-menu workspace-browser-list"
				aria-orientation="vertical"
			>
				<p class="workspace-browser-error-message">
					Could not read{" "}
					<span class="workspace-browser-error-path" safe>
						{formatHomePath(path)}
					</span>
					.
				</p>
			</div>
		</>,
	);
}

function renderWorkspacePickerHeader(
	mode: "recent" | "browse",
	currentPath = "",
	showHidden = false,
): string {
	return syncHtml(
		<div class="workspace-dialog-header">
			<div
				class="segmented-control"
				role="tablist"
				aria-label="Workspace picker mode"
			>
				<button
					type="button"
					role="tab"
					data-ref:_ws-recent-tab
					aria-selected={mode === "recent" ? "true" : "false"}
					data-on:click={
						mode === "browse"
							? `@get('${endpoints.workspaceBrowse}', { payload: { mode: 'recent' }, requestCancellation: 'cleanup' }); requestAnimationFrame(() => $_wsInput?.focus());`
							: "requestAnimationFrame(() => $_wsInput?.focus());"
					}
				>
					Recent
				</button>
				<button
					type="button"
					role="tab"
					data-ref:_ws-browse-tab
					aria-selected={mode === "browse" ? "true" : "false"}
					data-on:click={
						mode === "recent"
							? `@get('${endpoints.workspaceBrowse}', { payload: { workspacePath: $workspaceDraft.trim(), showHidden: false }, requestCancellation: 'cleanup' }); requestAnimationFrame(() => $_wsInput?.focus());`
							: "requestAnimationFrame(() => $_wsInput?.focus());"
					}
				>
					Browse
				</button>
			</div>
			{mode === "browse" && (
				<button
					id="workspace-browser-hidden"
					type="button"
					class="btn"
					data-variant={showHidden ? "secondary" : "ghost"}
					data-size="xs"
					aria-label={
						showHidden ? "Hide hidden folders" : "Show hidden folders"
					}
					aria-pressed={showHidden ? "true" : "false"}
					data-browse-path={currentPath}
					data-browse-hidden={String(!showHidden)}
				>
					{showHidden ? "Hide hidden" : "Show hidden"}
				</button>
			)}
		</div>,
	);
}

function renderWorkspacePickerBrowseShell(
	currentPath: string,
	showHidden: boolean,
	canOpen: boolean,
	body: JSX.Element,
): string {
	const browseKeydownAction = `
		if (evt.isComposing) return;
		if (evt.key === 'Tab' && !evt.shiftKey && !evt.ctrlKey && !evt.metaKey && !evt.altKey) {
			evt.preventDefault();
			$_wsRecentTab?.click();
		} else if (evt.key === 'Enter' && (evt.ctrlKey || evt.metaKey)) {
			evt.preventDefault();
			evt.stopPropagation();
			document.getElementById('workspace-browser-open')?.click();
		} else if ((evt.key === 'Backspace' || evt.key === 'ArrowLeft') && !evt.repeat && !$workspaceDraft) {
			evt.preventDefault();
			document.getElementById('workspace-browser-parent')?.click();
		} else if (evt.key === 'ArrowRight' && !$workspaceDraft) {
			evt.preventDefault();
			el.closest('.command')?.querySelector('[role="option"].active')?.click();
		} else if (evt.altKey && evt.key === '.') {
			evt.preventDefault();
			document.getElementById('workspace-browser-hidden')?.click();
		}
	`;

	return syncHtml(
		<div
			id="workspace-dialog-body"
			class="command workspace-command"
			data-workspace-mode="browse"
			tabindex="-1"
			autofocus
		>
			{renderWorkspacePickerHeader("browse", currentPath, showHidden)}
			{renderWorkspaceSearchInput({
				label: "Filter folders",
				placeholder: "Filter folders or type a path…",
				keydown: browseKeydownAction,
				onInput: `@get('${endpoints.workspaceBrowse}', { payload: { workspacePath: ${JSON.stringify(currentPath)}, showHidden: ${showHidden}, query: $workspaceDraft }, requestCancellation: 'cleanup' })`,
			})}
			{body}
			<div class="workspace-browser-footer-wrap">
				<form
					id="workspace-folder-create"
					class="workspace-folder-create"
					data-show="$_workspaceFolderCreating"
					style="display: none"
					data-indicator:_workspace-folder-saving
					data-on:submit={`if (!$_workspaceFolderSaving) {
						@post('${endpoints.workspaceCreateFolder}', {
							payload: { workspacePath: ${JSON.stringify(currentPath)}, folderName: $_workspaceFolderName, showHidden: ${showHidden} },
							retry: 'never',
						});
					}`}
				>
					<label for="workspace-folder-name">Folder name</label>
					<div class="workspace-folder-controls">
						<input
							id="workspace-folder-name"
							class="input"
							type="text"
							required
							autocomplete="off"
							spellcheck="false"
							data-ref:_ws-folder-input
							data-bind:_workspace-folder-name
							aria-describedby="workspace-folder-error"
							data-attr:aria-invalid="Boolean($_workspaceFolderError)"
							data-attr:disabled="$_workspaceFolderSaving"
							data-on:input="$_workspaceFolderError = ''"
							data-on:keydown="
								if (evt.key === 'Escape') {
									evt.preventDefault();
									evt.stopPropagation();
									$_workspaceFolderCreating = false;
									$_workspaceFolderError = '';
									$_wsInput?.focus();
								}
							"
						/>
						<button
							type="submit"
							class="btn"
							data-attr:disabled="$_workspaceFolderSaving"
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
				</form>
				<footer class="workspace-browser-footer">
					<button
						type="button"
						class="btn workspace-new-folder"
						data-variant="ghost"
						data-size="sm"
						aria-controls="workspace-folder-create"
						data-attr:aria-expanded="$_workspaceFolderCreating"
						disabled={!canOpen}
						data-attr:disabled={canOpen ? "$_workspaceFolderSaving" : "true"}
						data-on:click="
							$_workspaceFolderCreating = !$_workspaceFolderCreating;
							$_workspaceFolderError = '';
							requestAnimationFrame(() =>
								($_workspaceFolderCreating ? $_wsFolderInput : $_wsInput)?.focus(),
							);
						"
					>
						New folder
					</button>
					<button
						type="button"
						class="btn"
						data-variant="outline"
						data-size="sm"
						commandfor="workspace-dialog"
						command="close"
					>
						Cancel
					</button>
					<button
						id="workspace-browser-open"
						type="button"
						class="btn"
						data-size="sm"
						disabled={!canOpen}
						data-attr:disabled={
							canOpen ? "$_sessionTransitionStatus === 'loading'" : "true"
						}
						data-open-workspace={currentPath}
						data-close-workspace-dialog=""
					>
						<span data-show="$_workspaceAction !== 'fork'">Open folder</span>
						<span data-show="$_workspaceAction === 'fork'">Fork session</span>
					</button>
				</footer>
			</div>
		</div>,
	);
}

function renderWorkspaceSearchInput(options: {
	label: string;
	placeholder: string;
	dynamicPlaceholder?: string;
	keydown: string;
	onInput: string;
}): string {
	return syncHtml(
		<search class="workspace-command-header" aria-label={options.label}>
			<label class="sr-only" for="workspace-input" safe>
				{options.label}
			</label>
			<input
				id="workspace-input"
				type="text"
				placeholder={options.placeholder}
				data-attr:placeholder={options.dynamicPlaceholder}
				autocomplete="off"
				autocorrect="off"
				spellcheck="false"
				aria-autocomplete="list"
				role="combobox"
				aria-expanded="true"
				aria-controls="workspace-menu"
				data-autofocus-desktop=""
				data-ref:_ws-input
				data-bind:workspace-draft
				data-on:keydown={options.keydown}
				attrs={{ "data-on:input__debounce.50ms": options.onInput }}
			/>
		</search>,
	);
}

function renderWorkspaceJumpPill(
	label: string,
	targetPath: string,
	active: boolean,
	showHidden: boolean,
): string {
	return syncHtml(
		<button
			type="button"
			class={active ? "workspace-jump-pill active" : "workspace-jump-pill"}
			data-browse-path={targetPath}
			data-browse-hidden={String(showHidden)}
			safe
		>
			{label}
		</button>,
	);
}

function renderWorkspaceBrowserOption(
	targetPath: string,
	label: string,
	idSuffix: string,
	icon: WorkspaceIconName | "arrow-up",
	showHidden: boolean,
): string {
	return syncHtml(
		<div
			id={`workspace-browser-${idSuffix}`}
			role="option"
			class="workspace-browser-directory"
			data-keep-command-open=""
			data-preserve-attr="class"
			data-browse-path={targetPath}
			data-browse-hidden={String(showHidden)}
			tabindex="-1"
		>
			<Icon name={icon} />
			<span class="workspace-browser-directory-name" safe>
				{label}
			</span>
		</div>,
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
			data-open-workspace={workspacePath}
			tabindex="-1"
			aria-selected={current ? "true" : "false"}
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
	closeDialogExpression = "false",
): string {
	return `if ($_sessionTransitionStatus !== 'loading') {
		if (${closeDialogExpression}) document.getElementById('workspace-dialog')?.close();
		if ($_workspaceAction === 'fork') {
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

export function renderSessionPicker(state?: AppStateSnapshot): string {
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
				{state ? (
					renderSessionPickerContent(state)
				) : (
					<div id="session-menu-content" class="session-menu-content" />
				)}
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
					aria-hidden={!displayStatus && "true"}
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
