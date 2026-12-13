import { existsSync } from "node:fs";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { getDocsPath, getExamplesPath, getReadmePath, VERSION } from "#pi/config.js";
import { version } from "#src/version.ts";

export const piUiSection =
	"Replies render in pi-ui (pi's browser UI): Markdown, tables, images, compact Mermaid 12.1 diagrams (`mermaid` fences, no custom colors or HTML), and clickable local file links (verified absolute `file://` URLs).";

// Raw URLs serve files only, so directory links point to GitHub tree listings.
const piTreeUrl = `https://github.com/earendil-works/pi/tree/v${VERSION}/packages/coding-agent`;
const piUiReadmeUrl = `https://raw.githubusercontent.com/hyperpuncher/pi-ui/refs/tags/v${version}/README.md`;

function buildDocsSection(): string {
	const local = existsSync(getReadmePath());
	const docs = local ? getDocsPath() : `${piTreeUrl}/docs`;
	const examples = local ? getExamplesPath() : `${piTreeUrl}/examples`;
	return [
		"Docs (read only when asked about pi or pi-ui):",
		`- pi docs: ${docs}`,
		`- pi examples: ${examples}`,
		`- pi-ui README: ${piUiReadmeUrl}`,
	].join("\n");
}

export function promptExtension(pi: ExtensionAPI) {
	pi.on("before_agent_start", (event) => {
		const { sections, selectedTools, hiddenTools, toolGuidelines, promptGuidelines } =
			event.systemPromptOptions;
		sections["pi-ui"] = piUiSection;
		if (!sections.docs) sections.docs = buildDocsSection();
		// Drop prescriptive file-tool and redundant default rules; let frontier models choose tools freely.
		delete toolGuidelines.read;
		delete toolGuidelines.edit;
		delete toolGuidelines.write;
		if (!sections.rules) {
			const hidden = new Set(hiddenTools);
			const rules = new Set<string>();
			for (const name of selectedTools) {
				if (hidden.has(name)) continue;
				for (const rule of toolGuidelines[name] ?? []) {
					const trimmed = rule.trim();
					if (trimmed) rules.add(trimmed);
				}
			}
			for (const rule of promptGuidelines) {
				const trimmed = rule.trim();
				if (trimmed) rules.add(trimmed);
			}
			rules.add("Be concise in your responses");
			sections.rules = [...rules].map((rule) => `- ${rule}`).join("\n");
		}
	});
}
