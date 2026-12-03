import { afterEach, onTestFinished, test } from "bun:test";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { watchSessionCatalog } from "#src/agent/session-catalog-watcher.ts";
import { resolveSessionDir, sessionDirOverride } from "#src/agent/session-dir.ts";
import { assertEquals } from "#testing/assertions";
import { makeTempDir } from "#testing/temp";

const original = process.env.PI_CODING_AGENT_SESSION_DIR;

afterEach(() => {
	if (original === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
	else process.env.PI_CODING_AGENT_SESSION_DIR = original;
});

test("a session dir override wins over the agent sessions root", () => {
	process.env.PI_CODING_AGENT_SESSION_DIR = "/tmp/custom-sessions";
	assertEquals(sessionDirOverride("/agent"), "/tmp/custom-sessions");
	assertEquals(resolveSessionDir("/agent"), "/tmp/custom-sessions");
});

test("without an override sessions live under the agent dir", () => {
	delete process.env.PI_CODING_AGENT_SESSION_DIR;
	assertEquals(sessionDirOverride("/agent"), undefined);
	assertEquals(resolveSessionDir("/agent"), join("/agent", "sessions"));
});

test("the override expands a leading tilde", () => {
	process.env.PI_CODING_AGENT_SESSION_DIR = "~/demo-sessions";
	assertEquals(sessionDirOverride("/agent"), join(homedir(), "demo-sessions"));
});

test("settings.json sessionDir is used when PI_CODING_AGENT_SESSION_DIR is unset", async () => {
	delete process.env.PI_CODING_AGENT_SESSION_DIR;
	const agentDir = await makeTempDir({ prefix: "pi-ui-session-dir-" });
	onTestFinished(() => rm(agentDir, { recursive: true, force: true }));
	await Bun.write(
		join(agentDir, "settings.json"),
		JSON.stringify({ sessionDir: "~/configured-sessions" }),
	);
	const expected = join(homedir(), "configured-sessions");
	assertEquals(sessionDirOverride(agentDir), expected);
	assertEquals(resolveSessionDir(agentDir), expected);

	process.env.PI_CODING_AGENT_SESSION_DIR = "/tmp/env-sessions";
	assertEquals(sessionDirOverride(agentDir), "/tmp/env-sessions");
});

test("watchSessionCatalog creates a missing sessions root before watching", async () => {
	const root = await makeTempDir({ prefix: "pi-ui-session-watch-" });
	onTestFinished(() => rm(root, { recursive: true, force: true }));
	const sessionDir = join(root, "sessions");
	assertEquals(existsSync(sessionDir), false);

	const changed = Promise.withResolvers<string>();
	const stop = watchSessionCatalog(sessionDir, (path) => {
		if (path.endsWith(".jsonl")) changed.resolve(path);
	});
	onTestFinished(stop);
	assertEquals(existsSync(sessionDir), true);

	const sessionFile = join(sessionDir, "demo.jsonl");
	await Bun.write(sessionFile, "{}\n");
	const observed = await Promise.race([
		changed.promise,
		new Promise<undefined>((resolve) =>
			setTimeout(() => resolve(undefined), 2_000).unref(),
		),
	]);
	assertEquals(observed, sessionFile);
});
