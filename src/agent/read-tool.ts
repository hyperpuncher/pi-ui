import { constants, createReadStream } from "node:fs";
import { access, readFile } from "node:fs/promises";

import {
	createReadToolDefinition,
	defineTool,
	detectSupportedImageMimeTypeFromFile,
	formatDimensionNote,
} from "@earendil-works/pi-coding-agent";

import { resizeImage } from "#src/image-resize.ts";

export function createBunReadToolDefinition(cwd: string) {
	const definition = createReadToolDefinition(cwd, { autoResizeImages: false });
	definition.execute = async (...args) => {
		let pendingImageBytes: Buffer | undefined;
		let dimensionNote: string | undefined;
		const callDefinition = createReadToolDefinition(cwd, {
			autoResizeImages: false,
			operations: {
				access: (path) => access(path, constants.R_OK),
				createReadStream: (path, { signal }) =>
					createReadStream(path, { signal }),
				async detectImageMimeType(path) {
					const mimeType = await detectSupportedImageMimeTypeFromFile(path);
					if (!mimeType) return null;
					const image = await resizeImage(await readFile(path), mimeType);
					if (!image) throw new Error(`Could not process image: ${path}`);
					pendingImageBytes = Buffer.from(image.data, "base64");
					dimensionNote = formatDimensionNote(image);
					return image.mimeType;
				},
				async readFile(path) {
					if (!pendingImageBytes) return readFile(path);
					const bytes = pendingImageBytes;
					pendingImageBytes = undefined;
					return bytes;
				},
			},
		});
		const result = await callDefinition.execute(...args);
		const text = result.content.find((item) => item.type === "text");
		if (dimensionNote && text?.type === "text") {
			text.text += `\n${dimensionNote}`;
			if (
				result.structuredContent &&
				typeof result.structuredContent === "object" &&
				"note" in result.structuredContent
			) {
				result.structuredContent.note = text.text;
			}
		}
		return result;
	};
	return defineTool(definition);
}
