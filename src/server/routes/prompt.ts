import type { ImageContent } from "@earendil-works/pi-ai";
import { detectSupportedImageMimeTypeFromFile } from "@earendil-works/pi-coding-agent";

import { resizeImage } from "#src/image-resize.ts";
import {
	ActionInputError,
	type ActionSignals,
	enumField,
	nonnegativeIntegerField,
	readActionSignals,
	requiredString,
	stringField,
} from "#src/server/action-input.ts";
import { datastarResponse, signalsResponse } from "#src/server/datastar.ts";
import { recordFileAccess } from "#src/server/file-search.ts";
import { RouteError, type RouteMap } from "#src/server/route.ts";
import { requireHost, type RouteContext } from "#src/server/routes/context.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";
import { TransferredFileError } from "#src/server/transferred-files.ts";
import { splitFileMentions } from "#src/utils/file-mentions.ts";
import { MAX_TRANSFER_FILES, tooManyFilesError } from "#src/utils/transfer-limits.ts";
import { isString } from "#src/utils/type-guards.ts";

export const promptRoutes = {
	[endpoints.slashSearch]: {
		POST: async (request, context) => {
			const signals = await readActionSignals(request);
			const host = context.resources.host;
			await context.renderer.setSlashSearch(
				stringField(signals, "slashSearch"),
				host
					? (commandName, argumentPrefix) =>
							host.slashArgumentCompletions(commandName, argumentPrefix)
					: undefined,
			);
			return datastarResponse();
		},
	},
	[endpoints.prompt]: {
		POST: (request, context) => submitPrompt(request, context),
	},
	[endpoints.promptFollowUp]: {
		POST: (request, context) => submitPrompt(request, context, "followUp"),
	},
	[endpoints.promptDequeue]: {
		POST: (_request, context) => {
			const queued = requireHost(context).restoreQueuedMessages();
			if (!queued) return datastarResponse();
			context.store.setPromptEditorText(queued, { broadcast: false });
			return signalsResponse({ prompt: queued });
		},
	},
	[endpoints.promptQueueRemove]: {
		POST: async (request, context) => {
			const signals = await readActionSignals(request);
			const streamingBehavior = enumField(signals, "queueBehavior", [
				"steer",
				"followUp",
			] as const);
			const index = nonnegativeIntegerField(signals, "queueIndex");
			if (
				!(await requireHost(context).removeQueuedMessage(
					streamingBehavior,
					index,
				))
			) {
				throw new RouteError(409, "Queued message no longer exists.");
			}
			return datastarResponse();
		},
	},
	[endpoints.abort]: {
		POST: async (_request, context) => {
			await requireHost(context).abort();
			return datastarResponse();
		},
	},
	[endpoints.messagesTrim]: {
		POST: async (request, context) => {
			const signals = await readActionSignals(request);
			context.store.trimOldMessages(
				requiredString(signals, "firstId"),
				requiredString(signals, "throughId"),
			);
			return datastarResponse();
		},
	},
	[endpoints.messagesOlder]: {
		POST: (_request, context) => {
			const messages = context.store.loadOlderMessages();
			context.renderer.patchOlderMessages(messages);
			return datastarResponse();
		},
	},
	[endpoints.messagesToggleExpand]: {
		POST: async (request, context) => {
			const messageId = requiredString(
				await readActionSignals(request),
				"messageId",
			);
			context.renderer.toggleMessageExpand(messageId);
			return datastarResponse();
		},
	},
} satisfies RouteMap<RouteContext>;

async function submitPrompt(
	request: Request,
	context: RouteContext,
	streamingBehavior?: "followUp",
): Promise<Response> {
	const { prompt, images } = await readPrompt(request, context);
	recordPromptFileMentions(context.store.workspacePath, prompt);
	context.store.setPromptEditorText("", { broadcast: false });
	const options = streamingBehavior ? { images, streamingBehavior } : { images };
	const accepted = await requireHost(context).prompt(prompt, options);
	if (!accepted) throw new RouteError(409, "Prompt was not accepted.");
	return datastarResponse();
}

function recordPromptFileMentions(workspacePath: string, prompt: string): void {
	for (const segment of splitFileMentions(prompt)) {
		if (segment.type === "file") {
			recordFileAccess(workspacePath, segment.path);
		}
	}
}

async function readPrompt(
	request: Request,
	context: RouteContext,
): Promise<{ prompt: string; images?: ImageContent[] }> {
	const signals = await readActionSignals(request);
	const prompt = requiredString(signals, "prompt").replaceAll("\r\n", "\n");
	const imagePaths = readImagePaths(signals);
	if (imagePaths.length === 0) return { prompt };
	const images = await Promise.all(
		imagePaths.map((path) => readStagedImageAttachment(path, context)),
	);
	return { prompt, images };
}

function readImagePaths(signals: ActionSignals): string[] {
	const value = signals.imagePaths;
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw new ActionInputError("Invalid image attachment path.");
	}
	const paths: string[] = [];
	for (const entry of value) {
		if (!isString(entry) || !entry) {
			throw new ActionInputError("Invalid image attachment path.");
		}
		paths.push(entry);
	}
	if (paths.length > MAX_TRANSFER_FILES) {
		throw new TransferredFileError(tooManyFilesError());
	}
	return paths;
}

async function readStagedImageAttachment(
	path: string,
	context: RouteContext,
): Promise<ImageContent> {
	if (!context.transferredFiles.hasOwnedPath(path)) {
		throw new ActionInputError("Invalid image attachment path.");
	}
	const mimeType = await detectSupportedImageMimeTypeFromFile(path);
	if (!mimeType) {
		throw new ActionInputError(
			"Prompt attachments must be JPEG, PNG, GIF, WebP, or BMP images.",
		);
	}
	const resized = await resizeImage(await Bun.file(path).bytes(), mimeType);
	if (!resized) {
		throw new ActionInputError(`Could not process image attachment: ${path}`);
	}
	return {
		type: "image",
		data: resized.data,
		mimeType: resized.mimeType,
	};
}
