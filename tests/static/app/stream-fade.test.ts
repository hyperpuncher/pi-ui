import { test } from "bun:test";

import { advanceStreamChunks } from "#static/app/stream-fade.js";
import { assertEquals } from "#testing/assertions";

test("advanceStreamChunks tracks only newly streamed character ranges and coalesces same-frame arrivals", () => {
	const state = { highWaterMark: 0, chunks: [] };

	advanceStreamChunks(state, 12, 100, true);
	advanceStreamChunks(state, 18, 104, true);
	advanceStreamChunks(state, 30, 125, true);
	// Same total length (e.g. tight-to-loose list morph) never re-queues earlier text.
	advanceStreamChunks(state, 30, 140, true);

	assertEquals(state.highWaterMark, 30);
	assertEquals(state.chunks, [
		{ start: 0, end: 18, startedAt: 100, step: -1 },
		{ start: 18, end: 30, startedAt: 125, step: -1 },
	]);
});

test("advanceStreamChunks clamps highWaterMark on syntax-repair shrink without stalling later text", () => {
	const state = {
		highWaterMark: 32,
		chunks: [
			{ start: 0, end: 10, startedAt: 100, step: 2 },
			{ start: 10, end: 32, startedAt: 120, step: 0 },
		],
	};

	// Closing a Markdown link shrinks visible text from 32 to 10 characters.
	advanceStreamChunks(state, 10, 140, true);
	assertEquals(state.highWaterMark, 10);
	assertEquals(state.chunks, [{ start: 0, end: 10, startedAt: 100, step: 2 }]);

	// Subsequent text starts fading immediately from offset 10.
	advanceStreamChunks(state, 22, 160, true);
	assertEquals(state.highWaterMark, 22);
	assertEquals(state.chunks, [
		{ start: 0, end: 10, startedAt: 100, step: 2 },
		{ start: 10, end: 22, startedAt: 160, step: -1 },
	]);
});
