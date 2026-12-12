import {
	createSpanFromToken,
	getHighlighterIfLoaded,
	preloadHighlighter,
	type ThemedToken,
} from "@pierre/diffs";

import { type CodeThemes, isCodeThemes } from "#src/pierre-theme.ts";
import { themePaletteEntries } from "#src/ui/theme-palette.ts";

let previewsPromise: Promise<void> | undefined;

window.piUi.codeTheme = {
	loadFontPreviews(light, dark) {
		void loadFontPreviews(window.piUiTheme.currentMode() === "dark" ? dark : light);
	},
	loadPreviews() {
		previewsPromise ??= loadPreviews();
	},
};

function applyThemePalette(themes: CodeThemes) {
	for (const [name, value] of themePaletteEntries(themes)) {
		document.documentElement.style.setProperty(name, value);
	}
}

window.addEventListener("pi-ui-code-theme-changed", (event) => {
	if (event instanceof CustomEvent && isCodeThemes(event.detail)) {
		applyThemePalette(event.detail);
	}
});

async function loadFontPreviews(theme: string): Promise<void> {
	const previews = document.querySelectorAll<HTMLElement>("[data-font-code-preview]");
	const code = previews[0]?.textContent;
	if (!code) return;

	try {
		await preloadHighlighter({
			langs: ["typescript"],
			themes: [theme],
			preferredHighlighter: "highlights",
		});
		const highlighter = getHighlighterIfLoaded();
		if (!highlighter) return;
		const result = highlighter.codeToTokens(code, { lang: "typescript", theme });
		for (const preview of previews) {
			renderPreview(preview, result.tokens, result.fg ?? "inherit");
		}
	} catch {
		// Keep the plain server-rendered preview when highlighting is unavailable.
	}
}

async function loadPreviews(): Promise<void> {
	setStatus("Loading theme previews…");
	const cards = document.querySelectorAll<HTMLButtonElement>("[data-theme-name]");
	const themeNames = [...cards].flatMap((card) => card.dataset.themeName ?? []);
	try {
		await preloadHighlighter({
			langs: ["typescript"],
			themes: themeNames,
			preferredHighlighter: "highlights",
		});
		const highlighter = getHighlighterIfLoaded();
		if (!highlighter) throw new Error("Highlighter unavailable");

		for (const [index, card] of cards.entries()) {
			const name = card.dataset.themeName;
			const preview = card.querySelector<HTMLElement>(".code-theme-preview");
			const code = preview?.textContent;
			if (!name || !preview || !code) continue;
			const result = highlighter.codeToTokens(code, {
				lang: "typescript",
				theme: name,
			});
			renderPreview(preview, result.tokens, result.fg ?? "inherit");
			if (index > 0 && index % 8 === 0) await nextFrame();
		}
		setStatus("Theme previews ready.");
	} catch {
		previewsPromise = undefined;
		setStatus("Could not load theme previews.");
	}
}

function renderPreview(
	preview: HTMLElement,
	lines: ThemedToken[][],
	foreground: string,
): void {
	preview.replaceChildren();
	preview.style.color = foreground;
	preview.style.removeProperty("background-color");
	const code = document.createElement("code");
	for (const [lineIndex, line] of lines.entries()) {
		for (const token of line) code.append(createSpanFromToken(token, true));
		if (lineIndex < lines.length - 1) code.append("\n");
	}
	preview.append(code);
}

function setStatus(message: string): void {
	const status = document.getElementById("code-theme-status");
	if (status) status.textContent = message;
}

function nextFrame(): Promise<void> {
	return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}
