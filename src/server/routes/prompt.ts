import type { ImageContent } from "@earendil-works/pi-ai";
import { detectSupportedImageMimeTypeFromFile } from "@earendil-works/pi-coding-agent";
import { arr, int, oneOf, opt, str } from "@earendil-works/pi-schema";

import { resizeImage } from "#src/image-resize.ts";
import {
	datastarResponse,
	nonEmptyString,
	readSignals,
	signalSchema,
	signalsResponse,
	SignalValidationError,
} from "#src/server/datastar.ts";
import { recordFileAccess } from "#src/server/file-search.ts";
import { RouteError, type RouteMap } from "#src/server/route.ts";
import { requireHost, type RouteContext } from "#src/server/routes/context.ts";
import { endpoints } from "#src/server/routes/endpoints.ts";
import { TransferredFileError } from "#src/server/transferred-files.ts";
import { splitFileMentions } from "#src/utils/file-mentions.ts";
import { MAX_TRANSFER_FILES, tooManyFilesError } from "#src/utils/transfer-limits.ts";
import { existingMentionPath } from "#src/utils/workspace.ts";

const slashSearchSignals = signalSchema({ slashSearch: str() });
const queueRemoveSignals = signalSchema({
	queueBehavior: oneOf(["steer", "followUp"]),
	queueIndex: int({ minimum: 0 }),
});
const messagesTrimSignals = signalSchema({
	firstId: nonEmptyString,
	throughId: nonEmptyString,
});
const messageToggleSignals = signalSchema({ messageId: nonEmptyString });
const promptSignals = signalSchema({
	imagePaths: opt(arr(str({ minLength: 1 }))),
	prompt: nonEmptyString,
});

export const promptRoutes = {
	[endpoints.slashSearch]: {
		POST: async (request, context) => {
			const { slashSearch } = await readSignals(request, slashSearchSignals);
			const host = context.resources.host;
			await context.renderer.setSlashSearch(
				slashSearch,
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
			const { queueBehavior: streamingBehavior, queueIndex: index } =
				await readSignals(request, queueRemoveSignals);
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
			const { firstId, throughId } = await readSignals(
				request,
				messagesTrimSignals,
			);
			context.store.trimOldMessages(firstId, throughId);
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
			const { messageId } = await readSignals(request, messageToggleSignals);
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
	for (const segment of splitFileMentions(prompt, (path) =>
		existingMentionPath(path, workspacePath),
	)) {
		if (segment.type === "file") {
			recordFileAccess(workspacePath, segment.path);
		}
	}
}

async function readPrompt(
	request: Request,
	context: RouteContext,
): Promise<{ prompt: string; images?: ImageContent[] }> {
	const signals = await readSignals(request, promptSignals);
	const prompt = signals.prompt.replaceAll("\r\n", "\n");
	const imagePaths = signals.imagePaths ?? [];
	if (imagePaths.length > MAX_TRANSFER_FILES) {
		throw new TransferredFileError(tooManyFilesError());
	}
	if (imagePaths.length === 0) return { prompt };
	const images = await Promise.all(
		imagePaths.map((path) => readStagedImageAttachment(path, context)),
	);
	return { prompt, images };
}

async function readStagedImageAttachment(
	path: string,
	context: RouteContext,
): Promise<ImageContent> {
	if (!context.transferredFiles.hasOwnedPath(path)) {
		throw new SignalValidationError("Invalid image attachment path.");
	}
	const mimeType = await detectSupportedImageMimeTypeFromFile(path);
	if (!mimeType) {
		throw new SignalValidationError(
			"Prompt attachments must be JPEG, PNG, GIF, WebP, or BMP images.",
		);
	}
	const resized = await resizeImage(await Bun.file(path).bytes(), mimeType);
	if (!resized) {
		throw new SignalValidationError(`Could not process image attachment: ${path}`);
	}
	return {
		type: "image",
		data: resized.data,
		mimeType: resized.mimeType,
	};
}
