import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { appDataPath } from "#src/utils/app-dirs.ts";
import { uniqueStrings } from "#src/utils/format.ts";
import { isNotFound } from "#src/utils/fs-errors.ts";
import { isString, type JsonValue } from "#src/utils/type-guards.ts";

let pendingWrite = Promise.resolve();

function pinnedSessionsPath(): string {
	return appDataPath("pinned-sessions.json");
}

function normalizePinnedSessions(value: JsonValue): string[] {
	if (!Array.isArray(value)) return [];
	return uniqueStrings(value.filter(isString).map((path) => path.trim()));
}

export async function readPinnedSessions(path = pinnedSessionsPath()): Promise<string[]> {
	try {
		const value: JsonValue = await Bun.file(path).json();
		return normalizePinnedSessions(value);
	} catch (error) {
		if (isNotFound(error) || error instanceof SyntaxError) return [];
		throw error;
	}
}

export async function writePinnedSessions(
	pinned: readonly string[],
	path = pinnedSessionsPath(),
): Promise<string[]> {
	const normalized = uniqueStrings(pinned.map((entry) => entry.trim()));
	const write = pendingWrite.then(async () => {
		await mkdir(dirname(path), { recursive: true });
		await Bun.write(path, `${JSON.stringify(normalized, null, "\t")}\n`);
	});
	pendingWrite = write.catch(() => {});
	await write;
	return normalized;
}

export function reorderPinnedSessions(
	current: readonly string[],
	source: string,
	target: string,
	placement: "before" | "after",
): string[] {
	if (source === target) return [...current];
	if (!current.includes(source) || !current.includes(target)) return [...current];
	const withoutSource = current.filter((path) => path !== source);
	const targetIndex = withoutSource.indexOf(target);
	const insertIndex = placement === "after" ? targetIndex + 1 : targetIndex;
	return withoutSource.toSpliced(insertIndex, 0, source);
}
