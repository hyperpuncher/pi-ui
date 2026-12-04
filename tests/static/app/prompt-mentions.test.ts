import { expect, test } from "bun:test";

import {
	markExistingFilePath,
	resetVerifiedFilePaths,
	syncPromptMentions,
} from "#static/app/prompt-mentions.js";

test("syncPromptMentions only underlines verified existing file paths", () => {
	const originals = Object.getOwnPropertyDescriptors(globalThis);
	const attributes = new Map<string, string>();
	const classes = new Set<string>();
	type MirrorChild = string | { tag: string; path?: string; text: string };
	let mirrorChildren: MirrorChild[] = [];

	class FakeFragment {
		children: MirrorChild[] = [];
		append(node: FakeElement | string) {
			if (node instanceof FakeElement) {
				this.children.push({
					tag: "span",
					path: node.dataset.filePath,
					text: node.textContent,
				});
			} else {
				this.children.push(node);
			}
		}
	}

	class FakeElement {
		className = "";
		dataset: Record<string, string> = {};
		textContent = "";
		scrollTop = 0;
		scrollLeft = 0;
		classList = {
			remove: (name: string) => classes.delete(name),
			toggle: (name: string, force?: boolean) => {
				if (force) classes.add(name);
				else classes.delete(name);
			},
		};
		setAttribute(name: string, value: string) {
			attributes.set(name, value);
		}
		removeAttribute(name: string) {
			attributes.delete(name);
		}
		hasAttribute(name: string) {
			return attributes.has(name);
		}
		replaceChildren(...nodes: unknown[]) {
			mirrorChildren = [];
			for (const node of nodes) {
				if (node instanceof FakeFragment) {
					mirrorChildren.push(...node.children);
				}
			}
		}
	}

	const stack = new FakeElement();
	const mirror = new FakeElement();

	class FakeTextarea extends FakeElement {
		value = "";
		closest(selector: string) {
			return selector === ".prompt-input-stack" ? stack : null;
		}
	}

	const input = new FakeTextarea();

	Object.defineProperties(globalThis, {
		HTMLElement: { configurable: true, value: FakeElement },
		HTMLTextAreaElement: { configurable: true, value: FakeTextarea },
		document: {
			configurable: true,
			value: {
				body: { dataset: {} },
				getElementById(id: string) {
					if (id === "prompt-input") return input;
					if (id === "prompt-input-mirror") return mirror;
					return null;
				},
				createDocumentFragment() {
					return new FakeFragment();
				},
				createElement() {
					return new FakeElement();
				},
				createTextNode(text: string) {
					return text;
				},
			},
		},
	});

	try {
		resetVerifiedFilePaths();

		// Unverified partial paths like @~/.mp must stay plain text.
		input.value = "search @~/.mp";
		syncPromptMentions();
		expect(stack.hasAttribute("data-has-file-mentions")).toBe(false);
		expect(mirrorChildren).toEqual([]);

		// Only paths confirmed to exist render as underlined links.
		markExistingFilePath("src/ui/date-time.tsx");
		input.value = "check @src/ui/date-time.tsx and @~/.mp";
		syncPromptMentions();
		expect(stack.hasAttribute("data-has-file-mentions")).toBe(true);
		expect(mirrorChildren).toEqual([
			"check ",
			{
				tag: "span",
				path: "src/ui/date-time.tsx",
				text: "@src/ui/date-time.tsx",
			},
			" and ",
			"@~/.mp",
		]);

		// Switching sessions resets verified paths.
		syncPromptMentions("next-session");
		expect(stack.hasAttribute("data-has-file-mentions")).toBe(false);
	} finally {
		resetVerifiedFilePaths();
		for (const key of ["HTMLElement", "HTMLTextAreaElement", "document"]) {
			const descriptor = originals[key];
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
});
