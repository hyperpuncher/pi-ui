import { afterAll, beforeAll, expect, test } from "bun:test";

import { createAntigravityReplayBridge } from "#src/agent/antigravity/extension.ts";
import { startPiUiMcpServer } from "#src/agent/antigravity/mcp-server.ts";
import {
	createFetchUrlToolDefinition,
	fetchUrl,
	fetchUrlToolName,
} from "#src/agent/fetch-url-extension.ts";
import { createExtensionFactories } from "#src/agent/runtime-controller.ts";
import { defaultToolsConfig } from "#src/config-schema.ts";

let server: ReturnType<typeof Bun.serve>;
let baseUrl: string;

beforeAll(() => {
	server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			const url = new URL(request.url);
			if (url.pathname === "/article") {
				return new Response(
					`<!doctype html>
<html lang="en">
<head>
	<title>Yoink Test Article</title>
	<meta name="author" content="Ada Lovelace">
</head>
<body>
	<nav>Skip navigation</nav>
	<main>
		<article>
			<h1>Yoink Test Article</h1>
			<p class="lead">First paragraph with <a href="/docs">relative link</a>.</p>
			<p class="extra">Second paragraph details.</p>
		</article>
	</main>
	<footer>Footer noise</footer>
</body>
</html>`,
					{ headers: { "content-type": "text/html; charset=utf-8" } },
				);
			}
			if (url.pathname === "/markdown") {
				return new Response("# Direct Markdown\n\nPassed through cleanly.", {
					headers: { "content-type": "text/markdown; charset=utf-8" },
				});
			}
			if (url.pathname === "/binary") {
				return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
					headers: { "content-type": "image/png" },
				});
			}
			if (url.pathname === "/cf-challenge") {
				if (request.headers.get("user-agent") !== "pi-ui") {
					return new Response("challenge", {
						status: 403,
						headers: { "cf-mitigated": "challenge" },
					});
				}
				return new Response("# Retried OK", {
					headers: { "content-type": "text/markdown" },
				});
			}
			return new Response("Not Found", { status: 404, statusText: "Not Found" });
		},
	});
	baseUrl = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
	void server.stop(true);
});

test("fetch_url extracts structured metadata, clean Markdown, CSS selectors, and text/markdown passthrough", async () => {
	const tool = createFetchUrlToolDefinition();
	const res = await tool.execute(
		"call-1",
		{ url: `${baseUrl}/article` },
		undefined,
		undefined,
		{} as never,
	);
	expect(res.structuredContent).toMatchObject({
		title: "Yoink Test Article",
		author: "Ada Lovelace",
		domain: new URL(baseUrl).host,
	});
	const content = (res.structuredContent as { content: string; wordCount: number })
		.content;
	expect(content).toContain(`(${baseUrl}/docs)`);
	expect(content).not.toContain("Skip navigation");

	const selected = await fetchUrl({
		url: `${baseUrl}/article`,
		selector: "p.extra",
	});
	expect(selected.content).toContain("Second paragraph details.");
	expect(selected.content).not.toContain("First paragraph");

	const md = await fetchUrl({ url: `${baseUrl}/markdown` });
	expect(md.content).toBe("# Direct Markdown\n\nPassed through cleanly.");
	expect(md.domain).toBe(new URL(baseUrl).host);
});

test("fetchUrl rejects invalid/credentialed URLs, HTTP errors, binary responses, and retries cf-mitigated challenges", async () => {
	await expect(fetchUrl({ url: "file:///etc/passwd" })).rejects.toThrow(
		"Unsupported URL protocol",
	);
	await expect(fetchUrl({ url: "https://user:pass@example.com" })).rejects.toThrow(
		"URL must not include credentials",
	);
	await expect(fetchUrl({ url: `${baseUrl}/missing` })).rejects.toThrow("HTTP 404");
	await expect(fetchUrl({ url: `${baseUrl}/binary` })).rejects.toThrow(
		"Unsupported content type: image/png",
	);
	const retried = await fetchUrl({ url: `${baseUrl}/cf-challenge` });
	expect(retried.content).toBe("# Retried OK");
});

test("tools config gates extension factories and pi-ui MCP server tools", async () => {
	const replay = createAntigravityReplayBridge();
	const enabled = createExtensionFactories(replay, defaultToolsConfig);
	const allNames = enabled.map((entry) =>
		typeof entry === "function" ? entry.name : entry.name,
	);
	expect(allNames).toContain("fetch-url");
	expect(allNames).toContain("codemode");
	expect(allNames).toContain("mcp");

	const codemodeEntry = enabled.find(
		(entry) => typeof entry !== "function" && entry.name === "codemode",
	);
	let codemodeDefaultActive: boolean | undefined;
	if (codemodeEntry && typeof codemodeEntry !== "function") {
		await codemodeEntry.factory({
			registerTool(tool: { defaultActive?: boolean }) {
				codemodeDefaultActive = tool.defaultActive;
			},
			on() {},
		} as never);
	}
	expect(codemodeDefaultActive).toBe(true);

	const disabled = createExtensionFactories(replay, {
		codemode: false,
		fetchUrl: false,
		mcp: false,
		renderHtml: false,
	});
	expect(disabled.length).toBe(4);

	const mcp = startPiUiMcpServer(
		() => process.cwd(),
		() => undefined,
		undefined,
		{
			codemode: false,
			fetchUrl: true,
			mcp: true,
			renderHtml: false,
		},
	);
	try {
		const post = (body: unknown) =>
			fetch(mcp.url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			}).then((r) => r.json());

		const listed = (await post({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/list",
		})) as { result: { tools: Array<{ name: string }> } };
		expect(listed.result.tools.map((t) => t.name)).toEqual([fetchUrlToolName]);

		const called = (await post({
			jsonrpc: "2.0",
			id: 2,
			method: "tools/call",
			params: { name: fetchUrlToolName, arguments: { url: `${baseUrl}/article` } },
		})) as { result: { content: Array<{ text: string }> } };
		expect(called.result.content[0]?.text).toContain("# Yoink Test Article");

		const blocked = (await post({
			jsonrpc: "2.0",
			id: 3,
			method: "tools/call",
			params: { name: "render_html", arguments: { title: "x", path: "x.html" } },
		})) as { result: { isError?: boolean } };
		expect(blocked.result.isError).toBe(true);
	} finally {
		mcp.stop();
	}
});
