import { isAbsolute, relative, resolve } from "node:path";

import { detectSupportedImageMimeTypeFromFile } from "@earendil-works/pi-coding-agent";
import { arr, str } from "@earendil-works/pi-schema";

import { openBrowser } from "#pi/utils/open-browser.js";
import {
	datastarResponse,
	optionalSignalString,
	readSignals,
	signalSchema,
} from "#src/server/datastar.ts";
import { recordFileAccess, searchFiles } from "#src/server/file-search.ts";
import { RouteError, type RouteMap } from "#src/server/route.ts";
import type { RouteContext } from "#src/server/routes/context.ts";
import { endpoints, filesPreviewBase } from "#src/server/routes/endpoints.ts";
import { resolveFile, resolvePath } from "#src/server/workspace-files.ts";
import { renderFilePickerResults } from "#src/ui/pickers.tsx";
import { existingMentionPath, expandHomePath } from "#src/utils/workspace.ts";
import { fileUriToPath } from "#static/file-uri.js";

const fileSearchSignals = signalSchema({ fileQuery: str() });
const fileExistsSignals = signalSchema({ paths: arr(str(), { maxItems: 50 }) });
const fileOpenSignals = signalSchema({
	path: optionalSignalString,
	uri: optionalSignalString,
});

export const fileRoutes = {
	[endpoints.filesSearch]: {
		GET: async (request, context) => {
			const { fileQuery: query } = await readSignals(request, fileSearchSignals);
			const review = context.store.workspaceReview;
			const searchOptions =
				review.revision === "git-unloaded"
					? undefined
					: review.isGitRepository
						? {
								isGitRepository: true,
								modifiedFiles: new Set(
									review.changes.map((change) => change.path),
								),
							}
						: { isGitRepository: false };
			const items = await searchFiles(
				context.store.workspacePath,
				query,
				request.signal,
				searchOptions,
			);
			return datastarResponse([
				{ type: "elements", elements: renderFilePickerResults(items) },
				{ type: "signals", signals: { _filePickerOpen: items.length > 0 } },
			]);
		},
	},
	[endpoints.filesExists]: {
		POST: checkExistingFiles,
	},
	[endpoints.filesImport]: {
		POST: importTransferredFiles,
	},
	[endpoints.filesOpen]: {
		POST: openLinkedFile,
	},
	[endpoints.filesPreview]: {
		GET: previewFile,
	},
} satisfies RouteMap<RouteContext>;

async function checkExistingFiles(
	request: Request,
	context: RouteContext,
): Promise<Response> {
	const { paths } = await readSignals(request, fileExistsSignals);
	const workspacePath = context.store.workspacePath;
	const existing = paths.filter((path) => existingMentionPath(path, workspacePath));
	return Response.json({ existing });
}

async function openLinkedFile(
	request: Request,
	context: RouteContext,
): Promise<Response> {
	const signals = await readSignals(request, fileOpenSignals);
	const uri = signals.uri || undefined;
	const inputPath = signals.path?.trim() || undefined;
	const rawPath = uri
		? fileUriToPath(uri)
		: inputPath
			? expandHomePath(inputPath)
			: undefined;
	if (!rawPath) throw new RouteError(400, "Invalid file link.");

	const workspacePath = context.store.workspacePath;
	const resolvedInput = isAbsolute(rawPath) ? rawPath : resolve(workspacePath, rawPath);
	const relativePath = relative(workspacePath, resolvedInput).replaceAll("\\", "/");
	const filePath =
		relativePath === ".." ||
		relativePath.startsWith("../") ||
		isAbsolute(relativePath)
			? resolvedInput
			: relativePath;
	const target = await resolvePath(workspacePath, filePath);
	if (target.info.isDirectory()) {
		openBrowser(target.path);
		return Response.json({ opened: true });
	}
	if (!target.info.isFile()) throw new RouteError(400, "Path is not a file.");
	recordFileAccess(workspacePath, filePath);
	return Response.json({ path: filePath, workspacePath });
}

async function previewFile(
	_request: Request,
	context: RouteContext,
	url: URL,
): Promise<Response> {
	let filePath: string;
	try {
		filePath = decodeURIComponent(url.pathname.slice(filesPreviewBase.length));
	} catch {
		throw new RouteError(400, "Invalid file path.");
	}
	const { path } = await resolveFile(context.store.workspacePath, filePath);
	const assets = `${url.origin}${filesPreviewBase}`;
	return new Response(Bun.file(path), {
		headers: {
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
			"referrer-policy": "no-referrer",
			// Keep generated pages in an opaque origin. Allow local presentation
			// and inline scripts, but no API requests, forms, frames or popups.
			"content-security-policy": [
				"sandbox allow-scripts",
				"default-src 'none'",
				`script-src 'unsafe-inline' ${assets}`,
				`style-src 'unsafe-inline' ${assets}`,
				`img-src data: ${assets}`,
				`font-src data: ${assets}`,
				`media-src data: ${assets}`,
				"connect-src 'none'",
				"base-uri 'none'",
				"form-action 'none'",
				"frame-ancestors 'self'",
			].join("; "),
		},
	});
}

async function importTransferredFiles(
	request: Request,
	context: RouteContext,
): Promise<Response> {
	const path = await context.transferredFiles.importStream(
		transferFileName(request.headers.get("x-file-name")),
		request.body,
		request.headers.get("content-length"),
	);
	return Response.json({
		path,
		mimeType: await detectSupportedImageMimeTypeFromFile(path),
	});
}

function transferFileName(header: string | null): string {
	if (!header) return "pasted-file";
	try {
		return decodeURIComponent(header) || "pasted-file";
	} catch {
		return header;
	}
}
