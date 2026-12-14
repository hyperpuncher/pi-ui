import type { AppCommandId } from "#src/commands/catalog.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";
import { previousSessionAction } from "#src/ui/session-transition.tsx";

export function newSessionAction(temporary = false): string {
	const endpoint = temporary ? endpoints.sessionsNewTemporary : endpoints.sessionsNew;
	return `if ($_sessionTransitionStatus !== 'loading') { @post('${endpoint}', { payload: {}, retry: 'never' }); requestAnimationFrame(() => window.piUi.prompt.autofocus()); }`;
}

export function toggleDialogAction(): string {
	return "el.commandForElement.togglePopover();";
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
	return `@post('${endpoint}', { payload: {} })`;
}

function openTreeAction(): string {
	return `@post('${endpoints.treeOpen}', { payload: {}, retry: 'never' })`;
}

function openWorkspaceDialogAction(action: "open" | "fork" = "open"): string {
	return `$_workspaceAction = '${action}'; $sessionContextPath = ''; document.getElementById('workspace-dialog').togglePopover(true)`;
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
	"change-theme": "document.getElementById('theme-dialog').togglePopover(true)",
	"change-code-theme": "window.dispatchEvent(new Event('pi-ui-open-code-theme'))",
	"change-fonts": "window.dispatchEvent(new Event('pi-ui-open-fonts'))",
	"toggle-keybind-hints": toggleKeybindHintsAction(),
	"toggle-minimal-mode": toggleMinimalModeAction(),
	"toggle-tool-output": toggleToolOutputAction(),
	"toggle-toolbar": toggleToolbarAction(),
	"toggle-archive": toggleArchiveAction(),
	"toggle-workspace-grouping": `@post('${endpoints.sessionSidebarGroupByWorkspace}', { payload: {}, retry: 'never' })`,
	"toggle-workspace-sort": `@post('${endpoints.sessionSidebarWorkspaceSort}', { payload: {}, retry: 'never' })`,
	"switch-model":
		"document.getElementById('model-select-popover')?.togglePopover(true)",
	"cycle-model": cycleModelAction("forward"),
	"cycle-thinking": cycleThinkingAction("forward"),
	"cycle-thinking-backward": cycleThinkingAction("backward"),
	"toggle-thinking": `@post('${endpoints.thinkingVisibilityToggle}', { payload: {}, retry: 'never' })`,
	"change-workspace": openWorkspaceDialogAction(),
	"fork-session": `if ($_sessionTransitionStatus !== 'loading') @post('${endpoints.sessionsFork}', { payload: {}, retry: 'never' })`,
	"fork-session-to-workspace": openWorkspaceDialogAction("fork"),
	"regenerate-title": `@post('${endpoints.sessionsRegenerateTitle}', { payload: {}, retry: 'never' })`,
	"toggle-review": toggleWorkspaceReviewAction(),
	login: authDialogAction("login"),
	logout: authDialogAction("logout"),
} satisfies Record<AppCommandId, string>;
