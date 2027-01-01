import type { Selection } from "#src/client/workspace-review-state.ts";
import {
	formatAdaptiveDateTime,
	formatExpandedDateTime,
} from "#src/utils/date-time-format.ts";
import {
	workspaceChangeStats,
	type WorkspaceCommit,
	type WorkspaceCommitDetail,
	type WorkspaceFileChange,
} from "#src/workspace-review-types.ts";

type HistoryRenderOptions = Readonly<{
	commits: readonly WorkspaceCommit[];
	getCommitDetail: (hash: string) => WorkspaceCommitDetail | undefined;
	history: HTMLElement;
	loading: boolean;
	onSelectCommit: (hash: string) => void;
	onSelectCommitPath: (hash: string, path: string) => void;
	revision: string;
	selection: Selection;
}>;

export function renderWorkspaceReviewHistory({
	commits,
	getCommitDetail,
	history,
	loading,
	onSelectCommit,
	onSelectCommitPath,
	revision,
	selection,
}: HistoryRenderOptions): void {
	const scrollTop = history.scrollTop;
	history.replaceChildren();
	if (commits.length === 0) {
		const message = document.createElement("p");
		message.className = "review-history-message";
		message.textContent =
			revision === "git-unloaded" ? "Loading history…" : "No commits yet";
		history.append(message);
		return;
	}
	let previousPushState: boolean | null | undefined;
	for (const commit of commits) {
		if (commit.pushed !== previousPushState) {
			history.append(renderPushGroup(commit.pushed));
			previousPushState = commit.pushed;
		}
		const selected = selection.kind === "commit" && selection.hash === commit.hash;
		const row = document.createElement("div");
		const button = document.createElement("button");
		button.type = "button";
		button.className = "review-commit";
		button.setAttribute("aria-pressed", String(selected));
		button.title = commit.subject;
		button.addEventListener("click", () => onSelectCommit(commit.hash));

		const subject = document.createElement("span");
		subject.className = "review-commit-subject";
		subject.textContent = commit.subject || "Untitled commit";
		const metadata = document.createElement("span");
		metadata.className = "fine-print review-commit-meta";
		const shortHash = document.createElement("span");
		shortHash.className = "review-commit-hash";
		shortHash.textContent = commit.shortHash;
		const author = document.createElement("span");
		author.className = "review-commit-author";
		author.textContent = commit.author;
		const date = document.createElement("time");
		date.className = "formatted-date";
		date.dateTime = commit.authoredAt;
		date.title = formatExpandedDateTime(new Date(commit.authoredAt));
		date.textContent = formatAdaptiveDateTime(new Date(commit.authoredAt));
		metadata.append(shortHash, author, date);
		const heading = document.createElement("span");
		heading.className = "review-commit-heading";
		heading.append(subject);
		if (commit.tags.length) heading.append(renderCommitTags(commit.tags));
		button.append(heading, metadata);
		row.append(button);

		if (selected) {
			const detail = getCommitDetail(commit.hash);
			if (detail) {
				row.append(
					renderCommitFiles(
						commit.hash,
						detail.changes,
						selection.path,
						onSelectCommitPath,
					),
				);
			}
		}
		history.append(row);
	}
	if (loading) {
		const message = document.createElement("p");
		message.className = "fine-print review-history-loading";
		message.textContent = "Loading older commits…";
		history.append(message);
	}
	history.scrollTop = scrollTop;
}

export function showWorkspaceReviewDetailHeader(
	detailHeader: HTMLElement,
	detail: WorkspaceCommitDetail,
): void {
	detailHeader.replaceChildren();
	detailHeader.hidden = false;
	const heading = document.createElement("div");
	heading.className = "review-detail-heading";
	const subject = document.createElement("div");
	subject.className = "review-detail-subject";
	subject.textContent = detail.commit.subject || "Untitled commit";
	const stats = workspaceChangeStats(detail.changes);
	const totals = document.createElement("span");
	totals.className = "review-detail-totals";
	const additions = document.createElement("span");
	additions.className = "review-additions";
	additions.textContent = `+${stats.additions}`;
	const deletions = document.createElement("span");
	deletions.className = "review-deletions";
	deletions.textContent = `-${stats.deletions}`;
	totals.append(additions, deletions);
	heading.append(subject);
	if (detail.commit.tags.length) heading.append(renderCommitTags(detail.commit.tags));
	heading.append(totals);
	const metadata = document.createElement("div");
	metadata.className = "fine-print review-detail-meta";
	const hash = document.createElement("span");
	hash.className = "review-detail-hash";
	hash.textContent = detail.commit.shortHash;
	const author = document.createElement("span");
	author.className = "review-detail-author";
	author.textContent = detail.commit.author;
	const date = document.createElement("time");
	date.className = "formatted-date";
	date.dateTime = detail.commit.authoredAt;
	date.title = formatExpandedDateTime(new Date(detail.commit.authoredAt));
	date.textContent = date.title;
	metadata.append(hash, author, date);
	detailHeader.append(heading, metadata);
}

export function hideWorkspaceReviewDetailHeader(detailHeader: HTMLElement): void {
	detailHeader.hidden = true;
	detailHeader.replaceChildren();
}

function renderCommitTags(tags: readonly string[]): HTMLElement {
	const label = document.createElement("span");
	label.className = "review-commit-tags";
	label.textContent = tags.join(", ");
	label.title = `Tags: ${label.textContent}`;
	return label;
}

function renderPushGroup(pushed: boolean | null): HTMLElement {
	const group = document.createElement("div");
	group.className = "fine-print review-push-group";
	const label = document.createElement("span");
	label.textContent =
		pushed === null ? "No upstream" : pushed ? "Pushed" : "Not pushed";
	const line = document.createElement("span");
	line.className = "review-push-rule";
	group.append(label, line);
	return group;
}

const commitFilesPageSize = 200;
let expandedCommitFiles: { hash: string; limit: number } | undefined;

function renderCommitFiles(
	hash: string,
	changes: readonly WorkspaceFileChange[],
	selectedPath: string | undefined,
	onSelect: (hash: string, path: string) => void,
): HTMLElement {
	const files = document.createElement("div");
	files.className = "review-commit-files";
	const limit =
		expandedCommitFiles?.hash === hash
			? expandedCommitFiles.limit
			: commitFilesPageSize;
	const visible = changes.slice(0, limit);
	for (const change of visible) {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "fine-print review-commit-file";
		button.setAttribute("aria-pressed", String(selectedPath === change.path));
		button.title = change.path;
		button.addEventListener("click", () => onSelect(hash, change.path));
		const status = document.createElement("span");
		status.className = "review-commit-file-status";
		status.dataset.status = change.status;
		status.textContent = statusSymbol(change.status);
		const path = document.createElement("span");
		path.className = "review-commit-file-path";
		path.textContent = change.path;
		button.append(status, path);
		files.append(button);
	}
	if (changes.length > visible.length) {
		const remaining = changes.length - visible.length;
		const more = document.createElement("button");
		more.type = "button";
		more.className = "fine-print review-commit-file";
		more.textContent = `Show more (${remaining.toLocaleString()} remaining)`;
		more.addEventListener("click", () => {
			expandedCommitFiles = { hash, limit: limit + commitFilesPageSize };
			files.replaceWith(renderCommitFiles(hash, changes, selectedPath, onSelect));
		});
		files.append(more);
	}
	return files;
}

function statusSymbol(status: WorkspaceFileChange["status"]): string {
	if (status === "added") return "+";
	if (status === "deleted") return "−";
	if (status === "renamed") return "→";
	if (status === "untracked") return "?";
	return "~";
}
