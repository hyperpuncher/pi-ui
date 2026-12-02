import { resolve } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { obj, opt, str } from "@earendil-works/pi-schema";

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

const parameters = obj({
	title: str({ minLength: 1, maxLength: 200, description: "Short page title." }),
	html: opt(
		str({
			minLength: 1,
			description: `Self-contained HTML with inline CSS and JavaScript. Maximum ${maxHtmlBytes / 1024} KiB in UTF-8. Embed the page data. Let content set the height: avoid viewport height units or height: 100% on html and body. Pass exactly one of html or path.`,
		}),
	),
	path: opt(
		str({
			minLength: 1,
			description: `Path to a self-contained HTML file (workspace-relative or absolute). Maximum ${maxHtmlBytes / 1024} KiB in UTF-8. Pass exactly one of html or path.`,
		}),
	),
});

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
		promptSnippet: "Render an interactive HTML page inline in the transcript",
		description: [
			"Show an interactive HTML page inline in the transcript (~760px desktop width, narrower on phones).",
			"Sit directly on the chat background: no outer card, border, or filled section boxes; use spacing and hairlines instead.",
			"Keep layouts fluid within 100% width with overflow-x: auto on wide tables or code, and give charts/canvases fixed pixel heights.",
			"The sandbox runs inline scripts, clipboard copy, and HTTPS assets, but blocks fetch and network form submissions; external links open in a new tab.",
			"Use theme variables instead of fixed colors: --text, --text-muted, --surface, --border, --accent, --chart-1 to --chart-8, --radius, --font-sans, --font-mono. Base control styles are already applied.",
		].join(" "),
		promptGuidelines: [
			"Use render_html for interactive tools, simulations, or custom visual layouts. Prefer Markdown for text and tables, and Mermaid for static charts and diagrams.",
		],
		parameters,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const record = asRecord(params);
			const title = isString(record?.title) ? record.title.trim() : "";
			const inlineHtml = isString(record?.html) ? record.html : undefined;
			const filePath = isString(record?.path) ? record.path : undefined;
			if ((inlineHtml !== undefined) === (filePath !== undefined))
				throw new Error("Pass exactly one of html or path.");
			let html = inlineHtml ?? "";
			if (filePath !== undefined) {
				const file = Bun.file(resolve(ctx.cwd, filePath));
				if (!(await file.exists()))
					throw new Error(`HTML file not found: ${filePath}`);
				if (file.size > maxHtmlBytes) throw new Error(htmlTooLargeMessage);
				html = await file.text();
			}
			if (!html.trim()) throw new Error("HTML must not be empty.");
			if (Buffer.byteLength(html) > maxHtmlBytes)
				throw new Error(htmlTooLargeMessage);
			const viewportUnit = findViewportHeightUnit(html);
			if (viewportUnit)
				throw new Error(
					`The page uses ${viewportUnit}. The frame grows to fit the page, so content that follows the viewport makes it grow forever. Use fixed pixel heights or let content set the height.`,
				);
			return {
				content: [
					{
						type: "text",
						text: "The page appears above your reply. Do not repeat it. If useful, give one thing to try, an expected result, or a limitation.",
					},
				],
				details:
					filePath !== undefined ? { title: title || "HTML", html } : undefined,
			};
		},
	});
}
