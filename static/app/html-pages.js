import { isString } from "#src/utils/type-guards.ts";
import { copyText } from "#static/app/code-copy.js";

const maxPageHeight = 12_000;
const maxCopyLength = 256 * 1024;
const maxMeasuredHeights = 200;
// A remounted frame opens at the height its page last reported, before the page loads.
const measuredHeights = new Map();

// App tokens the page reads. The frame CSS aliases --surface and --accent.
const themeTokens = [
	"--text",
	"--text-muted",
	"--surface-control",
	"--border",
	"--action-primary",
	"--status-success",
	"--status-warning",
	"--status-error",
	"--radius",
	"--font-sans",
	"--font-mono",
	...Array.from({ length: 8 }, (_, i) => `--chart-${i + 1}`),
];

function pageFrames() {
	return document.querySelectorAll("iframe.html-page");
}

function findFrame(source) {
	for (const frame of pageFrames()) if (frame.contentWindow === source) return frame;
	return undefined;
}

function rememberHeight(src, pixels) {
	if (!src) return;
	measuredHeights.delete(src);
	measuredHeights.set(src, pixels);
	if (measuredHeights.size > maxMeasuredHeights) {
		const oldest = measuredHeights.keys().next().value;
		if (oldest !== undefined) measuredHeights.delete(oldest);
	}
}

/** Reads the live app tokens. Values keep light-dark(), which the page resolves. */
function readTheme() {
	const root = getComputedStyle(document.documentElement);
	const vars = Object.fromEntries(
		themeTokens.map((token) => [token, root.getPropertyValue(token).trim()]),
	);
	return { colorScheme: root.colorScheme, vars };
}

function sendTheme(frames, theme = readTheme()) {
	for (const frame of frames)
		frame.contentWindow?.postMessage({ piUiTheme: theme }, "*");
}

export function canForwardFrameKey(frame, payload, activeElement, userActive) {
	if (!payload || !isString(payload.key) || !isString(payload.code)) return false;
	if (activeElement !== frame) return false;
	if (payload.type === "keydown") {
		// Escape never triggers transient user activation per HTML spec.
		return payload.code === "Escape" || Boolean(userActive);
	}
	return payload.type === "keyup";
}

function forwardFrameKey(frame, payload) {
	if (
		!canForwardFrameKey(
			frame,
			payload,
			document.activeElement,
			navigator.userActivation.isActive,
		)
	)
		return;
	frame.dispatchEvent(
		new KeyboardEvent(payload.type, {
			key: payload.key,
			code: payload.code,
			ctrlKey: Boolean(payload.ctrlKey),
			metaKey: Boolean(payload.metaKey),
			altKey: Boolean(payload.altKey),
			shiftKey: Boolean(payload.shiftKey),
			repeat: Boolean(payload.repeat),
			bubbles: true,
			cancelable: true,
		}),
	);
}

function handleFrameAutoscroll(frame, scroll, autoscroll) {
	if (!autoscroll) return;
	if (scroll.phase === "up") {
		autoscroll.release();
		return;
	}
	const y = Number(scroll.y);
	if (!Number.isFinite(y)) return;
	const viewportY = frame.getBoundingClientRect().top + y;
	if (scroll.phase === "start" && navigator.userActivation.isActive)
		autoscroll.start(viewportY);
	else if (scroll.phase === "move") autoscroll.move(viewportY);
}

function canActForFrame(frame) {
	return document.activeElement === frame && navigator.userActivation.isActive;
}

// Require focus in the sending frame and recent user activation.
function openLink(frame, value) {
	if (!canActForFrame(frame)) return;
	const url = URL.parse(String(value));
	if (url?.protocol === "https:" || url?.protocol === "http:") {
		window.open(url, "_blank", "noopener,noreferrer");
	}
}

async function copyFromFrame(frame, request) {
	const id = request?.id;
	const text = request?.text === undefined ? "" : String(request.text);
	const ok =
		canActForFrame(frame) &&
		text.length > 0 &&
		text.length <= maxCopyLength &&
		(await copyText(text));
	frame.contentWindow?.postMessage({ piUiCopyResult: { id, ok } }, "*");
}

function applyRememberedHeight(frame) {
	const remembered = measuredHeights.get(frame.getAttribute("src"));
	if (!remembered) return;
	frame.style.transition = "none";
	frame.setAttribute("data-sized", "");
	if (frame.style.height !== remembered) frame.style.height = remembered;
}

/** Applies previously measured heights to freshly mounted frames before layout settles. */
export function restorePageHeights(root = document) {
	for (const frame of root.querySelectorAll("iframe.html-page"))
		applyRememberedHeight(frame);
}

/** Sizes agent page frames, syncs theme, and bridges scroll, keys, links, and copy. */
export function bindHtmlPages({ onAboveViewportResize, onUnpin, autoscroll } = {}) {
	const existing = pageFrames();
	if (existing.length) sendTheme(existing);
	window.addEventListener("message", (event) => {
		const frame = findFrame(event.source);
		if (!frame) return;
		const src = frame.getAttribute("src");
		if (event.data?.piUiPageReady) {
			sendTheme([frame]);
			applyRememberedHeight(frame);
		}
		if (event.data?.piUiKey) forwardFrameKey(frame, event.data.piUiKey);
		if (event.data?.piUiUnpin) onUnpin?.();
		if (event.data?.piUiAutoscroll)
			handleFrameAutoscroll(frame, event.data.piUiAutoscroll, autoscroll);
		if (event.data?.piUiOpenLink) openLink(frame, event.data.piUiOpenLink);
		if (event.data?.piUiCopyText) void copyFromFrame(frame, event.data.piUiCopyText);
		const height = Number(event.data?.piUiPageHeight);
		if (Number.isFinite(height) && height > 0) {
			const pixels = `${Math.min(maxPageHeight, Math.ceil(height))}px`;
			rememberHeight(src, pixels);
			const messages = document.getElementById("messages");
			const aboveTop =
				messages instanceof HTMLElement &&
				frame.getBoundingClientRect().top < messages.getBoundingClientRect().top;
			// The first visible size eases in from the placeholder. Off-screen frames and later resizes snap.
			if (frame.hasAttribute("data-sized") || aboveTop)
				frame.style.transition = "none";
			frame.setAttribute("data-sized", "");
			if (frame.style.height !== pixels) {
				frame.style.height = pixels;
				if (aboveTop) onAboveViewportResize?.();
			}
		}
	});
	// Scheme, font and theme token changes all land on these two attributes.
	const observer = new MutationObserver(() => {
		const frames = pageFrames();
		if (frames.length) sendTheme(frames);
	});
	observer.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["style"],
	});
	const scheme = document.querySelector('meta[name="color-scheme"]');
	if (scheme)
		observer.observe(scheme, { attributes: true, attributeFilter: ["content"] });
}
