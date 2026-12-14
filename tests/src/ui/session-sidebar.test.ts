import { test } from "bun:test";
import os from "node:os";
import { join } from "node:path";

import {
	defaultSessionSidebarConfig,
	sessionWorkspaceGroupId,
} from "#src/session-sidebar-types.ts";
import { AppStore } from "#src/state/app-store.ts";
import {
	renderSessionSidebar,
	sessionSidebarContent,
	sidebarSessionShortcuts,
} from "#src/ui/session-sidebar.tsx";
import { appWorktreeRoot, managedWorktreeDirectoryName } from "#src/utils/workspace.ts";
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
			sessionSidebar: { ...defaultSessionSidebarConfig, groupByWorkspace: false },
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
	assertFalse(disabled.includes('id="session-sidebar-archive"'));
	assertStringIncludes(disabled, "Old session");

	const wide = renderSessionSidebar(
		appRenderSnapshot({
			sessions: [session],
			sessionSidebar: { ...defaultSessionSidebarConfig, archiveAfterDays: 9 },
		}),
	);
	assertFalse(wide.includes('id="session-sidebar-archive"'));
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
			sessionSidebar: { ...defaultSessionSidebarConfig, groupByWorkspace: false },
		}),
	);

	assertStringIncludes(html, "Session 30");
	assertStringIncludes(html, "@post('/sessions/more'");
});

test("session sidebar assigns shortcuts to only the first nine sessions", () => {
	const todayIso = new Date().toISOString();
	const html = renderSessionSidebar(
		appRenderSnapshot({
			sessions: Array.from({ length: 10 }, (_, index) => ({
				path: `/sessions/${index + 1}.jsonl`,
				cwd: "/workspace",
				title: `Session ${index + 1}`,
				messageCount: 1,
				modified: "Today",
				modifiedAt: todayIso,
			})),
			currentSessionPath: undefined,
			activityText: undefined,
			sessionCatalogLoading: false,
		}),
	);

	assertStringIncludes(html, "evt.code === 'Digit1'");
	assertStringIncludes(html, "evt.code === 'Digit9'");
	// The sidebar only handles ctrl+number while no session picker is open.
	assertStringIncludes(
		html,
		"!(document.getElementById('session-dialog')?.matches(':popover-open'))",
	);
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
			sessionSidebar: { ...defaultSessionSidebarConfig, groupByWorkspace: false },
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
			sessionSidebar: { ...defaultSessionSidebarConfig, groupByWorkspace: false },
		}),
	);
	assertStringIncludes(withoutRecent, ">Pinned</span>");
	assertStringIncludes(withoutRecent, ">Archive</span>");
	assertFalse(withoutRecent.includes(">Recent</span>"));
});

function mockSession(path: string, cwd: string, title: string, daysAgo = 0) {
	const date = new Date();
	date.setDate(date.getDate() - daysAgo);
	date.setHours(12, 0, 0, 0);
	return {
		path,
		cwd,
		title,
		messageCount: 1,
		modified: daysAgo ? `${daysAgo}d ago` : "12:00",
		modifiedAt: date.toISOString(),
	};
}

const workspaceNames = (html: string) =>
	[...html.matchAll(/class="session-workspace-name">([^<]+)<\/span>/g)].map(
		(m) => m[1],
	);

test("session sidebar groups by workspace A-Z or recent with top-to-bottom shortcuts", () => {
	const sessions = [
		mockSession("/sessions/z-1.jsonl", "/work/zeta", "Zeta latest"),
		mockSession("/sessions/home-1.jsonl", os.homedir(), "Home scratch"),
		mockSession("/sessions/a-1.jsonl", "/work/alpha", "Alpha latest"),
		mockSession("/sessions/a-2.jsonl", "/work/alpha", "Alpha earlier"),
		mockSession("/sessions/b-1.jsonl", "/work/Beta", "Beta work"),
	];
	const alphaState = appRenderSnapshot({
		sessions,
		sessionSidebar: { ...defaultSessionSidebarConfig, groupByWorkspace: true },
	});
	assertEquals(workspaceNames(renderSessionSidebar(alphaState)), [
		"~",
		"alpha",
		"Beta",
		"zeta",
	]);
	const shortcuts = sidebarSessionShortcuts(alphaState);
	assertEquals(shortcuts.get("/sessions/home-1.jsonl"), "ctrl 1");
	assertEquals(shortcuts.get("/sessions/a-1.jsonl"), "ctrl 2");
	assertEquals(shortcuts.get("/sessions/z-1.jsonl"), "ctrl 5");

	const recentState = appRenderSnapshot({
		sessions,
		sessionSidebar: {
			...defaultSessionSidebarConfig,
			groupByWorkspace: true,
			workspaceSort: "recent",
		},
	});
	assertEquals(workspaceNames(renderSessionSidebar(recentState)), [
		"zeta",
		"~",
		"alpha",
		"Beta",
	]);
	assertEquals(
		sidebarSessionShortcuts(recentState).get("/sessions/z-1.jsonl"),
		"ctrl 1",
	);
});

test("workspace grouping joins managed worktrees under their project and separates pinned and archive", () => {
	const worktreeCwd = join(
		appWorktreeRoot(),
		"pi-ui",
		managedWorktreeDirectoryName("feat/rail"),
	);
	const state = appRenderSnapshot({
		sessions: [
			mockSession("/sessions/pinned.jsonl", "/work/zeta", "Pinned task", 8),
			mockSession("/sessions/main.jsonl", "/work/pi-ui", "Main repo task"),
			mockSession("/sessions/wt.jsonl", worktreeCwd, "Worktree task"),
			mockSession("/sessions/old.jsonl", "/work/alpha", "Archived alpha", 8),
		],
		pinnedSessionPaths: ["/sessions/pinned.jsonl"],
		sessionSidebar: { ...defaultSessionSidebarConfig, groupByWorkspace: true },
	});

	const [inlineSection = "", archiveSection = ""] = renderSessionSidebar(state).split(
		'id="session-sidebar-archive"',
	);
	assertEquals(workspaceNames(inlineSection), ["pi-ui"]);
	assertStringIncludes(inlineSection, ">feat/rail</span>");
	assertStringIncludes(archiveSection, "Archived alpha");
	assertFalse(archiveSection.includes("Pinned task"));

	const shortcuts = sidebarSessionShortcuts(state);
	assertEquals(shortcuts.get("/sessions/pinned.jsonl"), "ctrl 1");
	assertEquals(shortcuts.get("/sessions/wt.jsonl"), "ctrl 3");
	assertEquals(shortcuts.get("/sessions/old.jsonl"), undefined);
});

test("collapsed workspaces show completed sessions and archive paginates per workspace", () => {
	const collapsedAlpha = sessionWorkspaceGroupId("/work/alpha", false);
	const collapsedState = appRenderSnapshot({
		sessions: [
			{
				...mockSession("/sessions/a-done.jsonl", "/work/alpha", "Alpha done"),
				backgroundStatus: "completed",
			},
			mockSession("/sessions/a-1.jsonl", "/work/alpha", "Alpha idle"),
			mockSession("/sessions/b-1.jsonl", "/work/beta", "Beta one"),
		],
		collapsedSessionWorkspaces: [collapsedAlpha],
		sessionSidebar: { ...defaultSessionSidebarConfig, groupByWorkspace: true },
	});
	const peekHtml =
		renderSessionSidebar(collapsedState).split(
			`id="${collapsedAlpha}-completed"`,
		)[1] ?? "";
	assertStringIncludes(peekHtml, "Alpha done");
	assertFalse(peekHtml.includes("Alpha idle"));
	const shortcuts = sidebarSessionShortcuts(collapsedState);
	assertEquals(shortcuts.get("/sessions/a-done.jsonl"), "ctrl 1");
	assertEquals(shortcuts.get("/sessions/a-1.jsonl"), undefined);
	assertEquals(shortcuts.get("/sessions/b-1.jsonl"), "ctrl 2");

	const allArchived = [
		...Array.from({ length: 12 }, (_, i) =>
			mockSession(
				`/sessions/alpha-${i + 1}.jsonl`,
				"/work/alpha",
				`Alpha ${i + 1}`,
				20,
			),
		),
		mockSession("/sessions/zeta-1.jsonl", "/work/zeta", "Zeta 1", 20),
	];
	const archiveGroup = sessionWorkspaceGroupId("/work/alpha", true);
	const base = {
		sessions: allArchived.slice(0, 5),
		allSessions: allArchived,
		sessionsHasMore: true,
		sessionSidebar: {
			...defaultSessionSidebarConfig,
			archiveAfterDays: 7,
			groupByWorkspace: true,
		},
	};
	const pagedHtml = renderSessionSidebar(appRenderSnapshot(base));
	assertStringIncludes(pagedHtml, "Zeta 1");
	assertStringIncludes(pagedHtml, 'class="session-workspace-more-count">2<');
	const tag =
		pagedHtml.match(new RegExp(`<details id="${archiveGroup}"[^>]*>`))?.[0] ?? "";
	assertFalse(/\sopen(?:\s|=|>)/.test(tag));

	const loadedHtml = renderSessionSidebar(
		appRenderSnapshot({ ...base, sessionWorkspaceLimits: { [archiveGroup]: 20 } }),
	);
	assertStringIncludes(loadedHtml, "Alpha 12");
	assertFalse(loadedHtml.includes("session-workspace-more-button"));
});

test("selecting or unpinning a session expands its workspace group", () => {
	const store = new AppStore();
	const alphaGroup = sessionWorkspaceGroupId("/work/alpha", false);
	const betaGroup = sessionWorkspaceGroupId("/work/beta", false);
	store.collapsedSessionWorkspaces = [alphaGroup, betaGroup];
	store.setSessionCatalog([
		mockSession("/sessions/alpha-1.jsonl", "/work/alpha", "Alpha 1"),
	]);

	store.setCurrentSessionPath("/sessions/alpha-1.jsonl");
	assertEquals(store.collapsedSessionWorkspaces, [betaGroup]);

	const tagOf = (html: string) =>
		html.match(new RegExp(`<details id="${alphaGroup}"[^>]*>`))?.[0] ?? "";
	// Explicit auto-expand and newly appearing groups omit data-preserve-attr so morph opens them.
	assertFalse(
		tagOf(
			sessionSidebarContent(store, { forceOpenGroupId: alphaGroup }).html,
		).includes("data-preserve-attr"),
	);
	assertFalse(
		tagOf(
			sessionSidebarContent(store, { previousWorkspaceIds: new Set() }).html,
		).includes("data-preserve-attr"),
	);
	assertStringIncludes(
		tagOf(
			sessionSidebarContent(store, {
				previousWorkspaceIds: new Set([alphaGroup]),
			}).html,
		),
		'data-preserve-attr="open"',
	);
});
