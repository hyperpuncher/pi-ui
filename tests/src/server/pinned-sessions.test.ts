import { test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import {
	readPinnedSessions,
	reorderPinnedSessions,
	writePinnedSessions,
} from "#src/server/pinned-sessions.ts";
import { AppStore } from "#src/state/app-store.ts";
import { assertEquals } from "#testing/assertions";
import { makeTempDir } from "#testing/temp";

test("pinned sessions handle missing or corrupt files and normalize writes", async () => {
	const directory = await makeTempDir();
	const path = join(directory, "nested", "pinned-sessions.json");
	try {
		assertEquals(await readPinnedSessions(path), []);
		await Bun.write(path, "{not valid json");
		assertEquals(await readPinnedSessions(path), []);

		const saved = await writePinnedSessions(
			[" /sessions/a.jsonl ", "", "/sessions/b.jsonl", "/sessions/a.jsonl"],
			path,
		);
		assertEquals(saved, ["/sessions/a.jsonl", "/sessions/b.jsonl"]);
		assertEquals(await readPinnedSessions(path), saved);
	} finally {
		await rm(directory, { recursive: true });
	}
});

test("store orders pinned sessions first in pin order even past the page limit", () => {
	const store = new AppStore();
	const catalog = Array.from({ length: 35 }, (_, index) => ({
		path: `/sessions/${index + 1}.jsonl`,
		cwd: "/workspace",
		title: `Session ${index + 1}`,
		messageCount: 1,
		modified: "Today",
	}));
	store.pinnedSessionPaths = [
		"/sessions/35.jsonl",
		"/sessions/missing.jsonl",
		"/sessions/10.jsonl",
	];
	store.setSessionCatalog(catalog);

	assertEquals(store.sessions.length, 30);
	assertEquals(
		store.sessions.slice(0, 4).map((session) => session.path),
		[
			"/sessions/35.jsonl",
			"/sessions/10.jsonl",
			"/sessions/1.jsonl",
			"/sessions/2.jsonl",
		],
	);
});

test("reordering pinned sessions moves before or after target and ignores unknown paths", () => {
	const list = ["/a.jsonl", "/b.jsonl", "/c.jsonl"];
	assertEquals(reorderPinnedSessions(list, "/c.jsonl", "/a.jsonl", "before"), [
		"/c.jsonl",
		"/a.jsonl",
		"/b.jsonl",
	]);
	assertEquals(reorderPinnedSessions(list, "/a.jsonl", "/b.jsonl", "after"), [
		"/b.jsonl",
		"/a.jsonl",
		"/c.jsonl",
	]);
	assertEquals(
		reorderPinnedSessions(list, "/missing.jsonl", "/a.jsonl", "before"),
		list,
	);
});
