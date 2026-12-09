import { test } from "bun:test";

import {
	hasPointerDragIntent,
	shouldRearmAfterScroll,
	stepFollowSpring,
} from "#static/app/message-scroll.js";
import { assertEquals } from "#testing/assertions";

test("pointer presses require drag intent before releasing follow mode", () => {
	assertEquals(hasPointerDragIntent(100, 100, 100, 100), false);
	assertEquals(hasPointerDragIntent(100, 100, 107, 100), false);
	assertEquals(hasPointerDragIntent(100, 100, 108, 100), true);
	assertEquals(hasPointerDragIntent(100, 100, 106, 106), true);
});

test("downward scrolling that reaches the live edge re-arms following", () => {
	assertEquals(shouldRearmAfterScroll(400, 420, 8), true);
	assertEquals(shouldRearmAfterScroll(400, 420, 8.1), false);
	assertEquals(shouldRearmAfterScroll(420, 400, 0), false);
});

test("follow spring advances monotonically to target and snaps when target is behind", () => {
	let position = 0;
	let velocity = 0;
	let done = false;
	for (let frame = 0; frame < 40 && !done; frame += 1) {
		const next = stepFollowSpring(position, velocity, 120, 1000 / 60);
		assertEquals(next.position >= position && next.position <= 120, true);
		position = next.position;
		velocity = next.velocity;
		done = next.done;
	}
	assertEquals(
		{ done, position, velocity },
		{ done: true, position: 120, velocity: 0 },
	);
	assertEquals(stepFollowSpring(100, 50, 80, 16), {
		position: 80,
		velocity: 0,
		done: true,
	});
});
