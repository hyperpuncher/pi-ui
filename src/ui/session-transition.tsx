import { $, ds, render } from "frag";

import { endpoints } from "#src/server/routes/endpoints.ts";
import type { AppStateSnapshot } from "#src/state/app-store.ts";
import { operatingSystem } from "#src/utils/platform.ts";

const isDarwin = operatingSystem === "darwin";

function buildSessionListClickAction(closeDialog: boolean): string {
	return ds<HTMLElement, MouseEvent>((evt) => {
		if (!(evt.target instanceof Element)) return;
		const pin = evt.target.closest<HTMLElement>("[data-pin-session-path]");
		if (pin) {
			ds.post(endpoints.sessionSidebarPin, {
				payload: { sessionPath: pin.dataset.pinSessionPath },
				retry: "never",
			});
			return;
		}
		const del = evt.target.closest<HTMLElement>("[data-delete-session-path]");
		if (del) {
			$.sessionDeletePath = del.dataset.deleteSessionPath ?? "";
			$.sessionDeleteTitle = del.dataset.deleteSessionTitle ?? "";
			return;
		}
		const target = evt.target.closest<HTMLElement>("[data-session-path]");
		if (!target || $._sessionTransitionStatus === "loading") return;
		if (closeDialog) {
			document.getElementById("session-dialog")?.togglePopover(false);
		}
		const archive = target.closest<HTMLDetailsElement>("#session-sidebar-archive");
		if (archive) {
			for (const group of archive.querySelectorAll<HTMLDetailsElement>(
				"details[open]",
			)) {
				group.open = false;
			}
			archive.open = false;
		}
		ds.post(endpoints.sessionsResume, {
			payload: { sessionPath: target.dataset.sessionPath },
			retry: "never",
		});
	});
}

function buildSessionListShortcutAction(inDialog: boolean): string {
	return ds<HTMLElement, KeyboardEvent>((evt, el) => {
		if (
			evt.defaultPrevented ||
			evt.isComposing ||
			evt.altKey ||
			evt.shiftKey ||
			!(isDarwin ? evt.metaKey && !evt.ctrlKey : evt.ctrlKey && !evt.metaKey) ||
			!/^Digit[1-9]$/.test(evt.code)
		) {
			return;
		}
		const dialog = document.getElementById("session-dialog");
		if (Boolean(dialog?.matches(":popover-open")) !== inDialog) return;
		const target = el.querySelector<HTMLElement>(
			`[data-session-shortcut="${evt.code.slice(5)}"]`,
		);
		if (!target) return;
		evt.preventDefault();
		if ($._sessionTransitionStatus === "loading") return;
		if (inDialog) dialog?.togglePopover(false);
		ds.post(endpoints.sessionsResume, {
			payload: { sessionPath: target.dataset.sessionPath },
			retry: "never",
		});
	});
}

const sidebarClickAction = buildSessionListClickAction(false);
const dialogClickAction = buildSessionListClickAction(true);
const sidebarShortcutAction = buildSessionListShortcutAction(false);
const dialogShortcutAction = buildSessionListShortcutAction(true);
const previousSessionExpr = ds(() => {
	if ($._sessionTransitionStatus !== "loading") {
		document.getElementById("session-dialog")?.togglePopover(false);
		ds.post(endpoints.sessionsPrevious, { payload: {}, retry: "never" });
	}
});

export function sessionListClickAction(options: { closeDialog?: boolean } = {}): string {
	return options.closeDialog ? dialogClickAction : sidebarClickAction;
}

export function sessionListShortcutAction(options: { inDialog?: boolean } = {}): string {
	return options.inDialog ? dialogShortcutAction : sidebarShortcutAction;
}

export function previousSessionAction(): string {
	return previousSessionExpr;
}

export function renderSessionTransition(state: AppStateSnapshot): string {
	const transition = state.sessionTransition;
	const hasError = transition.status === "error";
	return render(
		<div
			id="session-transition"
			class="session-transition"
			style={!hasError && "display: none"}
			role={hasError ? "alert" : undefined}
			aria-live="polite"
		>
			{hasError && (
				<div class="session-transition-error">
					<p class="error-foreground session-transition-title">
						Session transition failed
					</p>
					<p class="session-transition-detail">{transition.message}</p>
				</div>
			)}
		</div>,
	);
}
