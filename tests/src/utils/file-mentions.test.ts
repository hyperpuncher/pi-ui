import { test } from "bun:test";

import {
	linkifyFileMentionsInHtml,
	splitFileMentions,
} from "#src/utils/file-mentions.ts";
import { assertEquals } from "#testing/assertions";

test("splitFileMentions extracts real file mentions, respects exists filter, and ignores non-paths", () => {
	const existing = new Set(["src/ui/pickers.tsx", "src/my file.ts", "~/docs/guide.md"]);
	assertEquals(
		splitFileMentions(
			'check @src/ui/pickers.tsx, @~/.mp, @"src/my file.ts", @~/docs/guide.md, user@example.com, @layer.',
			(path) => existing.has(path),
		),
		[
			{ type: "text", text: "check " },
			{ type: "file", text: "@src/ui/pickers.tsx", path: "src/ui/pickers.tsx" },
			{ type: "text", text: ", @~/.mp, " },
			{ type: "file", text: '@"src/my file.ts"', path: "src/my file.ts" },
			{ type: "text", text: ", " },
			{ type: "file", text: "@~/docs/guide.md", path: "~/docs/guide.md" },
			{ type: "text", text: ", user@example.com, @layer." },
		],
	);
});

test("linkifyFileMentionsInHtml skips code, pre, anchors, and non-existent paths", () => {
	const html =
		'<p>See @src/ui/pickers.tsx, @~/.mp, <code>@src/ui/pickers.tsx</code>, and <a href="https://example.com">@src/ui/pickers.tsx</a>.</p><pre><code>@src/ui/pickers.tsx</code></pre>';
	assertEquals(
		linkifyFileMentionsInHtml(html, (path) => path === "src/ui/pickers.tsx"),
		'<p>See <a class="file-mention-link" href="#" data-pi-file-path="src/ui/pickers.tsx">@src/ui/pickers.tsx</a>, @~/.mp, <code>@src/ui/pickers.tsx</code>, and <a href="https://example.com">@src/ui/pickers.tsx</a>.</p><pre><code>@src/ui/pickers.tsx</code></pre>',
	);
});
