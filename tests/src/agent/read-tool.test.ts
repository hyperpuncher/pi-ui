import { test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";

import { createBunReadToolDefinition } from "#src/agent/read-tool.ts";
import { assertEquals, assertStringIncludes } from "#testing/assertions";
import { makeTempDir } from "#testing/temp";

const iconPath = join(import.meta.dir, "../../../static/icon-192.png");
// SAFETY: the read definition only inspects the optional current model.
const context = {} as ExtensionToolContext;

function readPath(cwd: string, path: string) {
	return createBunReadToolDefinition(cwd).execute(
		"read",
		{ path },
		undefined,
		undefined,
		context,
	);
}

test("Bun read tool preserves text reads", async () => {
	const root = await makeTempDir();
	try {
		const path = join(root, "notes.txt");
		await Bun.write(path, "one\ntwo");
		const result = await readPath(root, path);
		assertEquals(result.content, [{ type: "text", text: "one\ntwo" }]);
	} finally {
		await rm(root, { recursive: true });
	}
});

test("Bun read tool encodes images to webp", async () => {
	const root = await makeTempDir();
	try {
		const source = await Bun.file(iconPath).bytes();
		const path = join(root, "small.png");
		await Bun.write(path, source);

		const result = await readPath(root, path);
		const text = result.content.find((item) => item.type === "text");
		const image = result.content.find((item) => item.type === "image");
		if (text?.type !== "text" || image?.type !== "image") {
			throw new Error("Expected image read content.");
		}
		assertEquals(text.text, `Read image file ${path} [image/webp]`);
		assertEquals(image.mimeType, "image/webp");
		assertEquals(
			(await new Bun.Image(Uint8Array.fromBase64(image.data)).metadata()).format,
			"webp",
		);
	} finally {
		await rm(root, { recursive: true });
	}
});

test("Bun read tool resizes images and reports coordinate scaling", async () => {
	const root = await makeTempDir();
	try {
		const source = await Bun.file(iconPath).bytes();
		const enlarged = await new Bun.Image(source)
			.resize(2_100, 1_050, { fit: "fill", withoutEnlargement: false })
			.png()
			.bytes();
		const path = join(root, "large.png");
		await Bun.write(path, enlarged);

		const result = await readPath(root, "large.png");
		const text = result.content.find((item) => item.type === "text");
		const image = result.content.find((item) => item.type === "image");
		if (text?.type !== "text" || image?.type !== "image") {
			throw new Error("Expected image read content.");
		}
		assertStringIncludes(text.text, "Read image file large.png [image/webp]");
		assertStringIncludes(text.text, "original 2100x1050, displayed at 2000x1000");
		assertEquals(
			result.structuredContent &&
				typeof result.structuredContent === "object" &&
				"note" in result.structuredContent
				? result.structuredContent.note
				: undefined,
			text.text,
		);
		assertEquals(await new Bun.Image(Uint8Array.fromBase64(image.data)).metadata(), {
			width: 2_000,
			height: 1_000,
			format: "webp",
		});
	} finally {
		await rm(root, { recursive: true });
	}
});
