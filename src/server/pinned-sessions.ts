import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { appDataPath, appStatePath } from "#src/utils/app-dirs.ts";
import { uniqueStrings } from "#src/utils/format.ts";
import { isNotFound } from "#src/utils/fs-errors.ts";
import { isString, type JsonValue } from "#src/utils/type-guards.ts";

function stringListStore(defaultPath: () => string) {
	let pendingWrite = Promise.resolve();
	return {
		read: async (path = defaultPath()): Promise<string[]> => {
			try {
				const value = (await Bun.file(path).json()) as JsonValue;
				return Array.isArray(value)
					? uniqueStrings(value.filter(isString).map((entry) => entry.trim()))
					: [];
			} catch (error) {
				if (isNotFound(error) || error instanceof SyntaxError) return [];
				throw error;
			}
		},
		write: async (
			entries: readonly string[],
			path = defaultPath(),
		): Promise<string[]> => {
			const normalized = uniqueStrings(entries.map((entry) => entry.trim()));
			const write = pendingWrite.then(async () => {
				await mkdir(dirname(path), { recursive: true });
				await Bun.write(path, `${JSON.stringify(normalized, null, "\t")}\n`);
			});
			pendingWrite = write.catch(() => {});
			await write;
			return normalized;
		},
	};
}

const pinnedSessionsStore = stringListStore(() => appDataPath("pinned-sessions.json"));
const collapsedWorkspacesStore = stringListStore(() =>
	appStatePath("collapsed-workspaces.json"),
);

export const readPinnedSessions = pinnedSessionsStore.read;
export const writePinnedSessions = pinnedSessionsStore.write;
export const readCollapsedWorkspaces = collapsedWorkspacesStore.read;
export const writeCollapsedWorkspaces = collapsedWorkspacesStore.write;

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
