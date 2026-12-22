type FileMentionSegment =
	{ type: "text"; text: string } | { type: "file"; text: string; path: string };

const plainMentionPattern = /(?<=^|[\s([{"'])(?:@?"([^"\r\n]+)"|([^\s"'<>()[\]{}]+))/g;
const htmlTagPattern = /<\/?([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g;
const htmlSkipTags = new Set(["a", "code", "pre", "script", "style", "svg"]);
const htmlMentionPattern =
	/(?<=^|[\s([{"']|&quot;|&#34;)(@(?:(?:&quot;|&#34;|")([^"\r\n<&]+)(?:&quot;|&#34;|")|([^\s"'<>()[\]{}&]+)))/g;
const fileExtensionPattern =
	/^(?:\.[A-Za-z0-9._-]+|[^/]+\.[A-Za-z0-9_-]*[A-Za-z][A-Za-z0-9_-]{0,15})$/;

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
	if (value.includes("@", 1)) return false;
	return fileExtensionPattern.test(value);
}

function resolveMention(
	fullMatch: string,
	quoted: string | undefined,
	unquoted: string | undefined,
	exists?: (path: string) => boolean,
): { path: string; display: string; trailing: string } | undefined {
	if (quoted !== undefined) {
		const path = quoted.trim();
		if (!path || (!fullMatch.startsWith("@") && !isLikelyFilePath(path))) {
			return undefined;
		}
		return !exists || exists(path)
			? { path, display: fullMatch, trailing: "" }
			: undefined;
	}
	if (unquoted === undefined) return undefined;
	const trimmed = unquoted.replace(/[.,;:!?]+$/, "");
	const trailing = unquoted.slice(trimmed.length);
	if (!trimmed) return undefined;
	if (isLikelyFilePath(trimmed) && (!exists || exists(trimmed))) {
		return { path: trimmed, display: trimmed, trailing };
	}
	if (exists && trimmed.startsWith("@")) {
		const withoutAt = trimmed.slice(1);
		if (isLikelyFilePath(withoutAt) && exists(withoutAt)) {
			return { path: withoutAt, display: trimmed, trailing };
		}
	}
	return undefined;
}

export function splitFileMentions(
	text: string,
	exists?: (path: string) => boolean,
): FileMentionSegment[] {
	if (!text) return [];
	const segments: FileMentionSegment[] = [];
	let lastIndex = 0;

	for (const match of text.matchAll(plainMentionPattern)) {
		const fullMatch = match[0];
		if (!fullMatch) continue;
		const resolved = resolveMention(fullMatch, match[1], match[2], exists);
		if (!resolved) continue;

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
			const resolved = resolveMention(
				fullMatch,
				quoted,
				unquoted !== undefined ? `@${unquoted}` : undefined,
				exists,
			);
			if (!resolved) return fullMatch;
			return `<a class="file-mention-link" href="#" data-pi-file-path="${Bun.escapeHTML(resolved.path)}">${resolved.display}</a>${resolved.trailing}`;
		},
	);
}
