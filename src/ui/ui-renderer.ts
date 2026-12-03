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
import { projectBackendSignals } from "#src/ui/backend-signals.ts";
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
import {
	renderSessionPickerContent,
	renderSlashPicker,
	renderWorkspaceDialogMenu,
} from "#src/ui/pickers.tsx";
import { renderPromptAction } from "#src/ui/prompt-action.tsx";
import { renderPromptQueue } from "#src/ui/prompt-box.tsx";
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
	sessionQuery: string;
	slashSearch: SlashSearchView;
	workspaceSearch: WorkspaceSearchView;
};

/** Renders current state, with a separate lane for transcript streaming. */
export class UiRenderer implements AppStorePresentation {
	readonly messages: MessageRenderService;
	private readonly view: ClientView = {
		sessionQuery: "",
		slashSearch: { query: "", argumentCompletions: [] },
		workspaceSearch: { query: "", results: [] },
	};
	private readonly frames = new FrameScheduler(() => this.flush());
	private viewPending = false;
	private pendingEffects: UiCommitEffect[] = [];
	private transcriptPending = false;
	private transcriptRestored = false;
	private transcriptSessionKey: string;
	private compactTools: boolean;
	private thinkingHidden: boolean;
	private minimalMode: boolean;
	private readonly streamEpoch = crypto.randomUUID().slice(0, 8);
	private revision = 0;
	private sidebar = { html: "", layout: "" };
	private sidebarKey = "";
	private sessionPickerKey = "";
	private slashPickerKey = "";
	private workspaceDialogKey = "";
	private workspaceReviewKey = "";

	constructor(
		private readonly store: AppStore,
		private readonly hub: DatastarClientHub,
		options: MessageRenderServiceOptions = {},
	) {
		this.messages = new MessageRenderService(
			store,
			(html, selector) => {
				// The pending transcript includes the latest message presentation.
				if (!this.transcriptPending) hub.patchElement(html, selector);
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
		this.transcriptSessionKey = store.promptSessionKey;
		store.attachPresentation(this);
	}

	prepareInitialPage() {
		this.frames.flush();
		const snapshot = this.store;
		this.sidebarKey = this.currentSidebarKey(snapshot);
		this.sidebar = sessionSidebarContent(snapshot);
		this.sessionPickerKey = this.currentSessionPickerKey(snapshot, "");
		this.slashPickerKey = this.currentSlashPickerKey(snapshot);
		this.workspaceDialogKey = this.currentWorkspaceDialogKey(snapshot);
		this.workspaceReviewKey = this.currentWorkspaceReviewKey(snapshot);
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
		query = "",
		workspaceQuery = "",
		slashQuery = "",
		initialRevision?: string,
	): Response {
		this.frames.flush();
		const view = this.view;
		view.sessionQuery = query;
		view.slashSearch = { query: slashQuery, argumentCompletions: [] };
		view.workspaceSearch = { query: workspaceQuery, results: [] };
		const canSkipInitialReplay =
			initialRevision !== undefined &&
			initialRevision === this.currentStreamRevision() &&
			!query.trim() &&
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
					this.sidebarKey = this.currentSidebarKey(snapshot);
					this.sidebar = sessionSidebarContent(snapshot);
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
	setSessionSearch(query: string): void {
		if (this.view.sessionQuery === query) return;
		this.view.sessionQuery = query;
		this.requestCommit();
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
		this.compactTools = this.messages.compactTools;
		this.thinkingHidden = this.store.thinkingHidden;
		this.minimalMode = this.store.minimalMode;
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
				this.hub.patchElement(
					this.messages.renderTranscript(state),
					"#messages",
					{
						scripts,
					},
				);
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
	messageAppended(): void {
		if (this.hub.clientCount === 0) return;
		this.requestCommit({ type: "render-transcript" });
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
	private patchSidebar(state: AppStateSnapshot): void {
		// Most commits leave the sidebar as it was; skip rendering and morphing it.
		const nextSidebarKey = this.currentSidebarKey(state);
		if (nextSidebarKey === this.sidebarKey) return;
		this.sidebarKey = nextSidebarKey;
		const sidebar = sessionSidebarContent(state);
		if (sidebar.html === this.sidebar.html) return;
		this.hub.patchElement(sidebar.html, "#session-sidebar-content", {
			useViewTransition: sidebar.layout !== this.sidebar.layout,
			viewTransitionSelector: "#session-sidebar-viewport",
		});
		this.sidebar = sidebar;
	}
	private currentSidebarKey(snapshot: AppStateSnapshot): string {
		return [
			this.store.sessionsRevision,
			snapshot.currentSessionPath ?? "",
			Boolean(snapshot.activityText),
			snapshot.sessionSidebar.archive,
			snapshot.sessionSidebar.archiveAfterDays,
			new Date().toDateString(),
		].join("\0");
	}
	private currentSessionPickerKey(snapshot: AppStateSnapshot, query: string): string {
		return [
			this.store.sessionsRevision,
			snapshot.currentSessionPath ?? "",
			Boolean(snapshot.activityText),
			query,
		].join("\0");
	}
	private currentSlashPickerKey(snapshot: AppStateSnapshot, view?: ClientView): string {
		return JSON.stringify([
			snapshot.slashCommands,
			view?.slashSearch.query ?? "",
			view?.slashSearch.argumentCompletions ?? [],
		]);
	}
	private currentWorkspaceDialogKey(
		snapshot: AppStateSnapshot,
		view?: ClientView,
	): string {
		return JSON.stringify([
			snapshot.workspacePath,
			snapshot.recentWorkspaces,
			view?.workspaceSearch.query ?? "",
			view?.workspaceSearch.results ?? [],
		]);
	}
	private currentWorkspaceReviewKey(snapshot: AppStateSnapshot): string {
		return JSON.stringify([
			snapshot.workspacePath,
			snapshot.workspaceFilesRevision,
			snapshot.workspaceTreeRevision,
			snapshot.workspaceReview.revision,
			snapshot.workspaceReviewPreferences,
		]);
	}
	private renderView(
		snapshot: AppStateSnapshot,
		view?: ClientView,
		initial = false,
	): string {
		const query = view?.sessionQuery ?? "";
		const pickerKey = this.currentSessionPickerKey(snapshot, query);
		const pickerChanged = initial || pickerKey !== this.sessionPickerKey;
		this.sessionPickerKey = pickerKey;
		const reviewKey = this.currentWorkspaceReviewKey(snapshot);
		const reviewChanged = initial || reviewKey !== this.workspaceReviewKey;
		this.workspaceReviewKey = reviewKey;
		const slashKey = this.currentSlashPickerKey(snapshot, view);
		const slashChanged = initial || slashKey !== this.slashPickerKey;
		this.slashPickerKey = slashKey;
		const workspaceKey = this.currentWorkspaceDialogKey(snapshot, view);
		const workspaceChanged = initial || workspaceKey !== this.workspaceDialogKey;
		this.workspaceDialogKey = workspaceKey;
		return (
			this.renderAppElements(snapshot) +
			this.renderPickerElements(snapshot) +
			(slashChanged
				? renderSlashPicker(
						snapshot,
						view?.slashSearch.query,
						view?.slashSearch.argumentCompletions,
					)
				: "") +
			(workspaceChanged
				? renderWorkspaceDialogMenu(
						snapshot,
						view?.workspaceSearch.query,
						view?.workspaceSearch.results,
					)
				: "") +
			(pickerChanged
				? renderSessionPickerContent(
						query.trim()
							? {
									...snapshot,
									sessions: this.store.searchSessions(query),
									sessionsHasMore: false,
								}
							: snapshot,
						query,
					)
				: "") +
			(reviewChanged
				? renderWorkspaceReviewData(
						snapshot.workspacePath,
						snapshot.workspaceFilesRevision,
						snapshot.workspaceTreeRevision,
						snapshot.workspaceReview,
						snapshot.workspaceReviewPreferences,
					)
				: "")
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
