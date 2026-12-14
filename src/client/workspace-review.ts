import {
	CodeView,
	type CodeViewItem,
	type CodeViewOptions,
	type FileDiffMetadata,
	parsePatchFiles,
} from "@pierre/diffs";
import {
	type ContextMenuItem,
	type ContextMenuOpenContext,
	FileTree,
} from "@pierre/trees";

import { requiredButton, requiredElement } from "#src/client/dom.ts";
import { createWorkspaceFiles, focusTreeHost } from "#src/client/workspace-files.ts";
import { createWorkspaceReviewApi } from "#src/client/workspace-review-api.ts";
import {
	createWorkspaceReviewComments,
	type ReviewCommentMetadata,
} from "#src/client/workspace-review-comments.ts";
import {
	hideWorkspaceReviewDetailHeader,
	renderWorkspaceReviewHistory,
	showWorkspaceReviewDetailHeader,
} from "#src/client/workspace-review-history.ts";
import {
	appendHistoryPage,
	reconcileFirstHistoryPage,
	reconcileSelection,
	type Selection,
	selectionForReviewOpen,
	workspaceReviewLoading,
	workspaceReviewStateChanged,
} from "#src/client/workspace-review-state.ts";
import { workspaceMenuButton } from "#src/client/workspace-tree-menu.ts";
import { createWorkspaceTreeExpansion } from "#src/client/workspace-tree.ts";
import { activeCodeThemes, isCodeThemes, setCodeThemes } from "#src/pierre-theme.ts";
import { BoundedCache, deleteStringKeysWithPrefix } from "#src/ui/render-cache.ts";
import { isNumber, isRecord, isString } from "#src/utils/type-guards.ts";
import type { WorkspaceReviewComment } from "#src/workspace-review-comments.ts";
import { workspaceReviewTreeOptions } from "#src/workspace-review-tree.ts";
import {
	isWorkspaceReviewSnapshot,
	normalizeWorkspaceReviewPreferences,
	type WorkspaceCommitDetail,
	type WorkspaceFileChange,
	workspaceReviewHistoryPageSize,
	type WorkspaceReviewPreferences,
	type WorkspaceReviewSnapshot,
} from "#src/workspace-review-types.ts";

type ReviewMode = NonNullable<WorkspaceReviewPreferences["mode"]>;
type ReviewItem = CodeViewItem<ReviewCommentMetadata> & { type: "diff" };
type DiffLayout = NonNullable<WorkspaceReviewPreferences["layout"]>;
type CommitView = { detail: WorkspaceCommitDetail; items: ReviewItem[] };

const diffListEndPadding = 10;
const workspaceGap = 2;
const historyNavigationCodes = new Set(["ArrowDown", "ArrowUp", "Home", "End"]);
const codeThemeLight = document.body.dataset.codeThemeLight;
const codeThemeDark = document.body.dataset.codeThemeDark;
if (codeThemeLight && codeThemeDark) {
	setCodeThemes({ dark: codeThemeDark, light: codeThemeLight });
}
const endpoint = document.body.dataset.workspaceReviewEndpoint ?? "";
const filesEndpoint = document.body.dataset.workspaceFilesEndpoint ?? "";
const api = createWorkspaceReviewApi(endpoint);

window.addEventListener("pi-ui-code-theme-changed", (event) => {
	if (!(event instanceof CustomEvent) || !isCodeThemes(event.detail)) return;
	setCodeThemes(event.detail);
	updateViewerOptions();
});

const app = requiredElement("app");
const modeButtons = document.querySelectorAll<HTMLButtonElement>("[data-workspace-mode]");
const treeHost = requiredElement("review-tree");
const history = requiredElement("review-history");
const detailHeader = requiredElement("review-detail-header");
const diffRoot = requiredElement("review-diff-view");
const fileTreeHost = requiredElement("workspace-file-tree");
const fileViewRoot = requiredElement("workspace-file-view");
const empty = requiredElement("review-empty");
const allButton = requiredButton("review-mode-all");
const selectedButton = requiredButton("review-mode-selected");
const splitButton = requiredButton("review-layout-split");
const stackedButton = requiredButton("review-layout-stacked");
const wrapButton = requiredButton("review-wrap");
const fileActionButton = requiredButton("review-file-action");
const workspaceReviewRoot = requiredElement("workspace-review");
const workspaceShell = requiredElement("workspace-shell");
const submitCommentsButton = requiredButton("review-submit-comments");
const commentStatus = requiredElement("review-comment-status");
const dataRegion = requiredElement("workspace-review-data-region");
const data = requiredElement("workspace-review-data");

const initialData: unknown = JSON.parse(data.textContent ?? "");
if (
	!isRecord(initialData) ||
	!isNumber(initialData.filesRevision) ||
	!isNumber(initialData.treeRevision) ||
	!isString(initialData.workspacePath) ||
	!isWorkspaceReviewSnapshot(initialData.snapshot)
) {
	throw new Error("Invalid initial workspace review state");
}
const preferences = normalizeWorkspaceReviewPreferences(initialData.preferences);
let workspacePath = initialData.workspacePath;
let filesRevision = initialData.filesRevision;
let treeRevision = initialData.treeRevision;
let snapshot: WorkspaceReviewSnapshot = initialData.snapshot;
let historyCommits = [...snapshot.commits];
let historyHasMore = snapshot.commits.length === workspaceReviewHistoryPageSize;
let historyLoading = false;
let historyGeneration = 0;
let mode: ReviewMode = preferences.mode ?? "selected";
let selection: Selection = { kind: "working", path: snapshot.changes[0]?.path };
let layout: DiffLayout | undefined = preferences.layout;
let wrap = preferences.wrap ?? true;
let version = 0;
const itemRevisions = new Map<string, { content: string; version: number }>();
let viewer: CodeView<ReviewCommentMetadata> | undefined;
let viewerCommentsEnabled: boolean | undefined;
const comments = createWorkspaceReviewComments({
	clearSelection: () => viewer?.clearSelectedLines(),
	onAnnotationsChange: updateWorkingAnnotations,
	onSubmitted() {
		workingItems = withWorkingAnnotations(workingItems);
		if (selection.kind === "working") {
			items = workingItems;
			itemsByPath = itemMap(items);
			viewer?.clearSelectedLines();
			publish();
		}
		window.piUi.messageScroll.scrollBottom();
	},
	status: commentStatus,
	submit: submitWorkspaceReviewComments,
	submitButton: submitCommentsButton,
});
let workingItems: ReviewItem[] = [];
let workingRequest: AbortController | undefined;
let workingKey: string | undefined;
let workingError: string | undefined;
let items = workingItems;
let itemsByPath = itemMap(items);
let initializedSelection = snapshot.revision !== "git-unloaded";
const maxCommitCacheEntries = 20;
const commitCache = new BoundedCache<string, CommitView>(maxCommitCacheEntries, {
	onEvict: (hash) => deleteStringKeysWithPrefix(itemRevisions, `${hash}:`),
});
const commitRequests = new Map<string, Promise<CommitView | undefined>>();
let workspaceVersion = 0;
const workspaceFiles = createWorkspaceFiles({
	endpoint: filesEndpoint,
	initialGitStatus: snapshot.changes,
	initialWorkspacePath: workspacePath,
	onSelectFile: showMobileDetail,
});
let preferredPanelMode: "files" | "git" | undefined = preferences.tab;
let panelMode = initialPanelMode(preferredPanelMode, snapshot.isGitRepository);

let lastFocusRefreshAt = 0;
function requestWorkspaceRefresh(
	options: { force?: boolean; files?: boolean } = {},
): void {
	const now = Date.now();
	if (!options.force && now - lastFocusRefreshAt < 1_000) return;
	lastFocusRefreshAt = now;
	void api.refresh();
	if (options.files && visibility.isOpen() && panelMode === "files") {
		workspaceFiles.refresh(true);
	}
}

const visibility = createWorkspaceVisibility(app, workspacePath, (open) => {
	workspaceFiles.setVisible(open && panelMode === "files", open);
	if (open) {
		requestWorkspaceRefresh({ force: true });
		if (panelMode === "git") openGitView();
	} else {
		cancelWorkingDiff();
	}
});
for (const button of modeButtons) {
	button.addEventListener("click", () => {
		const mode = button.dataset.workspaceMode;
		if (mode === "files" || (mode === "git" && snapshot.isGitRepository)) {
			setPanelMode(mode);
		}
	});
}

const tree = new FileTree({
	...workspaceReviewTreeOptions,
	composition: {
		contextMenu: {
			enabled: true,
			render: renderReviewContextMenu,
			triggerMode: "right-click",
		},
	},
	gitStatus: snapshot.changes,
	paths: snapshot.changes.map(({ path }) => path),
	onSelectionChange(paths) {
		const path = paths.length === 1 ? paths[0] : undefined;
		if (path && !tree.getItem(path)?.isDirectory()) selectWorking(path, true);
	},
});
const treeExpansion = createWorkspaceTreeExpansion(tree, "git", () => workspacePath);
tree.render({ containerWrapper: treeHost });
bindWorkspaceKeyboardNavigation();
window.piUi.workspaceReview = {
	...visibility,
	clearSelection() {
		clearTreeSelection();
		workspaceFiles.clearTreeSelection();
	},
	focusEditor,
	focusFiles,
	focusGit,
};

history.addEventListener("scroll", maybeLoadOlderHistory, { passive: true });
history.addEventListener("keydown", handleHistoryKeydown);
fileActionButton.addEventListener("click", () => {
	const path = selectedWorkingFilePath();
	if (path) void workspaceFiles.performFileAction(path);
});
allButton.addEventListener("click", () => setMode("all"));
selectedButton.addEventListener("click", () => setMode("selected"));
splitButton.addEventListener("click", () => setLayout("split"));
stackedButton.addEventListener("click", () => setLayout("unified"));
wrapButton.addEventListener("click", () => {
	wrap = !wrap;
	wrapButton.setAttribute("aria-pressed", String(wrap));
	writeWorkspaceReviewPreferences({ wrap });
	updateViewerOptions();
});
let observedDiffLayout = effectiveLayout();
const isSideBySide = () =>
	getComputedStyle(workspaceReviewRoot)
		.getPropertyValue("--review-side-by-side")
		.trim() === "1";
let wasSideBySide = isSideBySide();
const resize = new ResizeObserver(() => {
	const sideBySide = isSideBySide();
	if (wasSideBySide && !sideBySide && visibility.isOpen()) visibility.close();
	wasSideBySide = sideBySide;
	const nextLayout = effectiveLayout();
	syncLayoutButtons(nextLayout);
	if (nextLayout === observedDiffLayout) return;
	observedDiffLayout = nextLayout;
	updateViewerOptions();
});
resize.observe(diffRoot);
resize.observe(workspaceShell);

window.addEventListener("pi-ui-theme-mode-changed", updateViewerOptions);

function applyWorkspaceReviewData(): void {
	try {
		const currentData = document.getElementById("workspace-review-data");
		const value: unknown = JSON.parse(currentData?.textContent ?? "");
		if (
			isRecord(value) &&
			isNumber(value.filesRevision) &&
			isNumber(value.treeRevision) &&
			isString(value.workspacePath) &&
			isWorkspaceReviewSnapshot(value.snapshot)
		) {
			const filesChanged =
				value.workspacePath === workspacePath &&
				value.filesRevision !== filesRevision;
			const treeChanged = value.treeRevision !== treeRevision;
			filesRevision = value.filesRevision;
			treeRevision = value.treeRevision;
			if (filesChanged) invalidateWorkingDiff();
			applyWorkspaceReview(value.workspacePath, value.snapshot);
			if (filesChanged) {
				workspaceFiles.refresh(treeChanged);
				if (selection.kind === "working") activateWorking(selection.path);
			}
		}
	} catch {
		// A later stream morph can replace an incomplete payload.
	}
}

const reviewData = new MutationObserver(applyWorkspaceReviewData);
reviewData.observe(dataRegion, {
	characterData: true,
	childList: true,
	subtree: true,
});

syncModeButtons();
syncLayoutButtons();
wrapButton.setAttribute("aria-pressed", String(wrap));
applySnapshot(snapshot);
applyWorkspaceReviewData();

const handleWindowFocus = () => requestWorkspaceRefresh({ files: true });
const handleVisibilityChange = () => {
	if (document.visibilityState === "visible") requestWorkspaceRefresh({ files: true });
};
window.addEventListener("focus", handleWindowFocus);
document.addEventListener("visibilitychange", handleVisibilityChange);

window.addEventListener(
	"pagehide",
	() => {
		reviewData.disconnect();
		resize.disconnect();
		window.removeEventListener("focus", handleWindowFocus);
		document.removeEventListener("visibilitychange", handleVisibilityChange);
		window.removeEventListener("pi-ui-theme-mode-changed", updateViewerOptions);
		treeExpansion.save();
		tree.cleanUp();
		workspaceFiles.cleanUp();
		viewer?.cleanUp();
		cancelWorkingDiff();
	},
	{ once: true },
);

function applyWorkspaceReview(
	nextWorkspacePath: string,
	next: WorkspaceReviewSnapshot,
): void {
	if (
		!workspaceReviewStateChanged(
			{ revision: snapshot.revision, workspacePath },
			{ revision: next.revision, workspacePath: nextWorkspacePath },
		)
	) {
		return;
	}
	const workspaceChanged = nextWorkspacePath !== workspacePath;
	if (workspaceChanged) {
		treeExpansion.save();
		workspacePath = nextWorkspacePath;
		workspaceFiles.setWorkspace(workspacePath);
		workspaceVersion++;
		historyGeneration++;
		historyCommits = [];
		historyHasMore = false;
		historyLoading = false;
		commitCache.clear();
		commitRequests.clear();
		itemRevisions.clear();
		comments.reset();
		initializedSelection = false;
		selection = { kind: "working" };
	}
	applySnapshot(next, workspaceChanged);
}

function applySnapshot(next: WorkspaceReviewSnapshot, workspaceChanged = false): void {
	const wasUnloaded =
		workspaceReviewLoading(snapshot.revision) || !initializedSelection;
	const previousPaths = wasUnloaded
		? undefined
		: snapshot.changes.map(({ path }) => path);
	const gitWasAvailable = snapshot.isGitRepository;
	const historyState = reconcileFirstHistoryPage(
		historyCommits,
		historyHasMore,
		next.commits,
	);
	snapshot = next;
	workspaceFiles.setGitStatus(snapshot.changes);
	historyCommits = historyState.commits;
	historyHasMore = historyState.hasMore;
	if (historyState.reset) {
		historyGeneration++;
		historyLoading = false;
	}
	if (!snapshot.isGitRepository) panelMode = "files";
	else if (!gitWasAvailable && preferredPanelMode !== "files") panelMode = "git";
	if (workspaceChanged) visibility.setWorkspace(workspacePath);
	workspaceFiles.setVisible(visibility.isOpen() && panelMode === "files");
	invalidateWorkingDiff();
	treeExpansion.sync(
		previousPaths,
		snapshot.changes.map(({ path }) => path),
	);
	tree.setGitStatus(snapshot.changes);
	if (workspaceReviewLoading(snapshot.revision)) {
		initializedSelection = false;
		renderHistory();
		viewer?.setItems([]);
		fileActionButton.hidden = true;
		showEmpty("Loading Git data…");
		return;
	}

	selection = reconcileSelection(
		selection,
		wasUnloaded,
		preferredWorkingChanges(),
		snapshot.commits,
	);
	if (wasUnloaded) initializedSelection = true;

	renderHistory();
	if (visibility.isOpen() && panelMode === "git") {
		requestAnimationFrame(maybeLoadOlderHistory);
	}
	if (selection.kind === "commit") {
		void activateCommit(selection.hash, selection.path);
	} else activateWorking(selection.path);
}

function setMode(next: ReviewMode): void {
	mode = next;
	syncModeButtons();
	writeWorkspaceReviewPreferences({ mode });
	if (mode === "selected" && !selection.path) {
		selection.path = items[0]?.fileDiff.name;
	}
	renderHistory();
	publish();
}

function setLayout(next: DiffLayout): void {
	layout = next;
	observedDiffLayout = effectiveLayout();
	syncLayoutButtons(observedDiffLayout);
	writeWorkspaceReviewPreferences({ layout });
	updateViewerOptions();
}

function showMobileDetail(): void {
	workspaceReviewRoot.dispatchEvent(
		new CustomEvent("pi-ui-workspace-review-detail", { detail: true }),
	);
}

function selectWorking(path?: string, fromTree = false): void {
	if (fromTree && path) showMobileDetail();
	if (fromTree && workingError && mode === "all") {
		mode = "selected";
		syncModeButtons();
		writeWorkspaceReviewPreferences({ mode });
	}
	activateWorking(path);
	renderHistory();
	if (path && !fromTree) {
		tree.scrollToPath(path, { focus: false, offset: "nearest" });
	}
	if (path) scrollToPath(path);
}

function activateWorking(path?: string): void {
	selection = { kind: "working", path };
	items = workingItems;
	itemsByPath = itemMap(items);
	hideWorkspaceReviewDetailHeader(detailHeader);
	publish();
}

async function activateCommit(hash: string, path?: string): Promise<void> {
	cancelWorkingDiff();
	selection = { hash, kind: "commit", path };
	clearTreeSelection();
	renderHistory();
	const cached = commitCache.get(hash);
	if (cached) {
		applyCommitView(cached, path);
		return;
	}
	if (!viewer) showEmpty("Loading commit…");
	const view = await loadCommit(hash);
	if (selection.kind !== "commit" || selection.hash !== hash) return;
	if (!view) {
		showEmpty("Unable to load commit");
		return;
	}
	applyCommitView(view, path);
}

function applyCommitView(view: CommitView, path?: string): void {
	items = view.items;
	itemsByPath = itemMap(items);
	selection = {
		hash: view.detail.commit.hash,
		kind: "commit",
		path: path && itemsByPath.has(path) ? path : items[0]?.fileDiff.name,
	};
	renderDetailHeader(view.detail);
	renderHistory();
	publish();
}

function loadCommit(hash: string): Promise<CommitView | undefined> {
	const existing = commitRequests.get(hash);
	if (existing) return existing;
	const requestedWorkspaceVersion = workspaceVersion;
	const initial = snapshot.initialView?.commit;
	const request = (
		initial?.commit.hash === hash ? Promise.resolve(initial) : api.loadCommit(hash)
	)
		.then((detail) => {
			if (!detail) return undefined;
			const view = {
				detail,
				items: createItems(detail.changes, detail.patch, detail.commit.hash),
			};
			if (requestedWorkspaceVersion !== workspaceVersion) return undefined;
			// Commit diffs hold parsed Pierre items; browsing history for an
			// hour without a bound keeps every diff alive in the tab heap.
			commitCache.set(hash, view);
			return view;
		})
		.finally(() => commitRequests.delete(hash));
	commitRequests.set(hash, request);
	return request;
}

function selectCommitPath(hash: string, path: string): void {
	if (selection.kind !== "commit" || selection.hash !== hash) return;
	selection.path = path;
	renderHistory();
	if (mode === "selected") publish();
	else scrollToPath(path);
}

function scrollToPath(path: string): void {
	const item = itemsByPath.get(path);
	if (item && viewer) {
		viewer.scrollTo({
			type: "item",
			id: item.id,
			align: "start",
			behavior: "smooth-auto",
		});
	}
}

function preferredWorkingChanges(): readonly WorkspaceFileChange[] {
	if (snapshot.initialView) return snapshot.changes;
	const changedPaths = new Set(snapshot.changes.map(({ path }) => path));
	const firstPath = tree
		.getVisibleRows(0, tree.getVisibleCount())
		.find((row) => row.kind === "file" && changedPaths.has(row.path))?.path;
	if (!firstPath || firstPath === snapshot.changes[0]?.path) return snapshot.changes;
	const first = snapshot.changes.find(({ path }) => path === firstPath);
	return first
		? [first, ...snapshot.changes.filter(({ path }) => path !== firstPath)]
		: snapshot.changes;
}

function clearTreeSelection(): void {
	for (const path of tree.getSelectedPaths()) tree.getItem(path)?.deselect();
}

function cancelWorkingDiff(): void {
	workingRequest?.abort();
	workingRequest = undefined;
	workingKey = undefined;
	workingError = undefined;
}

function invalidateWorkingDiff(): void {
	cancelWorkingDiff();
	workingItems = [];
	comments.reconcileItems([], new Set(snapshot.changes.map((change) => change.path)));
}

async function loadWorkingDiff(key: string): Promise<void> {
	cancelWorkingDiff();
	workingKey = key;
	const request = new AbortController();
	workingRequest = request;
	if (!viewer) showEmpty("Loading diff…");
	const path = mode === "selected" ? selection.path : undefined;
	const changes = snapshot.changes.filter(
		(change) => path === undefined || change.path === path,
	);
	try {
		const initial = snapshot.initialView;
		// Consume the prepared diff once. Later disk refreshes must read fresh contents.
		snapshot = { ...snapshot, initialView: undefined };
		const prepared = initial !== undefined && initial.path === path;
		if (prepared && initial.error) throw new Error(initial.error);
		const patch =
			prepared && initial.patch !== undefined
				? initial.patch
				: await api.loadDiff(workspacePath, path, request.signal);
		if (request.signal.aborted) return;
		const nextItems = createItems(changes, patch, "working");
		comments.reconcileItems(
			nextItems,
			new Set(snapshot.changes.map((change) => change.path)),
		);
		workingItems = withWorkingAnnotations(nextItems);
	} catch (error) {
		if (request.signal.aborted) return;
		workingItems = [];
		viewer?.setItems([]);
		workingError = Error.isError(error) ? error.message : "Unable to load diff";
	} finally {
		if (!request.signal.aborted) {
			workingRequest = undefined;
			activateWorking(selection.path);
		}
	}
}

function selectedWorkingFilePath(): string | undefined {
	if (selection.kind !== "working" || workspaceReviewLoading(snapshot.revision)) return;
	const change = snapshot.changes.find(({ path }) => path === selection.path);
	if (change && change.status !== "deleted" && !change.path.endsWith("/"))
		return change.path;
}

function publish(): void {
	fileActionButton.hidden = !selectedWorkingFilePath();
	if (!visibility.isOpen() || panelMode !== "git") return;
	if (
		selection.kind === "working" &&
		snapshot.changes.length > 0 &&
		!workspaceReviewLoading(snapshot.revision)
	) {
		const key = JSON.stringify([
			workspacePath,
			mode,
			mode === "selected" ? selection.path : null,
		]);
		if (workingKey !== key) {
			void loadWorkingDiff(key);
			return;
		}
		if (workingRequest || workingError) {
			if (workingError) showEmpty(workingError);
			else if (!viewer) showEmpty("Loading diff…");
			return;
		}
	}
	const visible =
		mode === "all"
			? items
			: selection.path && itemsByPath.has(selection.path)
				? [itemsByPath.get(selection.path)!]
				: [];
	if (visible.length === 0) {
		viewer?.setItems([]);
		showEmpty(emptyMessage());
		return;
	}
	showEmpty();
	if (!viewer) {
		observedDiffLayout = effectiveLayout();
		const options = viewerOptions();
		viewer = new CodeView(options);
		viewerCommentsEnabled = options.enableGutterUtility;
		viewer.setup(diffRoot);
	} else if (viewerCommentsEnabled !== canAddComments()) {
		updateViewerOptions();
	}
	viewer.setItems(visible);
}

function createItems(
	changes: readonly WorkspaceFileChange[],
	patch: string,
	source: string,
): ReviewItem[] {
	const parsed = new Map<string, FileDiffMetadata>();
	for (const patchFile of parsePatchFiles(patch)) {
		for (const file of patchFile.files) parsed.set(file.name, file);
	}
	return changes.map((change) => {
		const parsedFile = parsed.get(change.path) ?? emptyDiff(change);
		const key = `${source}:${change.path}`;
		const content = JSON.stringify({ ...parsedFile, cacheKey: undefined });
		const previous = itemRevisions.get(key);
		const itemVersion = previous?.content === content ? previous.version : ++version;
		itemRevisions.set(key, { content, version: itemVersion });
		return {
			// Cache identity follows content; unchanged files keep their revision.
			fileDiff: { ...parsedFile, cacheKey: `pi-ui:${key}:${itemVersion}` },
			id: `diff:${key}`,
			type: "diff",
			version: itemVersion,
		};
	});
}

function withWorkingAnnotations(value: readonly ReviewItem[]): ReviewItem[] {
	return value.map((item) => ({
		...item,
		annotations: comments.annotations.get(item.fileDiff.name),
	}));
}

function itemMap(value: readonly ReviewItem[]): Map<string, ReviewItem> {
	return new Map(value.map((item) => [item.fileDiff.name, item]));
}

function emptyDiff(change: WorkspaceFileChange): FileDiffMetadata {
	return {
		additionCharacterCount: 0,
		additionLines: [],
		deletionCharacterCount: 0,
		deletionLines: [],
		hunks: [],
		isPartial: true,
		name: change.path,
		splitLineCount: 0,
		type:
			change.status === "added" || change.status === "untracked"
				? "new"
				: change.status === "deleted"
					? "deleted"
					: change.status === "renamed"
						? "rename-pure"
						: "change",
		unifiedLineCount: 0,
	};
}

function renderHistory(): void {
	renderWorkspaceReviewHistory({
		commits: historyCommits,
		getCommitDetail: (hash) => commitCache.get(hash)?.detail,
		history,
		loading: historyLoading,
		onSelectCommit: (hash) => {
			showMobileDetail();
			void activateCommit(hash);
		},
		onSelectCommitPath: (hash, path) => {
			showMobileDetail();
			selectCommitPath(hash, path);
		},
		revision: snapshot.revision,
		selection,
	});
}

function maybeLoadOlderHistory(): void {
	if (
		!visibility.isOpen() ||
		historyLoading ||
		!historyHasMore ||
		history.scrollHeight - history.scrollTop - history.clientHeight > 120
	) {
		return;
	}
	void loadOlderHistory();
}

async function loadOlderHistory(): Promise<void> {
	historyLoading = true;
	const generation = historyGeneration;
	renderHistory();
	const commits = await api.loadHistory(historyCommits.length);
	if (generation !== historyGeneration) return;
	if (commits) {
		const next = appendHistoryPage(historyCommits, commits);
		historyCommits = next.commits;
		historyHasMore = next.hasMore;
	} else {
		historyHasMore = false;
	}
	historyLoading = false;
	renderHistory();
	requestAnimationFrame(maybeLoadOlderHistory);
}

function renderDetailHeader(detail: CommitView["detail"]): void {
	const commit =
		historyCommits.find(({ hash }) => hash === detail.commit.hash) ?? detail.commit;
	showWorkspaceReviewDetailHeader(detailHeader, { ...detail, commit });
}

function canAddComments(): boolean {
	return selection.kind === "working" && comments.canAdd();
}

function updateViewerOptions(): void {
	if (!viewer) return;
	const options = viewerOptions();
	viewer.setOptions(options);
	viewerCommentsEnabled = options.enableGutterUtility;
}

function viewerOptions(): CodeViewOptions<ReviewCommentMetadata, undefined> {
	const commentsEnabled = canAddComments();
	return {
		diffIndicators: "none",
		enableGutterUtility: commentsEnabled,
		enableLineSelection: commentsEnabled,
		onGutterUtilityClick(range, context) {
			if (context.item.type === "diff") comments.add(context.item, range);
		},
		pointerEventsOnScroll: true,
		preferredHighlighter: "highlights",
		renderAnnotation: comments.render,
		diffStyle: effectiveLayout(),
		hunkSeparators: "simple",
		itemMetrics: { diffHeaderHeight: 36, paddingBottom: 0, spacing: 0 },
		layout: {
			gap: workspaceGap,
			paddingBottom: diffListEndPadding,
			paddingTop: 0,
		},
		lineHoverHighlight: "both",
		overflow: wrap ? "wrap" : "scroll",
		parseDiffOptions: { preferredDiffLib: "@pierre/patches" },
		stickyHeaders: true,
		theme: activeCodeThemes,
		themeType: window.piUiTheme.currentMode(),
		unsafeCSS: `
			:host {
				--diffs-bg: var(--surface-code);
				--diffs-dark-bg: var(--surface-code);
				--diffs-bg-selection-override: var(--selection);
				--diffs-bg-selection-number-override: var(--selection);
				--diffs-editor-selection-bg: var(--selection);
				--diffs-font-family: var(--font-mono);
				--diffs-gap-block: 0px;
				--diffs-gap-style: 0 solid transparent;
				--diffs-header-font-family: var(--font-sans);
				--diffs-light-bg: var(--surface-code);
				--diffs-scrollbar-gutter-override: 0px;
			}

			::selection {
				background: var(--selection);
				color: currentColor;
			}

			[data-diffs-header="default"] {
				min-height: 36px;
				padding-inline: 12px;
			}

			[data-diffs-header="default"] :is([data-title], [data-prev-name]) {
				font-family: var(--font-mono);
				font-weight: 500;
			}

			[data-diffs-header="default"] [data-metadata],
			[data-diffs-header="default"] [data-additions-count],
			[data-diffs-header="default"] [data-deletions-count] {
				font-family: var(--font-mono);
				font-size: 10px;
				font-variant-numeric: tabular-nums;
				font-weight: 500;
			}

			[data-diffs-header="default"] [data-additions-count] {
				order: 1;
			}

			[data-diffs-header="default"] [data-deletions-count] {
				order: 2;
			}

			[data-diffs-header="default"] [data-metadata] slot {
				order: 3;
			}

			[data-code] {
				padding-bottom: 0;
			}

			[data-annotation-content] {
				min-width: 0;
			}

		`,
	};
}

function initialPanelMode(
	preferred: WorkspaceReviewPreferences["tab"],
	gitAvailable: boolean,
): "files" | "git" {
	return gitAvailable && preferred !== "files" ? "git" : "files";
}

function setPanelMode(next: "files" | "git"): void {
	if (next === panelMode || (next === "git" && !snapshot.isGitRepository)) return;
	panelMode = next;
	preferredPanelMode = next;
	writeWorkspaceReviewPreferences({ tab: next });
	if (!visibility.isOpen()) return;
	workspaceFiles.setVisible(next === "files", next === "files");
	if (next === "git") openGitView();
	else cancelWorkingDiff();
}

export async function openLinkedWorkspaceFile(
	path: string,
	linkedWorkspacePath: string,
): Promise<void> {
	if (linkedWorkspacePath !== workspacePath)
		throw new Error("The workspace changed. Open the file link again.");
	visibility.open();
	setPanelMode("files");
	showMobileDetail();
	await workspaceFiles.openFile(path);
	focusAfterOpen(() => workspaceFiles.focusEditor());
}

function focusFiles(): void {
	visibility.open();
	setPanelMode("files");
	focusAfterOpen(() => workspaceFiles.focusTree());
}

function focusGit(): void {
	if (!snapshot.isGitRepository) return;
	visibility.open();
	setPanelMode("git");
	focusAfterOpen(() => {
		if (selection.kind === "commit" || snapshot.changes.length === 0) {
			focusHistoryCommit();
			return;
		}
		const path =
			tree.getSelectedPaths()[0] ??
			tree.getFocusedPath() ??
			snapshot.changes[0]?.path;
		if (path) tree.scrollToPath(path, { focus: true });
		focusTreeHost(treeHost);
	});
}

function historyCommitButtons(): HTMLButtonElement[] {
	return [...history.querySelectorAll<HTMLButtonElement>(".review-commit")];
}

function focusHistoryCommit(): void {
	const button =
		history.querySelector<HTMLButtonElement>('.review-commit[aria-pressed="true"]') ??
		historyCommitButtons()[0];
	(button ?? history).focus({ preventScroll: true });
	button?.scrollIntoView({ block: "nearest" });
}

function handleHistoryKeydown(event: KeyboardEvent): void {
	if (
		event.defaultPrevented ||
		event.altKey ||
		event.ctrlKey ||
		event.metaKey ||
		event.shiftKey ||
		!historyNavigationCodes.has(event.code)
	) {
		return;
	}
	const buttons = historyCommitButtons();
	if (buttons.length === 0) return;
	const current =
		event.target instanceof HTMLButtonElement ? buttons.indexOf(event.target) : -1;
	let index = current;
	if (event.code === "ArrowDown") index = Math.min(current + 1, buttons.length - 1);
	if (event.code === "ArrowUp")
		index = current < 0 ? buttons.length - 1 : Math.max(0, current - 1);
	if (event.code === "Home") index = 0;
	if (event.code === "End") index = buttons.length - 1;
	const button = buttons[index];
	if (!button) return;
	event.preventDefault();
	button.click();
	requestAnimationFrame(focusHistoryCommit);
}

function focusEditor(): void {
	visibility.open();
	focusAfterOpen(() => {
		if (panelMode === "files") workspaceFiles.focusEditor();
		else diffRoot.focus({ preventScroll: true });
	});
}

function focusAfterOpen(focus: () => void): void {
	requestAnimationFrame(() => requestAnimationFrame(focus));
}

function bindWorkspaceKeyboardNavigation(): void {
	workspaceReviewRoot.addEventListener("keydown", (event) => {
		if (
			event.defaultPrevented ||
			event.isComposing ||
			event.altKey ||
			event.ctrlKey ||
			event.metaKey ||
			event.shiftKey ||
			(event.code !== "KeyJ" && event.code !== "KeyK")
		) {
			return;
		}
		const path = event.composedPath();
		if (path.some(isTextInput)) return;
		const arrow = event.code === "KeyJ" ? "ArrowDown" : "ArrowUp";

		if (path.includes(history)) {
			event.preventDefault();
			path[0]?.dispatchEvent(
				new KeyboardEvent("keydown", {
					bubbles: true,
					code: arrow,
					key: arrow,
				}),
			);
			return;
		}

		if (path.some((target) => target === treeHost || target === fileTreeHost)) {
			event.preventDefault();
			path[0]?.dispatchEvent(
				new KeyboardEvent("keydown", {
					bubbles: true,
					code: arrow,
					composed: true,
					key: arrow,
				}),
			);
			return;
		}

		const scrollPane = path.includes(fileViewRoot)
			? fileViewRoot
			: path.includes(diffRoot)
				? diffRoot
				: undefined;
		if (!scrollPane) return;
		event.preventDefault();
		scrollPane.scrollBy({
			behavior: "smooth",
			top: event.code === "KeyJ" ? 100 : -100,
		});
	});
}

function isTextInput(target: EventTarget | undefined): boolean {
	return (
		target instanceof HTMLInputElement ||
		target instanceof HTMLTextAreaElement ||
		target instanceof HTMLSelectElement ||
		(target instanceof HTMLElement && target.isContentEditable)
	);
}

function renderReviewContextMenu(
	item: ContextMenuItem,
	context: ContextMenuOpenContext,
): HTMLElement | null {
	const fileAction = workspaceFiles.fileActionButton(item, context);
	if (item.kind !== "file" && !fileAction) return null;
	const menu = document.createElement("div");
	menu.className = "workspace-tree-context-menu";
	menu.setAttribute("role", "menu");
	if (fileAction) menu.append(fileAction);
	if (item.kind !== "file") return menu;
	menu.append(
		workspaceMenuButton(context, "Open in editor", () => {
			setPanelMode("files");
			return workspaceFiles.openFile(item.path);
		}),
		workspaceMenuButton(
			context,
			"Discard changes",
			() => discardReviewChange(item.path),
			true,
		),
	);
	return menu;
}

async function discardReviewChange(path: string): Promise<void> {
	const change = snapshot.changes.find((entry) => entry.path === path);
	if (!change) return;
	const confirmed = await workspaceFiles.requestConfirmation({
		title: "Discard changes?",
		description:
			change.status === "untracked"
				? `${path} is untracked and will be permanently deleted. This action cannot be undone.`
				: `All changes to ${path} will be permanently discarded. This action cannot be undone.`,
		action: "Discard",
	});
	if (!confirmed) return;
	try {
		await api.discard(path);
		workspaceFiles.refreshAfterDiscard(path);
	} catch (error) {
		await workspaceFiles.requestNotice(
			"Could not discard changes",
			String(error).replace(/^Error: /, ""),
		);
	}
}

function openGitView(): void {
	const nextSelection = selectionForReviewOpen(selection, preferredWorkingChanges());
	if (nextSelection !== selection && nextSelection.kind === "working") {
		selectWorking(nextSelection.path);
	}
	if (snapshot.revision === "git-unloaded") showEmpty("Loading Git data…");
	else {
		requestAnimationFrame(() => {
			publish();
			maybeLoadOlderHistory();
		});
	}
}

function createWorkspaceVisibility(
	app: EventTarget,
	workspacePath: string,
	onChange: (open: boolean) => void,
) {
	let open = false;
	const openWorkspaces = new Set<string>();
	const requestOpen = (open: boolean) => {
		app.dispatchEvent(
			new CustomEvent("pi-ui-workspace-review-open", { detail: { open } }),
		);
	};
	const applyOpen = (next: boolean) => {
		if (open === next) return;
		open = next;
		if (open) openWorkspaces.add(workspacePath);
		else openWorkspaces.delete(workspacePath);
		onChange(open);
	};
	return {
		applyOpen,
		close: () => requestOpen(false),
		isOpen: () => open,
		open: () => requestOpen(true),
		setWorkspace(next: string) {
			if (workspacePath === next) return;
			workspacePath = next;
			const restored = openWorkspaces.has(workspacePath);
			applyOpen(restored);
			requestOpen(restored);
		},
	};
}

function syncModeButtons(): void {
	allButton.setAttribute("aria-pressed", String(mode === "all"));
	selectedButton.setAttribute("aria-pressed", String(mode === "selected"));
}

function effectiveLayout(): DiffLayout {
	if (diffRoot.clientWidth < 720) return "unified";
	return layout ?? "split";
}

function syncLayoutButtons(currentLayout = effectiveLayout()): void {
	const split = currentLayout === "split";
	splitButton.setAttribute("aria-pressed", String(split));
	stackedButton.setAttribute("aria-pressed", String(!split));
}

function emptyMessage(): string {
	if (workspaceReviewLoading(snapshot.revision)) return "Loading Git data…";
	if (!snapshot.isGitRepository) return "Open a Git repository";
	if (selection.kind === "commit") return "This commit has no file changes";
	if (snapshot.changes.length === 0) return "Working tree clean";
	return "No changes to display";
}

function showEmpty(message?: string): void {
	empty.hidden = !message;
	if (message) empty.textContent = message;
}

function submitWorkspaceReviewComments(
	comments: readonly WorkspaceReviewComment[],
): Promise<boolean> {
	const { promise, resolve } = Promise.withResolvers<boolean>();
	const timeout = setTimeout(() => resolve(false), 10_000);
	window.addEventListener(
		"pi-ui-workspace-review-submitted",
		() => {
			clearTimeout(timeout);
			resolve(true);
		},
		{ once: true },
	);
	document.body.dispatchEvent(
		new CustomEvent("pi-ui-workspace-review-submit", {
			detail: { comments },
		}),
	);
	return promise;
}

function writeWorkspaceReviewPreferences(value: WorkspaceReviewPreferences): void {
	document.body.dispatchEvent(
		new CustomEvent("pi-ui-workspace-review-preferences", { detail: value }),
	);
}

function updateWorkingAnnotations(path: string): void {
	const index = workingItems.findIndex((item) => item.fileDiff.name === path);
	if (index < 0) return;
	workingItems = workingItems.with(index, {
		...workingItems[index],
		annotations: comments.annotations.get(path),
		version: ++version,
	});
	if (selection.kind === "working") {
		items = workingItems;
		itemsByPath = itemMap(items);
		publish();
	}
}
