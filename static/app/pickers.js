import { markExistingFilePath } from "#static/app/prompt-mentions.js";
import { focusPromptEnd, promptInput, setPromptValue } from "#static/app/prompt.js";

let activeFilePrefix;
let activeFileContinuation;
let filePickerSuppressUntilInput = false;

export function extractSlashPrefix(value, cursor) {
	if (extractFilePrefix(value, cursor, activeFileContinuation)) return undefined;
	const lineStart = value.lastIndexOf("\n", cursor - 1) + 1;
	const before = value.slice(lineStart, cursor);
	const trimmed = before.trimStart();
	if (!trimmed.startsWith("/")) return undefined;
	const start = lineStart + (before.length - trimmed.length);
	return { start, end: cursor, query: trimmed.slice(1) };
}

export function currentSlashQuery() {
	const input = promptInput();
	if (!input || input.selectionStart !== input.selectionEnd) return null;
	return extractSlashPrefix(input.value, input.selectionStart)?.query ?? null;
}

function filePrefixAtCaret(input) {
	if (input.selectionStart !== input.selectionEnd) return undefined;
	return extractFilePrefix(input.value, input.selectionStart, activeFileContinuation);
}

function extractContinuedPrefix(value, cursor, continuation) {
	if (!continuation || cursor < continuation.start) return undefined;
	const prev = continuation.start > 0 ? value[continuation.start - 1] : "";
	if (prev && !/[\s"'=]/.test(prev)) return undefined;
	const token = value.slice(continuation.start, cursor);
	const valid = continuation.isQuoted
		? token.startsWith('"') && !token.slice(1).includes('"') && !token.includes("\n")
		: token.length > 0 && /^[^\s"'=]+$/.test(token);
	return valid ? { start: continuation.start, end: cursor, query: token } : undefined;
}

export function extractFilePrefix(value, cursor, continuation) {
	const continued = extractContinuedPrefix(value, cursor, continuation);
	if (continued) return continued;
	const before = value.slice(0, cursor);
	const token = /(?:^|[\s"'=])(@(?:"[^"]*|[^\s"'=]*))$/.exec(before)?.[1];
	if (!token) return undefined;
	return { start: cursor - token.length, end: cursor, query: token.slice(1) };
}

export function completeFileValue(inputValue, match, value) {
	const isDirectory = value.endsWith("/") || value.endsWith('/"');
	const suffix = isDirectory ? "" : " ";
	const after = inputValue.slice(match.end);
	const remaining =
		match.query.startsWith('"') && value.endsWith('"') && after.startsWith('"')
			? after.slice(1)
			: after;
	const text = `${inputValue.slice(0, match.start)}${value}${suffix}${remaining}`;
	const quoteOffset = isDirectory && value.endsWith('"') ? 1 : 0;
	return { text, cursor: match.start + value.length + suffix.length - quoteOffset };
}

export function isFileOpen() {
	return isPopoverVisible("prompt-file-popover");
}

export function isOpen() {
	return isFileOpen() || isSlashOpen();
}

export function bindPickers() {
	document.addEventListener("input", syncFromPrompt);
	document.addEventListener("click", handleClick);
	document.addEventListener("keydown", handleKeydown);
	// Keep suggestion clicks from blurring the editor without blocking touch scrolling.
	document.addEventListener("mousedown", (event) => {
		if (
			event.button === 0 &&
			event.target instanceof Element &&
			event.target.closest("[data-picker-kind]")
		) {
			event.preventDefault();
		}
	});
	document.addEventListener("focusout", (event) => {
		if (event.target === promptInput()) closePickers(true);
	});
}

function syncFromPrompt(event) {
	if (event.target !== promptInput() || event.isComposing) return;
	filePickerSuppressUntilInput = false;
	queueFileSearch(event.target);
}

export function syncFileSelection() {
	const input = promptInput();
	if (!input || (!activeFilePrefix && !isFileOpen())) return;
	const match = filePrefixAtCaret(input);
	if (!match || !activeFilePrefix || match.start !== activeFilePrefix.start) {
		closeFilePicker();
	} else {
		queueFileSearch(input);
	}
}

function queueFileSearch(input) {
	if (filePickerSuppressUntilInput || document.activeElement !== input) return;
	const match = filePrefixAtCaret(input);
	if (!match) {
		closeFilePicker();
		return;
	}
	if (
		activeFilePrefix?.start === match.start &&
		activeFilePrefix.end === match.end &&
		activeFilePrefix.query === match.query
	)
		return;
	activeFilePrefix = match;
	input.dispatchEvent(
		new CustomEvent("pi-ui-file-query", {
			bubbles: true,
			detail: { query: match.query },
		}),
	);
}

function handleClick(event) {
	const target = event.target;
	if (!(target instanceof Element)) return;
	const slash = target.closest('[data-picker-kind="slash"]');
	const file = target.closest('[data-picker-kind="file"]');
	if (target.closest("[data-send-trigger]") || slash instanceof HTMLElement) {
		closePickers(true);
	} else if (file instanceof HTMLElement) {
		event.preventDefault();
		applyFileCompletion(file.dataset.pickerValue ?? "");
	}
}

function handleKeydown(event) {
	if (
		event.target !== promptInput() ||
		event.isComposing ||
		event.ctrlKey ||
		event.metaKey ||
		event.altKey ||
		event.shiftKey ||
		!isOpen()
	)
		return;
	if (event.code === "Escape") {
		event.preventDefault();
		closePickers(true);
		return;
	}
	const selector = isFileOpen() ? "[data-file-row]" : "[data-slash-row]";
	if (event.code === "ArrowDown" || event.code === "ArrowUp") {
		event.preventDefault();
		selectPickerRow(selector, event.code === "ArrowDown" ? 1 : -1);
	} else if (event.code === "Enter" || event.code === "Tab") {
		event.preventDefault();
		selectedPickerRow(selector)?.click();
	}
}

function applyFileCompletion(value) {
	const input = promptInput();
	if (!input || !activeFilePrefix) return;
	const isDirectory = value.endsWith("/") || value.endsWith('/"');
	const completedPath =
		value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
	markExistingFilePath(completedPath);
	const start = activeFilePrefix.start;
	const completion = completeFileValue(input.value, activeFilePrefix, value);
	activeFileContinuation = isDirectory
		? { start, isQuoted: value.startsWith('"') }
		: undefined;
	input.value = completion.text;
	input.selectionStart = completion.cursor;
	input.selectionEnd = completion.cursor;
	input.dispatchEvent(new Event("input", { bubbles: true }));
	input.focus();
	if (isDirectory) queueFileSearch(input);
	else closeFilePicker();
}

export function completeSlashText(replacement) {
	const input = promptInput();
	if (!input) return;
	const match = extractSlashPrefix(input.value, input.selectionStart);
	if (match) {
		input.setRangeText(replacement, match.start, match.end, "end");
		input.dispatchEvent(new Event("input", { bubbles: true }));
		input.focus({ preventScroll: true });
	} else {
		setPromptValue(replacement);
		focusPromptEnd();
	}
	closePickers();
}

export function completeSlashCommand(name) {
	completeSlashText(`/${name} `);
}

export function closePickers(suppressUntilInput = false) {
	closeFilePicker(suppressUntilInput);
	promptInput()?.dispatchEvent(
		new CustomEvent("pi-ui-picker-close", { bubbles: true }),
	);
}

function closeFilePicker(suppressUntilInput = false) {
	if (suppressUntilInput) filePickerSuppressUntilInput = true;
	const wasActive =
		activeFilePrefix !== undefined ||
		activeFileContinuation !== undefined ||
		isFileOpen();
	activeFilePrefix = undefined;
	activeFileContinuation = undefined;
	if (!wasActive) return;
	const input = promptInput();
	input?.dispatchEvent(new CustomEvent("pi-ui-file-query", { bubbles: true }));
	input?.dispatchEvent(new CustomEvent("pi-ui-file-close", { bubbles: true }));
}

function isSlashOpen() {
	return isPopoverVisible("prompt-slash-popover");
}

function isPopoverVisible(id) {
	const popover = document.getElementById(id);
	return (
		popover instanceof HTMLElement &&
		!popover.hidden &&
		popover.style.display !== "none"
	);
}

function visibleRows(selector) {
	return document
		.querySelectorAll(selector)
		.values()
		.filter((row) => row instanceof HTMLElement && row.checkVisibility())
		.toArray();
}

function selectedPickerRow(selector) {
	const rows = visibleRows(selector);
	return rows.find((row) => row.getAttribute("aria-selected") === "true") ?? rows[0];
}

export function nextPickerIndex(length, activeIndex, direction) {
	if (length <= 0) return -1;
	if (activeIndex === -1) return 0;
	return Math.max(0, Math.min(length - 1, activeIndex - direction));
}

function selectPickerRow(selector, direction) {
	const rows = visibleRows(selector);
	if (rows.length === 0) return;
	const activeIndex = rows.findIndex(
		(row) => row.getAttribute("aria-selected") === "true",
	);
	const nextIndex = nextPickerIndex(rows.length, activeIndex, direction);
	for (const row of rows) row.setAttribute("aria-selected", "false");
	rows[nextIndex]?.setAttribute("aria-selected", "true");
	rows[nextIndex]?.scrollIntoView({ block: "nearest", behavior: "instant" });
	syncPickerSelection();
}

export function syncPickerSelection(reset = false) {
	// Read after Datastar has applied visibility changes and result patches.
	queueMicrotask(() => {
		const input = promptInput();
		if (!input) return;
		const listId = isFileOpen()
			? "file-picker-list"
			: isSlashOpen()
				? "slash-picker-list"
				: undefined;
		if (reset && listId) {
			document.getElementById(listId).scrollTop = 0;
			for (const [index, option] of visibleRows(
				`#${listId} [role="option"]`,
			).entries()) {
				option.setAttribute("aria-selected", index === 0 ? "true" : "false");
			}
		}
		const row = listId && selectedPickerRow(`#${listId} [role="option"]`);
		if (row && document.activeElement === input) {
			row.setAttribute("aria-selected", "true");
			input.setAttribute("aria-controls", listId);
			input.setAttribute("aria-activedescendant", row.id);
		} else {
			input.removeAttribute("aria-controls");
			input.removeAttribute("aria-activedescendant");
		}
	});
}
