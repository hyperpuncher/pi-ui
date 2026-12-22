export type LeadingAttachmentReferences = {
	prompt: string;
	paths: string[];
};

const windowsDrivePattern = /^[A-Za-z]:[\\/]/;
const extensionSuffixPattern = /\.[A-Za-z0-9_-]{1,16}$/;

function parseAttachmentLine(line: string): string | undefined {
	const legacy = line.startsWith("@");
	const value = legacy ? line.slice(1) : line;
	const isPosix = value.startsWith("/");
	const isWindows = !isPosix && windowsDrivePattern.test(value);
	if (!isPosix && !isWindows) return undefined;
	if (legacy) return value;
	if (isPosix && !value.includes("/", 1)) return undefined;
	return !value.includes(" ") || extensionSuffixPattern.test(value) ? value : undefined;
}

export function splitLeadingAttachmentReferences(
	text: string,
): LeadingAttachmentReferences {
	const paths: string[] = [];
	let offset = 0;
	while (offset < text.length) {
		const newline = text.indexOf("\n", offset);
		const end = newline === -1 ? text.length : newline;
		const line = text.slice(offset, end).replace(/\r$/, "");
		const path = parseAttachmentLine(line);
		if (!path) break;
		paths.push(path);
		offset = newline === -1 ? text.length : newline + 1;
	}
	return { prompt: text.slice(offset), paths };
}

const transferPrefixPattern =
	/^file-(?:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|[a-f0-9]+)-/i;

export function attachmentDisplayName(path: string): string {
	const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
	return name.replace(transferPrefixPattern, "");
}
