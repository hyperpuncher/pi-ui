import { readActionSignals } from "#src/server/action-input.ts";
import { updateAppConfig } from "#src/server/app-config.ts";
import { datastarResponse } from "#src/server/datastar.ts";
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
import { clientScripts } from "#src/ui/client-scripts.ts";
import { isRecord, isString } from "#src/utils/type-guards.ts";
import {
	formatWorkspaceReviewPrompt,
	parseWorkspaceReviewComments,
} from "#src/workspace-review-comments.ts";
import { normalizeWorkspaceReviewPreferences } from "#src/workspace-review-types.ts";

export const workspaceReviewRoutes = {
	[endpoints.workspaceReviewPreferences]: {
		POST: async (request, context) => {
			const signals = await readActionSignals(request);
			const patch = normalizeWorkspaceReviewPreferences(
				signals.workspaceReviewPreferences,
			);
			let preferences = context.store.workspaceReviewPreferences;
			await updateAppConfig((config) => {
				preferences = {
					...normalizeWorkspaceReviewPreferences(config.gitView),
					...patch,
				};
				config.gitView = preferences;
			});
			context.store.setWorkspaceReviewPreferences(preferences);
			return datastarResponse();
		},
	},
	[endpoints.workspaceReviewSubmit]: {
		POST: async (request, context) => {
			const signals = await readActionSignals(request);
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
			return datastarResponse([
				{ type: "script", script: clientScripts.workspaceReviewSubmitted },
			]);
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
			try {
				await discardWorkspaceChange(context.store.workspacePath, value.path);
			} catch (error) {
				if (error instanceof WorkspaceReviewError) {
					throw new RouteError(error.status, error.message);
				}
				throw error;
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
			try {
				const patch = await readWorkspaceDiff(
					workspacePath,
					query.get("path") ?? undefined,
					request.signal,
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
		GET: async (_request, context, url) => {
			const hash = url.searchParams.get("hash") ?? "";
			const detail = await readWorkspaceCommit(context.store.workspacePath, hash);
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
