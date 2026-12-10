import { test } from "bun:test";

import { canForwardFrameKey } from "#static/app/html-pages.js";
import { assertEquals } from "#testing/assertions";

test("canForwardFrameKey enforces frame focus and user activation rules", () => {
	const frame = {};
	const other = {};
	const down = { type: "keydown", key: "k", code: "KeyK" };
	const esc = { type: "keydown", key: "Escape", code: "Escape" };
	const up = { type: "keyup", key: "j", code: "KeyJ" };

	assertEquals(canForwardFrameKey(frame, down, frame, true), true);
	assertEquals(canForwardFrameKey(frame, down, frame, false), false);
	assertEquals(canForwardFrameKey(frame, esc, frame, false), true);
	assertEquals(canForwardFrameKey(frame, esc, other, false), false);
	assertEquals(canForwardFrameKey(frame, down, other, true), false);
	assertEquals(canForwardFrameKey(frame, up, frame, false), true);
	assertEquals(canForwardFrameKey(frame, up, other, true), false);
	assertEquals(
		canForwardFrameKey(
			frame,
			{ type: "keypress", key: "j", code: "KeyJ" },
			frame,
			true,
		),
		false,
	);
	assertEquals(
		canForwardFrameKey(frame, { type: "keydown", key: 1, code: "KeyJ" }, frame, true),
		false,
	);
});
