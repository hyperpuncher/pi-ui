import type { AppSessionSummary } from "#src/state/app-store.ts";
import { Icon } from "#src/ui/icon.tsx";
import { ShortcutKbd } from "#src/ui/keyboard.tsx";
import { SessionDeleteButton } from "#src/ui/session-delete-button.tsx";
import { syncHtml } from "#src/ui/sync-html.ts";

export function SessionRowAction(props: {
	session: AppSessionSummary;
	shortcut?: string;
	deletable: boolean;
	pinned?: boolean;
}): string {
	const hasButtons = props.pinned !== undefined || props.deletable;
	if (!props.shortcut && !hasButtons) return "";
	return syncHtml(
		<span class="session-row-actions">
			{props.shortcut && (
				<span class={hasButtons ? "session-row-shortcut" : undefined}>
					<ShortcutKbd shortcut={props.shortcut} />
				</span>
			)}
			{hasButtons && (
				<span class="session-row-buttons">
					{props.pinned !== undefined && (
						<button
							type="button"
							class="btn row-action"
							data-variant="ghost"
							data-size="icon-xs"
							aria-label={`${props.pinned ? "Unpin" : "Pin"} session ${props.session.title}`}
							aria-pressed={props.pinned ? "true" : "false"}
							data-pin-session-path={props.session.path}
						>
							<Icon name={props.pinned ? "pin-off" : "pin"} />
						</button>
					)}
					{props.deletable && <SessionDeleteButton session={props.session} />}
				</span>
			)}
		</span>,
	);
}
