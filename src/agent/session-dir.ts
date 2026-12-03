import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { getAgentDir } from "@earendil-works/pi-coding-agent";

import { isRecord, isString } from "#src/utils/type-guards.ts";
import { expandHomePath } from "#src/utils/workspace.ts";

// Mirrors pi's custom session storage (`PI_CODING_AGENT_SESSION_DIR`, then
// `sessionDir` in `<agentDir>/settings.json`): a single directory holding session
// files directly, taking precedence over `<agentDir>/sessions`.
export function sessionDirOverride(agentDir = getAgentDir()): string | undefined {
	const configured =
		process.env.PI_CODING_AGENT_SESSION_DIR?.trim() || settingsSessionDir(agentDir);
	return configured ? resolve(expandHomePath(configured)) : undefined;
}

export function resolveSessionDir(agentDir = getAgentDir()): string {
	return sessionDirOverride(agentDir) ?? resolve(agentDir, "sessions");
}

function settingsSessionDir(agentDir: string): string | undefined {
	try {
		const parsed: unknown = JSON.parse(
			readFileSync(join(agentDir, "settings.json"), "utf8"),
		);
		return isRecord(parsed) && isString(parsed.sessionDir)
			? parsed.sessionDir.trim() || undefined
			: undefined;
	} catch {
		return undefined;
	}
}
