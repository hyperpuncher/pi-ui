import { test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";

import {
	createAgentSessionFromServices,
	createAgentSessionRuntime,
	createAgentSessionServices,
	SessionManager,
} from "@earendil-works/pi-coding-agent";

import { assertSessionCwdExists } from "#pi/core/session-cwd.js";
import {
	RuntimeController,
	type RuntimeControllerDependencies,
} from "#src/agent/runtime-controller.ts";
import { AppStore } from "#src/state/app-store.ts";
import { assertEquals } from "#testing/assertions";
import { makeTempDir } from "#testing/temp";

const fixtureSource = `
export default function (pi) {
  pi.on("session_start", (_event, ctx) => {
    const entry = ctx.sessionManager.getBranch().findLast(e => e.type === "custom" && e.customType === "fixture-status");
    ctx.ui.setStatus("fixture", entry?.data === true ? "running" : undefined);
  });
  pi.registerCommand("ui-status", {
    handler: async (_args, ctx) => {
      pi.appendEntry("fixture-status", true);
      ctx.ui.setStatus("fixture", "running");
      ctx.ui.notify("status on", "info");
    },
  });
  pi.registerCommand("ui-error", {
    handler: async () => { throw new Error("fixture failed"); },
  });
  pi.registerCommand("ui-fixture", {
    description: "Exercise pi-ui extension UI compatibility",
    handler: async (_args, ctx) => {
      ctx.ui.setStatus("fixture", "running");
      ctx.ui.setWidget("fixture", ["extension widget"], { placement: "belowEditor" });
      ctx.ui.setWorkingMessage("fixture working");
      ctx.ui.setWorkingIndicator({ frames: ["*"] });
      ctx.ui.setTitle("fixture title");
      ctx.ui.pasteToEditor(" + extension");

      const selected = await ctx.ui.select("Select", ["one", "two"]);
      const confirmed = await ctx.ui.confirm("Confirm", "Continue?");
      const input = await ctx.ui.input("Input", "value");
      const edited = await ctx.ui.editor("Editor", "prefill");

      ctx.ui.notify(
        [selected, confirmed, input, edited, ctx.ui.getEditorText()].join("|"),
        "info",
      );
      ctx.ui.setStatus("fixture", undefined);
      ctx.ui.setWidget("fixture", undefined);
      ctx.ui.setWorkingMessage(undefined);
      ctx.ui.setWorkingIndicator(undefined);
      ctx.ui.setTitle("pi-ui");
    },
  });
}
`;

test("a discovered pi extension uses the web UI bridge end to end", async () => {
	const root = await makeTempDir();
	const agentDir = `${root}/agent`;
	const cwd = `${root}/workspace`;
	await mkdir(`${agentDir}/extensions`, { recursive: true });
	await mkdir(cwd);
	await Bun.write(`${agentDir}/extensions/ui-fixture.js`, fixtureSource);

	const store = new AppStore();
	let controller: RuntimeController | undefined;
	try {
		controller = await RuntimeController.prepare(store, cwd, {
			dependencies: dependencies(agentDir),
		});
		controller.activate();
		store.setPromptEditorText("browser draft");
		assertEquals(
			store.slashCommands.find((command) => command.name === "ui-fixture"),
			{
				name: "ui-fixture",
				description: "Exercise pi-ui extension UI compatibility",
				source: "extension",
			},
		);

		const command = controller.prompt("/ui-fixture");
		await waitForDialog(store, "select");
		assertEquals(store.documentTitle, "fixture title");
		assertEquals(store.promptEditorText, "browser draft + extension");
		assertEquals(store.extensionStatuses, [{ key: "fixture", text: "running" }]);
		assertEquals(store.extensionWidgets[0]?.lines, ["extension widget"]);
		assertEquals(store.extensionWorkingMessage, "fixture working");

		respond(controller, store, "two");
		await waitForDialog(store, "confirm");
		respond(controller, store, "confirm");
		await waitForDialog(store, "input");
		respond(controller, store, "typed");
		await waitForDialog(store, "editor");
		respond(controller, store, "edited");

		assertEquals(await command, true);
		assertEquals(store.extensionDialog, undefined);
		assertEquals(store.extensionStatuses, []);
		assertEquals(store.extensionWidgets, []);
		assertEquals(store.extensionWorkingMessage, undefined);
		assertEquals(store.documentTitle, "pi-ui");
		assertEquals(
			store.messages.at(-1)?.text,
			"two|true|typed|edited|browser draft + extension",
		);

		await controller.prompt("/ui-status");
		assertEquals(await controller.reload(), true);
		assertEquals(store.extensionStatuses, [{ key: "fixture", text: "running" }]);
		await controller.prompt("/ui-status");
		assertEquals(store.messages.at(-1)?.text, "status on");
		await controller.prompt("/ui-error");
		assertEquals(
			store.messages.at(-1)?.text,
			"Extension command:ui-error: fixture failed",
		);
	} finally {
		await controller?.dispose();
		await rm(root, { recursive: true });
	}
});

test("new session starts its extensions only once", async () => {
	const root = await makeTempDir();
	const agentDir = `${root}/agent`;
	const cwd = `${root}/workspace`;
	await mkdir(`${agentDir}/extensions`, { recursive: true });
	await mkdir(cwd);
	await Bun.write(
		`${agentDir}/extensions/startup.js`,
		`export default function (pi) {
	pi.on("session_start", () => pi.appendEntry("fixture-start"));
	pi.registerCommand("startup-count", {
		handler: (_args, ctx) => ctx.ui.notify(String(ctx.sessionManager.getEntries()
			.filter(entry => entry.type === "custom" && entry.customType === "fixture-start").length)),
	});
}`,
	);

	const store = new AppStore();
	let controller: RuntimeController | undefined;
	try {
		controller = await RuntimeController.create(store, cwd, {
			dependencies: {
				...dependencies(agentDir),
				createSessionManager: (cwd) =>
					SessionManager.create(cwd, `${root}/sessions`),
			},
		});
		assertEquals(await controller.newSession(), { status: "success" });
		assertEquals(await controller.prompt("/startup-count"), true);
		assertEquals(store.messages.at(-1)?.text, "1");
	} finally {
		await controller?.dispose();
		await rm(root, { recursive: true });
	}
});

function dependencies(agentDir: string): RuntimeControllerDependencies {
	return {
		createRuntime: (_factory, options) =>
			createAgentSessionRuntime(
				async ({ cwd, sessionManager, sessionStartEvent }) => {
					const services = await createAgentSessionServices({
						cwd,
						agentDir,
						resourceLoaderOptions: {
							noSkills: true,
							noPromptTemplates: true,
							noThemes: true,
						},
					});
					const session = await createAgentSessionFromServices({
						services,
						sessionManager,
						sessionStartEvent,
					});
					return { ...session, services, diagnostics: services.diagnostics };
				},
				options,
			),
		prepareSessions: () => Promise.resolve({ ok: true, sessions: [] }),
		createSessionManager: (cwd) => SessionManager.inMemory(cwd),
		createMemorySessionManager: (cwd) => SessionManager.inMemory(cwd),
		forkSessionManager: (...args) => SessionManager.forkFrom(...args),
		openSessionManager: () => SessionManager.inMemory(),
		assertSessionCwdExists,
		moveToTrash: () => Promise.resolve(),
		shareSession: () =>
			Promise.resolve({
				shareUrl: "https://pi.dev/session/#fixture",
				gistUrl: "https://gist.github.com/fixture",
			}),
		getAgentDir: () => agentDir,
	};
}

async function waitForDialog(
	store: AppStore,
	kind: "select" | "confirm" | "input" | "editor",
): Promise<void> {
	for (let attempt = 0; attempt < 1_000; attempt += 1) {
		if (store.extensionDialog?.kind === kind) return;
		await new Promise((resolve) => setTimeout(resolve, 1));
	}
	throw new Error(`extension dialog ${kind} did not open`);
}

function respond(controller: RuntimeController, store: AppStore, value: string): void {
	const id = store.extensionDialog?.id;
	if (!id) throw new Error("extension dialog is not open");
	assertEquals(controller.extensionUi.respond(id, value, false), true);
}
