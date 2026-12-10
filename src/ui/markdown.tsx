import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

import {
	codeToTokens,
	isSupportedLanguage,
	LiveTokenizer,
	type ThemedToken,
} from "@pierre/highlights";
import {
	type CodeHighlighterPlugin,
	type CodeHighlightUpdate,
	type CodeOptions,
	createHtmlRenderer,
	escapeHtml,
	type HtmlOptions,
} from "@pierre/words/html";

import { activeCodeThemeObjects } from "#src/code-themes.ts";
import { codeThemeKey } from "#src/pierre-theme.ts";
import { filePreviewUrl } from "#src/server/routes/endpoints.ts";
import { createHighlightPalette, encodeHighlightLines } from "#src/ui/code-highlights.ts";
import { Icon } from "#src/ui/icon.tsx";
import { renderMermaid } from "#src/ui/mermaid.ts";
import { BoundedCache } from "#src/ui/render-cache.ts";
import { syncHtml } from "#src/ui/sync-html.ts";
import { linkifyFileMentionsInHtml } from "#src/utils/file-mentions.ts";
import { existingMentionPath } from "#src/utils/workspace.ts";
import { fileUriToPath } from "#static/file-uri.js";

// Streaming entries track roughly two restored pages; final results deduplicate
// repeated content across a much longer session.
const maxStreamingEntries = 100;
const maxFinalMarkdownEntries = 500;
const maxFinalCacheBytes = 8 * 1024 * 1024;

const fileLinkPrefix = "/__pi_file__/";
const dataImagePrefix = "/__pi_data_img__/";
const missingImageSentinel = "/__pi_missing_img__";
const localImagePattern = /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i;
const dataImagePattern = /^data:image\/(?:png|jpeg|gif|webp);base64,/i;
const customUrlPattern = /file:|!\[/i;
const mermaidPattern = /(?:`{3,}|~{3,})[ \t]*mermaid\b/i;
const trailingIncompleteBulletPattern = /(?<=[^\n])\n[ \t]*-[ \t]*$/;
const fenceLinePattern = /^[ \t]{0,3}(`{3,}|~{3,})([ \t]*\S)?/gm;
const baseCodeOptions: HtmlOptions = {
	controls: { code: { copy: true, download: false } },
	lineNumbers: true,
	components: {
		a: transformLink,
		img: transformImage,
		table: (html) =>
			`<div class="table-container" tabindex="0" role="region" aria-label="Table">${html}</div>`,
	},
};

type WordsHtmlRenderer = ReturnType<typeof createHtmlRenderer>;

type RendererFeatures = {
	fencedCode: boolean;
	customUrls: boolean;
	mermaid: boolean;
};

type StreamingMarkdownState = {
	renderer: WordsHtmlRenderer;
	themeKey: string;
	workspacePath: string;
	features: RendererFeatures;
	markdown: string;
	stableHtml: string;
	pendingHtml: string;
	html: string;
};

type StreamingMarkdownParts = {
	html: string;
	stableHtml: string;
	pendingHtml: string;
	additionHtml: string;
	reset: boolean;
};

const streamingCache = new BoundedCache<string, StreamingMarkdownState>(
	maxStreamingEntries,
	{
		onEvict: (_key, state) => {
			state.renderer.dispose();
		},
	},
);

type FinalCacheEntry = {
	markdown: string;
	html: string;
};

const finalCache = new BoundedCache<string, FinalCacheEntry>(maxFinalMarkdownEntries, {
	maxWeight: maxFinalCacheBytes,
	// V8/JSC strings can use up to two bytes per code unit. Use the upper bound
	// so restored sessions with large output cannot retain hundreds of MiB.
	weight: (_key, entry) => 2 * (entry.markdown.length + entry.html.length),
});

let cachedPluginKey = "";
let cachedCodePlugin: CodeHighlighterPlugin | undefined;
let plainFinalRenderer: WordsHtmlRenderer | undefined;
let codeFinalRendererKey = "";
let codeFinalRenderer: WordsHtmlRenderer | undefined;

type ThemePair = NonNullable<ReturnType<typeof activeCodeThemeObjects>>;

function contentLineIndex(lineCount: number, code: string): number {
	return Math.max(0, lineCount - (code.endsWith("\n") ? 2 : 1));
}

function advanceLiveTokenizer(
	tokenizer: LiveTokenizer,
	previous: string,
	code: string,
	previousContentLine: number,
): number {
	if (code.slice(0, previous.length) === previous) {
		const line = tokenizer.lineCount - 1;
		const end = { line, character: tokenizer.getLineLength(line) };
		const update = tokenizer.applyEdits([
			{ range: { start: end, end }, newText: code.slice(previous.length) },
		]);
		return Math.min(
			update.lineChanges[0]?.newStartLine ?? tokenizer.lineCount,
			previousContentLine,
		);
	}
	// Wasm appends a final LF while the open fence's last line is still growing.
	if (
		previous.endsWith("\n") &&
		code.slice(0, previous.length - 1) === previous.slice(0, -1)
	) {
		const line = tokenizer.lineCount - 2;
		const update = tokenizer.applyEdits([
			{
				range: {
					start: { line, character: tokenizer.getLineLength(line) },
					end: { line: line + 1, character: 0 },
				},
				newText: code.slice(previous.length - 1),
			},
		]);
		return Math.min(
			update.lineChanges[0]?.newStartLine ?? tokenizer.lineCount,
			previousContentLine,
		);
	}
	tokenizer.reset(code);
	return 0;
}

function createLiveCodeSession(
	themes: ThemePair,
	highlight: (options: CodeOptions) => string | null,
) {
	let tokenizer: LiveTokenizer | undefined;
	let previous = "";
	let language = "";
	let lines: string[] = [];
	let prefixHtml = "";
	let prefixLineCount = 0;
	let result: CodeHighlightUpdate | undefined;

	const dispose = (): void => {
		tokenizer?.dispose();
		tokenizer = undefined;
		previous = "";
		lines = [];
		prefixHtml = "";
		prefixLineCount = 0;
		result = undefined;
	};

	const renderTail = (
		first: number,
		lineCount: number,
		lastContentLine: number,
		lineAt: (index: number) => string,
	) => {
		if (first < prefixLineCount) {
			prefixHtml = "";
			prefixLineCount = 0;
		}
		for (let i = prefixLineCount; i < first; i += 1) prefixHtml += `${lines[i]}\n`;
		prefixLineCount = first;
		lines.length = first;
		let html = "";
		let lastLineOffset = 0;
		for (let i = first; i < lineCount; i += 1) {
			const value = lineAt(i);
			lines.push(value);
			if (i > first) html += "\n";
			if (i === lastContentLine) lastLineOffset = html.length;
			html += value;
		}
		return { html, lastLineOffset };
	};

	const highlightLines = (options: CodeOptions): CodeHighlightUpdate | null => {
		if (!isSupportedLanguage(options.language)) {
			dispose();
			return null;
		}
		const code = options.code.includes("\r")
			? options.code.replace(/\r\n?/g, "\n")
			: options.code;
		if (language !== options.language) {
			dispose();
			language = options.language;
		}
		if (code === previous && result !== undefined) {
			const unchanged = result;
			return {
				firstLine: lines.length,
				lineCount: lines.length,
				html: "",
				lastLineOffset: 0,
				get fullHtml() {
					return unchanged.fullHtml;
				},
			};
		}
		const previousContentLine = contentLineIndex(lines.length, previous);
		let first = 0;
		let lineCount: number;
		let lineAt: (index: number) => string;
		if (options.language.toLowerCase() === "ansi") {
			// LiveTokenizer keeps ANSI escape sequences as text, so tokenize the full fence.
			const ansiLines = highlight({ ...options, code, meta: "" })!.split("\n");
			const head = previous.endsWith("\n") ? previous.slice(0, -1) : previous;
			if (code.slice(0, head.length) === head) first = previousContentLine;
			lineCount = ansiLines.length;
			lineAt = (i) => ansiLines[i]!;
		} else {
			if (tokenizer === undefined) {
				tokenizer = new LiveTokenizer({
					themes,
					defaultColor: "light-dark()",
					lang: options.language,
					code,
				});
			} else {
				first = advanceLiveTokenizer(
					tokenizer,
					previous,
					code,
					previousContentLine,
				);
			}
			const active = tokenizer;
			lineCount = active.lineCount;
			lineAt = (i) => encodeHighlightLine(active.getLineTokens(i).tokens);
		}
		const lastContentLine = contentLineIndex(lineCount, code);
		first = Math.min(first, lastContentLine);
		const { html, lastLineOffset } = renderTail(
			first,
			lineCount,
			lastContentLine,
			lineAt,
		);
		previous = code;
		const prefix = prefixHtml;
		let fullHtml: string | undefined;
		result = {
			firstLine: first,
			lineCount,
			html,
			lastLineOffset,
			get fullHtml() {
				return (fullHtml ??= prefix + html);
			},
		};
		return result;
	};

	return {
		dispose,
		highlightLines,
		highlight(options: CodeOptions) {
			return highlightLines(options)?.fullHtml ?? null;
		},
	};
}

function getCodePlugin(): CodeHighlighterPlugin | undefined {
	const key = codeThemeKey();
	if (key === cachedPluginKey && cachedCodePlugin) return cachedCodePlugin;
	const themes = activeCodeThemeObjects();
	if (!themes) return undefined;
	const highlight = ({ code, language }: CodeOptions): string | null => {
		if (!isSupportedLanguage(language)) return null;
		const result = codeToTokens(code, {
			themes,
			defaultColor: "light-dark()",
			lang: language,
		});
		return result.tokens.map(encodeHighlightLine).join("\n");
	};
	cachedPluginKey = key;
	cachedCodePlugin = {
		highlight,
		createSession: () => createLiveCodeSession(themes, highlight),
	};
	return cachedCodePlugin;
}

function highlightTokenStyle(token: ThemedToken): string {
	const color = token.htmlStyle?.color;
	const bg = token.htmlStyle?.["background-color"];
	if (color && bg) return `color:${color};background-color:${bg}`;
	if (color) return `color:${color}`;
	return bg ? `background-color:${bg}` : "";
}

function encodeHighlightLine(tokens: readonly ThemedToken[]): string {
	const palette = createHighlightPalette();
	const { text, runs } = encodeHighlightLines([tokens], palette, highlightTokenStyle);
	if (!runs) return Bun.escapeHTML(text);
	return `<span data-hl-palette="${Bun.escapeHTML(palette.styles.join("|"))}" data-hl="${runs}">${Bun.escapeHTML(text)}</span>`;
}

function getSharedFinalRenderer(fencedCode: boolean): WordsHtmlRenderer {
	if (!fencedCode) {
		plainFinalRenderer ??= createHtmlRenderer(baseCodeOptions);
		return plainFinalRenderer;
	}
	const key = codeThemeKey();
	if (key === codeFinalRendererKey && codeFinalRenderer) return codeFinalRenderer;
	codeFinalRenderer?.dispose();
	codeFinalRendererKey = key;
	codeFinalRenderer = createHtmlRenderer({
		...baseCodeOptions,
		plugins: { code: getCodePlugin() },
	});
	return codeFinalRenderer;
}

function detectFeatures(markdown: string, localImageBase = ""): RendererFeatures {
	const fencedCode = markdown.includes("```") || markdown.includes("~~~");
	const customUrls =
		customUrlPattern.test(markdown) ||
		(localImageBase !== "" && markdown.includes("!["));
	const mermaid = fencedCode && mermaidPattern.test(markdown);
	return { fencedCode, customUrls, mermaid };
}

function featuresMatch(a: RendererFeatures, b: RendererFeatures): boolean {
	return (
		a.fencedCode === b.fencedCode &&
		a.customUrls === b.customUrls &&
		a.mermaid === b.mermaid
	);
}

function hasOpenCodeFence(markdown: string): boolean {
	if (!markdown.includes("```") && !markdown.includes("~~~")) return false;
	let open: string | undefined;
	for (const match of markdown.matchAll(fenceLinePattern)) {
		const fence = match[1]!;
		if (!open) open = fence;
		else if (!match[2] && fence[0] === open[0] && fence.length >= open.length) {
			open = undefined;
		}
	}
	return open !== undefined;
}

function normalizeStreamingMarkdown(markdown: string): string {
	// A lone trailing `-` right under a line parses as a CommonMark Setext <h2>
	// underline until the bullet text arrives, flashing the line at heading size.
	const match = trailingIncompleteBulletPattern.exec(markdown);
	if (match && !hasOpenCodeFence(markdown)) {
		return markdown.slice(0, match.index);
	}
	return markdown;
}

function applyStreamingUpdate(
	state: StreamingMarkdownState,
	markdown: string,
	incomplete: boolean,
	active: boolean,
	recreated: boolean,
): StreamingMarkdownParts {
	const source = incomplete ? normalizeStreamingMarkdown(markdown) : markdown;
	const update = state.renderer.render(source, incomplete, active);
	const reset = recreated || update.reset;
	let additionHtml = "";
	if (update.reset) {
		state.stableHtml = postProcessHtml(update.stable, state.workspacePath);
	} else if (update.addition) {
		additionHtml = postProcessHtml(update.addition, state.workspacePath);
		state.stableHtml += additionHtml;
	}
	state.pendingHtml = postProcessHtml(update.pending, state.workspacePath);
	state.html = state.features.mermaid
		? dedupeMermaidIds(state.stableHtml + state.pendingHtml)
		: state.stableHtml + state.pendingHtml;
	state.markdown = markdown;
	return {
		html: state.html,
		stableHtml: state.stableHtml,
		pendingHtml: state.pendingHtml,
		additionHtml: reset ? "" : additionHtml,
		reset,
	};
}

export function renderMarkdownStreamingParts(
	markdown: string,
	options: { cacheKey: string; workspacePath?: string },
): StreamingMarkdownParts {
	const cacheKey = options.cacheKey;
	const workspacePath = options.workspacePath ?? "";
	const themeKey = codeThemeKey();
	const cached = streamingCache.get(cacheKey);
	if (
		cached?.markdown === markdown &&
		cached.themeKey === themeKey &&
		cached.workspacePath === workspacePath
	) {
		return {
			html: cached.html,
			stableHtml: cached.stableHtml,
			pendingHtml: cached.pendingHtml,
			additionHtml: "",
			reset: false,
		};
	}

	const features = detectFeatures(markdown);
	let state = cached;
	let recreated = false;
	if (
		!state ||
		state.themeKey !== themeKey ||
		state.workspacePath !== workspacePath ||
		!featuresMatch(state.features, features)
	) {
		state?.renderer.dispose();
		recreated = true;
		state = {
			renderer: createRenderer(cacheKey, "", features),
			themeKey,
			workspacePath,
			features,
			markdown: "",
			stableHtml: "",
			pendingHtml: "",
			html: "",
		};
		streamingCache.set(cacheKey, state);
	}

	return applyStreamingUpdate(state, markdown, true, true, recreated);
}

export function renderMarkdownStreaming(
	markdown: string,
	options: { cacheKey?: string; workspacePath?: string } = {},
): string {
	const cacheKey = options.cacheKey;
	const workspacePath = options.workspacePath ?? "";
	if (!cacheKey) {
		const source = normalizeStreamingMarkdown(markdown);
		const features = detectFeatures(source);
		const renderer = createRenderer(source, "", features);
		try {
			const update = renderer.render(source, true, true);
			return dedupeMermaidIds(postProcessHtml(update.html, workspacePath));
		} finally {
			renderer.dispose();
		}
	}
	// Restored messages can reuse their final HTML without starting a session.
	if (streamingCache.get(cacheKey) === undefined) {
		const final = getCachedFinal(markdown, cacheKey, "", workspacePath);
		if (final !== undefined) return final;
	}
	return renderMarkdownStreamingParts(markdown, { cacheKey, workspacePath }).html;
}

export function releaseMarkdownStreamingState(cacheKey: string): void {
	const state = streamingCache.get(cacheKey);
	if (!state) return;
	state.renderer.dispose();
	streamingCache.delete(cacheKey);
}

export function renderMarkdownFinal(
	markdown: string,
	options: {
		localImageBase?: string;
		cacheKey?: string;
		workspacePath?: string;
	} = {},
): string {
	const localImageBase = options.localImageBase ?? "";
	const workspacePath = options.workspacePath ?? "";
	const scope = options.cacheKey ?? markdown;
	const cacheKey = finalMarkdownCacheKey(
		markdown,
		options.cacheKey,
		localImageBase,
		workspacePath,
	);
	const cached = getCachedFinal(
		markdown,
		options.cacheKey,
		localImageBase,
		workspacePath,
		cacheKey,
	);
	if (cached !== undefined) {
		if (options.cacheKey) releaseMarkdownStreamingState(options.cacheKey);
		return cached;
	}

	const features = detectFeatures(markdown, localImageBase);
	// Reuse the live streaming renderer when finalizing a streamed message so
	// completed blocks and highlighted fences are not parsed twice.
	const streaming =
		options.cacheKey && !localImageBase
			? streamingCache.get(options.cacheKey)
			: undefined;
	if (
		streaming &&
		streaming.themeKey === codeThemeKey() &&
		streaming.workspacePath === workspacePath &&
		featuresMatch(streaming.features, features)
	) {
		try {
			const html = applyStreamingUpdate(
				streaming,
				markdown,
				false,
				false,
				false,
			).html;
			finalCache.set(cacheKey, { markdown, html });
			return html;
		} finally {
			releaseMarkdownStreamingState(options.cacheKey!);
		}
	}
	if (options.cacheKey) releaseMarkdownStreamingState(options.cacheKey);

	// Common messages without custom URLs or Mermaid reuse a shared renderer.
	if (!features.customUrls && !features.mermaid) {
		const renderer = getSharedFinalRenderer(features.fencedCode);
		const html = postProcessHtml(
			renderer.render(markdown, false, false).html,
			workspacePath,
		);
		finalCache.set(cacheKey, { markdown, html });
		return html;
	}

	const renderer = createRenderer(scope, localImageBase, features);
	try {
		const update = renderer.render(markdown, false, false);
		const html = dedupeMermaidIds(postProcessHtml(update.html, workspacePath));
		finalCache.set(cacheKey, { markdown, html });
		return html;
	} finally {
		renderer.dispose();
	}
}

export function renderCodeFinal(
	code: string,
	language: string,
	options: { chrome?: boolean } = {},
): string {
	const normalized = language.trim().split(/\s+/)[0]?.toLowerCase() || "text";
	const pre = `<pre class="plain-code" tabindex="0"><code class="language-${Bun.escapeHTML(normalized)}">${Bun.escapeHTML(code)}</code></pre>`;
	return options.chrome === false
		? pre
		: `<div data-markdown="code-block" data-language="${Bun.escapeHTML(normalized)}">${pre}</div>`;
}

function finalMarkdownCacheKey(
	markdown: string,
	scope = "",
	localImageBase = "",
	workspacePath = "",
): string {
	// Only diagrams contain message-scoped SVG identifiers. Ordinary Markdown
	// can share final HTML even when a restore assigns new message identifiers.
	const diagramScope = mermaidPattern.test(markdown) ? scope : "";
	const mentionScope = markdown.includes("@") ? workspacePath : "";
	return `${codeThemeKey()}\0${localImageBase}\0${mentionScope}\0${diagramScope}\0${markdown.length}\0${Bun.hash(markdown)}`;
}

function getCachedFinal(
	markdown: string,
	scope = "",
	localImageBase = "",
	workspacePath = "",
	key = finalMarkdownCacheKey(markdown, scope, localImageBase, workspacePath),
): string | undefined {
	const entry = finalCache.get(key);
	return entry?.markdown === markdown ? entry.html : undefined;
}

function createRenderer(
	scope: string,
	localImageBase: string,
	features: RendererFeatures,
): WordsHtmlRenderer {
	const options: HtmlOptions = { ...baseCodeOptions };
	if (features.customUrls) {
		options.urlTransform = createUrlTransform(localImageBase);
	}
	if (features.fencedCode) {
		const code = getCodePlugin();
		options.plugins = features.mermaid
			? { code, renderers: [createMermaidRenderer(scope)] }
			: { code };
	}
	return createHtmlRenderer(options);
}

function createMermaidRenderer(scope: string) {
	let blockIndex = 0;
	return {
		language: "mermaid",
		frame: false,
		render({ code, isIncomplete }: CodeOptions): string | null {
			// Wait for the closing fence before rendering SVG so partial diagrams do
			// not jump in size and shift the viewport while streaming.
			if (isIncomplete) return "";
			const rendered = renderMermaid(code, scope, blockIndex);
			if (rendered !== undefined) blockIndex += 1;
			return rendered ?? null;
		},
	};
}

function createUrlTransform(localImageBase: string) {
	return (url: string, key: "href" | "src"): string | null => {
		if (key === "href") {
			if (url.toLowerCase().startsWith("file:")) {
				return `${fileLinkPrefix}${encodeURIComponent(url)}`;
			}
			return url;
		}
		if (dataImagePattern.test(url)) {
			return `${dataImagePrefix}${encodeURIComponent(url)}`;
		}
		const localPath = resolveLocalImagePath(url, localImageBase);
		if (localPath && localImagePattern.test(localPath)) {
			return existsSync(localPath)
				? filePreviewUrl(localPath)
				: missingImageSentinel;
		}
		return url;
	};
}

function resolveLocalImagePath(
	source: string,
	localImageBase: string,
): string | undefined {
	if (source.toLowerCase().startsWith("file:")) return fileUriToPath(source);
	if (source.startsWith("~/")) return `${homedir()}${source.slice(1)}`;
	if (source.startsWith("/") && !source.startsWith("//")) return source;
	if (!localImageBase || source.startsWith("//")) return undefined;
	const url = URL.parse(source, "http://pi-ui.local");
	if (!url || url.origin !== "http://pi-ui.local") return undefined;
	try {
		const relativePath = decodeURIComponent(source.split(/[?#]/, 1)[0] ?? "");
		return resolve(localImageBase, relativePath);
	} catch {
		return undefined;
	}
}

function renderCopyButton(disabled: boolean): string {
	return syncHtml(
		<button
			class="btn code-copy-button"
			data-variant="ghost"
			data-size="icon-xs"
			type="button"
			data-copy-code
			disabled={disabled}
			aria-label="Copy code"
		>
			<Icon name="copy" />
			<Icon name="check" />
		</button>,
	);
}

const copyButtonHtml = renderCopyButton(false);
const copyButtonDisabledHtml = renderCopyButton(true);

function transformLink(html: string): string {
	return html.replace(
		/^<a data-markdown="a" href="([^"]*)">/,
		(_match, href: string) => {
			if (href.startsWith(fileLinkPrefix)) {
				const uri = decodeURIComponent(href.slice(fileLinkPrefix.length));
				return `<a data-markdown="a" href="#" data-pi-file-link="${escapeHtml(uri)}">`;
			}
			if (href.startsWith("#")) {
				return `<a data-markdown="a" href="${href}">`;
			}
			return `<a data-markdown="a" href="${href}" target="_blank" rel="noreferrer">`;
		},
	);
}

function transformImage(html: string): string {
	return html.replace(
		/^<img data-markdown="img" src="([^"]*)" alt="([^"]*)"([^>]*)>$/,
		(_match, src: string, alt: string, rest: string) => {
			if (src === missingImageSentinel) {
				return alt ? `[image unavailable: ${alt}]` : "[image unavailable]";
			}
			const resolvedSrc = src.startsWith(dataImagePrefix)
				? escapeHtml(decodeURIComponent(src.slice(dataImagePrefix.length)))
				: src;
			return `<img data-markdown="img" src="${resolvedSrc}" alt="${alt}"${rest} decoding="async">`;
		},
	);
}

function postProcessHtml(html: string, workspacePath = ""): string {
	let processed = html;
	if (processed.includes('data-code-action="copy"')) {
		processed = processed
			.replaceAll(
				'<span><button type="button" data-code-action="copy" aria-label="Copy code">Copy</button></span>',
				copyButtonHtml,
			)
			.replaceAll(
				'<span><button type="button" data-code-action="copy" aria-label="Copy code" disabled="">Copy</button></span>',
				copyButtonDisabledHtml,
			);
	}
	if (!workspacePath) return processed;
	return linkifyFileMentionsInHtml(processed, (path) =>
		existingMentionPath(path, workspacePath),
	);
}

/** Ensures identical Mermaid blocks within one message never share SVG IDs. */
function dedupeMermaidIds(html: string): string {
	const first = html.indexOf('class="mermaid-diagram"');
	if (first === -1 || html.indexOf('class="mermaid-diagram"', first + 1) === -1) {
		return html;
	}
	const seen = new Map<string, number>();
	return html.replace(
		/<div class="mermaid-diagram"[\s\S]*?<\/svg><\/div>/g,
		(block) => {
			const match = /aria-labelledby="(mermaid-[0-9a-f]+-\d+)-/.exec(block);
			if (!match) return block;
			const prefix = match[1]!;
			const count = seen.get(prefix) ?? 0;
			seen.set(prefix, count + 1);
			if (count === 0) return block;
			return block.replaceAll(`${prefix}-`, `${prefix}-${count}-`);
		},
	);
}
