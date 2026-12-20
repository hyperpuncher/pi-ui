import { isRecord, isString } from "#src/utils/type-guards.ts";

export type WorkspaceTab = "files" | "git";

export type WorkspaceEntry = Readonly<{
	file?: string;
	gitFile?: string;
	tab?: WorkspaceTab;
}>;

const maxEntries = 200;

function parseEntry(value: unknown): WorkspaceEntry | undefined {
	if (!isRecord(value)) return undefined;
	const tab = value.tab === "files" || value.tab === "git" ? value.tab : undefined;
	const file = isString(value.file) && value.file ? value.file : undefined;
	const gitFile = isString(value.gitFile) && value.gitFile ? value.gitFile : undefined;
	return tab || file || gitFile ? { file, gitFile, tab } : undefined;
}

export class WorkspaceStateStore {
	private readonly entries = new Map<string, WorkspaceEntry>();

	constructor(
		initial?: unknown,
		private readonly onChange?: (entries: Record<string, WorkspaceEntry>) => void,
	) {
		if (isRecord(initial)) {
			for (const [workspace, raw] of Object.entries(initial)) {
				const entry = parseEntry(raw);
				if (workspace && entry) this.entries.set(workspace, entry);
			}
			this.trim();
		}
	}

	tab(workspacePath: string): WorkspaceTab {
		return this.entries.get(workspacePath)?.tab ?? "git";
	}

	file(workspacePath: string): string | undefined {
		return this.entries.get(workspacePath)?.file;
	}

	gitFile(workspacePath: string): string | undefined {
		return this.entries.get(workspacePath)?.gitFile;
	}

	setTab(workspacePath: string, tab: WorkspaceTab): boolean {
		return this.patch(workspacePath, { tab });
	}

	setFile(workspacePath: string, file?: string): boolean {
		return this.patch(workspacePath, { file });
	}

	setGitFile(workspacePath: string, gitFile?: string): boolean {
		return this.patch(workspacePath, { gitFile });
	}

	private patch(
		workspacePath: string,
		change: { file?: string; gitFile?: string; tab?: WorkspaceTab },
	): boolean {
		if (!workspacePath) return false;
		const prev = this.entries.get(workspacePath);
		const next = parseEntry({ ...prev, ...change });
		if (
			prev?.file === next?.file &&
			prev?.gitFile === next?.gitFile &&
			prev?.tab === next?.tab
		)
			return false;
		this.entries.delete(workspacePath);
		if (next) this.entries.set(workspacePath, next);
		this.trim();
		this.onChange?.(Object.fromEntries(this.entries));
		return true;
	}

	private trim(): void {
		for (const key of this.entries.keys()) {
			if (this.entries.size <= maxEntries) break;
			this.entries.delete(key);
		}
	}
}
