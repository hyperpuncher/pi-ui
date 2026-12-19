import { test } from "bun:test";

import { DatastarClientHub } from "#src/server/datastar-client-hub.ts";
import { sessionTransitionResponse } from "#src/server/routes/sessions.ts";
import { AppStore } from "#src/state/app-store.ts";
import { renderMessages } from "#src/ui/messages.tsx";
import { renderSessionPicker } from "#src/ui/pickers.tsx";
import {
	renderSessionTransition,
	resumeSessionShortcutAction,
} from "#src/ui/session-transition.tsx";
import { UiRenderer } from "#src/ui/ui-renderer.ts";
import {
	assertEquals,
	assertStringExcludes,
	assertStringIncludes,
} from "#testing/assertions";
import { readUntil, responseReader } from "#testing/streams.ts";
import { appRenderSnapshot } from "#tests/src/ui/test-fixtures.ts";
test("session transition renderer hides loading and renders escaped errors", () => {
	const loading = renderSessionTransition(
		appRenderSnapshot({
			sessionTransition: {
				status: "loading",
				generation: 1,
				targetPath: "New session",
			},
		}),
	);
	assertStringIncludes(loading, 'style="display: none"');

	const message = '<bad "error">';
	const error = renderSessionTransition(
		appRenderSnapshot({
			sessionTransition: {
				status: "error",
				generation: 2,
				targetPath: "broken",
				message,
			},
		}),
	);
	assertStringIncludes(error, 'role="alert"');
	assertStringIncludes(error, "&lt;bad &quot;error&quot;&gt;");
	assertStringExcludes(error, message);
});

test("a picker shortcut is not also handled by the sidebar after closing the dialog", () => {
	const picker = resumeSessionShortcutAction("/sessions/one.jsonl", 0, {
		inDialog: true,
	});
	const sidebar = resumeSessionShortcutAction("/sessions/one.jsonl", 0);
	for (const actions of [
		[picker, sidebar],
		[sidebar, picker],
	]) {
		const requests: string[] = [];
		const dialog = {
			open: true,
			matches(selector: string) {
				return selector === ":popover-open" && this.open;
			},
			togglePopover(force?: boolean) {
				this.open = force ?? !this.open;
			},
		};
		const event = {
			ctrlKey: true,
			metaKey: false,
			shiftKey: false,
			code: "Digit1",
			defaultPrevented: false,
			preventDefault() {
				this.defaultPrevented = true;
			},
		};
		for (const action of actions) {
			// eslint-disable-next-line @typescript-eslint/no-implied-eval -- executes compiled Datastar expression in test
			const run = new Function(
				"evt",
				"document",
				"window",
				"$_sessionTransitionStatus",
				"post",
				action.replaceAll("@post(", "post("),
			) as (
				evt: typeof event,
				doc: { getElementById: () => typeof dialog },
				win: Record<string, never>,
				status: string,
				post: (url: string) => number,
			) => void;
			run(event, { getElementById: () => dialog }, {}, "idle", (url: string) =>
				requests.push(url),
			);
		}
		assertEquals(requests, ["/sessions/resume"]);
		assertEquals(dialog.open, false);
	}
});

test("empty chat shows login without auth", () => {
	const html = renderMessages([], false, false);
	assertStringIncludes(html, "/login");
	assertStringIncludes(html, "/auth/open-login");
});

test("session picker shares loading behavior and disables controls", () => {
	const session = {
		path: "/sessions/one.json",
		cwd: "/workspace",
		title: "One",
		messageCount: 1,
		modified: "Today",
	};
	const picker = renderSessionPicker(
		appRenderSnapshot({
			sessions: [session],
			currentSessionPath: undefined,
		}),
	);
	assertStringIncludes(picker, "/sessions/resume");
	assertStringIncludes(picker, "$_sessionTransitionStatus");
});

test("session picker command state morphs on the app stream", async () => {
	const { state, controller, read } = openTransitionStream();
	try {
		state.setSessionCatalog([
			{
				path: "/sessions/one.jsonl",
				cwd: "/workspace",
				title: "Fresh session",
				messageCount: 1,
				modified: "now",
			},
		]);
		state.setSessionTransition({ status: "idle", generation: 1 });

		const output = await read((text) => text.includes("Fresh session"));
		assertStringExcludes(output, "component.refresh");
	} finally {
		controller.abort();
	}
});

test("a session change saves the old reading position and enters the new one", async () => {
	const { state, controller, read } = openTransitionStream();
	try {
		state.setPromptSessionKey("/sessions/two.jsonl");
		state.restoreChat(state.snapshotChat());

		const output = await read((text) => text.includes("enterSession("));
		const leave = output.indexOf('leaveSession("")');
		const enter = output.indexOf('enterSession("/sessions/two.jsonl", true)');
		assertEquals(leave >= 0 && leave < enter, true);
	} finally {
		controller.abort();
	}
});

test("session transition responses use meaningful statuses", () => {
	const cases = [
		["success", 204],
		["busy", 409],
		["cancelled", 422],
		["error", 500],
	] as const;
	for (const [status, expected] of cases) {
		assertEquals(sessionTransitionResponse({ status }).status, expected);
	}
});

function openTransitionStream() {
	const state = new AppStore();
	const renderer = new UiRenderer(state, new DatastarClientHub());
	const controller = new AbortController();
	const response = renderer.createStream(controller.signal);
	state.setSessionTransition({
		status: "loading",
		generation: 1,
		targetPath: "/sessions/one.jsonl",
	});
	return {
		state,
		controller,
		read: (complete: (text: string) => boolean) =>
			readUntil(
				responseReader(response),
				complete,
				"Expected transition stream output was not received",
			),
	};
}
