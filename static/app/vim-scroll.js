import {
	markUnpinned,
	scrollBottom,
	scrollNextUser,
	scrollPreviousUser,
} from "#static/app/message-scroll.js";

const stepPx = 100;
const stepDurationMs = 120;
const firstFrameMs = 17;
const maxFrameElapsedMs = 1000 / 30;
const workspaceScrollIds = new Set([
	"review-diff-view",
	"workspace-file-view",
	"workspace-file-preview",
]);
let animation;
let activeTarget;
let lastFrame = 0;
let direction = 0;
let keyHeld = false;
let delta = 0;
let remainder = 0;

export function bindVimScroll() {
	let pendingG = false;
	document.addEventListener("keydown", (event) => {
		if (
			event.defaultPrevented ||
			event.ctrlKey ||
			event.metaKey ||
			event.altKey ||
			isTextInputEvent(event)
		) {
			pendingG = false;
			return;
		}
		if (document.querySelector(":modal, dialog:popover-open")) return;
		if (pendingG) {
			pendingG = false;
			if (event.code === "KeyG" && !event.shiftKey) {
				event.preventDefault();
				scrollTo(resolveScrollTarget(event), "top");
				return;
			}
		}
		if (event.code === "KeyG" && !event.shiftKey) {
			event.preventDefault();
			pendingG = true;
		} else if (event.code === "KeyG" && event.shiftKey) {
			event.preventDefault();
			scrollTo(resolveScrollTarget(event), "bottom");
		} else if (event.key === "[" || event.key === "]") {
			event.preventDefault();
			stopLineScroll();
			if (event.key === "[") scrollPreviousUser();
			else scrollNextUser();
		} else if (!event.shiftKey && (event.code === "KeyJ" || event.code === "KeyK")) {
			event.preventDefault();
			scrollBy(
				resolveScrollTarget(event),
				event.code === "KeyJ" ? stepPx : -stepPx,
			);
		}
	});
	document.addEventListener("keyup", (event) => {
		if (event.code === "KeyJ" || event.code === "KeyK") keyHeld = false;
	});
	window.addEventListener("blur", stopLineScroll);
}

function resolveScrollTarget(event) {
	for (const node of event.composedPath()) {
		if (node instanceof HTMLElement && workspaceScrollIds.has(node.id)) {
			return node;
		}
	}
	const messages = document.getElementById("messages");
	return messages instanceof HTMLElement ? messages : undefined;
}

function isTextInputEvent(event) {
	return event.composedPath().some(isTextInput);
}

function isTextInput(target) {
	return (
		target instanceof HTMLInputElement ||
		target instanceof HTMLTextAreaElement ||
		target instanceof HTMLSelectElement ||
		(target instanceof HTMLElement && target.isContentEditable)
	);
}

function scrollBy(target, amount) {
	if (!target) return;
	const nextDirection = Math.sign(amount);
	if (!animation || direction !== nextDirection || activeTarget !== target) {
		activeTarget = target;
		direction = nextDirection;
		delta = 0;
		remainder = 0;
		lastFrame = 0;
	}
	keyHeld = true;
	startLineScroll();
	if (target.id === "messages") markUnpinned();
}

function stopLineScroll() {
	if (animation) cancelAnimationFrame(animation);
	animation = undefined;
	activeTarget = undefined;
	direction = 0;
	keyHeld = false;
}

function scrollTo(target, position) {
	stopLineScroll();
	if (!target) return;
	if (target.id === "messages" && position === "bottom") {
		scrollBottom();
		return;
	}
	if (target.id === "messages") markUnpinned();
	target.scrollTop =
		position === "bottom" ? target.scrollHeight - target.clientHeight : 0;
}

function startLineScroll() {
	if (animation) return;
	const tick = (now) => {
		if (!activeTarget?.isConnected || !direction) {
			animation = undefined;
			activeTarget = undefined;
			return;
		}
		const elapsed = lastFrame
			? Math.min(Math.max(now - lastFrame, 0), maxFrameElapsedMs)
			: firstFrameMs;
		lastFrame = now;
		const max = activeTarget.scrollHeight - activeTarget.clientHeight;
		const wanted = direction * ((stepPx * elapsed) / stepDurationMs) + remainder;
		const before = activeTarget.scrollTop;
		const next = Math.max(0, Math.min(before + wanted, max));
		activeTarget.scrollTop = next;
		const actual = next - before;
		remainder = wanted - actual;
		delta += Math.abs(actual);
		if (next === 0 || next === max || (!keyHeld && delta >= stepPx)) {
			direction = 0;
			delta = 0;
			remainder = 0;
			animation = undefined;
			activeTarget = undefined;
			return;
		}
		animation = requestAnimationFrame(tick);
	};
	animation = requestAnimationFrame(tick);
}
