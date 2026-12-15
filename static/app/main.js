import { bindCodeCopy, copyText } from "#static/app/code-copy.js";
import { bindCodeHighlights } from "#static/app/code-highlights.js";
import {
	activateCommandItem,
	bindControls,
	refreshControls,
} from "#static/app/controls.js";
import { hydrateDateTime } from "#static/app/date-time.js";
import { bindDebugFrames } from "#static/app/debug-frames.js";
import { trackElapsed } from "#static/app/elapsed.js";
import { bindFileLinks } from "#static/app/file-links.js";
import * as fileTransfer from "#static/app/file-transfer.js";
import { bindHtmlPages } from "#static/app/html-pages.js";
import { bindImageLightbox } from "#static/app/image-lightbox.js";
import { bindKeybinds } from "#static/app/keybinds.js";
import {
	bindMessageResize,
	bindMessageScroll,
	enterSession,
	frameAutoscroll,
	holdPosition,
	leaveSession,
	markUnpinned,
	restorePosition,
	scrollBottom,
	scrollPreviousUser,
	snapIfPinned,
} from "#static/app/message-scroll.js";
import { requestPermission, show } from "#static/app/notifications.js";
import {
	bindPickers,
	closePickers,
	completeSlashCommand,
	completeSlashText,
	currentSlashQuery,
	isFileOpen,
	isOpen as isPickerOpen,
	syncFileSelection,
	syncPickerSelection,
} from "#static/app/pickers.js";
import { PromptDrafts } from "#static/app/prompt-drafts.js";
import { createPromptHistory } from "#static/app/prompt-history.js";
import { bindPromptMentions, syncPromptMentions } from "#static/app/prompt-mentions.js";
import { autofocusPrompt, setPromptValue } from "#static/app/prompt.js";
import { bindStreamFade } from "#static/app/stream-fade.js";
import { bindTooltips } from "#static/app/tooltips.js";
import { bindVimScroll } from "#static/app/vim-scroll.js";
import { windowFocus } from "#static/app/window-focus.js";

const promptHistory = createPromptHistory();
const promptDrafts = new PromptDrafts();

window.piUi = {
	copyText,
	controls: { refresh: refreshControls, activate: activateCommandItem },
	codeTheme: { loadPreviews() {} },
	dateTime: { hydrate: hydrateDateTime },
	elapsed: { track: trackElapsed },
	fonts: { apply() {} },
	fileTransfer,
	hydratePierreDiff(host) {
		if (!(host instanceof HTMLElement)) return;
		const template = host.querySelector('template[shadowrootmode="open"]');
		if (!(template instanceof HTMLTemplateElement)) return;
		const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
		shadow.replaceChildren(template.content.cloneNode(true));
		template.remove();
	},
	messageScroll: {
		bindResize: bindMessageResize,
		enterSession,
		holdPosition,
		leaveSession,
		restorePosition,
		scrollBottom,
		scrollPreviousUser,
	},
	notifications: { requestPermission, show },
	pickers: {
		close: closePickers,
		complete: completeSlashCommand,
		completeText: completeSlashText,
		slashQuery: currentSlashQuery,
		isFileOpen,
		isOpen: isPickerOpen,
		sync: syncPickerSelection,
		syncSelection: syncFileSelection,
	},
	prompt: {
		autofocus: autofocusPrompt,
		clear: () => setPromptValue(""),
		setValue: setPromptValue,
		syncMentions: syncPromptMentions,
	},
	promptHistory,
	promptDrafts,
	windowFocus,
	workspaceReview: { applyOpen: () => {} },
	shouldAbortOnEscape(event) {
		return !event.defaultPrevented && !hasOpenDismissible();
	},
};

function hasOpenDismissible() {
	if (isPickerOpen() || document.querySelector(":modal")) return true;
	return Boolean(
		document.querySelector(
			"[popover]:popover-open:not([data-slot='tooltip-content'])",
		),
	);
}

// Register delegated file-link handling as soon as this module evaluates. Waiting for
// DOMContentLoaded makes it vulnerable to another initializer failing first and leaves
// the browser to attempt the forbidden file:// navigation itself.
bindFileLinks();

window.addEventListener("DOMContentLoaded", async () => {
	bindControls();
	bindKeybinds();
	autofocusPrompt();
	bindPromptMentions();
	bindPickers();
	bindMessageScroll();
	bindCodeCopy();
	bindCodeHighlights();
	bindStreamFade();
	bindHtmlPages({
		onAboveViewportResize: snapIfPinned,
		onUnpin: markUnpinned,
		autoscroll: frameAutoscroll,
	});
	bindImageLightbox();
	bindTooltips();
	bindVimScroll();
	bindDebugFrames();

	await Promise.all([
		import("#src/client/fonts.ts"),
		import("#src/client/code-theme.ts"),
		import("#src/client/workspace-review.ts"),
	]);
});
