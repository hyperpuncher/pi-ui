import { Readable } from "node:stream";
import {
	type BrotliCompress,
	constants,
	createBrotliCompress,
	createGzip,
	createZstdCompress,
	type Gzip,
	type ZstdCompress,
} from "node:zlib";

import { compressSseResponse, negotiateEncoding, type SseEncoding } from "frag/sse";

const minimumCompressionSize = 1_024;

const compressibleApplicationTypes = new Set([
	"application/javascript",
	"application/json",
	"application/manifest+json",
	"application/xhtml+xml",
	"application/xml",
]);

export type ResponseEncoding = SseEncoding;
export { compressSseResponse, negotiateEncoding as preferredResponseEncoding };
type Compressor = ZstdCompress | BrotliCompress | Gzip;

export function compressResponse(request: Request, response: Response): Response {
	if (!response.body || response.headers.has("content-encoding")) return response;

	const contentType = response.headers
		.get("content-type")
		?.split(";", 1)[0]
		.trim()
		.toLowerCase();
	if (contentType === "text/event-stream") {
		return compressSseResponse(request, response);
	}
	if (
		request.method === "HEAD" ||
		// Bun applies file ranges after the handler returns.
		request.headers.has("range") ||
		response.status === 206 ||
		response.headers.has("content-range") ||
		response.headers.get("cache-control")?.toLowerCase().includes("no-transform") ||
		!contentType ||
		!isCompressibleContentType(contentType)
	) {
		return response;
	}

	const contentLength = response.headers.get("content-length");
	if (contentLength && Number(contentLength) < minimumCompressionSize) return response;

	const headers = new Headers(response.headers);
	headers.set("vary", appendHeaderValue(headers.get("vary"), "Accept-Encoding"));
	const encoding = negotiateEncoding(request.headers.get("accept-encoding"));
	if (!encoding) return responseWithHeaders(response, headers);

	return compressedResponse(response, headers, encoding);
}

function compressedResponse(
	response: Response,
	headers: Headers,
	encoding: ResponseEncoding,
): Response {
	const body = response.body;
	if (!body) return response;
	const compressor = createCompressor(encoding);
	void pumpCompressedBody(body.getReader(), compressor);

	headers.set("content-encoding", encoding);
	headers.delete("content-length");
	const compressedBody: object = Readable.toWeb(compressor);
	// SAFETY: Node and Bun expose compatible byte-oriented Web stream contracts.
	return new Response(compressedBody as BodyInit, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

function responseWithHeaders(response: Response, headers: Headers): Response {
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

function isCompressibleContentType(contentType: string): boolean {
	return (
		contentType.startsWith("text/") ||
		contentType === "image/svg+xml" ||
		compressibleApplicationTypes.has(contentType) ||
		contentType.endsWith("+json") ||
		contentType.endsWith("+xml")
	);
}

function createCompressor(encoding: ResponseEncoding): Compressor {
	switch (encoding) {
		case "zstd":
			// A 4 MiB window keeps earlier SSE frames as history for the next ones.
			return createZstdCompress({
				params: {
					[constants.ZSTD_c_compressionLevel]: 6,
					[constants.ZSTD_c_windowLog]: 22,
				},
			});
		case "br":
			return createBrotliCompress({
				params: { [constants.BROTLI_PARAM_QUALITY]: 6 },
			});
		case "gzip":
			return createGzip();
	}
}

async function pumpCompressedBody(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	compressor: Compressor,
): Promise<void> {
	let sourceEnded = false;
	const cancelSource = () => {
		if (!sourceEnded) void reader.cancel().catch(() => {});
	};
	compressor.once("close", cancelSource);
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) {
				sourceEnded = true;
				break;
			}
			await write(compressor, value);
		}
		if (!compressor.destroyed) await end(compressor);
	} catch (error) {
		await reader.cancel(error).catch(() => {});
		if (!compressor.destroyed) {
			compressor.destroy(Error.isError(error) ? error : new Error(String(error)));
		}
	} finally {
		compressor.off("close", cancelSource);
		reader.releaseLock();
	}
}

function write(compressor: Compressor, chunk: Uint8Array): Promise<void> {
	return new Promise((resolve, reject) => {
		compressor.write(chunk, (error) => (error ? reject(error) : resolve()));
	});
}

function end(compressor: Compressor): Promise<void> {
	return new Promise((resolve) => compressor.end(resolve));
}

function appendHeaderValue(current: string | null, value: string): string {
	if (!current) return value;
	const values = current.split(",").map((entry) => entry.trim().toLowerCase());
	return values.includes("*") || values.includes(value.toLowerCase())
		? current
		: `${current}, ${value}`;
}
