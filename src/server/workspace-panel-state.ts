import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { WorkspaceStateStore } from "#src/state/workspace-panel-state.ts";
import { isNotFound } from "#src/utils/fs-errors.ts";

export async function openWorkspaceStateStore(path: string): Promise<{
	flush: () => Promise<void>;
	store: WorkspaceStateStore;
}> {
	let initial: unknown;
	try {
		initial = await Bun.file(path).json();
	} catch (error) {
		if (!isNotFound(error) && !(error instanceof SyntaxError)) throw error;
	}
	let pendingWrite = Promise.resolve();
	const store = new WorkspaceStateStore(initial, (entries) => {
		const payload = `${JSON.stringify(entries, null, "\t")}\n`;
		const write = pendingWrite.then(async () => {
			await mkdir(dirname(path), { recursive: true });
			await Bun.write(path, payload);
		});
		pendingWrite = write.catch(() => {});
	});
	return {
		flush: () => pendingWrite,
		store,
	};
}
