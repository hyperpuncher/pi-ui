import { responseErrorMessage } from "#src/utils/errors.ts";
import type { WorkspaceReviewComment } from "#src/workspace-review-comments.ts";
import {
	isWorkspaceCommitDetail,
	isWorkspaceCommitHistory,
	type WorkspaceCommit,
	type WorkspaceCommitDetail,
	type WorkspaceReviewPreferences,
} from "#src/workspace-review-types.ts";

export function createWorkspaceReviewApi(endpoint: string) {
	return {
		async loadDiff(
			workspacePath: string,
			path: string | undefined,
			signal: AbortSignal,
			commit?: string,
		): Promise<string> {
			const query = new URLSearchParams({ workspacePath });
			if (path !== undefined) query.set("path", path);
			if (commit !== undefined) query.set("commit", commit);
			const response = await fetch(`${endpoint}/diff?${query}`, { signal });
			if (response.ok) return response.text();
			throw new Error(
				await responseErrorMessage(
					response,
					`Unable to load diff (${response.status})`,
				),
			);
		},

		async discard(path: string): Promise<void> {
			const response = await fetch(`${endpoint}/discard`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ path }),
			});
			if (response.ok) return;
			throw new Error(
				await responseErrorMessage(
					response,
					`Request failed (${response.status})`,
				),
			);
		},

		async loadCommit(hash: string): Promise<WorkspaceCommitDetail | undefined> {
			try {
				const response = await fetch(
					`${endpoint}/commit?hash=${encodeURIComponent(hash)}`,
					{ headers: { accept: "application/json" } },
				);
				if (!response.ok) return undefined;
				const value: unknown = await response.json();
				return isWorkspaceCommitDetail(value) ? value : undefined;
			} catch {
				return undefined;
			}
		},

		async savePreferences(value: WorkspaceReviewPreferences): Promise<void> {
			try {
				await fetch(`${endpoint}/preferences`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ workspaceReviewPreferences: value }),
				});
			} catch {
				// Ignore transient network errors when saving review preferences.
			}
		},

		async submitComments(
			comments: readonly WorkspaceReviewComment[],
		): Promise<boolean> {
			try {
				const response = await fetch(`${endpoint}/submit`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ workspaceReviewComments: { comments } }),
				});
				return response.ok;
			} catch {
				return false;
			}
		},

		async refresh(): Promise<void> {
			try {
				await fetch(`${endpoint}/refresh`, { method: "POST" });
			} catch {
				// Ignore transient network errors on background focus refreshes.
			}
		},

		async loadHistory(offset: number): Promise<WorkspaceCommit[] | undefined> {
			try {
				const response = await fetch(`${endpoint}/history?offset=${offset}`, {
					headers: { accept: "application/json" },
				});
				if (!response.ok) return undefined;
				const value: unknown = await response.json();
				return isWorkspaceCommitHistory(value) ? value : undefined;
			} catch {
				return undefined;
			}
		},
	};
}
