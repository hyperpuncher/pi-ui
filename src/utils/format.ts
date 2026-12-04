export function formatMessageCount(count: number): string {
	return `${count} message${count === 1 ? "" : "s"}`;
}

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export function truncate(value: string, maxLength: number): string {
	return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}

const MIDDLE_TRUNCATE_DEFAULT_TAIL = 10;
const MIDDLE_TRUNCATE_MAX_TAIL = 16;
const MIDDLE_TRUNCATE_MIN_TAIL = 4;
const MIDDLE_TRUNCATE_BREAK = /[-_./]/;

/** Splits a long label at a word boundary so CSS can middle-truncate the head while keeping the tail readable. */
export function splitMiddleTruncate(
	value: string,
): { head: string; tail: string } | null {
	const chars = Array.from(value);
	let keep = MIDDLE_TRUNCATE_DEFAULT_TAIL;
	const slash = chars.lastIndexOf("/");
	if (slash > 0 && slash < chars.length - 1) {
		const segment = chars.length - slash - 1;
		if (segment <= MIDDLE_TRUNCATE_MAX_TAIL) keep = segment;
	}
	if (keep <= 0 || chars.length <= keep + 4) return null;
	let cut = chars.length - keep;
	if (!MIDDLE_TRUNCATE_BREAK.test(chars[cut - 1] ?? "")) {
		const startsWord = (index: number) =>
			MIDDLE_TRUNCATE_BREAK.test(chars[index - 1] ?? "");
		let snapped = -1;
		for (
			let index = cut + 1;
			index <= chars.length - MIDDLE_TRUNCATE_MIN_TAIL;
			index += 1
		) {
			if (startsWord(index)) {
				snapped = index;
				break;
			}
		}
		for (
			let index = cut - 1;
			snapped < 0 && index >= chars.length - MIDDLE_TRUNCATE_MAX_TAIL && index > 4;
			index -= 1
		) {
			if (startsWord(index)) snapped = index;
		}
		if (snapped > 0) cut = snapped;
	}
	while (cut > 0 && /\p{M}/u.test(chars[cut] ?? "")) cut -= 1;
	return { head: chars.slice(0, cut).join(""), tail: chars.slice(cut).join("") };
}

export function uniqueStrings(values: readonly string[]): string[] {
	const unique = new Set(values);
	unique.delete("");
	return [...unique];
}

export function formatElapsedSeconds(milliseconds: number, round = false): string {
	if (milliseconds < 1000) return "";
	const totalSeconds = Math.max(
		1,
		round ? Math.round(milliseconds / 1000) : Math.floor(milliseconds / 1000),
	);
	if (totalSeconds < 60) return `${totalSeconds}s`;
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
}

export function formatTokens(count: number): string {
	if (count < 1_000) return count.toString();
	if (count < 10_000) return `${(count / 1_000).toFixed(1)}k`;
	if (count < 1_000_000) return `${Math.round(count / 1_000)}k`;
	if (count < 10_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
	return `${Math.round(count / 1_000_000)}M`;
}
