import assert from "node:assert/strict";

import { getHighlighterIfLoaded } from "@pierre/diffs";

import { activeCodeThemes, setCodeThemes } from "#src/pierre-theme.ts";
import { AppStore } from "#src/state/app-store.ts";
import { highlightBash } from "#src/ui/bash-highlight.ts";
import { MessageRenderService } from "#src/ui/message-render-service.ts";
import { renderMessage } from "#src/ui/messages.tsx";
import type { AppMessage } from "#src/ui/render-state.ts";

// Run in a child process so the diffs highlighter is cold even under plain `bun test`.
function verifyDirectHighlighter(): void {
	assert.equal(
		getHighlighterIfLoaded(),
		undefined,
		"bash highlighting must work synchronously without preloading @pierre/diffs",
	);

	const plain: AppMessage = {
		id: "plain-perf",
		role: "tool",
		state: "success",
		text: "",
		timestamp: new Date(0),
		titleParts: [{ highlight: "bash", text: `echo ${"x".repeat(100)}; echo done` }],
	};
	const plainHtml = renderMessage(plain);
	assert(plainHtml.includes("color:light-dark("));

	for (const [state, command] of [
		["running", "python -c 'print(42)'"],
		["success", "psql <<SQL\nSELECT 42;\nSQL"],
	] as const) {
		const store = new AppStore();
		store.transcript.replaceMessages([
			{
				role: "tool",
				state,
				format: "output",
				text: "output <ready>",
				timestamp: new Date(0),
				titleParts: [{ highlight: "bash", mono: true, text: command }],
			},
		]);
		const renderer = new MessageRenderService(store, () => {});
		if (state === "success") renderer.toggleMessageExpand(store.messages[0]!.id);
		const html = renderer.renderMessageElement(store.messages[0]!.id);
		assert(html?.includes("output &lt;ready&gt;"));
		assert(html?.includes("color:light-dark("));
	}

	const command = "python -c 'print(12345)'";
	const themes = activeCodeThemes;
	const original = highlightBash(command)!;
	assert(original.tokens.flat().some((token) => token.content === "12345"));
	setCodeThemes({ light: themes.dark, dark: themes.light });
	const swapped = highlightBash(command)!;
	assert.notDeepEqual(swapped.tokens, original.tokens);
	setCodeThemes(themes);
	assert.deepEqual(highlightBash(command)!.tokens, original.tokens);
}

verifyDirectHighlighter();
