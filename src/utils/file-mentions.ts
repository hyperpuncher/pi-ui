type FileMentionSegment =
	{ type: "text"; text: string } | { type: "file"; text: string; path: string };

const plainMentionPattern = /(?<=^|[\s([{"'])(@(?:"([^"\r\n]+)"|([^\s"'<>()[\]{}]+)))/g;
const htmlTagPattern = /<\/?([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g;
const htmlSkipTags = new Set(["a", "code", "pre", "script", "style", "svg"]);
const htmlMentionPattern =
	/(?<=^|[\s([{"']|&quot;|&#34;)(@(?:(?:&quot;|&#34;|")([^"\r\n<&]+)(?:&quot;|&#34;|")|([^\s"'<>()[\]{}&]+)))/g;
const fileExtensionPattern =
	/^(?:\.[A-Za-z0-9._-]+|[^\s/]+\.[A-Za-z0-9_-]*[A-Za-z][A-Za-z0-9_-]{0,15})$/;

function isLikelyFilePath(value: string): boolean {
	if (!value || /^(?:https?|mailto):/i.test(value)) return false;
	if (
		value.startsWith("/") ||
		value.startsWith("~/") ||
		value.startsWith("./") ||
		value.startsWith("../")
	) {
		return value.length > 1;
	}
	if (value.includes("/")) return !value.startsWith("//");
	return fileExtensionPattern.test(value);
}

function resolveMention(
	fullMatch: string,
	quoted: string | undefined,
	unquoted: string | undefined,
): { path: string; display: string; trailing: string } | undefined {
	if (quoted !== undefined) {
		const path = quoted.trim();
		return path ? { path, display: fullMatch, trailing: "" } : undefined;
	}
	if (unquoted !== undefined) {
		const trimmed = unquoted.replace(/[.,;:!?]+$/, "");
		if (!isLikelyFilePath(trimmed)) return undefined;
		return {
			path: trimmed,
			display: `@${trimmed}`,
			trailing: unquoted.slice(trimmed.length),
		};
	}
	return undefined;
}

export function splitFileMentions(
	text: string,
	exists?: (path: string) => boolean,
): FileMentionSegment[] {
	if (!text.includes("@")) return text ? [{ type: "text", text }] : [];
	const segments: FileMentionSegment[] = [];
	let lastIndex = 0;

	for (const match of text.matchAll(plainMentionPattern)) {
		const fullMatch = match[1];
		if (!fullMatch) continue;
		const resolved = resolveMention(fullMatch, match[2], match[3]);
		if (!resolved || (exists && !exists(resolved.path))) continue;

		const index = match.index ?? 0;
		if (index > lastIndex) {
			segments.push({ type: "text", text: text.slice(lastIndex, index) });
		}
		segments.push({ type: "file", text: resolved.display, path: resolved.path });
		lastIndex = index + fullMatch.length - resolved.trailing.length;
	}

	if (lastIndex < text.length) {
		segments.push({ type: "text", text: text.slice(lastIndex) });
	}
	return segments;
}

export function linkifyFileMentionsInHtml(
	html: string,
	exists?: (path: string) => boolean,
): string {
	if (!html.includes("@")) return html;
	let result = "";
	let lastIndex = 0;
	let skipDepth = 0;

	for (const tagMatch of html.matchAll(htmlTagPattern)) {
		const tagIndex = tagMatch.index ?? 0;
		const tagText = tagMatch[0];
		const tagName = tagMatch[1]?.toLowerCase() ?? "";

		if (tagIndex > lastIndex) {
			const chunk = html.slice(lastIndex, tagIndex);
			result += skipDepth === 0 ? linkifyHtmlTextChunk(chunk, exists) : chunk;
		}
		result += tagText;
		lastIndex = tagIndex + tagText.length;

		if (htmlSkipTags.has(tagName) && !tagText.endsWith("/>")) {
			skipDepth = tagText.startsWith("</")
				? Math.max(0, skipDepth - 1)
				: skipDepth + 1;
		}
	}

	if (lastIndex < html.length) {
		const tail = html.slice(lastIndex);
		result += skipDepth === 0 ? linkifyHtmlTextChunk(tail, exists) : tail;
	}
	return result;
}

function linkifyHtmlTextChunk(chunk: string, exists?: (path: string) => boolean): string {
	if (!chunk.includes("@")) return chunk;
	return chunk.replace(
		htmlMentionPattern,
		(
			fullMatch: string,
			_group1: string,
			quoted: string | undefined,
			unquoted: string | undefined,
		) => {
			const resolved = resolveMention(fullMatch, quoted, unquoted);
			if (!resolved || (exists && !exists(resolved.path))) return fullMatch;
			return `<a class="file-mention-link" href="#" data-pi-file-path="${Bun.escapeHTML(resolved.path)}">${resolved.display}</a>${resolved.trailing}`;
		},
	);
}
