import { splitFileMentions } from "#src/utils/file-mentions.ts";
import { openFileLinkPath } from "#static/app/file-links.js";
import { promptInput } from "#static/app/prompt.js";

const VERIFY_DEBOUNCE_MS = 120;

let bound = false;
let composing = false;
let hoveredSpan = null;
let pointerDown = null;
let lastMirrorKey;
let lastMirrorInput;
let currentSessionKey;
let verifyTimer;
let verifyGeneration = 0;

/** Client cache of verified path existence for the active session/workspace. */
const verifiedPaths = new Map();

export function markExistingFilePath(path) {
	const trimmed = path?.trim();
	if (!trimmed) return;
	verifiedPaths.set(trimmed, true);
}

export function resetVerifiedFilePaths() {
	verifiedPaths.clear();
	verifyGeneration += 1;
	clearTimeout(verifyTimer);
	lastMirrorKey = undefined;
}

function promptMirror() {
	const mirror = document.getElementById("prompt-input-mirror");
	return mirror instanceof HTMLElement ? mirror : undefined;
}

function activeMentionElements(target) {
	const input = promptInput();
	if (!input || (target !== undefined && target !== input)) return undefined;
	const mirror = promptMirror();
	const stack = input.closest(".prompt-input-stack");
	if (!(mirror instanceof HTMLElement) || !(stack instanceof HTMLElement)) {
		return undefined;
	}
	return { input, mirror, stack };
}

function clearHover(input) {
	if (hoveredSpan) {
		hoveredSpan.classList.remove("is-hovered");
		hoveredSpan = null;
	}
	input?.classList.remove("prompt-input-link-hover");
}

function hitTestMention(mirror, clientX, clientY) {
	const bounds = mirror.getBoundingClientRect();
	if (
		clientX < bounds.left ||
		clientX > bounds.right ||
		clientY < bounds.top ||
		clientY > bounds.bottom
	) {
		return null;
	}
	for (const span of mirror.querySelectorAll("[data-file-path]")) {
		if (!(span instanceof HTMLElement)) continue;
		for (const rect of span.getClientRects()) {
			if (
				clientX >= rect.left &&
				clientX <= rect.right &&
				clientY >= rect.top &&
				clientY <= rect.bottom
			) {
				return span;
			}
		}
	}
	return null;
}

function schedulePathVerification(paths) {
	const endpoint = document.body?.dataset?.filesExistsEndpoint;
	if (!endpoint || paths.length === 0) return;

	const unique = [...new Set(paths)].slice(0, 50);
	const generation = ++verifyGeneration;
	clearTimeout(verifyTimer);
	verifyTimer = setTimeout(async () => {
		try {
			const response = await fetch(endpoint, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ paths: unique }),
			});
			if (!response.ok || generation !== verifyGeneration) return;
			const data = await response.json();
			const existing = new Set(Array.isArray(data?.existing) ? data.existing : []);
			let changed = false;
			for (const path of unique) {
				const exists = existing.has(path);
				if (verifiedPaths.get(path) !== exists) {
					verifiedPaths.set(path, exists);
					changed = true;
				}
			}
			if (changed) {
				lastMirrorKey = undefined;
				syncPromptMentions();
			}
		} catch {
			// Ignore transient verification failures while editing.
		}
	}, VERIFY_DEBOUNCE_MS);
}

export function syncPromptMentions(sessionKey) {
	if (sessionKey !== undefined && sessionKey !== currentSessionKey) {
		currentSessionKey = sessionKey;
		resetVerifiedFilePaths();
	}

	const elements = activeMentionElements();
	if (!elements) return;
	const { input, mirror, stack } = elements;
	const effectiveValue = composing ? "" : input.value;

	const candidates = effectiveValue ? splitFileMentions(effectiveValue) : [];

	const uncached = [];
	let verifiedCount = 0;
	for (const segment of candidates) {
		if (segment.type !== "file") continue;
		const status = verifiedPaths.get(segment.path);
		if (status === true) verifiedCount += 1;
		else if (status === undefined) uncached.push(segment.path);
	}

	if (uncached.length > 0) {
		schedulePathVerification(uncached);
	}

	const mirrorKey = `${effectiveValue}\0${verifiedCount}`;
	if (input === lastMirrorInput && mirrorKey === lastMirrorKey) {
		if (verifiedCount > 0) {
			mirror.scrollTop = input.scrollTop;
			mirror.scrollLeft = input.scrollLeft;
		}
		return;
	}
	lastMirrorInput = input;
	lastMirrorKey = mirrorKey;

	if (verifiedCount === 0) {
		stack.removeAttribute("data-has-file-mentions");
		mirror.replaceChildren();
		clearHover(input);
		return;
	}

	const fragment = document.createDocumentFragment();
	for (const segment of candidates) {
		if (segment.type === "file" && verifiedPaths.get(segment.path) === true) {
			const span = document.createElement("span");
			span.className = "prompt-input-link";
			span.dataset.filePath = segment.path;
			span.textContent = segment.text;
			fragment.append(span);
		} else {
			fragment.append(document.createTextNode(segment.text));
		}
	}
	if (effectiveValue.endsWith("\n")) {
		fragment.append(document.createTextNode("\u200b"));
	}

	mirror.replaceChildren(fragment);
	stack.setAttribute("data-has-file-mentions", "");
	mirror.scrollTop = input.scrollTop;
	mirror.scrollLeft = input.scrollLeft;
	clearHover(input);
}

export function bindPromptMentions() {
	if (bound) return;
	bound = true;

	document.addEventListener("input", (event) => {
		if (event.target === promptInput()) syncPromptMentions();
	});
	document.addEventListener(
		"scroll",
		(event) => {
			const elements = activeMentionElements(event.target);
			if (!elements) return;
			elements.mirror.scrollTop = elements.input.scrollTop;
			elements.mirror.scrollLeft = elements.input.scrollLeft;
		},
		true,
	);
	document.addEventListener("compositionstart", (event) => {
		if (event.target !== promptInput()) return;
		composing = true;
		syncPromptMentions();
	});
	document.addEventListener("compositionend", (event) => {
		if (event.target !== promptInput()) return;
		composing = false;
		syncPromptMentions();
	});
	document.addEventListener("pointermove", (event) => {
		const elements = activeMentionElements(event.target);
		if (!elements || !elements.stack.hasAttribute("data-has-file-mentions")) {
			clearHover(promptInput());
			return;
		}
		elements.mirror.scrollTop = elements.input.scrollTop;
		elements.mirror.scrollLeft = elements.input.scrollLeft;
		const hit = hitTestMention(elements.mirror, event.clientX, event.clientY);
		if (hoveredSpan && hoveredSpan !== hit)
			hoveredSpan.classList.remove("is-hovered");
		hoveredSpan = hit;
		hoveredSpan?.classList.add("is-hovered");
		elements.input.classList.toggle("prompt-input-link-hover", Boolean(hoveredSpan));
	});
	document.addEventListener("pointerdown", (event) => {
		pointerDown = null;
		if (event.button !== 0) return;
		const elements = activeMentionElements(event.target);
		if (!elements || !elements.stack.hasAttribute("data-has-file-mentions")) return;
		elements.mirror.scrollTop = elements.input.scrollTop;
		elements.mirror.scrollLeft = elements.input.scrollLeft;
		const path = hitTestMention(elements.mirror, event.clientX, event.clientY)
			?.dataset.filePath;
		if (path) pointerDown = { x: event.clientX, y: event.clientY, path };
	});
	document.addEventListener("pointerup", (event) => {
		if (!pointerDown) return;
		const pending = pointerDown;
		pointerDown = null;
		const input = promptInput();
		if (!input || event.target !== input) return;
		const moved =
			Math.hypot(event.clientX - pending.x, event.clientY - pending.y) > 4;
		if (moved || event.detail > 1 || input.selectionStart !== input.selectionEnd) {
			return;
		}
		openFileLinkPath(pending.path);
	});

	syncPromptMentions();
}
