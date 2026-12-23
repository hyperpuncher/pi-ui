import { updateAppConfig } from "#src/server/app-config.ts";
import { datastarResponse, readSignals } from "#src/server/datastar.ts";
import { RouteError, type RouteMap } from "#src/server/route.ts";
import { requireHost, type RouteContext } from "#src/server/routes/context.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";
import {
	discardWorkspaceChange,
	readWorkspaceCommit,
	readWorkspaceDiff,
	readWorkspaceHistory,
	WorkspaceReviewError,
} from "#src/server/workspace-review.ts";
import { isRecord, isString } from "#src/utils/type-guards.ts";
import {
	formatWorkspaceReviewPrompt,
	parseWorkspaceReviewComments,
} from "#src/workspace-review-comments.ts";
import { normalizeWorkspaceReviewPreferences } from "#src/workspace-review-types.ts";

export const workspaceReviewRoutes = {
	[endpoints.workspaceReviewPreferences]: {
		POST: async (request, context) => {
			const signals = await readSignals(request);
			const { tab, ...globalPatch } = normalizeWorkspaceReviewPreferences(
				signals.workspaceReviewPreferences,
			);
			let preferences = context.store.workspaceReviewPreferences;
			const hasGlobalPatch = Object.keys(globalPatch).length > 0;
			if (!tab && !hasGlobalPatch) return datastarResponse();
			if (hasGlobalPatch) {
				await updateAppConfig((config) => {
					preferences = {
						...normalizeWorkspaceReviewPreferences(config.gitView),
						...globalPatch,
					};
					config.gitView = preferences;
				});
			}
			context.store.update(() => {
				if (tab) context.store.setWorkspaceTab(tab);
				if (hasGlobalPatch) {
					context.store.setWorkspaceReviewPreferences(preferences);
				}
			});
			return datastarResponse();
		},
	},
	[endpoints.workspaceReviewSubmit]: {
		POST: async (request, context) => {
			const signals = await readSignals(request);
			let comments;
			try {
				comments = parseWorkspaceReviewComments(signals.workspaceReviewComments);
			} catch (error) {
				throw new RouteError(
					400,
					Error.isError(error) ? error.message : "Invalid review comments.",
				);
			}
			if (
				!(await requireHost(context).prompt(
					formatWorkspaceReviewPrompt(comments),
				))
			) {
				throw new RouteError(409, "Review comments were not accepted.");
			}
			return datastarResponse();
		},
	},
	[endpoints.workspaceReviewRefresh]: {
		POST: async (_request, context) => {
			await context.store.refreshWorkspace?.({
				immediate: true,
				invalidateMetadata: true,
			});
			return datastarResponse();
		},
	},
	[endpoints.workspaceReviewDiscard]: {
		POST: async (request, context) => {
			const value: unknown = await request.json();
			if (!isRecord(value) || !isString(value.path)) {
				throw new RouteError(400, "Invalid changed file.");
			}
			const workspacePath = context.store.workspacePath;
			try {
				await discardWorkspaceChange(workspacePath, value.path);
			} catch (error) {
				if (error instanceof WorkspaceReviewError) {
					throw new RouteError(error.status, error.message);
				}
				throw error;
			}
			if (context.store.workspaceState.gitFile(workspacePath) === value.path) {
				context.store.workspaceState.setGitFile(workspacePath);
			}
			await context.store.refreshWorkspace?.({
				treeChanged: true,
				immediate: true,
			});
			return datastarResponse();
		},
	},
	[endpoints.workspaceReviewDiff]: {
		GET: async (request, context, url) => {
			const query = url.searchParams;
			const workspacePath = context.store.workspacePath;
			if (query.get("workspacePath") !== workspacePath)
				throw new RouteError(409, "Workspace changed. Reopen the diff.");
			const path = query.get("path") ?? undefined;
			const commit = query.get("commit") ?? undefined;
			if (path && !commit)
				context.store.workspaceState.setGitFile(workspacePath, path);
			try {
				const patch = await readWorkspaceDiff(
					workspacePath,
					path,
					request.signal,
					commit,
				);
				return new Response(patch, {
					headers: {
						"content-type": "text/plain; charset=utf-8",
						"cache-control": "no-store",
					},
				});
			} catch (error) {
				if (error instanceof WorkspaceReviewError)
					throw new RouteError(error.status, error.message);
				throw error;
			}
		},
	},
	[endpoints.workspaceReviewCommit]: {
		GET: async (request, context, url) => {
			const hash = url.searchParams.get("hash") ?? "";
			const detail = await readWorkspaceCommit(
				context.store.workspacePath,
				hash,
				request.signal,
			);
			return detail
				? Response.json(detail, { headers: { "cache-control": "no-cache" } })
				: new Response("Commit not found", { status: 404 });
		},
	},
	[endpoints.workspaceReviewHistory]: {
		GET: async (_request, context, url) => {
			const value = url.searchParams.get("offset") ?? "0";
			const offset = Number(value);
			if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) {
				return new Response("Invalid history offset", { status: 400 });
			}
			return Response.json(
				await readWorkspaceHistory(context.store.workspacePath, offset),
				{ headers: { "cache-control": "no-cache" } },
			);
		},
	},
} satisfies RouteMap<RouteContext>;
