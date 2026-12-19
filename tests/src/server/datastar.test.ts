import { test } from "bun:test";

import { datastarResponse, datastarStream } from "#src/server/datastar.ts";
import {
	assertEquals,
	assertStringExcludes,
	assertStringIncludes,
} from "#testing/assertions";

test("element patches normalize carriage returns into valid SSE data lines", async () => {
	const response = datastarStream((stream) => {
		stream.patchElements('<div id="output">first\rsecond\r\nthird</div>');
	});
	const body = await response.text();

	assertStringExcludes(body, "\r");
	assertStringIncludes(body, 'data: elements <div id="output">first\n');
	assertStringIncludes(body, "data: elements second\n");
	assertStringIncludes(body, "data: elements third</div>\n\n");
});

test("Datastar response preserves event order", async () => {
	const response = datastarResponse([
		{ type: "elements", elements: '<div id="output">ready</div>' },
		{ type: "signals", signals: { prompt: "done" } },
		{ type: "script", script: "window.piUi.prompt.autofocus()" },
	]);
	const body = await response.text();
	assertStringIncludes(response.headers.get("content-type") ?? "", "text/event-stream");
	const elements = body.indexOf("datastar-patch-elements");
	const signals = body.indexOf("datastar-patch-signals");
	const effect = body.indexOf("window.piUi.prompt.autofocus()", signals);
	assertEquals(elements >= 0 && signals > elements && effect > signals, true);
});

test("keepalive streams flush SSE headers immediately even with empty initial output", async () => {
	const server = Bun.serve({
		port: 0,
		idleTimeout: 0,
		fetch: () => datastarStream(() => {}, { keepalive: true }),
	});
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 1000);
	try {
		const response = await fetch(server.url, { signal: controller.signal });
		assertEquals(response.status, 200);
		assertStringIncludes(
			response.headers.get("content-type") ?? "",
			"text/event-stream",
		);
		const reader = response.body?.getReader();
		const first = await reader?.read();
		assertEquals(new TextDecoder().decode(first?.value), ":\n\n");
	} finally {
		clearTimeout(timeout);
		controller.abort();
		await server.stop(true);
	}
});
