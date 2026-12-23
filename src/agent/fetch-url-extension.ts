import { resolve } from "node:path";

import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { bool, num, obj, opt, type Static, str } from "@earendil-works/pi-schema";
import { loadYoink, type YoinkWasm } from "@hyperpuncher/yoink";
import yoinkWasmPath from "@hyperpuncher/yoink/yoink.wasm" with { type: "file" };

import { asRecord, isBoolean, isNumber, isString } from "#src/utils/type-guards.ts";

export const fetchUrlToolName = "fetch_url";

export const fetchUrlToolDescription =
	"Fetch a web page over HTTP(S) and extract clean Markdown with metadata (title, author, domain, wordCount). Handles HTML pages (including GitHub, HN, Reddit, docs, articles) and passes text/markdown or plain text through directly. Does not execute JavaScript.";

export const fetchUrlToolParameters = obj({
	url: str({ minLength: 1, description: "HTTP or HTTPS URL to fetch." }),
	selector: opt(
		str({
			minLength: 1,
			description: "Optional CSS selector to extract only matching elements.",
		}),
	),
	full: opt(
		bool({
			description:
				"Extract the full <body> instead of scoping to <main>/<article>.",
		}),
	),
	timeout: opt(
		num({
			minimum: 1,
			maximum: 120,
			description: "Request timeout in seconds (default 30).",
		}),
	),
});

export const fetchUrlOutputSchema = obj({
	url: str(),
	title: str(),
	author: str(),
	description: str(),
	published: str(),
	site: str(),
	domain: str(),
	language: str(),
	wordCount: num(),
	content: str(),
});

export type FetchUrlResult = Static<typeof fetchUrlOutputSchema>;

export type FetchUrlOptions = Static<typeof fetchUrlToolParameters> & {
	signal?: AbortSignal;
};

const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_CHARS = 50_000;
const BROWSER_COMPAT_UA =
	"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; pi-ui/1.0; +https://pi-ui.app";

let yoinkPromise: Promise<YoinkWasm> | undefined;

function getYoink(): Promise<YoinkWasm> {
	yoinkPromise ??= Bun.file(resolve(import.meta.dir, yoinkWasmPath))
		.arrayBuffer()
		.then((bytes) => loadYoink(bytes))
		.catch((error) => {
			yoinkPromise = undefined;
			throw error;
		});
	return yoinkPromise;
}

function parseHttpUrl(raw: string): URL {
	const trimmed = raw.trim();
	if (!trimmed) throw new Error("URL must not be empty.");
	const parsed = URL.parse(trimmed);
	if (!parsed) throw new Error(`Invalid URL: ${trimmed}`);
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
	}
	if (parsed.username || parsed.password) {
		throw new Error("URL must not include credentials.");
	}
	return parsed;
}

function mediaTypeOf(contentType: string): string {
	return contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function isHtmlMediaType(mediaType: string): boolean {
	return (
		mediaType === "" ||
		mediaType === "text/html" ||
		mediaType === "application/xhtml+xml"
	);
}

function isTextMediaType(mediaType: string): boolean {
	return (
		mediaType.startsWith("text/") ||
		mediaType === "application/json" ||
		mediaType === "application/xml" ||
		mediaType.endsWith("+json") ||
		mediaType.endsWith("+xml")
	);
}

async function readResponseText(response: Response): Promise<string> {
	const contentLength = Number(response.headers.get("content-length"));
	if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
		await response.body?.cancel();
		throw new Error(
			`Response too large (${Math.round(contentLength / (1024 * 1024))} MiB, max ${MAX_RESPONSE_BYTES / (1024 * 1024)} MiB).`,
		);
	}
	if (!response.body) return await response.text();
	const decoder = new TextDecoder();
	let totalBytes = 0;
	let text = "";
	for await (const chunk of response.body) {
		totalBytes += chunk.byteLength;
		if (totalBytes > MAX_RESPONSE_BYTES) {
			throw new Error(
				`Response exceeded ${MAX_RESPONSE_BYTES / (1024 * 1024)} MiB limit.`,
			);
		}
		text += decoder.decode(chunk, { stream: true });
	}
	return text + decoder.decode();
}

function countWords(text: string): number {
	let count = 0;
	for (const _ of text.matchAll(/\S+/g)) count += 1;
	return count;
}

function clampText(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	return `${text.slice(0, maxChars).trimEnd()}\n\n… (truncated at ${maxChars} chars)`;
}

export function parseFetchUrlOptions(
	params: unknown,
	signal?: AbortSignal,
): FetchUrlOptions {
	const record = asRecord(params);
	const selector = isString(record?.selector) ? record.selector.trim() : "";
	return {
		url: isString(record?.url) ? record.url : "",
		...(selector ? { selector } : {}),
		...(isBoolean(record?.full) ? { full: record.full } : {}),
		...(isNumber(record?.timeout) ? { timeout: record.timeout } : {}),
		signal,
	};
}

export async function fetchUrl(options: FetchUrlOptions): Promise<FetchUrlResult> {
	const parsedUrl = parseHttpUrl(options.url);
	const timeoutMs = Math.min(120, Math.max(1, options.timeout ?? 30)) * 1000;
	const timeoutSignal = AbortSignal.timeout(timeoutMs);
	const signal = options.signal
		? AbortSignal.any([options.signal, timeoutSignal])
		: timeoutSignal;

	const sendRequest = (userAgent: string) =>
		fetch(parsedUrl.href, {
			headers: {
				Accept: "text/markdown, text/html;q=0.9, application/xhtml+xml;q=0.8, text/plain;q=0.8, */*;q=0.1",
				"Accept-Language": "en-US,en;q=0.9",
				"User-Agent": userAgent,
			},
			redirect: "follow",
			signal,
		});

	let response = await sendRequest(BROWSER_COMPAT_UA);
	if (response.status === 403 && response.headers.get("cf-mitigated") === "challenge") {
		await response.body?.cancel();
		response = await sendRequest("pi-ui");
	}
	const finalUrl = response.url || parsedUrl.href;
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(
			`HTTP ${response.status} ${response.statusText || "Error"} for ${finalUrl}`,
		);
	}

	const contentType = response.headers.get("content-type") ?? "";
	const mediaType = mediaTypeOf(contentType);
	if (!isHtmlMediaType(mediaType) && !isTextMediaType(mediaType)) {
		await response.body?.cancel();
		throw new Error(`Unsupported content type: ${mediaType}`);
	}

	const body = await readResponseText(response);
	const finalDomain =
		finalUrl === parsedUrl.href
			? parsedUrl.host
			: (URL.parse(finalUrl)?.host ?? parsedUrl.host);

	if (isHtmlMediaType(mediaType)) {
		const yoink = await getYoink();
		const parsed = yoink.parse(body, {
			baseUrl: finalUrl,
			contentType: contentType || undefined,
			selector: options.selector,
			full: options.full,
		});
		return {
			url: parsed.url || finalUrl,
			title: parsed.title,
			author: parsed.author,
			description: parsed.description,
			published: parsed.published,
			site: parsed.site,
			domain: parsed.domain || finalDomain,
			language: parsed.language,
			wordCount: parsed.wordCount,
			content: parsed.content,
		};
	}

	return {
		url: finalUrl,
		title: "",
		author: "",
		description: "",
		published: "",
		site: "",
		domain: finalDomain,
		language: "",
		wordCount: countWords(body),
		content: body,
	};
}

export function formatFetchUrlText(result: FetchUrlResult): string {
	const headerLines: string[] = [];
	if (result.title) headerLines.push(`# ${result.title}`);
	const meta: string[] = [result.url];
	if (result.author) meta.push(`by ${result.author}`);
	if (result.published) meta.push(result.published);
	headerLines.push(meta.join(" | "));
	const body = clampText(result.content, MAX_TEXT_CHARS);
	return body ? `${headerLines.join("\n")}\n\n${body}` : headerLines.join("\n");
}

export function createFetchUrlToolDefinition(): ToolDefinition<
	typeof fetchUrlToolParameters
> {
	return {
		name: fetchUrlToolName,
		label: "Fetch URL",
		promptSnippet: "Fetch a web page as clean Markdown with metadata",
		description: fetchUrlToolDescription,
		parameters: fetchUrlToolParameters,
		outputSchema: fetchUrlOutputSchema,
		async execute(_toolCallId, params, signal) {
			const result = await fetchUrl(parseFetchUrlOptions(params, signal));
			return {
				content: [{ type: "text", text: formatFetchUrlText(result) }],
				structuredContent: result,
				details: {},
			};
		},
	};
}

/** Built-in web page fetcher backed by @hyperpuncher/yoink WASM. */
export function fetchUrlExtension(pi: ExtensionAPI) {
	pi.registerTool(createFetchUrlToolDefinition());
}
