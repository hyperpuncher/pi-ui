import { resolve } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { obj, str } from "@earendil-works/pi-schema";

import { asRecord, isString } from "#src/utils/type-guards.ts";

export const htmlToolName = "render_html";
export const htmlPageEntryType = "pi-ui-html-page";
const maxHtmlBytes = 512 * 1024;
const htmlTooLargeMessage = `HTML is larger than ${maxHtmlBytes / 1024} KiB. Remove embedded data or images.`;

// Stylesheets and style attributes only, skipping HTML comments.
// Consume unclosed comments, tags, or quotes through EOF to keep matching linear.
const styleSource =
	/<!--[\s\S]*?(?:-->|$)|<style\b[^>]*(?:>|$)([\s\S]*?)(?:<\/style\s*>|$)|\sstyle\s*=\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\s>]+))/gi;
// The lookbehind skips base64 runs such as an inlined image containing "1vh".
const viewportHeightUnit = /(?<![\w.+/])(?:\d+(?:\.\d+)?|\.\d+)[sld]?vh(?![\w-])/i;

/** The frame grows to fit the page, so a viewport-relative height would grow it forever. */
export function findViewportHeightUnit(html: string): string | undefined {
	for (const [, sheet, doubleQuoted, singleQuoted, unquoted] of html.matchAll(
		styleSource,
	)) {
		const css = sheet ?? doubleQuoted ?? singleQuoted ?? unquoted;
		if (!css) continue;
		const found = viewportHeightUnit.exec(css);
		if (found) return found[0];
	}
	return undefined;
}

export const htmlToolDescription =
	"Show a self-contained HTML page inline (~760px desktop, fluid 100% width). Sit flat on the chat background (no outer card/border/filled boxes; use spacing and hairlines). Sandbox allows inline JS, clipboard, and HTTPS assets; blocks fetch. Use theme vars (--text, --text-muted, --surface, --border, --accent, --radius, --font-sans, --font-mono), --chart-1..8 for series, and --status-success, --status-warning, --status-error for outcomes (avoid hardcoded colors in charts). Use fixed px heights for charts (no vh units). On follow-ups, edit the existing HTML file instead of rewriting it.";
export function htmlToolGuideline(toolRef = htmlToolName): string {
	return `Use ${toolRef} with charts (not Markdown or HTML tables) for benchmarks, before/after results, and numeric comparisons, as well as mockups and inline visuals`;
}
export const htmlToolResultText =
	"The page appears above your reply. Do not repeat it. If useful, give one thing to try, an expected result, or a limitation.";
export const htmlToolParameters = obj({
	title: str({ minLength: 1, maxLength: 200, description: "Short page title." }),
	path: str({
		minLength: 1,
		description: `Path to a self-contained HTML file (workspace-relative or absolute, e.g. /tmp/page.html; max ${maxHtmlBytes / 1024} KiB, no vh units).`,
	}),
});

export async function loadValidatedHtmlPage(
	cwd: string,
	title: string,
	filePath: string,
): Promise<{ title: string; html: string }> {
	const trimmedPath = filePath.trim();
	if (!trimmedPath) throw new Error("Path must not be empty.");
	const file = Bun.file(resolve(cwd, trimmedPath));
	if (!(await file.exists())) throw new Error(`HTML file not found: ${trimmedPath}`);
	if (file.size > maxHtmlBytes) throw new Error(htmlTooLargeMessage);
	const html = await file.text();
	if (!html.trim()) throw new Error("HTML must not be empty.");
	if (Buffer.byteLength(html) > maxHtmlBytes) throw new Error(htmlTooLargeMessage);
	const viewportUnit = findViewportHeightUnit(html);
	if (viewportUnit)
		throw new Error(
			`The page uses ${viewportUnit}. The frame grows to fit the page, so content that follows the viewport makes it grow forever. Use fixed pixel heights or let content set the height.`,
		);
	return { title: title.trim() || "HTML", html };
}

export function parseHtmlPageEntry<Data>(
	data: Data,
): { title: string; html: string } | undefined {
	const record = asRecord(data);
	const html = isString(record?.html) ? record.html : "";
	if (!html.trim()) return undefined;
	const title = isString(record?.title) ? record.title.trim() : "";
	return { title: title || "HTML", html };
}

/** Shows agent-written HTML pages in the transcript, inside a sandboxed frame. */
export function htmlExtension(pi: ExtensionAPI) {
	// Nested calls (such as from codemode) are bounded to 8 KiB in nestedCalls and
	// do not create transcript entries; persist their pages as custom entries instead.
	pi.on("tool_result", (event) => {
		if (!event.parentToolCallId || event.toolName !== htmlToolName || event.isError)
			return;
		const page = parseHtmlPageEntry(event.details) ?? parseHtmlPageEntry(event.input);
		if (page) pi.appendEntry(htmlPageEntryType, page);
	});
	pi.registerTool({
		name: htmlToolName,
		label: "Render HTML",
		promptSnippet: "Show a self-contained HTML page inline",
		promptGuidelines: [htmlToolGuideline()],
		description: htmlToolDescription,
		parameters: htmlToolParameters,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const record = asRecord(params);
			const title = isString(record?.title) ? record.title : "";
			const filePath = isString(record?.path) ? record.path : "";
			const page = await loadValidatedHtmlPage(ctx.cwd, title, filePath);
			return {
				content: [{ type: "text", text: htmlToolResultText }],
				details: page,
			};
		},
	});
}
