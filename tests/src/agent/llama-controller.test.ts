import { test } from "bun:test";

import { LlamaController } from "#src/agent/llama-controller.ts";
import { AppStore } from "#src/state/app-store.ts";
import { assertEquals } from "#testing/assertions";

test("unload accepts the router's forced-exit status", async () => {
	let unloaded = false;
	const refreshCalls: Array<{ providers?: string[]; allowNetwork?: boolean }> = [];
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === "/models/unload") {
				unloaded = true;
				return Response.json({ success: true });
			}
			if (path === "/models") {
				return Response.json({
					data: [
						{
							id: "qwen",
							status: unloaded
								? { value: "unloaded", failed: true, exit_code: 1 }
								: { value: "loaded" },
						},
					],
				});
			}
			return new Response(null, { status: 404 });
		},
	});
	const serverUrl = `http://127.0.0.1:${server.port}`;
	const runtime = {
		services: {
			modelRuntime: {
				getAuth: () =>
					Promise.resolve({ auth: { apiKey: "local", baseUrl: serverUrl } }),
				refresh: (options?: { providers?: string[]; allowNetwork?: boolean }) => {
					refreshCalls.push({
						providers: options?.providers,
						allowNetwork: options?.allowNetwork,
					});
					return Promise.resolve({ aborted: false, errors: new Map() });
				},
			},
		},
	};
	const state = new AppStore();
	state.setLlamaDialog({
		models: [{ id: "qwen", status: "loaded" }],
		serverUrl,
	});
	const controller = new LlamaController(
		() => runtime,
		state,
		() => {},
	);

	try {
		assertEquals(controller.toggle("qwen"), true);
		await waitUntil(() => state.llamaDialog?.status === "Unloaded qwen.");
		assertEquals(state.llamaDialog?.error, undefined);
		assertEquals(state.llamaDialog?.models[0]?.status, "unloaded");
		assertEquals(refreshCalls, [{ providers: ["llama.cpp"], allowNetwork: true }]);
	} finally {
		controller.dispose();
		await server.stop();
	}
});

test("open classifies, labels, and orders llama.cpp router models", async () => {
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			if (new URL(request.url).pathname === "/models") {
				return Response.json({
					data: [
						{
							id: "org/draft:q4",
							source: "cache",
							status: { value: "unloaded" },
						},
						{
							id: "org/other:q4",
							source: "cache",
							status: { value: "loaded" },
						},
						{
							id: "my-preset",
							source: "preset",
							status: {
								value: "unloaded",
								args: ["--hf-repo-draft", "org/draft:q4"],
							},
						},
					],
				});
			}
			return new Response(null, { status: 404 });
		},
	});
	const serverUrl = `http://127.0.0.1:${server.port}`;
	const runtime = {
		services: {
			modelRuntime: {
				getAuth: () =>
					Promise.resolve({ auth: { apiKey: "local", baseUrl: serverUrl } }),
				refresh: () => Promise.resolve({ aborted: false, errors: new Map() }),
			},
		},
	};
	const state = new AppStore();
	const controller = new LlamaController(
		() => runtime,
		state,
		() => {},
	);

	try {
		controller.open();
		await waitUntil(() => (state.llamaDialog?.models.length ?? 0) === 3);
		assertEquals(state.llamaDialog?.models, [
			{ id: "org/other:q4", status: "loaded", label: "hf cache" },
			{ id: "my-preset", status: "unloaded", label: "preset" },
			{
				id: "org/draft:q4",
				status: "unloaded",
				label: "hf cache · draft for my-preset",
			},
		]);
	} finally {
		controller.dispose();
		await server.stop();
	}
});

async function waitUntil(predicate: () => boolean): Promise<void> {
	const deadline = Date.now() + 2_000;
	while (!predicate()) {
		if (Date.now() >= deadline)
			throw new Error("Timed out waiting for llama operation");
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}
