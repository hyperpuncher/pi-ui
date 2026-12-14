/** Imperative browser steps that the server sends after a patch. */
export const clientScripts = {
	focusPrompt: "window.piUi.prompt.autofocus()",
	focusSessionPicker: "document.getElementById('session-input')?.focus()",
	showSessionDialog: "document.getElementById('session-dialog')?.togglePopover(true)",
	refreshOpenSessionPicker:
		"if (document.getElementById('session-dialog')?.matches(':popover-open')) document.getElementById('session-input')?.dispatchEvent(new Event('input'))",
	closeWorktreePicker:
		"document.getElementById('worktree-dialog')?.togglePopover(false)",
	workspaceReviewSubmitted:
		"window.dispatchEvent(new CustomEvent('pi-ui-workspace-review-submitted'))",
	scrollTranscriptBottom: "window.piUi.messageScroll.scrollBottom()",
	/** Asks the tree dialog to load its rows, which then opens it. */
	openTreeDialog:
		"document.getElementById('tree-dialog')?.dispatchEvent(new Event('pi-ui-tree-open'))",
	showTreeDialog: "document.getElementById('tree-dialog')?.togglePopover(true)",
	holdTranscriptPosition: "window.piUi.messageScroll.holdPosition()",
	restoreTranscriptPosition: "window.piUi.messageScroll.restorePosition()",
} as const;

/** The browser keeps the reading position of each session it leaves. */
export function leaveTranscriptSession(key: string): string {
	return `window.piUi.messageScroll.leaveSession(${JSON.stringify(key)})`;
}

export function enterTranscriptSession(key: string, restored: boolean): string {
	return `window.piUi.messageScroll.enterSession(${JSON.stringify(key)}, ${restored})`;
}
