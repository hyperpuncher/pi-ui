import type { AppCommandId } from "#src/commands/catalog.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";
import { previousSessionAction } from "#src/ui/session-transition.tsx";

export function newSessionAction(temporary = false): string {
	const endpoint = temporary ? endpoints.sessionsNewTemporary : endpoints.sessionsNew;
	return `if ($_sessionTransitionStatus !== 'loading') { @post('${endpoint}', { payload: {}, retry: 'never' }); requestAnimationFrame(() => window.piUi.prompt.autofocus()); }`;
}

export function toggleDialogAction(): string {
	return "const dialog = el.commandForElement; dialog.open ? dialog.close() : dialog.showModal();";
}

type CycleDirection = "forward" | "backward" | "event-shift";

function cycleDirectionExpression(direction: CycleDirection): string {
	return direction === "event-shift"
		? "evt.shiftKey ? 'backward' : 'forward'"
		: `'${direction}'`;
}

export function cycleModelAction(direction: CycleDirection): string {
	return `@post('${endpoints.modelCycle}', { payload: { modelCycleDirection: ${cycleDirectionExpression(direction)} }, retry: 'never' })`;
}

export function cycleThinkingAction(direction: CycleDirection): string {
	return `@post('${endpoints.thinkingCycle}', { payload: { thinkingCycleDirection: ${cycleDirectionExpression(direction)} }, retry: 'never' })`;
}

export function authDialogAction(mode: "login" | "logout"): string {
	const endpoint =
		mode === "login" ? endpoints.authOpenLogin : endpoints.authOpenLogout;
	return `document.getElementById('command-dialog')?.close(); @post('${endpoint}', { payload: {} })`;
}

function openTreeAction(): string {
	return `@post('${endpoints.treeOpen}', { payload: {}, retry: 'never' })`;
}

function openWorkspaceDialogAction(
	closeCommandDialog = false,
	action: "open" | "fork" = "open",
): string {
	return `${closeCommandDialog ? "document.getElementById('command-dialog')?.close(); " : ""}$_workspaceAction = '${action}'; $sessionContextPath = ''; document.getElementById('workspace-dialog').showModal()`;
}

export function toggleWorkspaceReviewAction(): string {
	return "$_workspaceReviewOpen = !$_workspaceReviewOpen";
}

function toggleKeybindHintsAction(): string {
	return `@post('${endpoints.keybindHints}', { payload: { keybindHints: !$_keybindHints } })`;
}

export function toggleMinimalModeAction(): string {
	return `@post('${endpoints.minimalMode}', { payload: { minimalMode: !$_minimalMode } })`;
}

export function toggleToolOutputAction(): string {
	return `@post('${endpoints.toolOutput}', { payload: { toolOutputHidden: $_minimalMode ? false : !$_toolOutputHidden } })`;
}

function toggleToolbarAction(): string {
	return `document.body.setAttribute('data-toolbar-animated', ''); @post('${endpoints.toolbar}', { payload: { toolbarHidden: !$_toolbarHidden } })`;
}

function toggleArchiveAction(): string {
	return `@post('${endpoints.sessionSidebarArchive}', { payload: {}, retry: 'never' })`;
}

export const commandActions = {
	"new-chat": newSessionAction(),
	"new-temporary-chat": newSessionAction(true),
	"resume-session":
		"$_sessionDialog.dispatchEvent(new CommandEvent('command', { command: '--toggle' }))",
	"previous-session": previousSessionAction(),
	"session-tree": openTreeAction(),
	"command-palette": "document.getElementById('command-input')?.focus()",
	"change-theme":
		"document.getElementById('command-dialog')?.close(); document.getElementById('theme-dialog').showModal()",
	"change-code-theme":
		"document.getElementById('command-dialog')?.close(); window.dispatchEvent(new Event('pi-ui-open-code-theme'))",
	"change-fonts":
		"document.getElementById('command-dialog')?.close(); window.dispatchEvent(new Event('pi-ui-open-fonts'))",
	"toggle-keybind-hints": toggleKeybindHintsAction(),
	"toggle-minimal-mode": `document.getElementById('command-dialog')?.close(); ${toggleMinimalModeAction()}`,
	"toggle-tool-output": `document.getElementById('command-dialog')?.close(); ${toggleToolOutputAction()}`,
	"toggle-toolbar": `document.getElementById('command-dialog')?.close(); ${toggleToolbarAction()}`,
	"toggle-archive": `document.getElementById('command-dialog')?.close(); ${toggleArchiveAction()}`,
	"toggle-workspace-grouping": `document.getElementById('command-dialog')?.close(); @post('${endpoints.sessionSidebarGroupByWorkspace}', { payload: {}, retry: 'never' })`,
	"toggle-workspace-sort": `document.getElementById('command-dialog')?.close(); @post('${endpoints.sessionSidebarWorkspaceSort}', { payload: {}, retry: 'never' })`,
	"switch-model":
		"document.getElementById('command-dialog')?.close(); setTimeout(() => document.getElementById('model-select-trigger')?.click(), 0)",
	"cycle-model": cycleModelAction("forward"),
	"cycle-thinking": cycleThinkingAction("forward"),
	"cycle-thinking-backward": cycleThinkingAction("backward"),
	"toggle-thinking": `document.getElementById('command-dialog')?.close(); @post('${endpoints.thinkingVisibilityToggle}', { payload: {}, retry: 'never' })`,
	"change-workspace": openWorkspaceDialogAction(true),
	"fork-session": `document.getElementById('command-dialog')?.close(); if ($_sessionTransitionStatus !== 'loading') @post('${endpoints.sessionsFork}', { payload: {}, retry: 'never' })`,
	"fork-session-to-workspace": openWorkspaceDialogAction(true, "fork"),
	"regenerate-title": `document.getElementById('command-dialog')?.close(); @post('${endpoints.sessionsRegenerateTitle}', { payload: {}, retry: 'never' })`,
	"toggle-review": toggleWorkspaceReviewAction(),
	login: authDialogAction("login"),
	logout: authDialogAction("logout"),
} satisfies Record<AppCommandId, string>;
