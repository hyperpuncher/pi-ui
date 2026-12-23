import { realpath, stat } from "node:fs/promises";

import { type AutoTitleConfig, parseAutoTitleConfig } from "#src/agent/auto-title.ts";
import { RuntimeController } from "#src/agent/runtime-controller.ts";
import { SessionTransitionController } from "#src/agent/session-transition-controller.ts";
import {
	notifySessionDone,
	type SessionDoneNotification,
} from "#src/browser-notifications.ts";
import { defaultCodeThemes, validCodeThemes } from "#src/code-themes.ts";
import {
	parseAppPreferences,
	parseToolsConfig,
	type ToolsConfig,
} from "#src/config-schema.ts";
import { defaultFonts, setActiveFonts, validFonts } from "#src/fonts.ts";
import { parseKeybindOverrides, setActiveKeybinds } from "#src/keybinds.ts";
import { setCodeThemes } from "#src/pierre-theme.ts";
import { ensureAppConfig } from "#src/server/app-config.ts";
import { DatastarClientHub } from "#src/server/datastar-client-hub.ts";
import { HtmlPageStore } from "#src/server/html-page-store.ts";
import {
	readCollapsedWorkspaces,
	readPinnedSessions,
	writeCollapsedWorkspaces,
} from "#src/server/pinned-sessions.ts";
import type { RouteContext, RouteResources } from "#src/server/routes/context.ts";
import { SessionImageStore } from "#src/server/session-image-store.ts";
import { createStaticAssetServer } from "#src/server/static-assets.ts";
import { staticRoot } from "#src/server/static-path.ts";
import { TransferredFileStore } from "#src/server/transferred-files.ts";
import { UpdateController } from "#src/server/update-controller.ts";
import { openWorkspaceStateStore } from "#src/server/workspace-panel-state.ts";
import { WorkspaceReviewController } from "#src/server/workspace-review-controller.ts";
import { AppStore } from "#src/state/app-store.ts";
import { loadHighlighter } from "#src/ui/diffs.ts";
import { UiRenderer } from "#src/ui/ui-renderer.ts";
import { appStatePath } from "#src/utils/app-dirs.ts";
import { expandHomePath } from "#src/utils/workspace.ts";
import { normalizeWorkspaceReviewPreferences } from "#src/workspace-review-types.ts";

export type CreateAppOptions = Readonly<{
	onRestart?: () => Promise<void>;
}>;

export async function createApp(options: CreateAppOptions = {}) {
	const transferredFilesReady = TransferredFileStore.create();
	const {
		staticAssets,
		appConfig,
		pinnedSessionPaths,
		collapsedSessionWorkspaces,
		workspaceState,
	} = await Promise.allKeyed({
		staticAssets: createStaticAssetServer(staticRoot),
		appConfig: ensureAppConfig(),
		pinnedSessionPaths: readPinnedSessions(),
		collapsedSessionWorkspaces: readCollapsedWorkspaces(),
		workspaceState: openWorkspaceStateStore(
			appStatePath("workspace-panel-state.json"),
		),
	});
	setActiveKeybinds(parseKeybindOverrides(appConfig.keybinds));
	const codeTheme = validCodeThemes(appConfig.codeTheme) ?? defaultCodeThemes();
	const fonts = validFonts(appConfig.fonts) ?? defaultFonts();
	const autoTitle = parseAutoTitleConfig(appConfig.autoTitle);
	const tools = parseToolsConfig(appConfig.tools);
	const workspaceReviewPreferences = normalizeWorkspaceReviewPreferences(
		appConfig.gitView,
	);
	const preferences = parseAppPreferences(appConfig);
	setCodeThemes(codeTheme);
	setActiveFonts(fonts);
	const preloadToolHighlighterPromise = loadHighlighter();
	const store = new AppStore();
	store.theme = preferences.theme;
	store.keybindHints = preferences.keybindHints;
	store.minimalMode = preferences.minimalMode;
	store.toolOutputHidden = preferences.toolOutputHidden;
	store.toolbarHidden = preferences.toolbarHidden;
	store.sessionSidebar = preferences.sessionSidebar;
	store.pinnedSessionPaths = pinnedSessionPaths;
	store.collapsedSessionWorkspaces = collapsedSessionWorkspaces;
	store.onCollapsedWorkspacesChange = (collapsed) => {
		void writeCollapsedWorkspaces(collapsed);
	};
	store.workspaceState = workspaceState.store;
	store.setWorkspaceReviewPreferences(workspaceReviewPreferences);
	const sessionImages = new SessionImageStore();
	const htmlPages = new HtmlPageStore();
	const clientHub = new DatastarClientHub();
	const notificationClients = new DatastarClientHub();
	const onSessionDone = (details: SessionDoneNotification) =>
		notifySessionDone(notificationClients, details);
	const renderer = new UiRenderer(store, clientHub, {
		registerImage: (image) => sessionImages.register(image),
		registerPage: (html) => htmlPages.register(html),
		clearSessionAssets: () => {
			sessionImages.clear();
			htmlPages.clear();
		},
	});
	const transitions = new SessionTransitionController((transition) =>
		store.setSessionTransition(transition),
	);
	const workspaceReview = new WorkspaceReviewController(store);
	const host = await RuntimeController.create(store, undefined, {
		autoTitle,
		notifySessionDone: onSessionDone,
		tools,
		transitionController: transitions,
	}).catch((error: ErrorOptions["cause"]) => {
		console.error("Failed to start pi SDK runtime", error);
		return undefined;
	});
	if (!(await preloadToolHighlighterPromise)) {
		console.error("Failed to preload tool highlighter");
	}
	void workspaceReview.open(store.workspacePath);
	const transferredFiles = await transferredFilesReady;
	const resources: RouteResources = { host, sessionImages, htmlPages };
	const updates = new UpdateController({
		mode: preferences.updates,
		onUpdate: (update) => store.setUpdateAvailable(update),
		onRestart: options.onRestart,
		hasActiveClients: () => clientHub.clientCount > 0,
		hasRunningSessions: () =>
			Boolean(store.activityText) || Boolean(resources.host?.hasRunningSessions()),
	});
	const unsubscribeEmpty = clientHub.onEmpty(() =>
		updates.notifyAllClientsDisconnected(),
	);
	updates.start();
	const context: RouteContext = {
		store,
		renderer,
		notificationClients,
		resources,
		transferredFiles,
		updates,
		appVersion: staticAssets.version,
		serveStatic: (request) => staticAssets.serve(request),
		openWorkspace: (path) =>
			openWorkspace(
				path,
				store,
				resources,
				transitions,
				autoTitle,
				tools,
				onSessionDone,
			),
		watchOpenFile: (path) => workspaceReview.watchOpenFile(path),
	};
	let disposal: Promise<void> | undefined;
	return {
		context,
		dispose: () => {
			disposal ??= (async () => {
				unsubscribeEmpty();
				updates.dispose();
				workspaceReview.dispose();
				await Promise.allSettled([
					transferredFiles.dispose(),
					resources.host?.dispose(),
				]);
			})();
			return disposal;
		},
	};
}

async function openWorkspace(
	workspacePath: string,
	store: AppStore,
	resources: RouteResources,
	transitions: SessionTransitionController,
	autoTitle: AutoTitleConfig,
	tools: ToolsConfig,
	onSessionDone: (details: SessionDoneNotification) => void,
): Promise<boolean> {
	const requestedPath = workspacePath.trim();
	const transition = await transitions.run(requestedPath, async () => {
		const realPath = await realpath(expandHomePath(requestedPath));
		if (!(await stat(realPath)).isDirectory()) {
			throw new Error("Not a directory");
		}
		if (!resources.host) {
			resources.host = await RuntimeController.create(store, realPath, {
				autoTitle,
				notifySessionDone: onSessionDone,
				refreshWorkspaces: false,
				tools,
				transitionController: transitions,
			});
			return true;
		}
		return await resources.host.openWorkspace(realPath);
	});
	return transition.status === "success";
}
