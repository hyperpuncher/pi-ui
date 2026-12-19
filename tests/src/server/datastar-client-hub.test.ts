import { test } from "bun:test";

import { notifySessionDone } from "#src/browser-notifications.ts";
import { DatastarClientHub } from "#src/server/datastar-client-hub.ts";
import type { DatastarStream } from "#src/server/datastar.ts";
import {
	assertEquals,
	assertStringExcludes,
	assertStringIncludes,
} from "#testing/assertions";

test("hub connects, sends an initial view, broadcasts fat and targeted patches, and aborts", async () => {
	const hub = new DatastarClientHub();
	const controller = new AbortController();
	const response = hub.createStream(controller.signal, () => ({
		elements: '<main id="app">initial</main>',
		signals: '{"ready":true}',
	}));
	assertEquals(hub.clientCount, 1);
	hub.patchView(() => '<main id="app">updated</main>', '{"ready":false}', []);
	hub.patchElement('<article id="message">target</article>', "#message");
	hub.patchElement('<main id="messages">morphed</main>', "#messages");
	controller.abort();
	assertEquals(hub.clientCount, 0);

	const body = await response.text();
	assertStringIncludes(body, "initial");
	assertStringIncludes(body, "updated");
	assertStringIncludes(body, "selector #message");
	assertStringIncludes(body, "selector #messages");
	assertStringIncludes(body, "morphed");
	assertStringIncludes(body, 'signals {"ready":false}');
});

test("hub broadcasts to multiple clients and disconnects them independently", async () => {
	const hub = new DatastarClientHub();
	const firstController = new AbortController();
	const secondController = new AbortController();
	const initial = () => ({ elements: '<main id="app">initial</main>', signals: "{}" });
	const first = hub.createStream(firstController.signal, initial);
	const second = hub.createStream(secondController.signal, initial);
	assertEquals(hub.clientCount, 2);
	let renders = 0;
	hub.patchView(
		() => {
			renders++;
			return '<main id="app">shared render</main>';
		},
		"{}",
		[],
	);
	assertEquals(renders, 1);

	firstController.abort();
	assertEquals(hub.clientCount, 1);
	hub.patchView(() => '<main id="app">second only</main>', "{}", []);
	secondController.abort();

	assertStringExcludes(await first.text(), "second only");
	assertStringIncludes(await second.text(), "second only");
});

test("hub broadcasts session-done notifications with a unique id per completion", async () => {
	const hub = new DatastarClientHub();
	const firstController = new AbortController();
	const secondController = new AbortController();
	const initial = () => ({ elements: "", signals: "{}" });
	const first = hub.createStream(firstController.signal, initial);
	const second = hub.createStream(secondController.signal, initial);
	notifySessionDone(hub, { workspace: "pi-ui", sessionPath: "/sessions/a.jsonl" });
	notifySessionDone(hub, { workspace: "pi-ui", sessionPath: "/sessions/a.jsonl" });
	firstController.abort();
	secondController.abort();
	const firstBody = await first.text();
	const secondBody = await second.text();
	const extractIds = (body: string) =>
		Array.from(body.matchAll(/"id":"([^"]+)"/g), (match) => match[1]);
	const firstIds = extractIds(firstBody);
	const secondIds = extractIds(secondBody);
	assertEquals(firstIds.length, 2);
	assertEquals(firstIds[0] !== firstIds[1], true);
	assertEquals(secondIds, firstIds);
});

test("hub runs disconnect lifecycle once across overlapping close signals", () => {
	const hub = new DatastarClientHub();
	const controller = new AbortController();
	let disconnects = 0;
	const response = hub.createStream(
		controller.signal,
		() => ({ elements: "", signals: "{}" }),
		{ onDisconnect: () => (disconnects += 1) },
	);
	controller.abort();
	controller.abort();
	assertEquals(disconnects, 1);
	return response.body?.cancel();
});

test("hub removes a client after a failed send", () => {
	let closed = false;
	let disconnects = 0;
	const stream: DatastarStream = {
		get closed() {
			return closed;
		},
		patchElements: () => {
			throw new Error("disconnected");
		},
		removeElements: () => {},
		patchSignals: () => [],
		executeScript: () => [],
		redirect: () => {},
		close: () => {
			closed = true;
		},
	};
	const factory: ConstructorParameters<typeof DatastarClientHub>[0] = (start) => {
		void start(stream);
		return new Response();
	};
	const hub = new DatastarClientHub(factory);

	hub.createStream(
		new AbortController().signal,
		() => ({ elements: "initial", signals: "{}" }),
		{ onDisconnect: () => (disconnects += 1) },
	);
	assertEquals(hub.clientCount, 0);
	assertEquals(disconnects, 1);
	assertEquals(closed, true);
});
