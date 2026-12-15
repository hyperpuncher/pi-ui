import { raw, render } from "frag";

import type { AppStateSnapshot } from "#src/state/app-store.ts";
import { renderWorkspacePicker, renderWorktreePicker } from "#src/ui/prompt-pickers.tsx";
import { renderUpdateBadge, renderUpdatePopover } from "#src/ui/update-indicator.tsx";

/** Left context cluster: workspace, branch, and update controls. */
export function renderPromptStart(state: AppStateSnapshot): string {
	const update = state.updateAvailable;
	const hasRunningSessions =
		Boolean(state.activityText) ||
		state.sessions.some((session) => session.backgroundStatus === "running");
	return render(
		<div id="prompt-start" class="prompt-start">
			{raw(renderWorkspacePicker(state))}
			{raw(renderWorktreePicker(state))}
			{update && (
				<span class="update-anchor">
					{raw(renderUpdateBadge(update))}
					{raw(renderUpdatePopover(update, hasRunningSessions))}
				</span>
			)}
		</div>,
	);
}
