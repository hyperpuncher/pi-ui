import { describe, expect, test } from "bun:test";

import { splitMiddleTruncate } from "#src/utils/format.ts";

describe("splitMiddleTruncate", () => {
	test("returns null for short names that do not need a split", () => {
		expect(splitMiddleTruncate("main")).toBeNull();
		expect(splitMiddleTruncate("detached")).toBeNull();
	});

	test("keeps the last slash segment intact when it fits", () => {
		expect(splitMiddleTruncate("feat/session-sidebar")).toEqual({
			head: "feat/",
			tail: "session-sidebar",
		});
	});

	test("snaps long dashed branch names onto a word boundary", () => {
		expect(splitMiddleTruncate("t3/clone-repo-on-remote-machine")).toEqual({
			head: "t3/clone-repo-on-remote-",
			tail: "machine",
		});
	});
});
