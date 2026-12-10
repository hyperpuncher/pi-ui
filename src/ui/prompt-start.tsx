import type { AppStateSnapshot } from "#src/state/app-store.ts";
import { renderWorkspacePicker, renderWorktreePicker } from "#src/ui/prompt-pickers.tsx";
import { syncHtml } from "#src/ui/sync-html.ts";
import { renderUpdateBadge, renderUpdatePopover } from "#src/ui/update-indicator.tsx";

/** Left context cluster: workspace, branch, and update controls. */
export function renderPromptStart(state: AppStateSnapshot): string {
	const update = state.updateAvailable;
	const hasRunningSessions =
		Boolean(state.activityText) ||
		state.sessions.some((session) => session.backgroundStatus === "running");
	return syncHtml(
		<div id="prompt-start" class="prompt-start">
			{renderWorkspacePicker(state)}
			{renderWorktreePicker(state)}
			{update && (
				<span class="update-anchor">
					{renderUpdateBadge(update)}
					{renderUpdatePopover(update, hasRunningSessions)}
				</span>
			)}
		</div>,
	);
}
