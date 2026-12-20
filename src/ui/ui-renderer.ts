import type { AutocompleteItem } from "@earendil-works/pi-tui";

import { DatastarClientHub } from "#src/server/datastar-client-hub.ts";
import {
	searchWorkspaces,
	type WorkspaceSuggestion,
} from "#src/server/workspace-search.ts";
import type {
	AppStateSnapshot,
	AppStore,
	AppStorePresentation,
	UiCommitEffect,
} from "#src/state/app-store.ts";
import { FrameScheduler } from "#src/state/frame-scheduler.ts";
import type { TranscriptMessage } from "#src/state/transcript-state.ts";
import { renderAuthDialog } from "#src/ui/auth-dialog.tsx";
import { projectBackendSignals, promptPlaceholder } from "#src/ui/backend-signals.ts";
import {
	clientScripts,
	enterTranscriptSession,
	leaveTranscriptSession,
} from "#src/ui/client-scripts.ts";
import { renderDebugOverlay } from "#src/ui/debug.tsx";
import { renderExtensionDialog } from "#src/ui/extension-dialog.tsx";
import { renderExtensionWidgets } from "#src/ui/extension-widgets.tsx";
import { renderLlamaDialog } from "#src/ui/llama-dialog.tsx";
import {
	MessageRenderService,
	type MessageRenderServiceOptions,
} from "#src/ui/message-render-service.ts";
import { renderOlderMessagesTrigger } from "#src/ui/messages.tsx";
import { renderSlashPicker, renderWorkspaceDialogMenu } from "#src/ui/pickers.tsx";
import { renderPromptAction } from "#src/ui/prompt-action.tsx";
import {
	renderPromptEmptyHint,
	renderPromptHistoryData,
	renderPromptQueue,
} from "#src/ui/prompt-box.tsx";
import { renderModelPicker, renderThinkingPicker } from "#src/ui/prompt-pickers.tsx";
import { renderPromptStart } from "#src/ui/prompt-start.tsx";
import { renderPromptStatus } from "#src/ui/prompt-status.tsx";
import { sessionSidebarContent } from "#src/ui/session-sidebar.tsx";
import { renderSessionTransition } from "#src/ui/session-transition.tsx";
import { renderToolbar } from "#src/ui/toolbar.tsx";
import { renderWorkspaceReviewData } from "#src/ui/workspace-review.tsx";
import type { JsonObject } from "#src/utils/type-guards.ts";

type WorkspaceSearchView = { query: string; results: readonly WorkspaceSuggestion[] };
type SlashSearchView = {
	query: string;
	argumentCompletions: readonly AutocompleteItem[];
};
type ClientView = {
	slashSearch: SlashSearchView;
	workspaceSearch: WorkspaceSearchView;
};

const cachedRegions = [
	"promptHistory",
	"sidebar",
	"slashPicker",
	"workspaceDialog",
	"workspaceReview",
] as const;
type CachedRegion = (typeof cachedRegions)[number];

/** Renders current state, with a separate lane for transcript streaming. */
export class UiRenderer implements AppStorePresentation {
	readonly messages: MessageRenderService;
	private readonly view: ClientView = {
		slashSearch: { query: "", argumentCompletions: [] },
		workspaceSearch: { query: "", results: [] },
	};
	private readonly frames = new FrameScheduler(() => this.flush());
	private viewPending = false;
	private pendingEffects: UiCommitEffect[] = [];
	private transcriptPending = false;
	private transcriptRestored = false;
	private transcriptWasEmpty: boolean;
	private transcriptSessionKey: string;
	private compactTools: boolean;
	private thinkingHidden: boolean;
	private minimalMode: boolean;
	private agentActive: boolean;
	private readonly streamEpoch = crypto.randomUUID().slice(0, 8);
	private revision = 0;
	private sidebar = {
		html: "",
		layout: "",
		inlineWorkspaceIds: new Set<string>(),
	};
	private seenAutoExpandRevision = 0;
	private readonly regionKeys = new Map<CachedRegion, string>();

	constructor(
		private readonly store: AppStore,
		private readonly hub: DatastarClientHub,
		options: MessageRenderServiceOptions = {},
	) {
		this.messages = new MessageRenderService(
			store,
			(html, selector, patchOptions) => {
				// The pending transcript includes the latest message presentation.
				if (!this.transcriptPending) {
					hub.patchElement(html, selector, patchOptions);
				}
			},
			options,
			{
				schedule: () => this.frames.schedule(),
				flush: () => this.frames.flush(),
			},
		);
		this.compactTools = this.messages.compactTools;
		this.thinkingHidden = store.thinkingHidden;
		this.minimalMode = store.minimalMode;
		this.agentActive = Boolean(store.activityText);
		this.transcriptWasEmpty = store.messages.length === 0;
		this.transcriptSessionKey = store.promptSessionKey;
		this.seenAutoExpandRevision = store.autoExpandedWorkspace?.revision ?? 0;
		store.attachPresentation(this);
	}

	prepareInitialPage() {
		this.frames.flush();
		const snapshot = this.store;
		for (const region of cachedRegions) {
			this.regionKeys.set(region, this.regionKey(region, snapshot));
		}
		this.syncSidebar(snapshot);
		this.transcriptWasEmpty = snapshot.messages.length === 0;
		this.transcriptSessionKey = snapshot.promptSessionKey;
		return {
			transcript: this.messages.renderTranscript(snapshot),
			revision: this.currentStreamRevision(),
		};
	}

	private currentStreamRevision(): string {
		return `${this.streamEpoch}-${this.revision}`;
	}

	createStream(
		signal: AbortSignal,
		workspaceQuery = "",
		slashQuery = "",
		initialRevision?: string,
	): Response {
		this.frames.flush();
		const view = this.view;
		view.slashSearch = { query: slashQuery, argumentCompletions: [] };
		view.workspaceSearch = { query: workspaceQuery, results: [] };
		const canSkipInitialReplay =
			initialRevision !== undefined &&
			initialRevision === this.currentStreamRevision() &&
			!workspaceQuery.trim() &&
			!slashQuery.trim();
		const disconnect = () => {
			if (this.hub.clientCount === 0) this.messages.reset();
		};
		try {
			return this.hub.createStream(
				signal,
				() => {
					if (canSkipInitialReplay) return { elements: "", signals: "{}" };
					const snapshot = this.store;
					this.regionKeys.set("sidebar", this.regionKey("sidebar", snapshot));
					this.syncSidebar(snapshot);
					this.transcriptWasEmpty = snapshot.messages.length === 0;
					this.transcriptSessionKey = snapshot.promptSessionKey;
					const elements =
						this.messages.renderTranscript(snapshot) +
						this.renderView(snapshot, view, true) +
						this.sidebar.html;
					if (workspaceQuery.trim())
						queueMicrotask(() => {
							void this.setWorkspaceSearch(workspaceQuery);
						});
					return { elements, signals: this.renderSignals(snapshot) };
				},
				{ onDisconnect: disconnect },
			);
		} catch (error) {
			disconnect();
			throw error;
		}
	}
	async setSlashSearch(
		query: string,
		resolveArguments?: (
			commandName: string,
			argumentPrefix: string,
		) => Promise<readonly AutocompleteItem[]>,
	): Promise<void> {
		const spaceIndex = query.indexOf(" ");
		if (spaceIndex === -1 || !resolveArguments) {
			if (
				this.view.slashSearch.query === query &&
				this.view.slashSearch.argumentCompletions.length === 0
			)
				return;
			this.view.slashSearch = { query, argumentCompletions: [] };
			this.requestCommit();
			return;
		}
		const search: SlashSearchView = { query, argumentCompletions: [] };
		this.view.slashSearch = search;
		const completions = await resolveArguments(
			query.slice(0, spaceIndex),
			query.slice(spaceIndex + 1),
		);
		if (this.view.slashSearch !== search) return;
		search.argumentCompletions = completions;
		this.requestCommit();
	}

	async setWorkspaceSearch(query: string): Promise<void> {
		const search: WorkspaceSearchView = { query, results: [] };
		this.view.workspaceSearch = search;
		const results = await searchWorkspaces(this.store.workspacePath, query);
		if (this.view.workspaceSearch !== search) return;
		search.results = results;
		this.requestCommit();
	}

	requestCommit(effect?: UiCommitEffect): void {
		this.revision += 1;
		if (effect?.type === "render-transcript") this.transcriptPending = true;
		else if (effect) this.pendingEffects.push(effect);
		this.viewPending = true;
		this.frames.schedule();
	}
	toggleMessageExpand(id: string): void {
		this.revision += 1;
		if (this.hub.clientCount === 0) return;
		this.messages.toggleMessageExpand(id);
	}
	private flush(): void {
		const effects = this.pendingEffects;
		this.pendingEffects = [];
		const toolPresentationChanged =
			this.compactTools !== this.messages.compactTools ||
			this.minimalMode !== this.store.minimalMode;
		const displayPresentationChanged =
			toolPresentationChanged || this.thinkingHidden !== this.store.thinkingHidden;
		if (toolPresentationChanged) this.messages.clearExpansions();
		if (displayPresentationChanged) this.messages.clearLiveEntries();
		const nextAgentActive = Boolean(this.store.activityText);
		if (this.store.minimalMode && this.agentActive !== nextAgentActive) {
			const last = this.store.transcript.messages.at(-1);
			if (last && (last.role === "tool" || last.role === "thought")) {
				this.messages.messageUpdated(last.id);
			}
		}
		this.compactTools = this.messages.compactTools;
		this.thinkingHidden = this.store.thinkingHidden;
		this.minimalMode = this.store.minimalMode;
		this.agentActive = nextAgentActive;
		const viewPending = this.viewPending;
		this.viewPending = false;
		// The view patch updates the mode attributes, so restore after it.
		if (displayPresentationChanged) {
			this.hub.executeScript(clientScripts.holdTranscriptPosition);
			effects.push({
				type: "script",
				script: clientScripts.restoreTranscriptPosition,
			});
		}
		if (this.hub.clientCount > 0) {
			const state = this.store;
			const transcript =
				this.transcriptPending ||
				displayPresentationChanged ||
				(viewPending && state.messages.length === 0);
			// A transcript patch already contains every changed message.
			this.messages.patchChangedMessages(transcript);
			if (transcript) {
				const scripts: string[] = [];
				const sessionKey = state.promptSessionKey;
				if (sessionKey !== this.transcriptSessionKey) {
					this.hub.executeScript(
						leaveTranscriptSession(this.transcriptSessionKey),
					);
					scripts.push(
						enterTranscriptSession(sessionKey, this.transcriptRestored),
					);
					this.transcriptSessionKey = sessionKey;
				}
				const wasEmpty = this.transcriptWasEmpty;
				const nextEmpty = state.messages.length === 0;
				this.hub.patchElement(
					this.messages.renderTranscript(state),
					"#messages",
					{
						scripts,
					},
				);
				this.transcriptWasEmpty = nextEmpty;
				if (wasEmpty !== nextEmpty && !viewPending) {
					this.hub.patchSignals(
						JSON.stringify({ _promptPlaceholder: promptPlaceholder(state) }),
					);
				}
			}
			this.transcriptPending = false;
		}
		if (this.hub.clientCount > 0 && viewPending) {
			const state = this.store;
			this.patchSidebar(state);
			this.hub.patchView(
				() => this.renderView(state, this.view),
				this.renderSignals(state, this.effectSignalOverrides(effects)),
				this.effectScripts(effects),
			);
		}
		this.transcriptPending = false;
	}
	messageAppended(id: string, role: TranscriptMessage["role"]): void {
		this.revision += 1;
		if (this.hub.clientCount === 0) return;
		if (this.store.debugUi) this.viewPending = true;
		this.messages.messageAppended(id);
		if (this.transcriptWasEmpty) this.transcriptPending = true;
		if (role === "user" || role === "assistant" || role === "thought") {
			this.frames.flush();
		}
	}
	messagesRemoved(ids: readonly string[]): void {
		this.revision += 1;
		this.messages.dropMessages(ids);
		this.hub.patchElement(
			"",
			`#message-list > :nth-child(-n+${ids.length} of .message[id])`,
			{ mode: "remove" },
		);
		this.hub.patchElement(
			renderOlderMessagesTrigger(this.store.hasOlderMessages),
			"#older-messages-trigger",
		);
	}
	messageUpdated(id: string): void {
		this.revision += 1;
		if (this.hub.clientCount === 0) return;
		this.messages.messageUpdated(id);
	}
	codeThemeChanged(): void {
		this.messages.reset();
		this.requestCommit({ type: "render-transcript" });
	}
	streamingMessageChanged(id: string): void {
		this.revision += 1;
		if (this.hub.clientCount === 0) return;
		this.messages.streamingMessageChanged(id);
	}
	sessionTransitionChanged(): void {
		this.requestCommit();
		// Loading, readiness, and errors are lifecycle boundaries, not progress ticks.
		this.frames.flush();
	}
	assistantFinished(ids: { assistantId?: string; thoughtId?: string }): void {
		this.revision += 1;
		if (this.hub.clientCount === 0) return;
		this.messages.assistantFinished(ids);
	}
	transcriptReplaced(replace: () => void, restored: boolean): void {
		this.revision += 1;
		this.transcriptPending = true;
		this.transcriptRestored = restored;
		this.messages.reset();
		replace();
	}
	patchOlderMessages(messages: readonly TranscriptMessage[]): void {
		this.revision += 1;
		if (this.hub.clientCount === 0) return;
		if (messages.length > 0) {
			this.hub.executeScript(clientScripts.holdTranscriptPosition);
			this.hub.patchElement(
				messages.map(({ id }) => this.messages.renderMessageElement(id)).join(""),
				"#older-messages-trigger",
				{
					mode: "after",
					scripts: [clientScripts.restoreTranscriptPosition],
				},
			);
		}
		if (!this.store.hasOlderMessages) {
			this.hub.patchElement(
				renderOlderMessagesTrigger(false),
				"#older-messages-trigger",
			);
		}
	}
	private renderAppElements(snapshot: AppStateSnapshot): string {
		return (
			`<title id="document-title">${Bun.escapeHTML(snapshot.documentTitle)}</title>` +
			renderPromptAction(snapshot) +
			renderPromptQueue(snapshot) +
			renderPromptEmptyHint(snapshot) +
			renderToolbar(snapshot) +
			renderPromptStatus(snapshot) +
			renderExtensionWidgets(snapshot, "aboveEditor") +
			renderExtensionWidgets(snapshot, "belowEditor") +
			renderPromptStart(snapshot) +
			renderSessionTransition(snapshot) +
			renderDebugOverlay(snapshot)
		);
	}
	private renderPickerElements(snapshot: AppStateSnapshot): string {
		return (
			renderAuthDialog(snapshot.authDialog) +
			renderExtensionDialog(snapshot.extensionDialog) +
			renderLlamaDialog(snapshot.llamaDialog) +
			renderModelPicker(snapshot) +
			renderThinkingPicker(snapshot)
		);
	}
	renderSignals(snapshot: AppStateSnapshot, overrides: JsonObject = {}): string {
		return JSON.stringify({
			...projectBackendSignals(snapshot),
			...overrides,
		});
	}
	private syncSidebar(snapshot: AppStateSnapshot): void {
		this.sidebar = sessionSidebarContent(snapshot);
		this.seenAutoExpandRevision = snapshot.autoExpandedWorkspace?.revision ?? 0;
	}
	private patchSidebar(state: AppStateSnapshot): void {
		// Most commits leave the sidebar as it was; skip rendering and morphing it.
		if (!this.regionChanged("sidebar", this.regionKey("sidebar", state))) return;
		const forceOpenGroupId =
			state.autoExpandedWorkspace &&
			state.autoExpandedWorkspace.revision !== this.seenAutoExpandRevision
				? state.autoExpandedWorkspace.id
				: undefined;
		this.seenAutoExpandRevision = state.autoExpandedWorkspace?.revision ?? 0;
		const sidebar = sessionSidebarContent(state, {
			forceOpenGroupId,
			previousWorkspaceIds: this.sidebar.inlineWorkspaceIds,
		});
		if (sidebar.html === this.sidebar.html) return;
		this.hub.patchElement(sidebar.html, "#session-sidebar-content", {
			useViewTransition: sidebar.layout !== this.sidebar.layout,
			viewTransitionSelector: "#session-sidebar-viewport",
		});
		this.sidebar = sidebar;
	}
	private regionChanged(region: CachedRegion, key: string, force = false): boolean {
		const changed = force || this.regionKeys.get(region) !== key;
		this.regionKeys.set(region, key);
		return changed;
	}
	private regionKey(
		region: CachedRegion,
		snapshot: AppStateSnapshot,
		view?: ClientView,
	): string {
		switch (region) {
			case "promptHistory":
				return String(snapshot.promptHistoryRevision);
			case "sidebar":
				return [
					this.store.sessionsRevision,
					snapshot.currentSessionPath ?? "",
					Boolean(snapshot.activityText),
					snapshot.sessionSidebar.archive,
					snapshot.sessionSidebar.archiveAfterDays,
					snapshot.sessionSidebar.groupByWorkspace,
					snapshot.sessionSidebar.workspaceSort,
					snapshot.collapsedSessionWorkspaces.join("\x1f"),
					snapshot.autoExpandedWorkspace?.revision ?? 0,
					new Date().toDateString(),
				].join("\0");

			case "slashPicker":
				return JSON.stringify([
					snapshot.slashCommands,
					view?.slashSearch.query ?? "",
					view?.slashSearch.argumentCompletions ?? [],
				]);
			case "workspaceDialog":
				return JSON.stringify([
					snapshot.workspacePath,
					snapshot.recentWorkspaces,
					view?.workspaceSearch.query ?? "",
					view?.workspaceSearch.results ?? [],
				]);
			case "workspaceReview":
				return JSON.stringify([
					snapshot.workspacePath,
					snapshot.workspaceFilesRevision,
					snapshot.workspaceTreeRevision,
					snapshot.workspaceReview.revision,
					snapshot.workspaceReviewPreferences,
				]);
		}
	}
	private renderView(
		snapshot: AppStateSnapshot,
		view?: ClientView,
		initial = false,
	): string {
		const renderRegion = (region: CachedRegion, render: () => string) =>
			this.regionChanged(region, this.regionKey(region, snapshot, view), initial)
				? render()
				: "";
		return (
			this.renderAppElements(snapshot) +
			this.renderPickerElements(snapshot) +
			renderRegion("promptHistory", () =>
				renderPromptHistoryData(snapshot.promptHistory),
			) +
			renderRegion("slashPicker", () =>
				renderSlashPicker(
					snapshot,
					view?.slashSearch.query,
					view?.slashSearch.argumentCompletions,
				),
			) +
			renderRegion("workspaceDialog", () =>
				renderWorkspaceDialogMenu(
					snapshot,
					view?.workspaceSearch.query,
					view?.workspaceSearch.results,
				),
			) +
			renderRegion("workspaceReview", () =>
				renderWorkspaceReviewData(
					snapshot.workspacePath,
					snapshot.workspaceFilesRevision,
					snapshot.workspaceTreeRevision,
					snapshot.workspaceReview,
					snapshot.workspaceReviewPreferences,
					snapshot.workspaceGitFile,
				),
			)
		);
	}
	private effectSignalOverrides(effects: readonly UiCommitEffect[]): JsonObject {
		const overrides: JsonObject = {};
		for (const effect of effects) {
			if (effect.type === "signal-overrides")
				Object.assign(overrides, effect.values);
		}
		return overrides;
	}
	private effectScripts(effects: readonly UiCommitEffect[]): string[] {
		const scripts = new Set<string>();
		for (const effect of effects)
			if (effect.type === "script") scripts.add(effect.script);
		return [...scripts];
	}
}
