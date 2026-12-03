import { test } from "bun:test";

import { defaultSessionSidebarConfig } from "#src/session-sidebar-types.ts";
import { renderSessionSidebar } from "#src/ui/session-sidebar.tsx";
import { assertEquals, assertFalse, assertStringIncludes } from "#testing/assertions";
import { appRenderSnapshot } from "#tests/src/ui/test-fixtures.ts";

test("session sidebar keeps loading visible beneath partial results", () => {
	const html = renderSessionSidebar(
		appRenderSnapshot({
			sessions: [
				{
					path: "/sessions/partial.jsonl",
					cwd: "/workspace",
					title: "Partial session",
					messageCount: 1,
					modified: "Now",
				},
			],
			currentSessionPath: undefined,
			activityText: undefined,
			sessionCatalogLoading: true,
		}),
	);

	assertStringIncludes(html, "Partial session");
	assertStringIncludes(html, 'aria-label="Loading"');
});

test("session sidebar puts all older dates in one disclosure while preserving shortcuts", () => {
	const now = new Date();
	const today = new Date(now);
	today.setHours(12, 0, 0, 0);
	const yesterday = new Date(now);
	yesterday.setDate(now.getDate() - 1);
	yesterday.setHours(12, 0, 0, 0);
	const earlier = new Date(now);
	earlier.setDate(now.getDate() - 8);
	earlier.setHours(12, 0, 0, 0);
	const html = renderSessionSidebar(
		appRenderSnapshot({
			sessions: [
				{
					path: "/sessions/today.jsonl",
					cwd: "/workspace",
					title: "Today session",
					messageCount: 1,
					modified: "12:00",
					modifiedAt: today.toISOString(),
				},
				{
					path: "/sessions/yesterday.jsonl",
					cwd: "/workspace",
					title: "Yesterday session",
					messageCount: 1,
					modified: "yesterday",
					modifiedAt: yesterday.toISOString(),
				},
				{
					path: "/sessions/earlier.jsonl",
					cwd: "/workspace",
					title: "Earlier session",
					messageCount: 1,
					modified: "Aug 1",
					modifiedAt: earlier.toISOString(),
				},
			],
			currentSessionPath: undefined,
			activityText: undefined,
			sessionCatalogLoading: false,
		}),
	);

	assertFalse(html.includes(">Today</span>"));
	assertEquals(html.match(/<details\b/g)?.length, 1);
	const archive = html.match(/<details[^>]*>(.*?)<\/details>/s)?.[1] ?? "";
	assertStringIncludes(archive, ">Archive</span>");
	assertStringIncludes(archive, ">Yesterday</span>");
	assertStringIncludes(archive, "Yesterday session");
	assertStringIncludes(archive, "Earlier session");
	assertFalse(archive.includes("Today session"));
	assertFalse(/<details[^>]*\bopen(?:\s|=|>)/.test(html));
	assertStringIncludes(html, "evt.code === 'Digit3'");
});

test("session sidebar archive respects disabled and day threshold settings", () => {
	const session = {
		path: "/sessions/old.jsonl",
		cwd: "/workspace",
		title: "Old session",
		messageCount: 1,
		modified: "Aug 1",
		modifiedAt: new Date(Date.now() - 8 * 86_400_000).toISOString(),
	};

	const disabled = renderSessionSidebar(
		appRenderSnapshot({
			sessions: [session],
			sessionSidebar: { ...defaultSessionSidebarConfig, archive: false },
		}),
	);
	assertFalse(disabled.includes("<details"));
	assertStringIncludes(disabled, "Old session");

	const wide = renderSessionSidebar(
		appRenderSnapshot({
			sessions: [session],
			sessionSidebar: { ...defaultSessionSidebarConfig, archiveAfterDays: 9 },
		}),
	);
	assertFalse(wide.includes("<details"));
	assertStringIncludes(wide, "Old session");
});

test("session sidebar initially renders 30 sessions and an infinite-scroll trigger", () => {
	const html = renderSessionSidebar(
		appRenderSnapshot({
			sessions: Array.from({ length: 30 }, (_, index) => ({
				path: `/sessions/${index + 1}.jsonl`,
				cwd: "/workspace",
				title: `Session ${index + 1}`,
				messageCount: 1,
				modified: "Today",
			})),
			currentSessionPath: undefined,
			activityText: undefined,
			sessionCatalogLoading: false,
			sessionsHasMore: true,
		}),
	);

	assertStringIncludes(html, "Session 30");
	assertStringIncludes(html, "@post('/sessions/more'");
});

test("session sidebar assigns shortcuts to only the first nine sessions", () => {
	const html = renderSessionSidebar(
		appRenderSnapshot({
			sessions: Array.from({ length: 10 }, (_, index) => ({
				path: `/sessions/${index + 1}.jsonl`,
				cwd: "/workspace",
				title: `Session ${index + 1}`,
				messageCount: 1,
				modified: "Today",
			})),
			currentSessionPath: undefined,
			activityText: undefined,
			sessionCatalogLoading: false,
		}),
	);

	assertStringIncludes(html, "evt.code === 'Digit1'");
	assertStringIncludes(html, "evt.code === 'Digit9'");
	// The sidebar only handles ctrl+number while no session picker is open.
	assertStringIncludes(html, "!(document.getElementById('session-dialog')?.open)");
	assertStringIncludes(html, ">1</kbd>");
	assertStringIncludes(html, ">9</kbd>");
	assertFalse(html.includes("Digit10"));
});

test("session sidebar groups pinned sessions above recent and excludes them from archive", () => {
	const now = new Date();
	const today = new Date(now);
	today.setHours(12, 0, 0, 0);
	const earlier = new Date(now);
	earlier.setDate(now.getDate() - 8);
	earlier.setHours(12, 0, 0, 0);
	const pinnedOld = {
		path: "/sessions/pinned-old.jsonl",
		cwd: "/workspace",
		title: "Pinned old",
		messageCount: 1,
		modified: "Aug 1",
		modifiedAt: earlier.toISOString(),
	};
	const archived = {
		path: "/sessions/archived.jsonl",
		cwd: "/workspace",
		title: "Archived session",
		messageCount: 1,
		modified: "Aug 1",
		modifiedAt: earlier.toISOString(),
	};

	const withRecent = renderSessionSidebar(
		appRenderSnapshot({
			sessions: [
				pinnedOld,
				{
					path: "/sessions/today.jsonl",
					cwd: "/workspace",
					title: "Today session",
					messageCount: 1,
					modified: "12:00",
					modifiedAt: today.toISOString(),
				},
				archived,
			],
			pinnedSessionPaths: [pinnedOld.path],
			sessionCatalogLoading: false,
		}),
	);
	assertStringIncludes(withRecent, ">Pinned</span>");
	assertStringIncludes(withRecent, ">Recent</span>");
	assertEquals(
		withRecent.indexOf(">Pinned</span>") < withRecent.indexOf(">Recent</span>"),
		true,
	);
	const archive = withRecent.match(/<details[^>]*>(.*?)<\/details>/s)?.[1] ?? "";
	assertFalse(archive.includes("Pinned old"));
	assertStringIncludes(archive, "Archived session");

	const withoutRecent = renderSessionSidebar(
		appRenderSnapshot({
			sessions: [pinnedOld, archived],
			pinnedSessionPaths: [pinnedOld.path],
			sessionCatalogLoading: false,
		}),
	);
	assertStringIncludes(withoutRecent, ">Pinned</span>");
	assertStringIncludes(withoutRecent, ">Archive</span>");
	assertFalse(withoutRecent.includes(">Recent</span>"));
});
