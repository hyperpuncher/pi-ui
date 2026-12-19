import { test } from "bun:test";
import { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createZstdDecompress } from "node:zlib";

import {
	compressResponse,
	compressSseResponse,
	preferredResponseEncoding,
} from "#src/server/compression.ts";
import { assertEquals, assertStrictEquals } from "#testing/assertions";

test("response compression negotiates brotli, zstd, and gzip quality", () => {
	assertEquals(preferredResponseEncoding("gzip, deflate, br, zstd"), "br");
	assertEquals(preferredResponseEncoding("gzip, deflate, zstd"), "zstd");
	assertEquals(preferredResponseEncoding("br;q=0.5, zstd;q=0.8"), "zstd");
	assertEquals(preferredResponseEncoding("br;q=0.5, gzip;q=0.9"), "gzip");
	assertEquals(preferredResponseEncoding("br;q=invalid, gzip"), "gzip");
	assertEquals(preferredResponseEncoding("gzip;q=0, *;q=0.4"), "br");
	assertEquals(preferredResponseEncoding("zstd;q=0, br;q=0, gzip;q=0"), undefined);
	assertEquals(preferredResponseEncoding(null), undefined);
});

test("ordinary responses compress without streaming flushes", async () => {
	const text = "compress this response ".repeat(10_000);
	for (const encoding of ["zstd", "br", "gzip"] as const) {
		const response = compressResponse(
			new Request("http://localhost/", {
				headers: { "accept-encoding": encoding },
			}),
			new Response(text, {
				headers: {
					"content-length": String(text.length),
					"content-type": "text/html; charset=utf-8",
					vary: "Datastar-Request",
				},
			}),
		);

		assertEquals(response.headers.get("content-encoding"), encoding);
		assertEquals(response.headers.get("content-length"), null);
		assertEquals(response.headers.get("vary"), "Datastar-Request, Accept-Encoding");
		if (!response.body) throw new Error("compressed response has no body");
		assertEquals(
			await new Response(decompressedBody(response.body, encoding)).text(),
			text,
		);
	}
});

test("ordinary compression only transforms eligible responses", () => {
	const request = new Request("http://localhost/", {
		headers: { "accept-encoding": "br" },
	});
	for (const response of [
		new Response("small", {
			headers: { "content-length": "5", "content-type": "text/plain" },
		}),
		new Response(new Uint8Array(2_000), {
			headers: { "content-type": "image/png" },
		}),
		new Response("large".repeat(1_000), {
			headers: {
				"cache-control": "public, no-transform",
				"content-type": "text/plain",
			},
		}),
	]) {
		assertStrictEquals(compressResponse(request, response), response);
	}
});

test("eligible identity responses vary by accepted encoding", async () => {
	const response = compressResponse(
		new Request("http://localhost/"),
		new Response("identity".repeat(1_000), {
			headers: { "content-type": "application/json" },
		}),
	);

	assertEquals(response.headers.get("content-encoding"), null);
	assertEquals(response.headers.get("vary"), "Accept-Encoding");
	assertEquals(await response.text(), "identity".repeat(1_000));
});

test("compressed response cancellation reaches the SSE source", async () => {
	const cancelled = Promise.withResolvers<void>();
	const source = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new TextEncoder().encode("event: ready\ndata: ok\n\n"));
		},
		cancel() {
			cancelled.resolve();
		},
	});
	const response = compressSseResponse(
		new Request("http://localhost/stream", {
			headers: { "accept-encoding": "zstd" },
		}),
		new Response(source, {
			headers: { "content-type": "text/event-stream" },
		}),
	);
	const reader = response.body?.getReader();
	if (!reader) throw new Error("compressed response has no body");
	await reader.read();
	await reader.cancel();
	await Promise.race([
		cancelled.promise,
		new Promise<never>((_resolve, reject) =>
			setTimeout(() => reject(new Error("source was not cancelled")), 500),
		),
	]);
});

test("SSE compression flushes events without closing the stream", async () => {
	const event = `event: datastar-patch-elements\ndata: elements <main>${"ready".repeat(
		30_000,
	)}</main>\n\n`;
	const eventBytes = new TextEncoder().encode(event);
	for (const encoding of ["zstd", "br", "gzip"] as const) {
		let sourceController: ReadableStreamDefaultController<Uint8Array> | undefined;
		const source = new ReadableStream<Uint8Array>({
			start(controller) {
				sourceController = controller;
				controller.enqueue(eventBytes);
			},
		});
		const response = compressSseResponse(
			new Request("http://localhost/stream", {
				headers: { "accept-encoding": encoding },
			}),
			new Response(source, {
				headers: {
					"content-type": "text/event-stream",
					vary: "Datastar-Request",
				},
			}),
		);

		assertEquals(response.headers.get("content-encoding"), encoding);
		assertEquals(response.headers.get("vary"), "Datastar-Request, Accept-Encoding");
		if (!response.body) throw new Error("compressed response has no body");
		const reader = decompressedBody(response.body, encoding).getReader();
		const decoded = await Promise.race([
			readBytes(reader, eventBytes.length),
			new Promise<never>((_resolve, reject) =>
				setTimeout(() => reject(new Error(`${encoding} did not flush`)), 500),
			),
		]);
		assertEquals(new TextDecoder().decode(decoded), event);
		await reader.cancel();
		sourceController?.close();
	}
});

function decompressedBody(
	body: ReadableStream<Uint8Array>,
	encoding: "zstd" | "br" | "gzip",
): ReadableStream<Uint8Array> {
	const decompressor =
		encoding === "zstd"
			? createZstdDecompress()
			: encoding === "br"
				? createBrotliDecompress()
				: createGunzip();
	// SAFETY: Bun and Node expose the same Web ReadableStream contract here.
	Readable.fromWeb(body as unknown as Parameters<typeof Readable.fromWeb>[0]).pipe(
		decompressor,
	);
	// SAFETY: The decompressor emits byte chunks, so the Web stream contains Uint8Array values.
	return Readable.toWeb(decompressor) as unknown as ReadableStream<Uint8Array>;
}

async function readBytes(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	length: number,
): Promise<Uint8Array> {
	const chunks: Uint8Array[] = [];
	let total = 0;
	while (total < length) {
		const result = await reader.read();
		if (result.done) throw new Error("compressed stream closed early");
		chunks.push(result.value);
		total += result.value.length;
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.length;
	}
	return bytes;
}
