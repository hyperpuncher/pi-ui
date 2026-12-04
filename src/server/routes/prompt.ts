import type { ImageContent } from "@earendil-works/pi-ai";

import { resizeImage } from "#src/image-resize.ts";
import {
	ActionInputError,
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
import {
	TransferredFileError,
	validateTransferContentLength,
	validateTransferredFiles,
} from "#src/server/transferred-files.ts";
import { splitFileMentions } from "#src/utils/file-mentions.ts";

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
	const { prompt, images } = await readPrompt(request);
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
): Promise<{ prompt: string; images?: ImageContent[] }> {
	if (!request.headers.get("content-type")?.startsWith("multipart/form-data")) {
		return { prompt: requiredString(await readActionSignals(request), "prompt") };
	}
	const contentLengthError = validateTransferContentLength(
		request.headers.get("content-length"),
	);
	if (contentLengthError) throw new TransferredFileError(contentLengthError);
	const formData = await request.formData();
	const prompt = formData.get("prompt");
	if (prompt === null || prompt instanceof File || prompt.trim() === "") {
		throw new ActionInputError("Missing or invalid prompt.");
	}
	const files = formData
		.getAll("image")
		.filter((value): value is File => value instanceof File);
	const validationError = validateTransferredFiles(files);
	if (validationError) throw new TransferredFileError(validationError);
	if (
		files.some(
			(file) =>
				/^(?:image\/)?hei[cf]$/i.test(file.type) || /\.hei[cf]$/i.test(file.name),
		)
	) {
		throw new ActionInputError(
			"HEIC and HEIF images are not supported. Convert them to JPEG or PNG first.",
		);
	}
	const supportedTypes = new Set([
		"image/jpeg",
		"image/png",
		"image/gif",
		"image/webp",
		"image/bmp",
	]);
	if (files.some((file) => !supportedTypes.has(file.type.toLowerCase()))) {
		throw new ActionInputError(
			"Prompt attachments must be JPEG, PNG, GIF, WebP, or BMP images.",
		);
	}
	const images: ImageContent[] = await Promise.all(
		files.map(async (file) => {
			const resized = await resizeImage(await file.bytes(), file.type);
			if (!resized) {
				throw new ActionInputError(
					`Could not process image attachment: ${file.name}`,
				);
			}
			return {
				type: "image" as const,
				data: resized.data,
				mimeType: resized.mimeType,
			};
		}),
	);
	return {
		prompt: prompt.replaceAll("\r\n", "\n"),
		images: images.length > 0 ? images : undefined,
	};
}
