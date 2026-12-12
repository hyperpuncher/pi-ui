const styles = new Map();
const activeLines = new Map();
const containers = new Map();

const highlightSelector = "[data-hl-palette]";
const highlightRootMargin = "300px 0px";
const eagerHighlightLimit = 80;

let sheet;
let intersectionObserver;

function ensureHighlight(declaration) {
	let highlight = styles.get(declaration);
	if (highlight) return highlight;
	if (!sheet) {
		sheet = new CSSStyleSheet();
		document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
	}
	const name = `pi-hl-${styles.size}`;
	try {
		sheet.insertRule(`[data-hl]::highlight(${name}) { ${declaration} }`);
	} catch {
		return undefined;
	}
	highlight = new Highlight();
	CSS.highlights.set(name, highlight);
	styles.set(declaration, highlight);
	return highlight;
}

function clearLine(line) {
	const prev = activeLines.get(line);
	if (!prev) return;
	for (const [highlight, range] of prev.ranges) highlight.delete(range);
	activeLines.delete(line);
}

function clearContainerLines(state) {
	for (const line of state.lines) clearLine(line);
	state.lines.clear();
}

function buildRanges(hl, textNode, paletteList) {
	const length = textNode.length;
	const ranges = [];
	for (let pos = 0; pos < hl.length;) {
		const c1 = hl.indexOf(":", pos);
		const c2 = c1 === -1 ? -1 : hl.indexOf(":", c1 + 1);
		if (c2 === -1) break;
		const comma = hl.indexOf(",", c2 + 1);
		const endPos = comma === -1 ? hl.length : comma;
		const decl = paletteList[Number(hl.slice(pos, c1))];
		const start = Number(hl.slice(c1 + 1, c2));
		const end = Number(hl.slice(c2 + 1, endPos));
		pos = endPos + 1;
		if (!decl || !(start >= 0 && end > start && end <= length)) continue;
		const highlight = ensureHighlight(decl);
		if (!highlight) continue;
		const range = new StaticRange({
			startContainer: textNode,
			startOffset: start,
			endContainer: textNode,
			endOffset: end,
		});
		highlight.add(range);
		ranges.push([highlight, range]);
	}
	return ranges;
}

function applyLine(line, palette, paletteList) {
	const hl = line.getAttribute("data-hl");
	const textNode = line.firstChild;
	if (!hl || !(textNode instanceof Text)) {
		clearLine(line);
		return false;
	}
	const length = textNode.length;
	const prev = activeLines.get(line);
	if (
		prev &&
		prev.hl === hl &&
		prev.palette === palette &&
		prev.textNode === textNode &&
		prev.length === length
	) {
		return true;
	}
	clearLine(line);
	const ranges = buildRanges(hl, textNode, paletteList);
	if (!ranges.length) return false;
	activeLines.set(line, { hl, palette, textNode, length, ranges });
	return true;
}

function syncContainer(container, state) {
	const palette = container.getAttribute("data-hl-palette");
	if (!palette) {
		clearContainerLines(state);
		return;
	}
	const paletteList = palette.split("|");
	const nextLines = new Set();
	if (container.hasAttribute("data-hl")) {
		if (applyLine(container, palette, paletteList)) nextLines.add(container);
	} else {
		for (const line of container.querySelectorAll("[data-hl]")) {
			if (applyLine(line, palette, paletteList)) nextLines.add(line);
		}
	}
	for (const line of state.lines) {
		if (!nextLines.has(line)) clearLine(line);
	}
	state.lines = nextLines;
}

function observeContainer(container) {
	if (containers.has(container)) return undefined;
	const state = { visible: false, lines: new Set() };
	containers.set(container, state);
	intersectionObserver.observe(container);
	return state;
}

function unobserveContainer(container, state) {
	intersectionObserver.unobserve(container);
	clearContainerLines(state);
	containers.delete(container);
}

function collectContainers(nodes, target) {
	for (const node of nodes) {
		if (!(node instanceof Element)) continue;
		if (node.hasAttribute("data-hl-palette")) target.add(node);
		for (const child of node.querySelectorAll(highlightSelector)) {
			target.add(child);
		}
	}
}

function handleMutations(records) {
	const added = new Set();
	const dirty = new Set();
	let prune = false;
	for (const record of records) {
		const element =
			record.target instanceof Element
				? record.target
				: record.target.parentElement;
		const container = element?.closest(highlightSelector);
		if (container) dirty.add(container);
		if (record.type === "attributes") {
			if (record.attributeName === "data-hl-palette" && containers.size) {
				prune = true;
			}
			continue;
		}
		if (record.type !== "childList") continue;
		collectContainers(record.addedNodes, added);
		if (!prune && containers.size) {
			for (const node of record.removedNodes) {
				if (node instanceof Element) {
					prune = true;
					break;
				}
			}
		}
	}
	if (prune) {
		for (const [container, state] of containers) {
			if (!container.isConnected || !container.hasAttribute("data-hl-palette")) {
				unobserveContainer(container, state);
			}
		}
	}
	if (added.size) {
		const fresh = [];
		for (const container of added) {
			if (!container.isConnected) continue;
			const state = observeContainer(container);
			if (state) fresh.push([container, state]);
		}
		// Highlight small live additions immediately so streaming code does not flash.
		if (fresh.length <= eagerHighlightLimit) {
			for (const [container, state] of fresh) {
				state.visible = true;
				syncContainer(container, state);
				dirty.delete(container);
			}
		}
	}
	for (const container of dirty) {
		if (!container.isConnected) continue;
		const state =
			containers.get(container) ??
			(container.hasAttribute("data-hl-palette")
				? observeContainer(container)
				: undefined);
		if (state?.visible) syncContainer(container, state);
	}
}

export function bindCodeHighlights() {
	if (typeof CSS === "undefined" || !("highlights" in CSS)) return;
	const root = document.getElementById("app") ?? document.body;
	if (!root) return;
	intersectionObserver = new IntersectionObserver(
		(entries) => {
			for (const entry of entries) {
				const state = containers.get(entry.target);
				if (!state) continue;
				state.visible = entry.isIntersecting;
				if (state.visible) syncContainer(entry.target, state);
				else clearContainerLines(state);
			}
		},
		{ rootMargin: highlightRootMargin },
	);
	for (const container of root.querySelectorAll(highlightSelector)) {
		observeContainer(container);
	}
	new MutationObserver(handleMutations).observe(root, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: ["data-hl", "data-hl-palette"],
		characterData: true,
	});
}
