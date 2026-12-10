const fadeDurationMs = 160;
const fadeSteps = 12;
const coalesceWindowMs = 8;

const markdownSelector = ".markdown-content";
const streamingSelector = ".markdown-content[data-streaming]";
const excludedAncestorSelector = '[data-markdown="code-block"], svg, button';
const interBlockParentSelector =
	"ul, ol, li, table, thead, tbody, tr, blockquote, .markdown-content, .markdown-stream-pending";

const tracked = new Map();
const blockCache = new WeakMap();

let buckets;
let rafId = 0;
let reducedMotionQuery;

function prefersReducedMotion() {
	return reducedMotionQuery?.matches === true;
}

function initBuckets() {
	try {
		const sheet = new CSSStyleSheet();
		const rules = [];
		const list = [];
		for (let i = 0; i < fadeSteps; i += 1) {
			const name = `pi-stream-fade-${i}`;
			const alpha = Math.round((i / fadeSteps) * 100);
			rules.push(
				`.markdown-content[data-streaming]::highlight(${name}) { color: oklch(from var(--stream-fade-ink, var(--text)) l c h / ${alpha}%); }`,
			);
			const highlight = new Highlight();
			highlight.priority = 1;
			CSS.highlights.set(name, highlight);
			list.push(highlight);
		}
		sheet.replaceSync(rules.join("\n"));
		document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
		buckets = list;
		return true;
	} catch {
		return false;
	}
}

function clearBuckets() {
	for (const highlight of buckets) {
		if (highlight.size > 0) highlight.clear();
	}
}

function measureBlock(block) {
	const cached = blockCache.get(block);
	if (cached) return cached;
	const runs = [];
	let total = 0;
	const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const len = node.length;
		if (len === 0) continue;
		const parent = node.parentElement;
		if (!parent || parent.closest(excludedAncestorSelector)) continue;
		// Skip inter-block formatting newlines so tight-to-loose list morphs do not shift offsets.
		if (
			node.data.includes("\n") &&
			!/\S/.test(node.data) &&
			parent.matches(interBlockParentSelector)
		) {
			continue;
		}
		runs.push({ node, offset: total, len });
		total += len;
	}
	const measured = { runs, total };
	if (!block.classList.contains("markdown-stream-pending")) {
		blockCache.set(block, measured);
	}
	return measured;
}

function measureRoot(root, state, pendingOnly) {
	const pending = root.lastElementChild;
	if (
		pendingOnly &&
		pending &&
		pending === state.pendingEl &&
		pending.classList.contains("markdown-stream-pending")
	) {
		const measured = measureBlock(pending);
		const blocks = state.blocks;
		if (state.hasPendingBlock) blocks.pop();
		if (measured.total > 0) {
			blocks.push({
				start: state.stableTotal,
				end: state.stableTotal + measured.total,
				runs: measured.runs,
			});
			state.hasPendingBlock = true;
		} else {
			state.hasPendingBlock = false;
		}
		return state.stableTotal + measured.total;
	}

	const blocks = [];
	let total = 0;
	let stableTotal = 0;
	let pendingEl = null;
	let hasPendingBlock = false;
	for (let child = root.firstElementChild; child; child = child.nextElementSibling) {
		const isPending =
			child === pending && child.classList.contains("markdown-stream-pending");
		if (isPending) {
			stableTotal = total;
			pendingEl = child;
		}
		const measured = measureBlock(child);
		if (measured.total > 0) {
			blocks.push({
				start: total,
				end: total + measured.total,
				runs: measured.runs,
			});
			total += measured.total;
			if (isPending) hasPendingBlock = true;
		}
	}
	if (!pendingEl) stableTotal = total;
	state.blocks = blocks;
	state.stableTotal = stableTotal;
	state.pendingEl = pendingEl;
	state.hasPendingBlock = hasPendingBlock;
	return total;
}

export function advanceStreamChunks(state, total, now, animate) {
	if (total < state.highWaterMark) {
		state.highWaterMark = total;
		for (let i = state.chunks.length - 1; i >= 0; i -= 1) {
			const chunk = state.chunks[i];
			if (chunk.start >= total) state.chunks.splice(i, 1);
			else if (chunk.end > total) chunk.end = total;
		}
		return true;
	}
	if (total === state.highWaterMark) return false;
	if (animate) {
		const last = state.chunks.at(-1);
		if (
			last &&
			now - last.startedAt < coalesceWindowMs &&
			last.end === state.highWaterMark
		) {
			last.end = total;
		} else {
			state.chunks.push({
				start: state.highWaterMark,
				end: total,
				startedAt: now,
				step: -1,
			});
		}
	}
	state.highWaterMark = total;
	return true;
}

function fadeStepIndex(elapsedMs) {
	if (elapsedMs >= fadeDurationMs) return -1;
	const t = elapsedMs <= 0 ? 0 : elapsedMs / fadeDurationMs;
	const eased = 1 - (1 - t) ** 3;
	return Math.min(fadeSteps - 1, Math.floor(eased * fadeSteps));
}

function addChunkRanges(highlight, blocks, start, end) {
	// Active fades sit near the tail of the message; scan blocks and runs backwards.
	for (let b = blocks.length - 1; b >= 0; b -= 1) {
		const block = blocks[b];
		if (block.end <= start) break;
		if (block.start >= end) continue;
		const runs = block.runs;
		for (let i = runs.length - 1; i >= 0; i -= 1) {
			const run = runs[i];
			const runStart = block.start + run.offset;
			const runEnd = runStart + run.len;
			if (runEnd <= start) break;
			if (runStart >= end) continue;
			const node = run.node;
			if (!node.isConnected) continue;
			const rangeStart = Math.max(start, runStart) - runStart;
			const rangeEnd = Math.min(end, runEnd) - runStart;
			if (rangeEnd > rangeStart && rangeEnd <= node.length) {
				highlight.add(
					new StaticRange({
						startContainer: node,
						startOffset: rangeStart,
						endContainer: node,
						endOffset: rangeEnd,
					}),
				);
			}
		}
	}
}

function syncRoot(root, now, fadeInitial, pendingOnly) {
	if (!root.isConnected || !root.hasAttribute("data-streaming")) {
		return tracked.delete(root);
	}
	let state = tracked.get(root);
	let total;
	if (!state) {
		state = {
			highWaterMark: 0,
			blocks: [],
			stableTotal: 0,
			pendingEl: null,
			hasPendingBlock: false,
			chunks: [],
		};
		total = measureRoot(root, state, false);
		if (!fadeInitial) state.highWaterMark = total;
		tracked.set(root, state);
	} else {
		total = measureRoot(root, state, pendingOnly);
	}
	const changed = advanceStreamChunks(state, total, now, !prefersReducedMotion());
	return changed || state.chunks.length > 0;
}

function paint(now, force) {
	let needsRepaint = force;
	let hasActive = false;
	for (const [root, state] of tracked) {
		if (!root.isConnected || !root.hasAttribute("data-streaming")) {
			tracked.delete(root);
			needsRepaint = true;
			continue;
		}
		let kept = 0;
		for (let i = 0; i < state.chunks.length; i += 1) {
			const chunk = state.chunks[i];
			const step = fadeStepIndex(now - chunk.startedAt);
			if (step < 0) {
				needsRepaint = true;
				continue;
			}
			if (chunk.step !== step) {
				chunk.step = step;
				needsRepaint = true;
			}
			state.chunks[kept] = chunk;
			kept += 1;
			hasActive = true;
		}
		state.chunks.length = kept;
	}

	if (needsRepaint) {
		clearBuckets();
		if (hasActive) {
			for (const state of tracked.values()) {
				for (const chunk of state.chunks) {
					addChunkRanges(
						buckets[chunk.step],
						state.blocks,
						chunk.start,
						chunk.end,
					);
				}
			}
		}
	}

	if (hasActive && rafId === 0) {
		rafId = requestAnimationFrame(onFrame);
	}
}

function onFrame(now) {
	rafId = 0;
	paint(now, false);
}

function directChildBlock(root, node) {
	if (node === root) return null;
	let current = node instanceof Element ? node : node.parentElement;
	while (current && current.parentElement !== root) {
		current = current.parentElement;
	}
	return current;
}

function collectAddedStreamingRoots(nodes, target) {
	for (const node of nodes) {
		if (!(node instanceof Element)) continue;
		if (node.matches(streamingSelector)) target.add(node);
		for (const child of node.querySelectorAll(streamingSelector)) {
			target.add(child);
		}
	}
}

function handleMutations(records) {
	const added = new Set();
	// Map<Element, boolean>: true when all mutations for this root stayed inside its pending slot.
	const dirty = new Map();
	let sawRemovals = false;
	for (const record of records) {
		const element =
			record.target instanceof Element
				? record.target
				: record.target.parentElement;
		const root = element?.closest(markdownSelector);
		if (root && (tracked.has(root) || root.hasAttribute("data-streaming"))) {
			const childBlock = directChildBlock(root, record.target);
			const insidePending = Boolean(
				childBlock?.classList.contains("markdown-stream-pending"),
			);
			if (childBlock && !insidePending) blockCache.delete(childBlock);
			const prev = dirty.get(root);
			dirty.set(root, prev === undefined ? insidePending : prev && insidePending);
		}
		if (record.type === "childList") {
			if (record.addedNodes.length > 0) {
				collectAddedStreamingRoots(record.addedNodes, added);
			}
			if (record.removedNodes.length > 0) sawRemovals = true;
		}
	}
	let forcePaint = false;
	if (sawRemovals && tracked.size > 0) {
		for (const root of tracked.keys()) {
			if (!root.isConnected) {
				tracked.delete(root);
				forcePaint = true;
			}
		}
	}
	if (added.size === 0 && dirty.size === 0 && !forcePaint) return;
	const now = performance.now();
	for (const root of added) {
		dirty.delete(root);
		if (syncRoot(root, now, Boolean(root.closest(".message[data-enter]")), false)) {
			forcePaint = true;
		}
	}
	for (const [root, pendingOnly] of dirty) {
		if (syncRoot(root, now, false, pendingOnly)) forcePaint = true;
	}
	if (!prefersReducedMotion()) paint(now, forcePaint);
}

export function bindStreamFade() {
	if (!globalThis.CSS?.highlights || !initBuckets()) {
		return;
	}
	const root = document.getElementById("app") ?? document.body;
	if (!root) return;
	reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
	reducedMotionQuery.addEventListener("change", () => {
		if (!prefersReducedMotion()) return;
		if (rafId !== 0) {
			cancelAnimationFrame(rafId);
			rafId = 0;
		}
		clearBuckets();
		for (const state of tracked.values()) state.chunks.length = 0;
	});
	const now = performance.now();
	for (const el of root.querySelectorAll(streamingSelector)) {
		syncRoot(el, now, false, false);
	}
	new MutationObserver(handleMutations).observe(root, {
		childList: true,
		subtree: true,
		characterData: true,
		attributes: true,
		attributeFilter: ["data-streaming"],
	});
}
