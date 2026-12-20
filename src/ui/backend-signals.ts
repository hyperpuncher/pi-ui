import { getActiveFonts } from "#src/fonts.ts";
import { activeCodeThemes } from "#src/pierre-theme.ts";
import type { AppStateSnapshot } from "#src/state/app-store.ts";
import { workspaceChangeStats } from "#src/workspace-review-types.ts";

export type BackendSignals = {
	_modelsRevision: number;
	_agentActive: boolean;
	_codeThemeDark: string;
	_codeThemeLight: string;
	_fontMono: string;
	_fontSans: string;
	_promptHistory: readonly string[];
	_promptPlaceholder: string;
	_promptSessionKey: string;
	_thinkingHidden: boolean;
	_theme: AppStateSnapshot["theme"];
	_keybindHints: boolean;
	_minimalMode: boolean;
	_toolOutputHidden: boolean;
	_toolbarHidden: boolean;
	_temporarySession: boolean;
	_sessionTransitionStatus: AppStateSnapshot["sessionTransition"]["status"];
	_workspaceReviewAdditions: number;
	_workspaceReviewBranch: string;
	_workspaceReviewDeletions: number;
	_workspaceReviewGitAvailable: boolean;
	_workspaceReviewChangeCount: number;
	_workspaceReviewStatsKnown: boolean;
	_workspaceReviewTab: "files" | "git";
};

function modelPlaceholderSubject(currentModel?: string): string {
	const base = currentModel?.slice(currentModel.lastIndexOf("/") + 1) ?? "";
	const token = base
		.replace(/^(?:[a-z]+\.)+(?=[a-z])/i, "")
		.split(/[-_.:]/, 1)[0]
		?.replace(/\d+$/, "")
		.toLowerCase();
	return token && /^[a-z]{2,16}$/.test(token) ? token : "pi";
}

export function promptPlaceholder(
	state: Pick<
		AppStateSnapshot,
		"isTemporarySession" | "messages" | "activityText" | "currentModel"
	>,
): string {
	if (state.isTemporarySession) return "temporary chat…";
	if (state.messages.length === 0) {
		return `ask ${modelPlaceholderSubject(state.currentModel)} anything…`;
	}
	if (state.activityText) return "steer or queue a follow-up…";
	return "@ files, / commands…";
}

export function projectBackendSignals(state: AppStateSnapshot): BackendSignals {
	const codeThemes = activeCodeThemes;
	const fonts = getActiveFonts();
	const stats = workspaceChangeStats(state.workspaceReview.changes);
	return {
		_modelsRevision: state.modelsRevision,
		_agentActive: Boolean(state.activityText),
		_codeThemeDark: codeThemes.dark,
		_codeThemeLight: codeThemes.light,
		_fontMono: fonts.mono,
		_fontSans: fonts.sans,
		_promptHistory: state.promptHistory,
		_promptPlaceholder: promptPlaceholder(state),
		_promptSessionKey: state.promptSessionKey,
		_thinkingHidden: state.thinkingHidden,
		_theme: state.theme,
		_keybindHints: state.keybindHints,
		_minimalMode: state.minimalMode,
		_toolOutputHidden: state.toolOutputHidden,
		_toolbarHidden: state.toolbarHidden,
		_temporarySession: state.isTemporarySession,
		_sessionTransitionStatus: state.sessionTransition.status,
		_workspaceReviewAdditions: stats.additions,
		_workspaceReviewBranch: state.workspaceReview.branch ?? "",
		_workspaceReviewDeletions: stats.deletions,
		_workspaceReviewGitAvailable: state.workspaceReview.isGitRepository,
		_workspaceReviewChangeCount: state.workspaceReview.changeCount,
		_workspaceReviewStatsKnown: stats.tracked,
		_workspaceReviewTab:
			state.workspaceReview.isGitRepository && state.workspaceTab !== "files"
				? "git"
				: "files",
	};
}
