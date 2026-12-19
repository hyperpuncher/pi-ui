import { test } from "bun:test";

import { isString } from "#src/utils/type-guards.ts";
import { attachmentFileKind } from "#static/app/attachment-file.js";
import { assertEquals, assertRejects } from "#testing/assertions";

Object.defineProperty(globalThis, "ResizeObserver", {
	configurable: true,
	value: class {
		disconnect() {
			return undefined;
		}
		observe() {
			return undefined;
		}
	},
});

const {
	canSubmit,
	composePrompt,
	convertAvifToJpeg,
	extractTransferredFilePaths,
	hasAttachments,
	insert,
	isAvifImageFile,
	isHeicImageFile,
	jpegFileName,
	resolveAttachmentMimeType,
	submit,
	syncSession,
} = await import("#static/app/file-transfer.js");

test("attachment paths are composed separately from visible prompt editing", () => {
	assertEquals(
		composePrompt("review these", ["/tmp/one.txt", "/tmp/two.txt"]),
		"@/tmp/one.txt\n@/tmp/two.txt\nreview these",
	);
	assertEquals(composePrompt("", ["/tmp/one.txt"]), "@/tmp/one.txt");
});

test("transferred files use their original paths", () => {
	const values = new Map(
		Object.entries({
			"text/uri-list": "# files\nfile:///tmp/one.txt\nfile:///tmp/two%20words.txt",
			"x-special/gnome-copied-files":
				"copy\nfile:///tmp/one.txt\nfile:///tmp/three.txt",
			"text/plain": "/tmp/four.txt\nnot-a-path",
		}),
	);

	assertEquals(
		extractTransferredFilePaths({
			getData: (type: string) => values.get(type) ?? "",
		}),
		["/tmp/one.txt", "/tmp/two words.txt", "/tmp/three.txt", "/tmp/four.txt"],
	);
});

test("attachment file kinds use MIME types and extensions", () => {
	assertEquals(attachmentFileKind("vadim.txt", "text/plain"), "text");
	assertEquals(attachmentFileKind("recording.ogg", "audio/ogg"), "audio");
	assertEquals(attachmentFileKind("source.ts", ""), "code");
	assertEquals(attachmentFileKind("bundle.zip", ""), "archive");
	assertEquals(attachmentFileKind("unknown.bin", ""), "file");
});

test("server-detected MIME types replace untrusted image metadata without wiping non-image types", () => {
	assertEquals(
		resolveAttachmentMimeType("application/octet-stream", "image/png"),
		"image/png",
	);
	assertEquals(resolveAttachmentMimeType("image/png", null), "");
	assertEquals(resolveAttachmentMimeType("video/mp4", null), "video/mp4");
	assertEquals(resolveAttachmentMimeType("image/png", undefined), "image/png");
});

test("AVIF images are detected and renamed for JPEG conversion", () => {
	assertEquals(isAvifImageFile({ name: "photo.bin", type: "image/avif" }), true);
	assertEquals(isAvifImageFile({ name: "photo.AVIF", type: "" }), true);
	assertEquals(isAvifImageFile({ name: "photo.png", type: "image/png" }), false);
	assertEquals(jpegFileName("photo.AVIF"), "photo.jpg");
	assertEquals(jpegFileName("pasted-image"), "pasted-image.jpg");
});

test("HEIC and HEIF images are detected by MIME type or extension", () => {
	assertEquals(isHeicImageFile({ name: "photo.bin", type: "image/heic" }), true);
	assertEquals(isHeicImageFile({ name: "photo.HEIF", type: "" }), true);
	assertEquals(isHeicImageFile({ name: "photo.avif", type: "image/avif" }), false);
});

test("AVIF conversion paints before requesting JPEG encoding and releases the bitmap", async () => {
	const originalBitmap = Object.getOwnPropertyDescriptor(
		globalThis,
		"createImageBitmap",
	);
	const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
	let closed = false;
	const bitmap = {
		width: 3200,
		height: 1800,
		close: () => {
			closed = true;
		},
	};
	const painted: string[] = [];
	const context = {
		fillStyle: "",
		fillRect: (...bounds: number[]) => {
			assertEquals(context.fillStyle, "white");
			assertEquals(bounds, [0, 0, 3200, 1800]);
			painted.push("background");
		},
		drawImage: (image: typeof bitmap, ...bounds: number[]) => {
			assertEquals(image === bitmap, true);
			assertEquals(bounds, [0, 0, 3200, 1800]);
			painted.push("image");
		},
	};
	const canvas = {
		width: 0,
		height: 0,
		getContext: (kind: string) => (kind === "2d" ? context : null),
		toBlob: (callback: (blob: Blob) => void, type: string) => {
			assertEquals(painted, ["background", "image"]);
			assertEquals(type, "image/jpeg");
			callback(new Blob(["jpeg"], { type }));
		},
	};
	Object.defineProperty(globalThis, "createImageBitmap", {
		configurable: true,
		value: () => Promise.resolve(bitmap),
	});
	Object.defineProperty(globalThis, "document", {
		configurable: true,
		value: { createElement: (tag: string) => (tag === "canvas" ? canvas : null) },
	});
	try {
		const converted = await convertAvifToJpeg(
			new File(["avif"], "screenshot.avif", {
				type: "image/avif",
				lastModified: 42,
			}),
		);
		assertEquals(converted.name, "screenshot.jpg");
		assertEquals(converted.type, "image/jpeg");
		assertEquals(converted.lastModified, 42);
		assertEquals(canvas.width, 3200);
		assertEquals(canvas.height, 1800);
		assertEquals(closed, true);
	} finally {
		restoreGlobal("createImageBitmap", originalBitmap);
		restoreGlobal("document", originalDocument);
	}
});

test("AVIF conversion reports decoding failures clearly", async () => {
	const original = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
	Object.defineProperty(globalThis, "createImageBitmap", {
		configurable: true,
		value: () => Promise.reject(new Error("decode failed")),
	});
	try {
		await assertRejects(
			() =>
				convertAvifToJpeg(
					new File(["broken"], "broken.avif", { type: "image/avif" }),
				),
			Error,
			"Could not convert broken.avif to JPEG.",
		);
	} finally {
		restoreGlobal("createImageBitmap", original);
	}
});

function restoreGlobal(name: string, descriptor?: PropertyDescriptor) {
	if (descriptor) {
		Object.defineProperty(globalThis, name, descriptor);
	} else {
		Reflect.deleteProperty(globalThis, name);
	}
}

test("transferred files use a webview-provided path without reading bytes", () => {
	assertEquals(
		extractTransferredFilePaths({
			files: [{ path: "/tmp/large-model.bin", name: "large-model.bin" }],
		}),
		["/tmp/large-model.bin"],
	);
});

function createAttachmentDomHarness() {
	const originals = Object.getOwnPropertyDescriptors(globalThis);
	class FakeElement {
		children: FakeElement[] = [];
		className = "";
		dataset: Record<string, string> = {};
		hidden = false;
		id = "";
		textContent = "";
		type = "";
		attrs = new Map<string, string>();
		listeners = new Map<string, Array<() => void>>();
		src = "";
		muted = false;
		playsInline = false;
		preload = "";
		tabIndex = 0;
		append(...nodes: FakeElement[]) {
			this.children.push(...nodes);
		}
		replaceChildren(...nodes: FakeElement[]) {
			this.children = [...nodes];
		}
		setAttribute(name: string, value: string) {
			this.attrs.set(name, value);
		}
		addEventListener(type: string, listener: () => void) {
			const list = this.listeners.get(type) ?? [];
			list.push(listener);
			this.listeners.set(type, list);
		}
		dispatchEvent(event: { type?: string }) {
			for (const listener of this.listeners.get(event.type ?? "") ?? []) {
				listener();
			}
			return true;
		}
	}
	class FakeButton extends FakeElement {
		disabled = true;
	}
	class FakeTextarea extends FakeElement {
		value = "";
		focus() {}
		before() {}
	}
	class FakeParagraph extends FakeElement {}

	const tray = new FakeElement();
	tray.id = "prompt-attachments";
	tray.hidden = true;
	const promptBox = new FakeElement();
	promptBox.id = "prompt-box";
	const input = new FakeTextarea();
	input.id = "prompt-input";
	const sendButton = new FakeButton();
	const errorEl = new FakeParagraph();
	errorEl.id = "file-transfer-error";
	errorEl.hidden = true;
	const restoredDrafts: Array<{ key: string; text: string }> = [];

	const elementsById = new Map<string, FakeElement>([
		["prompt-attachments", tray],
		["prompt-box", promptBox],
		["prompt-input", input],
		["file-transfer-error", errorEl],
	]);

	Object.defineProperties(globalThis, {
		HTMLElement: { configurable: true, value: FakeElement },
		HTMLButtonElement: { configurable: true, value: FakeButton },
		HTMLTextAreaElement: { configurable: true, value: FakeTextarea },
		HTMLParagraphElement: { configurable: true, value: FakeParagraph },
		document: {
			configurable: true,
			value: {
				body: {
					dataset: {
						filesImportEndpoint: "/files/import",
						workspaceFilesEndpoint: "/workspace/files",
					},
				},
				getElementById: (id: string) => elementsById.get(id) ?? null,
				querySelector: (selector: string) =>
					selector === "[data-send-trigger]" ? sendButton : null,
				createElement: (tag: string) =>
					tag === "button" ? new FakeButton() : new FakeElement(),
				createElementNS: () => new FakeElement(),
			},
		},
		window: {
			configurable: true,
			value: {
				piUi: {
					promptDrafts: {
						restore(key: string, text: string) {
							restoredDrafts.push({ key, text });
						},
					},
				},
			},
		},
	});

	return {
		tray,
		sendButton,
		errorEl,
		restoredDrafts,
		restore() {
			for (const key of [
				"HTMLElement",
				"HTMLButtonElement",
				"HTMLTextAreaElement",
				"HTMLParagraphElement",
				"document",
				"window",
				"fetch",
			]) {
				restoreGlobal(key, originals[key]);
			}
		},
	};
}

test("attachments stay separate per session and update submit readiness", async () => {
	const harness = createAttachmentDomHarness();
	try {
		syncSession("session-a");
		await insert({ files: [{ path: "/tmp/a.txt", name: "a.txt" }] });
		assertEquals(hasAttachments(), true);
		assertEquals(canSubmit(""), true);
		assertEquals(harness.tray.hidden, false);
		assertEquals(harness.tray.children.length, 1);
		assertEquals(harness.sendButton.disabled, false);

		syncSession("session-b");
		assertEquals(hasAttachments(), false);
		assertEquals(canSubmit(""), false);
		assertEquals(harness.tray.hidden, true);
		assertEquals(harness.tray.children.length, 0);
		assertEquals(harness.sendButton.disabled, true);

		await insert({ files: [{ path: "/tmp/b.txt", name: "b.txt" }] });
		assertEquals(hasAttachments(), true);
		assertEquals(harness.tray.children.length, 1);

		syncSession("session-a");
		assertEquals(hasAttachments(), true);
		assertEquals(harness.tray.hidden, false);
		assertEquals(harness.tray.children.length, 1);
		assertEquals(harness.tray.children[0]?.attrs.get("aria-label"), "Remove a.txt");
	} finally {
		harness.restore();
	}
});

test("in-flight uploads and submits stay scoped to the session that started them", async () => {
	const harness = createAttachmentDomHarness();
	const importStarted = Promise.withResolvers<void>();
	let resolveImport!: (response: Response) => void;
	let resolveSubmit!: (response: Response) => void;
	let submittedBody: { prompt?: string } | undefined;

	Object.defineProperty(globalThis, "fetch", {
		configurable: true,
		value: (url: string, init?: RequestInit) => {
			if (url === "/files/import") {
				importStarted.resolve();
				const deferred = Promise.withResolvers<Response>();
				resolveImport = deferred.resolve;
				return deferred.promise;
			}
			if (isString(init?.body))
				submittedBody = JSON.parse(init.body) as { prompt?: string };
			const deferred = Promise.withResolvers<Response>();
			resolveSubmit = deferred.resolve;
			return deferred.promise;
		},
	});

	try {
		syncSession("upload-a");
		const uploadPromise = insert([
			new File(["hello"], "note.txt", { type: "text/plain" }),
		]);
		await importStarted.promise;
		syncSession("upload-b");
		resolveImport(Response.json({ path: "/tmp/imported-note.txt", mimeType: null }));
		await uploadPromise;

		assertEquals(hasAttachments(), false);
		assertEquals(harness.tray.hidden, true);

		syncSession("upload-a");
		assertEquals(hasAttachments(), true);
		assertEquals(harness.tray.children.length, 1);

		const submitPromise = submit("/prompt", "check note");
		syncSession("upload-b");
		await insert({ files: [{ path: "/tmp/b-only.txt", name: "b-only.txt" }] });
		resolveSubmit(new Response(null, { status: 204 }));
		assertEquals(await submitPromise, true);
		assertEquals(submittedBody?.prompt, "@/tmp/imported-note.txt\ncheck note");

		assertEquals(hasAttachments(), true);
		assertEquals(
			harness.tray.children[0]?.attrs.get("aria-label"),
			"Remove b-only.txt",
		);
		syncSession("upload-a");
		assertEquals(hasAttachments(), false);

		await insert({ files: [{ path: "/tmp/retry.txt", name: "retry.txt" }] });
		const failedSubmit = submit("/prompt", "retry prompt");
		syncSession("upload-b");
		resolveSubmit(new Response("error", { status: 500 }));
		assertEquals(await failedSubmit, false);
		assertEquals(harness.restoredDrafts, [{ key: "upload-a", text: "retry prompt" }]);
		syncSession("upload-a");
		assertEquals(hasAttachments(), true);
	} finally {
		harness.restore();
	}
});

test("uploads stream raw files, submit staged image paths as JSON, and surface server errors", async () => {
	const harness = createAttachmentDomHarness();
	const importRequests: Array<{
		body: BodyInit | null | undefined;
		fileName: string | null;
	}> = [];
	let submittedBody: { prompt?: string; imagePaths?: string[] } | undefined;
	let failPrompt = false;

	Object.defineProperty(globalThis, "fetch", {
		configurable: true,
		value: (url: string, init?: RequestInit) => {
			if (url === "/files/import") {
				const headers = new Headers(init?.headers);
				importRequests.push({
					body: init?.body,
					fileName: headers.get("x-file-name"),
				});
				return Promise.resolve(
					Response.json({
						path: "/tmp/pi-ui-transfers/file-1-shot.png",
						mimeType: "image/png",
					}),
				);
			}
			if (isString(init?.body))
				submittedBody = JSON.parse(init.body) as {
					prompt?: string;
					imagePaths?: string[];
				};
			return Promise.resolve(
				failPrompt
					? Response.json(
							{ error: "Custom server rejection." },
							{ status: 400 },
						)
					: new Response(null, { status: 204 }),
			);
		},
	});

	try {
		syncSession("stream-session");
		await insert([
			{ name: "huge.mp4", size: 50 * 1024 * 1024 + 1, type: "video/mp4" },
		]);
		assertEquals(
			harness.errorEl.textContent,
			"Each file must be 50 MiB or smaller. Use @path for larger local files.",
		);
		assertEquals(importRequests.length, 0);

		const png = new File(["png"], "screen shot.png", { type: "image/png" });
		await insert([png]);
		assertEquals(importRequests.length, 1);
		assertEquals(importRequests[0]?.body === png, true);
		assertEquals(importRequests[0]?.fileName, "screen%20shot.png");

		failPrompt = true;
		assertEquals(await submit("/prompt", "look"), false);
		assertEquals(harness.errorEl.textContent, "Custom server rejection.");
		assertEquals(submittedBody?.imagePaths, ["/tmp/pi-ui-transfers/file-1-shot.png"]);

		failPrompt = false;
		assertEquals(await submit("/prompt", "look"), true);
		assertEquals(harness.errorEl.textContent, "");
	} finally {
		harness.restore();
	}
});

test("video attachments preview in the prompt tray and fall back to file cards on decode error", async () => {
	const harness = createAttachmentDomHarness();
	let submittedBody: { prompt?: string; imagePaths?: string[] } | undefined;

	Object.defineProperty(globalThis, "fetch", {
		configurable: true,
		value: (url: string, init?: RequestInit) => {
			if (url === "/files/import") {
				return Promise.resolve(
					Response.json({
						path: "/tmp/pi-ui-transfers/file-1-clip.mp4",
						mimeType: null,
					}),
				);
			}
			if (isString(init?.body))
				submittedBody = JSON.parse(init.body) as {
					prompt?: string;
					imagePaths?: string[];
				};
			return Promise.resolve(new Response(null, { status: 204 }));
		},
	});

	try {
		syncSession("video-session");
		await insert([new File(["mp4"], "clip.mp4", { type: "video/mp4" })]);
		const item = harness.tray.children[0];
		assertEquals(item?.className, "prompt-attachment prompt-attachment-video");
		const preview = item?.children[0];
		const video = preview?.children[0];
		assertEquals(video?.className, "prompt-attachment-video-content");
		assertEquals(video?.muted, true);
		assertEquals(video?.playsInline, true);
		assertEquals(video?.preload, "metadata");
		assertEquals(video?.attrs.get("aria-hidden"), "true");
		assertEquals(
			video?.src.startsWith("blob:") && video.src.endsWith("#t=0.1"),
			true,
		);
		assertEquals(preview?.children[1]?.className, "prompt-attachment-video-badge");

		video?.dispatchEvent({ type: "error" });
		assertEquals(
			harness.tray.children[0]?.className,
			"prompt-attachment prompt-attachment-file",
		);

		await insert({
			files: [{ path: "/tmp/local clip.mp4", name: "local clip.mp4" }],
		});
		const localVideo = harness.tray.children[1]?.children[0]?.children[0];
		assertEquals(
			localVideo?.src,
			"/workspace/files/content?path=%2Ftmp%2Flocal%20clip.mp4&preview=1#t=0.1",
		);

		assertEquals(await submit("/prompt", "check video"), true);
		assertEquals(submittedBody?.imagePaths, undefined);
	} finally {
		harness.restore();
	}
});
