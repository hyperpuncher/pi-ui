// Keep bridge names local so they cannot collide with the page's scripts.
(() => {
	const root = document.documentElement;
	const keybinds = globalThis.__piUiKeybinds;
	delete globalThis.__piUiKeybinds;
	let copySeq = 0;
	const pendingCopies = new Map();
	// Bridge navigator.clipboard.writeText through the host because opaque-origin sandboxes block it.
	const writeText = (text) =>
		new Promise((resolve, reject) => {
			const id = ++copySeq;
			pendingCopies.set(id, { resolve, reject });
			parent.postMessage({ piUiCopyText: { id, text: String(text) } }, "*");
			setTimeout(() => {
				const pending = pendingCopies.get(id);
				if (!pending) return;
				pendingCopies.delete(id);
				pending.reject(
					new DOMException("Clipboard write timed out", "NotAllowedError"),
				);
			}, 1000);
		});
	if (navigator.clipboard) {
		Object.defineProperty(navigator.clipboard, "writeText", {
			configurable: true,
			value: writeText,
		});
	} else {
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText },
		});
	}
	addEventListener("message", (event) => {
		if (event.source !== parent) return;
		const copyResult = event.data?.piUiCopyResult;
		if (copyResult && pendingCopies.has(copyResult.id)) {
			const pending = pendingCopies.get(copyResult.id);
			pendingCopies.delete(copyResult.id);
			if (copyResult.ok) pending.resolve();
			else
				pending.reject(
					new DOMException("Clipboard write blocked", "NotAllowedError"),
				);
			return;
		}
		const theme = event.data?.piUiTheme;
		if (!theme?.vars) return;
		root.style.colorScheme = String(theme.colorScheme);
		for (const [name, value] of Object.entries(theme.vars))
			root.style.setProperty(name, String(value));
	});
	let lastHeight = 0;
	const reportHeight = () => {
		// scrollHeight catches overflow; getBoundingClientRect lets the frame shrink.
		const height = Math.ceil(
			root.scrollHeight > root.clientHeight
				? root.scrollHeight
				: root.getBoundingClientRect().height,
		);
		if (height <= 0 || height === lastHeight) return;
		lastHeight = height;
		parent.postMessage({ piUiPageHeight: height }, "*");
	};
	const observer = new ResizeObserver(reportHeight);
	document.addEventListener("DOMContentLoaded", () => {
		observer.observe(root, { box: "border-box" });
		if (document.body) observer.observe(document.body, { box: "border-box" });
		reportHeight();
	});
	addEventListener("load", reportHeight);
	parent.postMessage({ piUiPageReady: true }, "*");
	// Forward trusted external HTTP(S) link clicks to the app; keep same-page anchors local.
	document.addEventListener(
		"click",
		(event) => {
			const link = event.composedPath().find((node) => node?.matches?.("a[href]"));
			if (
				!link ||
				!/^https?:$/.test(link.protocol) ||
				link.href.split("#")[0] === location.href.split("#")[0]
			)
				return;
			event.preventDefault();
			if (event.isTrusted) parent.postMessage({ piUiOpenLink: link.href }, "*");
		},
		true,
	);
	const isTextInput = (target) =>
		target instanceof HTMLInputElement ||
		target instanceof HTMLTextAreaElement ||
		target instanceof HTMLSelectElement ||
		Boolean(target instanceof HTMLElement && target.isContentEditable);
	const matchesShortcut = (event, spec) => {
		const primary = keybinds?.darwin
			? event.metaKey && !event.ctrlKey
			: event.ctrlKey && !event.metaKey;
		if (spec.primary ? !primary : event.ctrlKey || event.metaKey) return false;
		if (spec.alt !== event.altKey) return false;
		return spec.key.kind === "code"
			? spec.shift === event.shiftKey && event.code === spec.key.code
			: event.key === spec.key.key;
	};
	const isVimScrollKey = (event) =>
		event.code === "KeyJ" ||
		event.code === "KeyK" ||
		event.code === "KeyG" ||
		event.key === "[" ||
		event.key === "]";
	const forwardKey = (event) => {
		parent.postMessage(
			{
				piUiKey: {
					type: event.type,
					key: event.key,
					code: event.code,
					ctrlKey: event.ctrlKey,
					metaKey: event.metaKey,
					altKey: event.altKey,
					shiftKey: event.shiftKey,
					repeat: event.repeat,
				},
			},
			"*",
		);
	};
	addEventListener("keydown", (event) => {
		if (!event.isTrusted || event.defaultPrevented || event.isComposing) return;
		if (event.ctrlKey || event.metaKey || event.altKey) {
			if (keybinds?.shortcuts?.some((spec) => matchesShortcut(event, spec))) {
				event.preventDefault();
				forwardKey(event);
			}
			return;
		}
		if (!event.shiftKey && event.code === "Escape") {
			forwardKey(event);
			return;
		}
		if (!isTextInput(event.composedPath()[0]) && isVimScrollKey(event)) {
			event.preventDefault();
			forwardKey(event);
		}
	});
	addEventListener("keyup", (event) => {
		if (event.isTrusted && (event.code === "KeyJ" || event.code === "KeyK"))
			forwardKey(event);
	});
	addEventListener(
		"wheel",
		(event) => {
			if (event.isTrusted && event.deltaY < 0)
				parent.postMessage({ piUiUnpin: true }, "*");
		},
		{ passive: true },
	);
	addEventListener(
		"touchmove",
		(event) => {
			if (event.isTrusted) parent.postMessage({ piUiUnpin: true }, "*");
		},
		{ passive: true },
	);
	const hasScrollableAncestor = (path) =>
		path.some((node) => {
			if (!(node instanceof HTMLElement) || node === root || node === document.body)
				return false;
			if (node.scrollHeight <= node.clientHeight + 1) return false;
			const overflowY = getComputedStyle(node).overflowY;
			return overflowY === "auto" || overflowY === "scroll";
		});
	let autoscrolling = false;
	addEventListener("mousedown", (event) => {
		if (!event.isTrusted || event.button !== 1 || event.defaultPrevented) return;
		const path = event.composedPath();
		if (path.some((node) => node?.matches?.("a[href]"))) return;
		if (hasScrollableAncestor(path)) return;
		event.preventDefault();
		autoscrolling = true;
		parent.postMessage({ piUiAutoscroll: { phase: "start", y: event.clientY } }, "*");
	});
	addEventListener("mousemove", (event) => {
		if (!autoscrolling) return;
		parent.postMessage({ piUiAutoscroll: { phase: "move", y: event.clientY } }, "*");
	});
	const endAutoscroll = () => {
		if (!autoscrolling) return;
		autoscrolling = false;
		parent.postMessage({ piUiAutoscroll: { phase: "up" } }, "*");
	};
	addEventListener("mouseup", (event) => {
		if (event.button === 1) endAutoscroll();
	});
	addEventListener("blur", endAutoscroll);
})();
