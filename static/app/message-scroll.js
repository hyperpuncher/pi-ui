import { restorePageHeights } from "#static/app/html-pages.js";

const liveEdgeThresholdPx = 8;
const scrollControlThresholdPx = 48;
// Minimum top margin when a jumped-to user message is taller than the viewport.
const userRowOffsetPx = 32;
const userTurnSelector =
	"#message-list > .message-user:not(.message-user + .message-user)";
const trimmedMessageLimit = 50;
// Critically damped spring angular frequency (rad/s) for live-edge following.
const followSpringOmega = 24;
const followSnapDistancePx = 0.75;
const followSnapVelocityPx = 40;
const minFirstFollowFrameMs = 1000 / 60;
// Count at most one 30 fps frame per step so a main-thread stall slows follow
// down instead of turning it into a jump.
const maxFollowFrameMs = 1000 / 30;
const autoscrollDeadzonePx = 12;

const state = {
	middleScrolling: false,
	pinnedToBottom: true,
	pointerScrolling: false,
	scrollTop: 0,
};

let observedStack;
let observedPrompt;
let resizeObserver;
let pointerStart;
let lastPointerX;
let lastPointerY;
let scrollHoverLocked = false;
let heldRow;
let previousUserPending = false;
let followFrame;
let autoscroll;
let sessionSettling = false;
let sessionSettleFrame;
let scrollSyncFrame;
let olderFetchFailed = false;
let reducedMotion;
const sessionPositions = new Map();

function messagesEl() {
	const el = document.getElementById("messages");
	return el instanceof HTMLElement ? el : undefined;
}

function setScrollHoverLock(messages, locked) {
	if (scrollHoverLocked === locked || !messages) return;
	scrollHoverLocked = locked;
	messages.toggleAttribute("data-scroll-hover-lock", locked);
}

function bottomOffset(messages) {
	return Math.max(0, messages.scrollHeight - messages.clientHeight);
}

function frameElapsedMs(time, lastTime) {
	return lastTime === undefined
		? minFirstFollowFrameMs
		: Math.min(maxFollowFrameMs, Math.max(0, time - lastTime));
}

function cancelFollow() {
	if (followFrame !== undefined) cancelAnimationFrame(followFrame);
	followFrame = undefined;
}

function cancelSessionSettle() {
	if (sessionSettleFrame !== undefined) cancelAnimationFrame(sessionSettleFrame);
	sessionSettleFrame = undefined;
	sessionSettling = false;
}

// Follow mode drives scrollTop itself; native anchoring would fight it, so
// overflow-anchor is off while pinned and back on while reading.
function setFollowMode(messages, enabled) {
	if (enabled) {
		if (messages.style.overflowAnchor !== "none")
			messages.style.overflowAnchor = "none";
	} else if (!heldRow && messages.style.overflowAnchor) {
		messages.style.removeProperty("overflow-anchor");
	}
}

function snapBottom(messages) {
	cancelFollow();
	messages.scrollTop = bottomOffset(messages);
	state.scrollTop = messages.scrollTop;
}

export function snapIfPinned() {
	const messages = messagesEl();
	if (messages && state.pinnedToBottom) snapBottom(messages);
}

/**
 * @param {number} position
 * @param {number} velocity
 * @param {number} target
 * @param {number} elapsedMs
 */
export function stepFollowSpring(position, velocity, target, elapsedMs) {
	if (elapsedMs <= 0) return { position, velocity, done: false };
	if (target <= position) return { position: target, velocity: 0, done: true };
	const dt = elapsedMs / 1000;
	const offset = position - target;
	const decay = Math.exp(-followSpringOmega * dt);
	const factor = velocity + followSpringOmega * offset;
	const nextOffset = (offset + factor * dt) * decay;
	const nextVelocity = (velocity - factor * followSpringOmega * dt) * decay;
	const nextPosition = target + nextOffset;
	if (
		nextPosition >= target - followSnapDistancePx &&
		Math.abs(nextVelocity) <= followSnapVelocityPx
	) {
		return { position: target, velocity: 0, done: true };
	}
	return { position: nextPosition, velocity: nextVelocity, done: false };
}

function followBottom(messages) {
	if (followFrame !== undefined || document.hidden) return;
	reducedMotion ??= window.matchMedia("(prefers-reduced-motion: reduce)");
	let position;
	let velocity = 0;
	let lastTime;
	const step = (time) => {
		followFrame = undefined;
		if (!state.pinnedToBottom || document.hidden || !messages.isConnected) return;
		// Read latest target before writing scrollTop so mid-animation DOM growth
		// starts smoothly on this frame instead of waiting a frame for ResizeObserver.
		const currentTarget = bottomOffset(messages);
		if (position === undefined) {
			position = messages.scrollTop;
			const distance = currentTarget - position;
			if (
				reducedMotion.matches ||
				distance <= followSnapDistancePx ||
				distance > messages.clientHeight * 1.5
			) {
				messages.scrollTo({ top: currentTarget, behavior: "instant" });
				state.scrollTop = currentTarget;
				scheduleScrollSync();
				trimOldMessages();
				return;
			}
		}
		const elapsed = frameElapsedMs(time, lastTime);
		lastTime = time;
		const next = reducedMotion.matches
			? { position: currentTarget, velocity: 0, done: true }
			: stepFollowSpring(position, velocity, currentTarget, elapsed);
		position = next.position;
		velocity = next.velocity;
		messages.scrollTo({ top: next.position, behavior: "instant" });
		state.scrollTop = next.position;
		if (!next.done) {
			followFrame = requestAnimationFrame(step);
		} else {
			scheduleScrollSync();
			trimOldMessages();
		}
	};
	followFrame = requestAnimationFrame(step);
}

function findHoldAnchor(messages) {
	const { top, bottom } = messages.getBoundingClientRect();
	// Prefer user/assistant text so display-mode toggles (hiding tool rows) keep a valid anchor.
	const preferred = messages.querySelectorAll(
		"#message-list > .message-user > .message-user-text, #message-list > .message-assistant > .markdown-content",
	);
	let aboveBottom;
	for (let i = preferred.length - 1; i >= 0; i -= 1) {
		const rect = preferred[i].getBoundingClientRect();
		if (rect.height === 0) continue;
		if (rect.bottom > top && rect.top < bottom)
			return { row: preferred[i], top: rect.top };
		if (!aboveBottom && rect.top < bottom)
			aboveBottom = { row: preferred[i], top: rect.top };
		if (rect.bottom <= top && aboveBottom) break;
	}
	const rows = messages.querySelectorAll("#message-list > .message");
	for (let i = rows.length - 1; i >= 0; i -= 1) {
		const rect = rows[i].getBoundingClientRect();
		if (rect.height === 0) continue;
		if (rect.bottom > top && rect.top < bottom)
			return { row: rows[i], top: rect.top };
		if (rect.bottom <= top) break;
	}
	return aboveBottom;
}

// Hold the latest visible row before older-page or display-mode patches.
export function holdPosition() {
	const messages = messagesEl();
	if (!messages || state.pinnedToBottom || heldRow) return;
	const anchor = findHoldAnchor(messages);
	if (!anchor) return;
	messages.style.overflowAnchor = "none";
	heldRow = { ...anchor, scrollTop: messages.scrollTop };
}

// Hydrate any newly patched diffs and restore scroll synchronously before paint.
export function restorePosition() {
	const saved = heldRow;
	heldRow = undefined;
	const messages = messagesEl();
	if (!messages) return;
	restorePageHeights(messages);
	const hydrateDiff = window.piUi?.hydratePierreDiff;
	if (hydrateDiff) {
		for (const template of messages.querySelectorAll(
			'[data-pierre-diff] > template[shadowrootmode="open"]',
		)) {
			if (template.parentElement instanceof HTMLElement)
				hydrateDiff(template.parentElement);
		}
	}
	if (state.pinnedToBottom) {
		snapBottom(messages);
	} else if (saved && messages.contains(saved.row)) {
		// Preserve any user scroll that happened between holdPosition and restorePosition.
		const delta =
			saved.row.getBoundingClientRect().top -
			saved.top +
			(messages.scrollTop - saved.scrollTop);
		if (delta !== 0) {
			messages.scrollTop += delta;
			state.scrollTop = messages.scrollTop;
		}
	}
	setFollowMode(messages, state.pinnedToBottom);
	if (previousUserPending) {
		previousUserPending = false;
		scrollPreviousUser();
	}
	scheduleScrollSync();
}

function checkOlderMessages(messages) {
	if (heldRow || followFrame !== undefined || sessionSettling) return;
	if (state.pinnedToBottom && messages.scrollHeight > messages.clientHeight) return;
	const trigger = document.getElementById("older-messages-trigger");
	if (
		!trigger?.hasAttribute("data-active") ||
		messages.clientHeight <= 0 ||
		messages.scrollTop > 2 * messages.clientHeight
	)
		return;
	trigger.dispatchEvent(new CustomEvent("pi-ui-older"));
}

function trimOldMessages() {
	if (!state.pinnedToBottom || heldRow || followFrame !== undefined || sessionSettling)
		return;
	const messages = messagesEl();
	if (!messages) return;
	const rows = [...messages.querySelectorAll("#message-list > .message[id]")];
	const excess = rows.length - trimmedMessageLimit;
	if (excess <= 0 || messages.scrollTop <= 2 * messages.clientHeight) return;
	const cutoff = messages.getBoundingClientRect().top - 2 * messages.clientHeight;
	for (const row of rows.slice(0, excess)) {
		const rect = row.getBoundingClientRect();
		if (rect.height > 0 && rect.bottom >= cutoff) return;
	}
	messages.dispatchEvent(
		new CustomEvent("pi-ui-trim", {
			detail: {
				firstId: rows[0].id.slice("message-".length),
				throughId: rows[excess - 1].id.slice("message-".length),
			},
		}),
	);
}

export function bindMessageScroll() {
	document.addEventListener(
		"scroll",
		(event) => {
			const messages = messagesEl();
			if (!messages || event.target !== messages) return;
			setScrollHoverLock(messages, true);
			if (
				state.pinnedToBottom &&
				followFrame !== undefined &&
				!state.middleScrolling &&
				!state.pointerScrolling
			) {
				return;
			}
			if (
				(state.middleScrolling || state.pointerScrolling) &&
				messages.scrollTop < state.scrollTop
			) {
				markUnpinned();
			}
			if (
				!state.pinnedToBottom &&
				shouldRearmAfterScroll(
					state.scrollTop,
					messages.scrollTop,
					messages.scrollHeight - messages.scrollTop - messages.clientHeight,
				)
			) {
				state.pinnedToBottom = true;
				setFollowMode(messages, true);
				messages.scrollTop = messages.scrollHeight;
			}
			state.scrollTop = messages.scrollTop;
			if (followFrame === undefined) scheduleScrollSync();
		},
		{ capture: true, passive: true },
	);
	document.addEventListener(
		"scrollend",
		(event) => {
			if (event.target === messagesEl()) trimOldMessages();
		},
		{ capture: true, passive: true },
	);
	document.addEventListener("datastar-fetch", ({ detail }) => {
		const el = detail?.el;
		if (!(el instanceof Element)) return;
		if (el.id === "older-messages-trigger") {
			if (detail.type === "started") olderFetchFailed = false;
			else if (detail.type === "error" || detail.type === "retries-failed")
				olderFetchFailed = true;
			else if (detail.type === "finished" && !olderFetchFailed)
				scheduleScrollSync();
		} else if (
			detail.type === "finished" &&
			el.hasAttribute("data-indicator:_session-switching")
		) {
			scheduleScrollSync();
		}
	});

	// Release follow mode only from explicit reader gestures, never from layout changes.
	document.addEventListener(
		"pointerdown",
		(event) => {
			if (scrollHoverLocked) setScrollHoverLock(messagesEl(), false);
			if (event.button === 1) {
				state.middleScrolling = true;
				markUnpinned();
			} else if (event.button === 0 && isMessageInteraction(event.target)) {
				state.middleScrolling = false;
				state.pointerScrolling = true;
				pointerStart = { x: event.clientX, y: event.clientY };
				const messages = messagesEl();
				if (messages) state.scrollTop = messages.scrollTop;
			}
		},
		{ capture: true, passive: true },
	);
	document.addEventListener(
		"pointermove",
		(event) => {
			if (
				scrollHoverLocked &&
				lastPointerX !== undefined &&
				(event.clientX !== lastPointerX || event.clientY !== lastPointerY)
			) {
				setScrollHoverLock(messagesEl(), false);
			}
			lastPointerX = event.clientX;
			lastPointerY = event.clientY;
			if (
				state.pointerScrolling &&
				pointerStart &&
				hasPointerDragIntent(
					pointerStart.x,
					pointerStart.y,
					event.clientX,
					event.clientY,
				)
			) {
				pointerStart = undefined;
				markUnpinned();
			}
		},
		{ capture: true, passive: true },
	);
	for (const type of ["pointerup", "pointercancel"]) {
		document.addEventListener(
			type,
			() => {
				state.middleScrolling = false;
				state.pointerScrolling = false;
				pointerStart = undefined;
			},
			{ capture: true, passive: true },
		);
	}
	document.addEventListener(
		"wheel",
		(event) => {
			if (!isMessageInteraction(event.target)) return;
			state.middleScrolling = false;
			if (event.deltaY < 0) markUnpinned();
		},
		{ capture: true, passive: true },
	);
	document.addEventListener(
		"touchmove",
		(event) => {
			if (isMessageInteraction(event.target)) markUnpinned();
		},
		{ capture: true, passive: true },
	);
	document.addEventListener(
		"keydown",
		(event) => {
			if (isUpwardScrollKey(event) && isMessageInteraction(event.target))
				markUnpinned();
		},
		true,
	);
	document.addEventListener("visibilitychange", () => {
		cancelFollow();
		const messages = messagesEl();
		if (!document.hidden && state.pinnedToBottom && messages) followBottom(messages);
	});

	bindMessageResize();
	scrollBottom();
}

export function leaveSession(key) {
	cancelSessionSettle();
	const messages = messagesEl();
	sessionPositions.delete(key);
	if (state.pinnedToBottom || !messages) return;
	const top = messages.getBoundingClientRect().top;
	const row = messages
		.querySelectorAll("#message-list > .message[id]")
		.values()
		.find((el) => el.getBoundingClientRect().bottom > top);
	if (row)
		sessionPositions.set(key, {
			id: row.id,
			offset: row.getBoundingClientRect().top - top,
		});
}

export function enterSession(key, restored) {
	const saved = sessionPositions.get(key);
	sessionPositions.delete(key);
	const messages = messagesEl();
	if (!messages) return;
	stopFrameAutoscroll();
	cancelFollow();
	cancelSessionSettle();
	heldRow = undefined;
	olderFetchFailed = false;
	previousUserPending = false;
	state.middleScrolling = false;
	state.pointerScrolling = false;
	scrollHoverLocked = false;
	messages.removeAttribute("data-scroll-hover-lock");
	restorePageHeights(messages);
	const row = restored && saved ? document.getElementById(saved.id) : null;
	state.pinnedToBottom = !(row && messages.contains(row));
	setFollowMode(messages, state.pinnedToBottom);
	if (state.pinnedToBottom) {
		snapBottom(messages);
		// Diff hydration and prompt draft/layout updates settle in this frame's
		// ResizeObserver; keep bottom snapping instant until after that paint.
		sessionSettling = true;
		sessionSettleFrame = requestAnimationFrame(() => {
			syncPromptHeight();
			const current = messagesEl();
			if (current && state.pinnedToBottom) snapBottom(current);
			sessionSettleFrame = requestAnimationFrame(() => {
				sessionSettleFrame = undefined;
				sessionSettling = false;
				trimOldMessages();
				scheduleScrollSync();
			});
		});
	} else {
		messages.scrollTop +=
			row.getBoundingClientRect().top -
			messages.getBoundingClientRect().top -
			saved.offset;
		state.scrollTop = messages.scrollTop;
		scheduleScrollSync();
	}
	updateScrollControl(messages);
}

export function hasPointerDragIntent(startX, startY, currentX, currentY) {
	return Math.hypot(currentX - startX, currentY - startY) >= 8;
}

export function shouldRearmAfterScroll(previousTop, scrollTop, distance) {
	return scrollTop > previousTop && distance <= liveEdgeThresholdPx;
}

export function scrollBottom() {
	cancelFollow();
	state.middleScrolling = false;
	state.pinnedToBottom = true;
	state.pointerScrolling = false;
	const messages = messagesEl();
	if (!messages) return;
	setFollowMode(messages, true);
	followBottom(messages);
	updateScrollControl();
}

export function markUnpinned() {
	if (!state.pinnedToBottom && followFrame === undefined && !sessionSettling) return;
	cancelFollow();
	cancelSessionSettle();
	state.pinnedToBottom = false;
	const messages = messagesEl();
	if (messages) {
		messages.scrollTo({ top: messages.scrollTop, behavior: "instant" });
		setFollowMode(messages, false);
	}
	updateScrollControl();
}

function isMessageInteraction(target) {
	const messages = messagesEl();
	return Boolean(messages && target instanceof Node && messages.contains(target));
}

function isUpwardScrollKey(event) {
	return (
		event.key === "ArrowUp" ||
		event.key === "PageUp" ||
		event.key === "Home" ||
		(event.key === " " && event.shiftKey)
	);
}

export function bindMessageResize() {
	const stack = document.querySelector("#messages > .messages-stack");
	const prompt = document.getElementById("prompt-box");
	const messages = messagesEl();
	if (!stack || !prompt || !messages) return;
	if (stack === observedStack && prompt === observedPrompt) return;
	resizeObserver ??= new ResizeObserver((entries) => {
		for (const entry of entries) {
			if (entry.target === observedPrompt) syncPromptHeight(entry);
		}
		const current = messagesEl();
		if (current && state.pinnedToBottom) {
			if (sessionSettling) {
				setFollowMode(current, true);
				snapBottom(current);
			} else if (followFrame === undefined) {
				setFollowMode(current, true);
				followBottom(current);
			}
		}
		if (followFrame === undefined) scheduleScrollSync();
	});
	resizeObserver.disconnect();
	observedStack = stack;
	observedPrompt = prompt;
	resizeObserver.observe(stack);
	resizeObserver.observe(prompt);
	resizeObserver.observe(messages);
}

function syncPromptHeight(entry) {
	const prompt = document.getElementById("prompt-box");
	const spacer = document.getElementById("messages-prompt-spacer");
	if (!(prompt instanceof HTMLElement) || !(spacer instanceof HTMLElement)) return;
	const blockSize = entry?.borderBoxSize?.[0]?.blockSize;
	const height = blockSize > 0 ? Math.round(blockSize) : prompt.offsetHeight;
	const value = `${height}px`;
	if (spacer.style.getPropertyValue("--prompt-height") !== value)
		spacer.style.setProperty("--prompt-height", value);
}

function scheduleScrollSync() {
	if (scrollSyncFrame !== undefined) return;
	scrollSyncFrame = requestAnimationFrame(() => {
		scrollSyncFrame = undefined;
		const messages = messagesEl();
		if (!messages) return;
		updateScrollControl(messages);
		checkOlderMessages(messages);
	});
}

function updateScrollControl(messages = messagesEl()) {
	if (!messages) return;
	const latest =
		!state.pinnedToBottom &&
		messages.scrollHeight - messages.scrollTop - messages.clientHeight >=
			scrollControlThresholdPx;
	const previous = hasOlderPage() || previousUserDelta(messages) !== undefined;
	const latestButton = document.getElementById("messages-latest");
	const previousButton = document.getElementById("messages-previous-user");
	if (latestButton instanceof HTMLElement && latestButton.inert === latest)
		latestButton.inert = !latest;
	if (previousButton instanceof HTMLElement && previousButton.inert === previous)
		previousButton.inert = !previous;
}

function visibleMessagesBounds(messages) {
	const rect = messages.getBoundingClientRect();
	const prompt = document.getElementById("prompt-box");
	const bottom =
		prompt instanceof HTMLElement
			? Math.min(rect.bottom, prompt.getBoundingClientRect().top)
			: rect.bottom;
	return { top: rect.top, height: Math.max(0, bottom - rect.top) };
}

function userRowScrollDelta(bounds, row) {
	const rect = row.getBoundingClientRect();
	const targetY = Math.max(
		bounds.top + userRowOffsetPx,
		bounds.top + (bounds.height - rect.height) / 2,
	);
	return rect.top - targetY;
}

function previousUserDelta(messages) {
	if (messages.scrollTop <= 0) return undefined;
	const bounds = visibleMessagesBounds(messages);
	const rows = messages.querySelectorAll(userTurnSelector);
	for (let index = rows.length - 1; index >= 0; index -= 1) {
		const delta = userRowScrollDelta(bounds, rows[index]);
		if (delta < -1) return delta;
	}
	return undefined;
}

function hasOlderPage() {
	return (
		document.getElementById("older-messages-trigger")?.hasAttribute("data-active") ??
		false
	);
}

export function scrollPreviousUser() {
	const messages = messagesEl();
	if (!messages) return;
	const delta = previousUserDelta(messages);
	if (delta !== undefined) {
		markUnpinned();
		messages.scrollTop += delta;
	} else if (hasOlderPage()) {
		previousUserPending = true;
		document
			.getElementById("older-messages-trigger")
			?.dispatchEvent(new CustomEvent("pi-ui-older"));
	}
}

function stepFrameAutoscroll(time) {
	const active = autoscroll;
	if (!active) return;
	active.frame = undefined;
	const target = messagesEl();
	if (!target) {
		stopFrameAutoscroll();
		return;
	}
	const dy = active.currentY - active.originY;
	const excess = Math.abs(dy) - autoscrollDeadzonePx;
	if (excess <= 0) {
		active.lastTime = undefined;
		active.remainder = 0;
		return;
	}
	const elapsed = frameElapsedMs(time, active.lastTime);
	active.lastTime = time;
	const speed = Math.sign(dy) * (excess * 5 + excess * excess * 0.035);
	const wanted = (speed * elapsed) / 1000 + active.remainder;
	const before = target.scrollTop;
	const max = bottomOffset(target);
	const next = Math.max(0, Math.min(before + wanted, max));
	target.scrollTop = next;
	active.remainder = wanted - (next - before);
	if ((dy > 0 && next < max) || (dy < 0 && next > 0))
		active.frame = requestAnimationFrame(stepFrameAutoscroll);
	else active.lastTime = undefined;
}

function startFrameAutoscroll(originY) {
	const messages = messagesEl();
	if (!messages || messages.scrollHeight <= messages.clientHeight) return;
	stopFrameAutoscroll();
	markUnpinned();
	state.middleScrolling = true;
	const controller = new AbortController();
	const { signal } = controller;
	const overlay = document.createElement("div");
	overlay.className = "autoscroll-overlay";
	document.body.append(overlay);
	overlay.addEventListener("pointermove", (e) => moveFrameAutoscroll(e.clientY), {
		signal,
	});
	overlay.addEventListener(
		"pointerup",
		(e) => {
			if (e.button === 1) releaseFrameAutoscroll();
		},
		{ signal },
	);
	for (const type of ["pointerdown", "contextmenu"]) {
		overlay.addEventListener(
			type,
			(e) => {
				e.preventDefault();
				stopFrameAutoscroll();
			},
			{ signal },
		);
	}
	overlay.addEventListener("wheel", stopFrameAutoscroll, { passive: true, signal });
	window.addEventListener("keydown", stopFrameAutoscroll, { capture: true, signal });
	window.addEventListener("blur", stopFrameAutoscroll, { signal });
	autoscroll = {
		controller,
		cursor: "ns-resize",
		overlay,
		originY,
		currentY: originY,
		dragged: false,
		frame: undefined,
		lastTime: undefined,
		remainder: 0,
	};
}

function moveFrameAutoscroll(y) {
	if (!autoscroll) return;
	autoscroll.currentY = y;
	const dy = y - autoscroll.originY;
	const pastDeadzone = Math.abs(dy) > autoscrollDeadzonePx;
	if (pastDeadzone) autoscroll.dragged = true;
	const cursor = pastDeadzone ? (dy < 0 ? "n-resize" : "s-resize") : "ns-resize";
	if (cursor !== autoscroll.cursor) {
		autoscroll.cursor = cursor;
		autoscroll.overlay.style.cursor = cursor;
	}
	if (autoscroll.frame === undefined && pastDeadzone)
		autoscroll.frame = requestAnimationFrame(stepFrameAutoscroll);
}

function releaseFrameAutoscroll() {
	if (autoscroll?.dragged) stopFrameAutoscroll();
}

function stopFrameAutoscroll() {
	if (!autoscroll) return;
	const active = autoscroll;
	autoscroll = undefined;
	if (active.frame !== undefined) cancelAnimationFrame(active.frame);
	active.controller.abort();
	active.overlay.remove();
	state.middleScrolling = false;
}

export const frameAutoscroll = {
	start: startFrameAutoscroll,
	move: moveFrameAutoscroll,
	release: releaseFrameAutoscroll,
};

export function scrollNextUser() {
	const messages = messagesEl();
	if (!messages) return;
	if (messages.scrollTop >= bottomOffset(messages) - 1) {
		scrollBottom();
		return;
	}
	const bounds = visibleMessagesBounds(messages);
	for (const row of messages.querySelectorAll(userTurnSelector)) {
		const delta = userRowScrollDelta(bounds, row);
		if (delta > 1) {
			markUnpinned();
			messages.scrollTop += delta;
			return;
		}
	}
	scrollBottom();
}
