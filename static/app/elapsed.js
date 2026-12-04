import { formatElapsedSeconds } from "#src/utils/format.ts";

const tracked = new Set();
let timer = 0;

function updateElement(element, now) {
	const raw = element.dataset.elapsedStart;
	if (!raw) return false;
	const start = Number(raw);
	if (!Number.isFinite(start)) return false;
	const next = formatElapsedSeconds(Math.max(0, now - start));
	if (element.textContent !== next) element.textContent = next;
	return true;
}

function tick() {
	const now = Date.now();
	for (const element of tracked) {
		if (!element.isConnected || !updateElement(element, now)) {
			tracked.delete(element);
		}
	}
	if (tracked.size === 0 && timer !== 0) {
		clearInterval(timer);
		timer = 0;
	}
}

export function trackElapsed(element) {
	if (!(element instanceof HTMLElement)) return;
	if (!updateElement(element, Date.now())) return;
	tracked.add(element);
	if (timer === 0) timer = setInterval(tick, 500);
}
