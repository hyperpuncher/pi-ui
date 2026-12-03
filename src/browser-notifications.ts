import type { DatastarClientHub } from "#src/server/datastar-client-hub.ts";

export type SessionDoneNotification = Readonly<{
	workspace: string;
	sessionPath?: string;
}>;

/** Deliver a completion to connected browsers, never to the server's desktop. */
export function notifySessionDone(
	hub: DatastarClientHub,
	details: SessionDoneNotification,
): void {
	// Datastar inserts executeScript as HTML, so even quoted data must not close its script tag.
	const payload = JSON.stringify({
		...details,
		id: crypto.randomUUID(),
	}).replaceAll("<", "\\u003c");
	hub.executeScript(`window.piUi.notifications.show(${payload})`);
}
