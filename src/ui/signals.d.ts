import type { KeybindId } from "#src/keybinds.ts";
import type { BackendSignals } from "#src/ui/backend-signals.ts";

export type UiSignals = {
	_authCopyStatus: string;
	_authInput: string;
	_authSearch: string;
	backgroundSessionPath: string;
	_branchDeleteName: string;
	_branchName: string;
	_codeThemeAppearance: "light" | "dark";
	_codeThemeSaving: boolean;
	_codeThemeSearch: string;
	_codeThemeStatus: string;
	_commandQuery: string;
	_extensionResponse: string;
	_filePickerOpen: boolean;
	fileQuery: string;
	_fileSearchController: AbortController | "" | null;
	_fontKind: "mono" | "sans";
	_fontSearch: string;
	_historyLoading: boolean;
	_historyTrimming: boolean;
	_isDraggingFile: boolean;
	_llamaSearch: string;
	modelSearch: string;
	_pinnedDragPath: string;
	_pinnedDropPath: string;
	_pinnedDropPosition: string;
	prompt: string;
	_promptSubmitting: boolean;
	_sessionContextAnchor: HTMLElement | null;
	_sessionContextCurrent: boolean;
	_sessionContextMenu: HTMLElement | null;
	sessionContextPath: string;
	_sessionContextPinned: boolean;
	_sessionContextRunning: boolean;
	_sessionContextTitle: string;
	sessionDeletePath: string;
	sessionDeleteTitle: string;
	_sessionPageLoading: boolean;
	sessionRenamePath: string;
	sessionRenameTitle: string;
	_sessionRenaming: boolean;
	_sessionRenameHost: HTMLDivElement;
	_sessionRenameInput: HTMLInputElement;
	sessionSearch: string;
	_sessionSidebarOpen: boolean;
	_sessionSidebarPointerX: number;
	_sessionSidebarWidth: number;
	_sessionSwitching: boolean;
	_slashPickerOpen: boolean;
	slashSearch: string;
	_themeSaving: boolean;
	_themeStatus: string;
	treeCustomSummary: boolean;
	_treeQuery: string;
	treeSelectedId: string;
	treeSummaryInstructions: string;
	_workspaceAction: "open" | "fork";
	workspaceDraft: string;
	_workspaceFolderCreating: boolean;
	_workspaceFolderError: string;
	_workspaceFolderName: string;
	_workspaceFolderSaving: boolean;
	_workspaceReviewDetail: boolean;
	_workspaceReviewOpen: boolean;

	_worktreeBase: string;
	_worktreeBranch: string;
	_worktreeCreating: boolean;
	_worktreeError: string;
	_worktreeRemoveCount: number;
	_worktreeRemoveError: string;
	_worktreeRemoveLabel: string;
	_worktreeRemovePath: string;
	_worktreeRemoveReady: boolean;
	_worktreeRemoveRevision: string;
	_worktreeRemoving: boolean;
	_worktreeTab: string;
	_wsBrowseTab: HTMLButtonElement | null;
	_wsFolderInput: HTMLInputElement | null;
	_wsInput: HTMLInputElement | null;
	_wsRecentTab: HTMLButtonElement | null;
};

declare module "frag" {
	interface Signals extends BackendSignals, UiSignals {}
	interface CustomEvents {
		"pi-ui-file-query": CustomEvent<{ query?: string }>;
		"pi-ui-slash-query": CustomEvent<{ query?: string }>;
		"pi-ui-open-fonts": Event;
		"pi-ui-open-code-theme": Event;
		"pi-ui-code-theme-changed": Event;
		"pi-ui-trim": CustomEvent<Record<string, unknown>>;
		"pi-ui-older": Event;
		"pi-ui-prompt-submit-finished": Event;
		"pi-ui-picker-close": Event;
		"pi-ui-file-close": Event;

		"pi-ui-workspace-review-open": CustomEvent<{
			open: boolean;
			tab?: "files" | "git";
		}>;
		"pi-ui-workspace-review-detail": CustomEvent<boolean>;
		"pi-ui-keybind": CustomEvent<KeybindId>;
		"pi-ui-tree-open": Event;
	}
}
