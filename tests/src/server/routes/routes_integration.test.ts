import { test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

import { RuntimeController } from "#src/agent/runtime-controller.ts";
import { notifySessionDone } from "#src/browser-notifications.ts";
import { compressResponse } from "#src/server/compression.ts";
import { DatastarClientHub } from "#src/server/datastar-client-hub.ts";
import { HtmlPageStore } from "#src/server/html-page-store.ts";
import { executeRoute } from "#src/server/route.ts";
import { appRoutes } from "#src/server/routes.ts";
import type { RouteContext } from "#src/server/routes/context.ts";
import {
	endpoints,
	filePreviewUrl,
	filesPreviewBase,
} from "#src/server/routes/endpoints.ts";
import { fileRoutes } from "#src/server/routes/files.ts";
import { SessionImageStore } from "#src/server/session-image-store.ts";
import { TransferredFileStore } from "#src/server/transferred-files.ts";
import { AppStore } from "#src/state/app-store.ts";
import icons from "#src/ui/icons.json";
import { UiRenderer } from "#src/ui/ui-renderer.ts";
import { outputCommand } from "#src/utils/command.ts";
import type { JsonObject } from "#src/utils/type-guards.ts";
import {
	assertEquals,
	assertStringExcludes,
	assertStringIncludes,
} from "#testing/assertions";
import { makeTempDir, makeTempFile } from "#testing/temp";

test("remote clients get download rather than access to the server's file manager", async () => {
	const context = fakeContext();
	context.clientAddress = "192.168.1.2";
	const router = createRouter(context);
	const available = await router.fetch(
		new Request(`http://localhost${endpoints.workspaceFileReveal}`),
	);
	assertEquals(await available.json(), { available: false });
	const reveal = await router.fetch(
		new Request(`http://localhost${endpoints.workspaceFileReveal}`, {
			method: "POST",
			headers: { origin: "http://localhost", "content-type": "application/json" },
			body: JSON.stringify({ path: "README.md" }),
		}),
	);
	assertEquals(reveal.status, 403);
});

test("page assets use the current immutable content version", async () => {
	const context = fakeContext();
	context.renderer = new UiRenderer(context.store, new DatastarClientHub());
	const response = await createRouter(context).fetch(new Request("http://localhost/"));
	const html = await response.text();
	assertEquals(response.headers.get("cache-control"), "no-store");
	assertStringIncludes(
		html,
		'name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"',
	);
	assertStringIncludes(html, `/static/${context.appVersion}/app.css`);
	assertStringIncludes(html, `/static/${context.appVersion}/manifest.webmanifest`);
	assertStringIncludes(html, `/static/${context.appVersion}/icon-180.png`);
	assertStringIncludes(html, `appVersion=${context.appVersion}`);
	assertStringIncludes(html, " data-keybind-hints ");
	assertStringExcludes(html, " data-minimal-mode ");

	context.store.keybindHints = false;
	context.store.minimalMode = true;
	context.store.toolOutputHidden = true;
	context.store.toolbarHidden = true;
	const hiddenHintsPage = await createRouter(context).fetch(
		new Request("http://localhost/"),
	);
	const quietPageHtml = await hiddenHintsPage.text();
	assertStringExcludes(quietPageHtml, " data-keybind-hints ");
	assertStringIncludes(quietPageHtml, " data-minimal-mode ");
	assertStringIncludes(quietPageHtml, " data-toolbar-hidden ");
});

test("stale main streams reload the page before connecting", async () => {
	let connected = false;
	const context = fakeContext({
		renderer: uiRendererStub({
			createStream: () => {
				connected = true;
				return new Response("stream");
			},
		}),
	});
	const router = createRouter(context);
	const stale = await router.fetch(
		new Request("http://localhost/stream?appVersion=old"),
	);
	assertEquals(stale.headers.get("content-type"), "text/javascript; charset=utf-8");
	assertEquals(await stale.text(), "location.reload();");
	assertEquals(connected, false);

	const current = await router.fetch(
		new Request(`http://localhost/stream?appVersion=${context.appVersion}`),
	);
	assertEquals(await current.text(), "stream");
	assertEquals(connected, true);
});

test("notification stream stays independent of the main UI stream", async () => {
	const context = fakeContext();
	const controller = new AbortController();
	const response = await createRouter(context).fetch(
		new Request(`http://localhost${endpoints.notificationsStream}`, {
			signal: controller.signal,
		}),
	);
	assertEquals(context.notificationClients.clientCount, 1);
	notifySessionDone(context.notificationClients, { workspace: "project" });
	controller.abort();
	assertStringIncludes(await response.text(), "notifications.show");
	assertEquals(context.notificationClients.clientCount, 0);
});

test("session favicons use workspace assets and fall back to a folder", async () => {
	const workspace = await makeTempDir();
	try {
		await mkdir(`${workspace}/public`);
		await Bun.write(`${workspace}/public/favicon.png`, new Uint8Array([1, 2, 3]));
		const context = fakeContext();
		context.store.setSessionCatalog([
			{
				path: "/sessions/one.jsonl",
				cwd: workspace,
				title: "One",
				messageCount: 1,
				modified: "Now",
			},
		]);
		const router = createRouter(context);

		const favicon = await router.fetch(
			new Request(
				`http://localhost/sessions/favicon?cwd=${encodeURIComponent(workspace)}`,
			),
		);
		assertEquals(favicon.headers.get("content-type"), "image/png");
		assertEquals(
			new Uint8Array(await favicon.arrayBuffer()),
			new Uint8Array([1, 2, 3]),
		);

		await rm(`${workspace}/public/favicon.png`);
		for (const directory of ["site", "site/public", "site/static"]) {
			await mkdir(`${workspace}/${directory}`, { recursive: true });
			const path = `${workspace}/${directory}/favicon.svg`;
			await Bun.write(path, `<svg>${directory}</svg>`);
			const response = await router.fetch(
				new Request(
					`http://localhost/sessions/favicon?cwd=${encodeURIComponent(workspace)}`,
				),
			);
			assertEquals(response.headers.get("content-type"), "image/svg+xml");
			assertEquals(await response.text(), `<svg>${directory}</svg>`);
			await rm(path);
		}

		const fallback = await router.fetch(
			new Request("http://localhost/sessions/favicon?cwd=unknown"),
		);
		assertEquals(
			fallback.headers.get("content-type"),
			"image/svg+xml; charset=utf-8",
		);
		assertStringIncludes(await fallback.text(), icons.folder);

		const downloads = await router.fetch(
			new Request("http://localhost/sessions/favicon?cwd=%7E%2FDownloads"),
		);
		assertEquals(
			downloads.headers.get("content-type"),
			"image/svg+xml; charset=utf-8",
		);
		assertStringIncludes(await downloads.text(), icons["folder-down"]);
	} finally {
		await rm(workspace, { recursive: true });
	}
});

test("previous session shortcut resumes the backend-tracked session", async () => {
	const resumed: string[] = [];
	const context = fakeContext({
		host: fakeHost({
			resumeSession: (path) => {
				resumed.push(path);
				return Promise.resolve({ status: "success" });
			},
		}),
	});
	const router = createRouter(context);

	const empty = await router.fetch(
		new Request("http://localhost/sessions/previous", { method: "POST" }),
	);
	assertEquals(empty.status, 204);
	assertEquals(resumed, []);

	context.store.setPreviousSessionPath("/sessions/previous.jsonl");
	const response = await router.fetch(
		new Request("http://localhost/sessions/previous", { method: "POST" }),
	);
	assertEquals(response.status, 204);
	assertEquals(resumed, ["/sessions/previous.jsonl"]);
});

test("history commands update backend state and return no HTML", async () => {
	const context = fakeContext();
	context.store.replaceMessages(
		Array.from({ length: 180 }, (_, index) => ({
			role: "user" as const,
			text: `message ${index}`,
			timestamp: new Date(0),
		})),
	);
	const router = createRouter(context);
	for (let page = 0; page < 3; page++) {
		const response = await router.fetch(
			new Request("http://localhost/messages/older", { method: "POST" }),
		);
		assertEquals(response.status, 204);
		assertEquals(await response.text(), "");
	}
	assertEquals(context.store.messages.length, 120);
	while (context.store.hasOlderMessages) context.store.loadOlderMessages();
	const empty = await router.fetch(
		new Request("http://localhost/messages/older", { method: "POST" }),
	);
	assertEquals(empty.status, 204);
	assertEquals(context.store.messages.length, 180);
});

test("older sessions expand backend-owned sidebar state", async () => {
	const context = fakeContext();
	context.store.setSessionCatalog(
		Array.from({ length: 51 }, (_, index) => ({
			path: `/sessions/${index + 1}.jsonl`,
			cwd: "/workspace",
			title: `Session ${index + 1}`,
			messageCount: 1,
			modified: "Today",
		})),
	);
	assertEquals(context.store.sessions.length, 30);

	const response = await createRouter(context).fetch(
		new Request("http://localhost/sessions/more", { method: "POST" }),
	);

	assertEquals(response.status, 200);
	assertEquals(context.store.sessions.length, 51);
	assertEquals(context.store.sessionsHasMore, false);
});

test("session images serve full bytes and display-sized thumbnails", async () => {
	const context = fakeContext();
	const full = await new Bun.Image(
		Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
			"base64",
		),
	)
		.resize(1600, 1200)
		.png()
		.bytes();
	const url = context.resources.sessionImages.register({
		data: Buffer.from(full).toString("base64"),
		mimeType: "image/png",
	});
	const router = createRouter(context);
	const response = await router.fetch(new Request(`http://localhost${url}`));
	assertEquals(response.status, 200);
	assertEquals(response.headers.get("content-type"), "image/png");
	assertEquals((await response.bytes()).length, full.length);
	const thumbnail = await router.fetch(new Request(`http://localhost${url}&thumb=1`));
	assertEquals(thumbnail.status, 200);
	assertEquals(thumbnail.headers.get("content-type"), "image/webp");
	const metadata = await new Bun.Image(await thumbnail.bytes()).metadata();
	assertEquals(metadata.width, 768);
	assertEquals(metadata.height, 576);
});

test("agent pages are served with an opaque-origin sandbox and restricted connections", async () => {
	const context = fakeContext();
	const url = context.resources.htmlPages.register("<!DOCTYPE html><h1>Chart</h1>");
	const router = createRouter(context);
	const response = await router.fetch(new Request(`http://localhost${url}`));
	assertEquals(response.status, 200);
	const policy = response.headers.get("content-security-policy") ?? "";
	assertStringIncludes(policy, "sandbox allow-scripts allow-forms;");
	assertStringIncludes(policy, "connect-src 'none'");
	assertStringIncludes(policy, "form-action 'none'");
	assertEquals(policy.includes("allow-same-origin"), false);
	const body = await response.text();
	assertEquals(body.match(/<!doctype/gi)?.length, 1);
	assertStringIncludes(body, 'name="viewport"');
	assertStringIncludes(body, "<h1>Chart</h1>");
	const missing = await router.fetch(
		new Request("http://localhost/sessions/page?id=nope"),
	);
	assertEquals(missing.status, 404);
});

test("file search uses current workspace and escapes Datastar fragments", async () => {
	const firstWorkspace = await makeTempDir();
	const secondWorkspace = await makeTempDir();
	try {
		await Bun.write(`${firstWorkspace}/first.txt`, "");
		await Bun.write(`${secondWorkspace}/<unsafe>.txt`, "");
		const context = fakeContext();
		context.store.setWorkspacePath(firstWorkspace);
		const router = createRouter(context);
		const first = await router.fetch(
			signalGet("/files/search", { fileQuery: "first" }),
		);
		assertStringIncludes(await first.text(), "first.txt");

		context.store.setWorkspacePath(secondWorkspace);
		const response = await router.fetch(
			signalGet("/files/search", { fileQuery: "unsafe" }),
		);
		assertEquals(response.status, 200);
		assertEquals(response.headers.get("content-type"), "text/event-stream");
		const body = await response.text();
		assertStringIncludes(body, 'id="file-picker-results"');
		assertStringIncludes(body, "&lt;unsafe&gt;.txt");
		assertStringIncludes(body, "datastar-patch-elements");
		assertStringIncludes(body, '"_filePickerOpen":true');

		const empty = await router.fetch(
			signalGet("/files/search", { fileQuery: "definitely-missing" }),
		);
		assertStringIncludes(await empty.text(), '"_filePickerOpen":false');
		assertEquals((await router.fetch(signalGet("/files/search", {}))).status, 400);
		assertEquals(
			(
				await router.fetch(
					new Request("http://localhost/files/search?datastar=%7B"),
				)
			).status,
			400,
		);
	} finally {
		await Promise.all([
			rm(firstWorkspace, { recursive: true }),
			rm(secondWorkspace, { recursive: true }),
		]);
	}
});

test("workspace browser creates folders in the browsed directory and rejects invalid names", async () => {
	const workspace = await makeTempDir();
	try {
		await mkdir(`${workspace}/parent`);
		const context = fakeContext();
		context.store.setWorkspacePath(workspace);
		const router = createRouter(context);
		const create = (folderName: string) =>
			router.fetch(
				signalRequest("/workspace/create-folder", {
					workspacePath: `${workspace}/parent`,
					folderName,
					showHidden: false,
				}),
			);
		const response = await create("new project");
		assertEquals(response.status, 200);
		assertStringIncludes(await response.text(), `${workspace}/parent/new project`);
		const listing = await router.fetch(
			signalGet("/workspace/browse", {
				workspacePath: `${workspace}/parent`,
				showHidden: false,
			}),
		);
		assertStringIncludes(await listing.text(), "new project");
		assertEquals(context.store.workspacePath, workspace);
		assertStringIncludes(
			await (await create("new project")).text(),
			"already exists",
		);
		for (const name of [
			"",
			"  ",
			".",
			"..",
			"../escape",
			"nested/folder",
			"nested\\folder",
			"bad\0name",
		]) {
			assertStringIncludes(
				await (await create(name)).text(),
				"Enter a folder name without slashes.",
			);
		}
	} finally {
		await rm(workspace, { recursive: true });
	}
});

test("removing a worktree previews ignored paths and keeps its branch", async () => {
	const repository = await makeTempDir();
	const worktrees = await makeTempDir();
	const linked = `${worktrees}/linked`;
	const git = async (cwd: string, ...args: string[]) => {
		const result = await outputCommand("git", {
			cwd,
			args,
			env: {
				GIT_AUTHOR_NAME: "Test",
				GIT_AUTHOR_EMAIL: "test@example.com",
				GIT_COMMITTER_NAME: "Test",
				GIT_COMMITTER_EMAIL: "test@example.com",
			},
		});
		assertEquals(result.success, true);
	};
	try {
		await git(repository, "init", "-b", "main");
		await Bun.write(`${repository}/.gitignore`, "*.secret\n");
		await git(repository, "add", ".gitignore");
		await git(repository, "commit", "-m", "initial");
		await git(repository, "worktree", "add", "-b", "feature", linked);
		await Bun.write(`${linked}/<private>.secret`, "do not lose\n");

		let running = false;
		const context = fakeContext({
			host: fakeHost({
				hasRunningSessionInWorktree: () => Promise.resolve(running),
			}),
		});
		context.store.setWorkspacePath(repository);
		const router = createRouter(context);
		const preview = await router.fetch(
			signalGet(endpoints.worktreeRemove, { path: linked }),
		);
		const html = await preview.text();
		assertStringIncludes(html, "&lt;private&gt;.secret");
		const revision = /"_worktreeRemoveRevision":"([a-f0-9]+)"/.exec(html)?.[1];
		if (!revision) throw new Error("Missing ignored paths revision");

		await Bun.write(`${linked}/new.secret`, "new\n");
		const stale = await router.fetch(
			signalRequest(endpoints.worktreeRemove, { path: linked, revision }),
		);
		assertStringIncludes(await stale.text(), "Ignored files changed");
		assertEquals(await Bun.file(`${linked}/new.secret`).exists(), true);

		const refreshed = await router.fetch(
			signalGet(endpoints.worktreeRemove, { path: linked }),
		);
		const nextRevision = /"_worktreeRemoveRevision":"([a-f0-9]+)"/.exec(
			await refreshed.text(),
		)?.[1];
		if (!nextRevision) throw new Error("Missing refreshed ignored paths revision");
		running = true;
		const blocked = await router.fetch(
			signalRequest(endpoints.worktreeRemove, {
				path: linked,
				revision: nextRevision,
			}),
		);
		assertStringIncludes(
			await blocked.text(),
			"A session is running in this checkout",
		);
		assertEquals(await Bun.file(`${linked}/new.secret`).exists(), true);
		running = false;
		const removed = await router.fetch(
			signalRequest(endpoints.worktreeRemove, {
				path: linked,
				revision: nextRevision,
			}),
		);
		assertStringIncludes(await removed.text(), '"_worktreeRemovePath":""');
		assertEquals(await Bun.file(`${linked}/new.secret`).exists(), false);
		await git(repository, "show-ref", "--verify", "refs/heads/feature");
	} finally {
		await Promise.all([
			rm(repository, { recursive: true, force: true }),
			rm(worktrees, { recursive: true, force: true }),
		]);
	}
});

test("sessions can be forked in place or to another workspace", async () => {
	const workspace = await makeTempDir();
	let forkedPath: string | undefined;
	let target = "";
	let sourceSession: string | undefined;
	try {
		const context = fakeContext({
			host: fakeHost({
				forkSession: (sessionPath) => {
					forkedPath = sessionPath;
					return Promise.resolve({ status: "success" });
				},
				forkSessionToWorkspace: (workspacePath, sessionPath) => {
					target = workspacePath;
					sourceSession = sessionPath;
					return Promise.resolve({ status: "success" });
				},
			}),
		});
		const forkResponse = await createRouter(context).fetch(
			signalRequest(endpoints.sessionsFork, {
				sessionPath: "/sessions/a.jsonl",
			}),
		);
		assertEquals(forkResponse.status, 204);
		assertEquals(forkedPath, "/sessions/a.jsonl");

		const moveResponse = await createRouter(context).fetch(
			signalRequest(endpoints.sessionsForkToWorkspace, {
				workspacePath: workspace,
				sessionPath: "/sessions/b.jsonl",
			}),
		);
		assertEquals(moveResponse.status, 204);
		assertEquals(target, workspace);
		assertEquals(sourceSession, "/sessions/b.jsonl");
	} finally {
		await rm(workspace, { recursive: true });
	}
});

test("workspace review comments are sent to the current agent session", async () => {
	let prompt = "";
	const context = fakeContext({
		host: fakeHost({
			prompt: (value: string) => {
				prompt = value;
				return Promise.resolve(true);
			},
		}),
	});
	const response = await createRouter(context).fetch(
		signalRequest("/workspace/review/submit", {
			workspaceReviewComments: {
				comments: [
					{
						body: "handle this case",
						endLine: 14,
						endSide: "additions",
						path: "src/example.ts",
						startLine: 12,
						startSide: "additions",
					},
				],
			},
		}),
	);
	assertEquals(response.status, 204);
	assertEquals(
		prompt,
		"address the following review comments:\n\n" +
			"1. src/example.ts:12–14\nhandle this case",
	);
});

test("workspace review comments reject malformed input", async () => {
	const response = await createRouter(fakeContext()).fetch(
		signalRequest("/workspace/review/submit", {
			workspaceReviewComments: { comments: [] },
		}),
	);
	assertEquals(response.status, 400);
});

test("malformed actions return 400 without mutating the transcript", async () => {
	const context = fakeContext();
	const response = await createRouter(context).fetch(
		new Request("http://localhost/prompt", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{",
		}),
	);
	assertEquals(response.status, 400);
	assertEquals(context.store.messages.length, 0);
});

test("host-dependent actions return 503 when runtime is absent", async () => {
	const context = fakeContext();
	context.resources.host = undefined;
	const response = await createRouter(context).fetch(
		signalRequest("/prompt", { prompt: "hello" }),
	);
	assertEquals(response.status, 503);
});

test("streamed file imports detect MIME types, enforce size limits, and feed staged images into prompts", async () => {
	const tempRoot = await makeTempDir({ prefix: "pi-ui-import-route-test-" });
	const transferredFiles = await TransferredFileStore.create({ tempRoot });
	const imageData =
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
	let submitted:
		| {
				text: string;
				options: NonNullable<Parameters<RuntimeController["prompt"]>[1]>;
		  }
		| undefined;
	const host = fakeHost({
		prompt: (
			text: string,
			options: NonNullable<Parameters<RuntimeController["prompt"]>[1]>,
		) => {
			submitted = { text, options };
			return Promise.resolve(true);
		},
	});
	const router = createRouter(fakeContext({ host, transferredFiles }));
	try {
		const oversized = await router.fetch(
			new Request("http://localhost/files/import", {
				method: "POST",
				body: "x",
				headers: {
					"x-file-name": "huge.mp4",
					"content-length": String(100 * 1024 * 1024),
				},
			}),
		);
		assertEquals(oversized.status, 413);
		assertStringIncludes(await oversized.text(), "Use @path for larger local files.");

		const importImage = await router.fetch(
			new Request("http://localhost/files/import", {
				method: "POST",
				body: Uint8Array.fromBase64(imageData),
				headers: { "x-file-name": encodeURIComponent("photo shot.bin") },
			}),
		);
		assertEquals(importImage.status, 200);
		const imported = (await importImage.json()) as {
			path: string;
			mimeType: string | null;
		};
		assertEquals(imported.mimeType, "image/png");
		assertEquals(imported.path.endsWith("-photo-shot.bin"), true);

		const importText = await router.fetch(
			new Request("http://localhost/files/import", {
				method: "POST",
				body: "not an image",
				headers: { "x-file-name": "fake.png" },
			}),
		);
		const importedText = (await importText.json()) as {
			path: string;
			mimeType: string | null;
		};
		assertEquals(importedText.mimeType, null);

		const promptRes = await router.fetch(
			signalRequest("/prompt", {
				prompt: `@${imported.path}\ninspect this`,
				imagePaths: [imported.path],
			}),
		);
		assertEquals(promptRes.status, 204);
		assertEquals(submitted?.text, `@${imported.path}\ninspect this`);
		assertEquals(submitted?.options.images?.length, 1);
		assertEquals(submitted?.options.images?.[0]?.mimeType, "image/webp");
		const metadata = await new Bun.Image(
			Buffer.from(submitted!.options.images![0].data, "base64"),
		).metadata();
		assertEquals(metadata.width, 1);
		assertEquals(metadata.height, 1);

		const unowned = await router.fetch(
			signalRequest("/prompt", { prompt: "inspect", imagePaths: ["/etc/passwd"] }),
		);
		assertEquals(unowned.status, 400);
		assertStringIncludes(await unowned.text(), "Invalid image attachment path.");

		const nonImage = await router.fetch(
			signalRequest("/prompt", {
				prompt: "inspect",
				imagePaths: [importedText.path],
			}),
		);
		assertEquals(nonImage.status, 400);
		assertStringIncludes(
			await nonImage.text(),
			"Prompt attachments must be JPEG, PNG, GIF, WebP, or BMP images.",
		);
	} finally {
		await transferredFiles.dispose();
		await rm(tempRoot, { recursive: true, force: true });
	}
});

test("accepted prompt responses do not contain editor patches", async () => {
	const router = createRouter(fakeContext());
	for (const path of ["/prompt", "/prompt/follow-up"]) {
		const response = await router.fetch(signalRequest(path, { prompt: "hello" }));
		assertEquals(response.status, 204);
		assertEquals(await response.text(), "");
	}
});

test("extension UI tracks the browser editor for synchronous extension reads", async () => {
	const context = fakeContext();
	const response = await createRouter(context).fetch(
		signalRequest("/extensions/ui/editor", { prompt: "current draft" }),
	);

	assertEquals(response.status, 204);
	assertEquals(context.store.promptEditorText, "current draft");
});

test("main stream requires a matching app version", async () => {
	let streamCreated = false;
	const context = fakeContext({
		renderer: uiRendererStub({
			createStream: () => {
				streamCreated = true;
				return new Response();
			},
		}),
	});
	const router = createRouter(context);
	assertEquals(
		(
			await router.fetch(
				new Request(`http://localhost/stream?appVersion=${context.appVersion}`),
			)
		).status,
		200,
	);
	assertEquals(streamCreated, true);
	const stale = await router.fetch(new Request("http://localhost/stream"));
	assertEquals(stale.status, 200);
	assertEquals(await stale.text(), "location.reload();");
});

test("tree navigation state follows mutable host ownership", async () => {
	let resolveNavigation: (value: {
		status: "success";
		editorText: string;
	}) => void = () => {};
	let markStarted: () => void = () => {};
	const navigation = new Promise<{ status: "success"; editorText: string }>(
		(resolve) => (resolveNavigation = resolve),
	);
	const started = new Promise<void>((resolve) => (markStarted = resolve));
	const oldHost = fakeHost({
		navigateTree: (entryId: string) => {
			if (entryId !== "entry") return Promise.resolve({ status: "busy" });
			markStarted();
			return navigation;
		},
	});
	const context = fakeContext({ host: oldHost });
	const router = createRouter(context);
	const first = router.fetch(treeNavigateRequest("entry"));
	await started;
	assertEquals((await router.fetch(treeNavigateRequest("other"))).status, 409);

	context.resources.host = fakeHost({
		navigateTree: () =>
			Promise.resolve({
				status: "success",
				editorText: "replacement",
			}),
	});
	const replacement = await router.fetch(treeNavigateRequest("new"));
	assertEquals(replacement.status, 200);
	assertStringIncludes(await replacement.text(), "replacement");

	resolveNavigation({ status: "success", editorText: "stale" });
	const cancelled = await first;
	assertEquals(cancelled.status, 204);
	const cancelledBody = await cancelled.text();
	assertStringExcludes(cancelledBody, '"prompt"');
});

test("model rows load on demand through the list endpoint", async () => {
	const context = fakeContext();
	context.store.setModels(
		[
			{
				id: "a-deepseek-draft",
				provider: "fixture",
				name: "DeepSeek V4 Draft",
				label: "draft",
				rank: 3,
				configured: true,
				scoped: false,
			},
			{
				id: "deepseek-v4",
				provider: "fixture",
				name: "DeepSeek V4",
				label: "preset",
				rank: 0,
				configured: true,
				scoped: false,
			},
		],
		"fixture/deepseek-v4",
	);
	const response = await createRouter(context).fetch(
		signalGet("/models/list", { modelSearch: "" }),
	);
	const body = await response.text();
	assertStringIncludes(body, 'id="model-option-fixture%2Fdeepseek-v4"');
	assertStringIncludes(body, "fixture • preset");
	assertStringIncludes(body, "data: selector #model-select-options");
	assertStringIncludes(body, "data: mode inner");
	for (const modelSearch of ["fixture", "DeepSeek", "v4", "preset"]) {
		const matched = await createRouter(context).fetch(
			signalGet("/models/list", { modelSearch }),
		);
		const matchedBody = await matched.text();
		assertStringIncludes(matchedBody, 'id="model-option-fixture%2Fdeepseek-v4"');
		if (modelSearch === "DeepSeek") {
			assertEquals(
				matchedBody.indexOf('id="model-option-fixture%2Fdeepseek-v4"') <
					matchedBody.indexOf('id="model-option-fixture%2Fa-deepseek-draft"'),
				true,
			);
		}
	}
	const filtered = await createRouter(context).fetch(
		signalGet("/models/list", { modelSearch: "nomatch-xyz" }),
	);
	const filteredBody = await filtered.text();
	assertStringExcludes(filteredBody, 'id="model-option-');
});

test("file links resolve inside and outside paths to the editor without downloading", async () => {
	const workspace = await makeTempDir();
	const name = "linked ü file.ts";
	const path = `${workspace}/${name}`;
	const outside = await makeTempFile({ suffix: "-linked ü file.ts" });
	await Bun.write(path, "export const value = 1;");
	await Bun.write(outside, "export const value = 1;");
	try {
		const context = fakeContext();
		context.store.setWorkspacePath(workspace);
		for (const [linkedPath, editorPath] of [
			[path, name],
			[outside, outside],
		] as const) {
			const response = await createRouter(context).fetch(
				fileOpenRequest(pathToFileURL(linkedPath).href),
			);
			assertEquals(response.status, 200);
			assertEquals(await response.json(), {
				path: editorPath,
				workspacePath: workspace,
			});
			assertEquals(response.headers.get("content-disposition"), null);
		}
		for (const [linkedPath, editorPath] of [
			[name, name],
			[outside, outside],
		] as const) {
			const response = await createRouter(context).fetch(
				new Request("http://localhost/files/open", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ path: linkedPath }),
				}),
			);
			assertEquals(response.status, 200);
			assertEquals(await response.json(), {
				path: editorPath,
				workspacePath: workspace,
			});
		}
		const existsResponse = await createRouter(context).fetch(
			new Request("http://localhost/files/exists", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ paths: [name, outside, "no-such-file.ts"] }),
			}),
		);
		assertEquals(existsResponse.status, 200);
		assertEquals(await existsResponse.json(), { existing: [name, outside] });
	} finally {
		await rm(workspace, { recursive: true });
		await rm(outside);
	}
});

test("workspace file listing remembers opened file per workspace across reads, renames, and deletes", async () => {
	const alpha = await makeTempDir();
	const beta = await makeTempDir();
	const context = fakeContext();
	const router = createRouter(context);
	const openFile = async () =>
		(
			await jsonBody<{ openFile?: string }>(
				await router.fetch(
					new Request(`http://localhost${endpoints.workspaceFiles}`),
				),
			)
		).openFile;
	const mutateEntry = (method: "PATCH" | "DELETE", body: JsonObject) =>
		router.fetch(
			new Request(`http://localhost${endpoints.workspaceFileEntry}`, {
				method,
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			}),
		);
	try {
		await Bun.write(`${alpha}/notes.md`, "alpha\n");
		await Bun.write(`${beta}/index.ts`, "export const beta = 1;\n");

		context.store.setWorkspacePath(alpha);
		await router.fetch(
			new Request(
				`http://localhost${endpoints.workspaceFileContent}?path=notes.md`,
			),
		);
		assertEquals(await openFile(), "notes.md");

		context.store.setWorkspacePath(beta);
		assertEquals(await openFile(), undefined);
		await router.fetch(
			new Request(
				`http://localhost${endpoints.workspaceFileContent}?path=index.ts`,
			),
		);

		context.store.setWorkspacePath(alpha);
		assertEquals(
			(await mutateEntry("PATCH", { path: "notes.md", destination: "renamed.md" }))
				.status,
			200,
		);
		assertEquals(await openFile(), "renamed.md");

		assertEquals((await mutateEntry("DELETE", { path: "renamed.md" })).status, 200);
		assertEquals(await openFile(), undefined);

		context.store.setWorkspacePath(beta);
		assertEquals(await openFile(), "index.ts");
	} finally {
		await rm(alpha, { recursive: true });
		await rm(beta, { recursive: true });
	}
});

test("unchanged workspace files answer conditional requests with 304", async () => {
	const workspace = await makeTempDir();
	const context = fakeContext();
	context.store.setWorkspacePath(workspace);
	const router = createRouter(context);
	const url = `http://localhost${endpoints.workspaceFileContent}?path=value.ts`;
	try {
		await Bun.write(`${workspace}/value.ts`, "export const value = 1;\n");
		const first = await router.fetch(new Request(url));
		assertEquals(first.status, 200);
		const file = await jsonBody<WorkspaceFileJson>(first);

		const unchanged = await router.fetch(
			new Request(url, { headers: { "if-none-match": file.revision! } }),
		);
		assertEquals(unchanged.status, 304);
		assertEquals(await unchanged.text(), "");

		await Bun.write(`${workspace}/value.ts`, "export const value = 22;\n");
		const changed = await router.fetch(
			new Request(url, { headers: { "if-none-match": file.revision! } }),
		);
		assertEquals(changed.status, 200);
		assertEquals(
			(await jsonBody<WorkspaceFileJson>(changed)).contents,
			"export const value = 22;\n",
		);
	} finally {
		await rm(workspace, { recursive: true });
	}
});

test("outside files can be read, edited and downloaded without changing workspaces", async () => {
	const workspace = await makeTempDir();
	const outside = await makeTempFile({ suffix: "-example ü.ts" });
	const context = fakeContext();
	context.store.setWorkspacePath(workspace);
	const router = createRouter(context);
	const url = `http://localhost${endpoints.workspaceFileContent}?path=${encodeURIComponent(outside)}`;
	try {
		await Bun.write(outside, "export const value = 1;");
		const response = await router.fetch(new Request(url));
		assertEquals(response.status, 200);
		const file = await jsonBody<WorkspaceFileJson>(response);
		assertEquals(file.path, outside.replaceAll("\\", "/"));
		assertEquals(file.contents, "export const value = 1;");
		const saved = await router.fetch(
			new Request(url, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					path: file.path,
					contents: "export const value = 2;",
					revision: file.revision,
				}),
			}),
		);
		assertEquals(saved.status, 200);
		assertEquals(await Bun.file(outside).text(), "export const value = 2;");
		const downloaded = await router.fetch(new Request(`${url}&download=1`));
		assertEquals(downloaded.status, 200);
		assertEquals(await downloaded.text(), "export const value = 2;");
		assertEquals(
			downloaded.headers.get("content-disposition"),
			`attachment; filename*=UTF-8''${encodeURIComponent(basename(outside))}`,
		);
		assertEquals(downloaded.headers.get("content-type"), "text/plain; charset=utf-8");
		assertEquals(context.store.workspacePath, workspace);
	} finally {
		await rm(workspace, { recursive: true });
		await rm(outside);
	}
});

test("editor downloads support binary and large files without a text preview", async () => {
	const workspace = await makeTempDir();
	const context = fakeContext();
	context.store.setWorkspacePath(workspace);
	const router = createRouter(context);
	try {
		for (const [name, bytes] of [
			["binary.bin", new Uint8Array([255, 254, 0])],
			["large.txt", new Uint8Array(2 * 1024 * 1024 + 1).fill(65)],
		] as const) {
			await Bun.write(`${workspace}/${name}`, bytes);
			const response = await router.fetch(
				new Request(
					`http://localhost${endpoints.workspaceFileContent}?path=${encodeURIComponent(name)}&download=1`,
				),
			);
			assertEquals(response.status, 200);
			assertEquals(
				response.headers.get("content-disposition"),
				`attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
			);

			assertEquals(await response.bytes(), bytes);
		}
	} finally {
		await rm(workspace, { recursive: true });
	}
});

test("native media previews expose metadata and byte ranges", async () => {
	const workspace = await makeTempDir();
	const context = fakeContext();
	context.store.setWorkspacePath(workspace);
	const server = serveRouter(context);
	const bytes = Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
	try {
		await Bun.write(`${workspace}/clip.mp4`, bytes);
		const url = new URL(
			`${endpoints.workspaceFileContent}?path=clip.mp4`,
			server.url,
		);
		const metadata = await jsonBody<WorkspaceFileJson>(await fetch(url));
		assertEquals(metadata.preview, {
			kind: "video",
			mimeType: "video/mp4",
			url: `${endpoints.workspaceFileContent}?path=clip.mp4&preview=1`,
		});
		const partial = await fetch(`${url}&preview=1`, {
			headers: { range: "bytes=2-5" },
		});
		assertEquals(partial.status, 206);
		assertEquals(partial.headers.get("accept-ranges"), "bytes");
		assertEquals(partial.headers.get("content-range"), "bytes 2-5/10");
		assertEquals(partial.headers.get("content-type"), "video/mp4");
		assertEquals(await partial.bytes(), bytes.slice(2, 6));
		const suffix = await fetch(`${url}&preview=1`, {
			headers: { range: "bytes=-3" },
		});
		assertEquals(suffix.headers.get("content-range"), "bytes 7-9/10");
		assertEquals(await suffix.bytes(), bytes.slice(7));
		const invalid = await fetch(`${url}&preview=1`, {
			headers: { range: "bytes=10-" },
		});
		assertEquals(invalid.status, 416);
		assertEquals(invalid.headers.get("content-range"), "bytes */10");
		await invalid.arrayBuffer();
	} finally {
		await server.stop(true);
		await rm(workspace, { recursive: true });
	}
});

test("SVG preview ranges keep security headers and bypass compression", async () => {
	const workspace = await makeTempDir();
	const context = fakeContext();
	context.store.setWorkspacePath(workspace);
	const server = serveRouter(context);
	const svg = `<svg xmlns="http://www.w3.org/2000/svg">${" ".repeat(2048)}</svg>`;
	try {
		await Bun.write(`${workspace}/vector.svg`, svg);
		const url = new URL(
			`${endpoints.workspaceFileContent}?path=vector.svg&preview=1`,
			server.url,
		);
		const partial = await fetch(url, {
			headers: { range: "bytes=0-3", "accept-encoding": "zstd" },
		});
		assertEquals(partial.status, 206);
		assertEquals(partial.headers.get("content-encoding"), null);
		assertStringIncludes(
			partial.headers.get("content-security-policy") ?? "",
			"sandbox;",
		);
		assertEquals(await partial.text(), "<svg");
		const full = await fetch(url, { headers: { "accept-encoding": "zstd" } });
		assertEquals(full.headers.get("content-encoding"), "zstd");
		assertEquals(await full.text(), svg);
	} finally {
		await server.stop(true);
		await rm(workspace, { recursive: true });
	}
});

test("font previews expose browser-loadable resources", async () => {
	const workspace = await makeTempDir();
	const context = fakeContext();
	context.store.setWorkspacePath(workspace);
	const router = createRouter(context);
	const bytes = Uint8Array.from([0x77, 0x4f, 0x46, 0x32]);
	try {
		await Bun.write(`${workspace}/sample.woff2`, bytes);
		const url = `http://localhost${endpoints.workspaceFileContent}?path=sample.woff2`;
		const metadata = await jsonBody<WorkspaceFileJson>(
			await router.fetch(new Request(url)),
		);
		assertEquals(metadata.preview, {
			kind: "font",
			mimeType: "font/woff2",
			url: `${endpoints.workspaceFileContent}?path=sample.woff2&preview=1`,
		});
		const preview = await router.fetch(new Request(`${url}&preview=1`));
		assertEquals(preview.headers.get("content-type"), "font/woff2");
		assertEquals(await preview.bytes(), bytes);
	} finally {
		await rm(workspace, { recursive: true });
	}
});

test("editable previews include source and sandboxed preview URLs", async () => {
	const workspace = await makeTempDir();
	const context = fakeContext();
	context.store.setWorkspacePath(workspace);
	const router = createRouter(context);
	try {
		await Bun.write(`${workspace}/vector.svg`, "<svg></svg>");
		await Bun.write(`${workspace}/page.html`, "<h1>Preview</h1>");
		await Bun.write(
			`${workspace}/README.md`,
			"# Markdown preview\n\n![Screenshot](docs/screenshot.png)",
		);
		await Bun.write(`${workspace}/page.mdx`, "# MDX preview\n\n<Component />");
		await Bun.write(`${workspace}/docs/screenshot.png`, new Uint8Array([0x89, 0x50]));
		const svgUrl = `http://localhost${endpoints.workspaceFileContent}?path=vector.svg`;
		const svg = await jsonBody<WorkspaceFileJson>(
			await router.fetch(new Request(svgUrl)),
		);
		assertEquals(svg.contents, "<svg></svg>");
		assertEquals(svg.preview?.kind, "image");
		const image = await router.fetch(new Request(`${svgUrl}&preview=1`));
		assertStringIncludes(
			image.headers.get("content-security-policy") ?? "",
			"sandbox;",
		);
		const html = await jsonBody<WorkspaceFileJson>(
			await router.fetch(
				new Request(
					`http://localhost${endpoints.workspaceFileContent}?path=page.html`,
				),
			),
		);
		assertEquals(html.contents, "<h1>Preview</h1>");
		assertEquals(html.preview?.kind, "html");
		assertStringIncludes(html.preview?.url ?? "", filesPreviewBase);
		const markdown = await jsonBody<WorkspaceFileJson>(
			await router.fetch(
				new Request(
					`http://localhost${endpoints.workspaceFileContent}?path=README.md`,
				),
			),
		);
		assertEquals(
			markdown.contents,
			"# Markdown preview\n\n![Screenshot](docs/screenshot.png)",
		);
		assertEquals(markdown.preview?.kind, "markdown");
		assertEquals(
			markdown.preview?.html,
			`<h1 data-markdown="h1">Markdown preview</h1>\n<p data-markdown="p"><img data-markdown="img" src="${filePreviewUrl(`${workspace}/docs/screenshot.png`)}" alt="Screenshot" loading="lazy" decoding="async"></p>\n`,
		);
		const mdx = await jsonBody<WorkspaceFileJson>(
			await router.fetch(
				new Request(
					`http://localhost${endpoints.workspaceFileContent}?path=page.mdx`,
				),
			),
		);
		assertEquals(mdx.contents, "# MDX preview\n\n<Component />");
		assertEquals(mdx.preview?.kind, "markdown");
		assertEquals(mdx.preview?.html, '<h1 data-markdown="h1">MDX preview</h1>\n');
	} finally {
		await rm(workspace, { recursive: true });
	}
});

test("file routes report missing files and directories", async () => {
	const workspace = await makeTempDir();
	const context = fakeContext();
	context.store.setWorkspacePath(workspace);
	const router = createRouter(context);
	try {
		for (const [path, status] of [
			[`${workspace}/missing`, 404],
			[workspace, 400],
		] as const) {
			const response = await router.fetch(
				fileOpenRequest(pathToFileURL(path).href),
			);
			assertEquals(response.status, status);
		}
		for (const [path, status] of [
			["missing", 404],
			[".", 400],
		] as const) {
			const response = await router.fetch(
				new Request(
					`http://localhost${endpoints.workspaceFileContent}?path=${encodeURIComponent(path)}&download=1`,
				),
			);
			assertEquals(response.status, status);
		}
	} finally {
		await rm(workspace, { recursive: true });
	}
});

test("HTML previews render outside the workspace with relative assets", async () => {
	const outsideDirectory = await makeTempDir();
	const outside = `${outsideDirectory}/My ü report.HTML`;
	const context = fakeContext();
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		routes: {
			[endpoints.filesPreview]: (request) =>
				executeRoute(request, context, fileRoutes[endpoints.filesPreview].GET),
		},
	});
	try {
		const html =
			'<!doctype html><link rel="stylesheet" href="style.css"><h1>Report</h1>';
		await Bun.write(outside, html);
		await Bun.write(`${outsideDirectory}/style.css`, "h1 { color: blue; }");
		const previewUrl = new URL(filePreviewUrl(outside), server.url);
		const preview = await fetch(previewUrl);
		assertEquals(preview.status, 200);
		assertStringIncludes(preview.headers.get("content-type") ?? "", "text/html");
		assertEquals(preview.headers.get("content-disposition"), null);
		assertEquals(await preview.text(), html);
		const policy = preview.headers.get("content-security-policy") ?? "";
		assertStringIncludes(policy, "sandbox allow-scripts;");
		assertStringExcludes(policy, "allow-same-origin");
		assertStringIncludes(policy, "connect-src 'none'");
		assertStringIncludes(policy, "form-action 'none'");
		assertStringIncludes(policy, "frame-ancestors 'self'");
		const css = await fetch(new URL("style.css", previewUrl));
		assertEquals(css.status, 200);
		assertStringIncludes(css.headers.get("content-type") ?? "", "text/css");
		assertEquals(await css.text(), "h1 { color: blue; }");
		const invalidPath = await fetch(new URL(`${filesPreviewBase}%ZZ`, server.url));
		assertEquals(invalidPath.status, 400);
	} finally {
		await server.stop(true);
		await rm(outsideDirectory, { recursive: true });
	}
});

test("display toggles exit minimal mode and message expansion toggles one row", async () => {
	const configDir = await makeTempDir({ prefix: "pi-ui-config-" });
	const previousXdg = process.env.XDG_CONFIG_HOME;
	const previousAppData = process.env.APPDATA;
	process.env.XDG_CONFIG_HOME = configDir;
	process.env.APPDATA = configDir;
	try {
		const toggledVisibilityArgs: Array<boolean | undefined> = [];
		const toggledMessageIds: string[] = [];
		const context = fakeContext({
			renderer: uiRendererStub({
				toggleMessageExpand: (id: string) => {
					toggledMessageIds.push(id);
				},
			}),
			host: fakeHost({
				toggleThinkingBlockVisibility: (hidden?: boolean) => {
					toggledVisibilityArgs.push(hidden);
					return true;
				},
			}),
		});
		const router = createRouter(context);

		context.store.minimalMode = true;
		context.store.toolOutputHidden = true;
		const toolResponse = await router.fetch(
			signalRequest(endpoints.toolOutput, { toolOutputHidden: false }),
		);
		assertEquals(toolResponse.status, 204);
		assertEquals(context.store.minimalMode, false);
		assertEquals(context.store.toolOutputHidden, false);

		context.store.minimalMode = true;
		const thinkingResponse = await router.fetch(
			signalRequest(endpoints.thinkingVisibilityToggle, {}),
		);
		assertEquals(thinkingResponse.status, 204);
		assertEquals(context.store.minimalMode, false);
		assertEquals(toggledVisibilityArgs, [false]);

		const expandResponse = await router.fetch(
			signalRequest(endpoints.messagesToggleExpand, { messageId: "m-42" }),
		);
		assertEquals(expandResponse.status, 204);
		assertEquals(toggledMessageIds, ["m-42"]);
	} finally {
		if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
		else process.env.XDG_CONFIG_HOME = previousXdg;
		if (previousAppData === undefined) delete process.env.APPDATA;
		else process.env.APPDATA = previousAppData;
		await rm(configDir, { recursive: true });
	}
});

function serveRouter(context: RouteContext) {
	const router = createRouter(context);
	return Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: async (request) => compressResponse(request, await router.fetch(request)),
	});
}

function createRouter(context: RouteContext) {
	return {
		fetch(request: Request): Promise<Response> {
			const handlers = appRoutes[new URL(request.url).pathname] ?? {};
			const handler = Object.entries(handlers).find(
				([method]) => method === request.method,
			)?.[1];
			if (!handler) throw new Error(`Unknown test route: ${request.method}`);
			return executeRoute(request, context, handler);
		},
	};
}

type WorkspaceFileJson = {
	path?: string;
	contents?: string;
	revision?: string;
	preview?: { kind?: string; mimeType?: string; url?: string; html?: string };
};

async function jsonBody<T>(response: Response): Promise<T> {
	return (await response.json()) as T;
}

function uiRendererStub<Stub extends Partial<UiRenderer>>(stub: Stub): UiRenderer {
	return Object.assign(Object.create(UiRenderer.prototype) as UiRenderer, stub);
}

function fakeContext(
	overrides: {
		host?: RuntimeController;
		renderer?: UiRenderer;
		transferredFiles?: RouteContext["transferredFiles"];
	} = {},
): RouteContext {
	const store = new AppStore();
	return {
		appVersion: "test-version",
		store,
		renderer:
			overrides.renderer ??
			uiRendererStub({
				createStream: () => new Response(),
				patchOlderMessages: () => {},
			}),
		notificationClients: new DatastarClientHub(),
		resources: {
			host: overrides.host ?? fakeHost(),
			sessionImages: new SessionImageStore(),
			htmlPages: new HtmlPageStore(),
		},
		transferredFiles: overrides.transferredFiles ?? {
			hasOwnedPath: () => false,
			importStream: () => Promise.resolve(""),
		},
		updates: {
			install: async () => {},
			restart: async () => {},
		},
		openWorkspace: () => Promise.resolve(true),
		serveStatic: () => Promise.resolve(new Response("static")),
	};
}

function fakeHost(overrides: Partial<RuntimeController> = {}): RuntimeController {
	const stub: Partial<RuntimeController> = {
		abort: async () => {},
		abortBackgroundSession: () => Promise.resolve(true),
		deleteSession: () => Promise.resolve(true),
		dispose: async () => {},
		forkSession: () => Promise.resolve({ status: "success" }),
		forkSessionToWorkspace: () => Promise.resolve({ status: "success" }),
		getWorkspacePath: () => process.cwd(),
		hasRunningSessionInWorktree: () => Promise.resolve(false),
		listSessions: async () => {},
		navigateTree: () => Promise.resolve({ status: "success", editorText: "" }),
		newSession: () => Promise.resolve({ status: "success" }),
		newTemporarySession: () => Promise.resolve({ status: "success" }),
		openTree: () => true,
		openWorkspace: () => Promise.resolve(true),
		prompt: () => Promise.resolve(true),
		removeQueuedMessage: () => Promise.resolve(true),
		renameSession: () => Promise.resolve(true),
		restoreQueuedMessages: () => "",
		resumeSession: () => Promise.resolve({ status: "success" }),
		toggleThinkingBlockVisibility: () => true,
		...overrides,
	};
	return Object.assign(
		Object.create(RuntimeController.prototype) as RuntimeController,
		stub,
	);
}

function fileOpenRequest(uri: string): Request {
	return new Request("http://localhost/files/open", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ uri }),
	});
}

function treeNavigateRequest(entryId: string): Request {
	return signalRequest("/tree/navigate", {
		treeEntryId: entryId,
		treeSummarize: false,
		treeSummaryInstructions: "",
	});
}

function signalGet(path: string, signals: JsonObject): Request {
	const datastar = encodeURIComponent(JSON.stringify(signals));
	return new Request(`http://localhost${path}?datastar=${datastar}`);
}

function signalRequest(path: string, signals: JsonObject): Request {
	return new Request(`http://localhost${path}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(signals),
	});
}
