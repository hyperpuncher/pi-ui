import { isRecord, isString } from "#src/utils/type-guards.ts";

/** Renders message content as plain text; image parts become placeholders. */
export function contentToText<Content>(
	content: Content,
	includeImagePlaceholders = true,
): string {
	if (isString(content)) {
		return Bun.stripANSI(content);
	}
	if (!Array.isArray(content)) {
		return summarizeValue(content);
	}
	return content
		.map((part) => {
			if (isRecord(part) && part.type === "text" && isString(part.text)) {
				return Bun.stripANSI(part.text);
			}
			if (isRecord(part) && part.type === "image") {
				return includeImagePlaceholders
					? `[image: ${isString(part.mimeType) ? part.mimeType : "unknown"}]`
					: "";
			}
			if (isRecord(part) && part.type === "thinking") {
				return "";
			}
			if (isRecord(part) && part.type === "toolCall") {
				return "";
			}
			return summarizeValue(part);
		})
		.filter(Boolean)
		.join("\n");
}

/** Text of the `text` blocks in message content, joined by `separator`. */
export function textContent<Content>(content: Content, separator = " "): string {
	if (isString(content)) return content;
	if (!Array.isArray(content)) return "";
	return content
		.flatMap((part) =>
			isRecord(part) && part.type === "text" && isString(part.text)
				? [part.text]
				: [],
		)
		.join(separator);
}

export function summarizeValue<Value>(value: Value): string {
	if (isString(value)) {
		return value;
	}
	try {
		// Bun/JSC indented JSON.stringify recurses deeply before throwing on cycles.
		if (hasCycle(value)) return String(value);
		return JSON.stringify(value, null, 2);
	} catch {
		return String(value);
	}
}

function hasCycle<Value>(value: Value, active = new Set<object>()): boolean {
	const node: object | undefined = Array.isArray(value)
		? value
		: isRecord(value)
			? value
			: undefined;
	if (!node) return false;
	if (active.has(node)) return true;
	active.add(node);
	const children = Array.isArray(node) ? node : Object.values(node);
	for (const item of children) {
		if (hasCycle(item, active)) return true;
	}
	active.delete(node);
	return false;
}
