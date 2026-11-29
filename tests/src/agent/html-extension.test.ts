import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";

import type {
	ExtensionAPI,
	ExtensionToolContext,
	ToolDefinition,
	ToolResultEvent,
} from "@earendil-works/pi-coding-agent";

import {
	findViewportHeightUnit,
	htmlExtension,
	htmlPageEntryType,
	htmlToolName,
} from "#src/agent/html-extension.ts";
import { toolPage } from "#src/agent/tool-presentation.ts";
import { makeTempDir } from "#testing/temp";

test("viewport height units in styles are reported", () => {
	expect(findViewportHeightUnit("<style>.chart { height: 60vh; }</style>")).toBe(
		"60vh",
	);
	expect(findViewportHeightUnit('<div style="min-height: 50dvh"></div>')).toBe("50dvh");
	expect(findViewportHeightUnit("<div style='height:.5vh'></div>")).toBe(".5vh");
	expect(findViewportHeightUnit("<div style=height:40svh></div>")).toBe("40svh");
});

test("sizes that are not viewport heights pass", () => {
	expect(
		findViewportHeightUnit("<style>.x { height: 240px; }</style>"),
	).toBeUndefined();
	expect(
		findViewportHeightUnit("<!-- <style>.x { height: 60vh; }</style> -->"),
	).toBeUndefined();
	expect(
		findViewportHeightUnit('<img src="data:image/png;base64,60vh" alt="">'),
	).toBeUndefined();
	expect(findViewportHeightUnit('<p data-size="60vh">x</p>')).toBeUndefined();
	expect(findViewportHeightUnit("<p>60vh</p>")).toBeUndefined();
});

type ToolResultHandler = (event: ToolResultEvent) => void;

test("nested render_html calls persist a custom page entry", () => {
	let onToolResult: ToolResultHandler | undefined;
	const entries: Array<{
		customType: string;
		data?: { title: string; html: string };
	}> = [];
	const pi = {
		registerTool() {},
		on(event: string, handler: ToolResultHandler) {
			if (event === "tool_result") onToolResult = handler;
		},
		appendEntry(customType: string, data?: { title: string; html: string }) {
			entries.push({ customType, data });
		},
	};
	htmlExtension(pi as unknown as ExtensionAPI);
	expect(onToolResult).toBeDefined();

	const makeEvent = (overrides: Partial<ToolResultEvent>): ToolResultEvent =>
		({
			type: "tool_result",
			toolCallId: "call-1",
			toolName: htmlToolName,
			input: { title: "Direct", html: "<p>direct</p>" },
			content: [],
			isError: false,
			...overrides,
		}) as ToolResultEvent;

	// Top-level call: persisted in toolCall arguments, not duplicated as custom entry.
	onToolResult!(makeEvent({}));
	// Failed nested call: ignored.
	onToolResult!(
		makeEvent({
			toolCallId: "call-2/1",
			parentToolCallId: "call-2",
			input: { title: "Broken", html: "<p>broken</p>" },
			isError: true,
		}),
	);
	// Successful nested call: persisted as custom entry.
	onToolResult!(
		makeEvent({
			toolCallId: "call-2/2",
			parentToolCallId: "call-2",
			input: { title: "From codemode", html: "<p>hello</p>" },
		}),
	);

	// Successful nested path call: persisted from result details.
	onToolResult!(
		makeEvent({
			toolCallId: "call-2/3",
			parentToolCallId: "call-2",
			input: { title: "From file", path: "/tmp/demo.html" },
			details: { title: "From file", html: "<p>file</p>" },
		}),
	);

	expect(entries).toEqual([
		{
			customType: htmlPageEntryType,
			data: { title: "From codemode", html: "<p>hello</p>" },
		},
		{
			customType: htmlPageEntryType,
			data: { title: "From file", html: "<p>file</p>" },
		},
	]);
});

test("render_html reads HTML from a workspace-relative or absolute path", async () => {
	let registered: ToolDefinition | undefined;
	const pi = {
		registerTool(tool: ToolDefinition) {
			registered = tool;
		},
		on() {},
		appendEntry() {},
	};
	htmlExtension(pi as unknown as ExtensionAPI);
	expect(registered).toBeDefined();

	const dir = await makeTempDir();
	const ctx = { cwd: dir } as ExtensionToolContext;
	try {
		await Bun.write(`${dir}/demo.html`, "<h1>hello</h1>");
		const result = await registered!.execute(
			"call-1",
			{ title: "Demo", path: "demo.html" },
			undefined,
			undefined,
			ctx,
		);
		expect(result.details).toEqual({ title: "Demo", html: "<h1>hello</h1>" });
		expect(
			toolPage(htmlToolName, { title: "Demo", path: "demo.html" }, false, result),
		).toEqual({ title: "Demo", html: "<h1>hello</h1>" });

		await expect(
			registered!.execute(
				"call-2",
				{ title: "Both", html: "<p>a</p>", path: "demo.html" },
				undefined,
				undefined,
				ctx,
			),
		).rejects.toThrow("Pass exactly one of html or path.");

		await expect(
			registered!.execute(
				"call-3",
				{ title: "Missing", path: "missing.html" },
				undefined,
				undefined,
				ctx,
			),
		).rejects.toThrow("HTML file not found: missing.html");
	} finally {
		await rm(dir, { recursive: true });
	}
});
