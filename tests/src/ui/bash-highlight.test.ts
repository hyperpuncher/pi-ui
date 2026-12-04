import { beforeAll, expect, test } from "bun:test";

import { getHighlighterIfLoaded, type ThemedToken } from "@pierre/diffs";

import { activeCodeThemes } from "#src/pierre-theme.ts";
import {
	codeSnippets,
	highlightBash,
	highlightCodemode,
} from "#src/ui/bash-highlight.ts";
import { loadHighlighter } from "#src/ui/diffs.ts";
import { renderMessage } from "#src/ui/messages.tsx";

beforeAll(async () => {
	expect(await loadHighlighter()).toBe(true);
});

function styles(tokens: ThemedToken[][]) {
	return tokens.map((line) =>
		line.map(({ content, htmlStyle, color, fontStyle }) => ({
			content,
			htmlStyle,
			color,
			fontStyle,
		})),
	);
}

function native(code: string, lang: string) {
	return getHighlighterIfLoaded()!.codeToTokens(code, {
		lang,
		themes: activeCodeThemes,
		defaultColor: "light-dark()",
	}).tokens;
}

test.each([
	{ command: `rg --line-number '${"highlight".repeat(15)}' src/ui`, format: true },
	{ command: `printf '${"quoted | text; ".repeat(10)}'`, format: true },
	{ command: `echo ${"x".repeat(100)}; echo done`, format: false },
])("preserves long commands without display breaks: $command", ({ command, format }) => {
	const result = highlightBash(command, { format })!;
	expect(styles(result.tokens)).toEqual(styles(native(command, "bash")));
});

test.each([
	["AGENT=1 python3 - <<'EOF'", "python", "print(42)"],
	["/tmp/venv/bin/python3.12 - <<'EOF' > result.json", "python", "print(42)"],
	["node --input-type=module - <<'EOF'", "javascript", "const n = 42"],
	["bun - <<'EOF'", "typescript", "const n: number = 42;"],
	["cat <<'EOF' | node", "javascript", "const n = 42;"],
	["psql \"$DATABASE_URL\" <<'EOF'", "sql", "SELECT * FROM users;"],
	["cat > '/tmp/my file.ts' <<'EOF'", "typescript", "const n: number = 42;"],
	["cat <<'EOF' > x.rs", "rust", 'fn main() { println!("hi"); }'],
	["sudo tee -a config.yaml <<'EOF'", "yaml", "enabled: true"],
	["cat > .zshrc <<'EOF'", "bash", "export FOO=bar"],
	["git apply <<'PATCH'", "diff", "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new"],
	["python - <<'SQL'", "python", "print(42)"],
	["python - <<'PY'", "python", "print(42)\nPY extra\nprint(43)"],
	// An odd number of quotes in the body must not hide the closing marker.
	["cat > /tmp/edit.ts <<'EOF'", "typescript", "// don't stop here\nconst n = 42;"],
])("highlights %s as %s", async (header, language, body) => {
	const marker = header.match(/<<\s*'?(\w+)/)![1]!;
	const command = `${header}\n${body}\n${marker}\necho done`;
	const { tokens: highlighted } = highlightBash(command)!;
	expect(styles(highlighted.slice(1, -2))).toEqual(styles(native(body, language)));
	const shell = native(command, "bash");
	expect(styles([highlighted[0]!, ...highlighted.slice(-2)])).toEqual(
		styles([shell[0]!, ...shell.slice(-2)]),
	);
});

test.each([
	["bun -e '", "typescript", "const n: number = 42", "'"],
	["AGENT=1 bun -e '", "typescript", "const n: number = 42", "'"],
	['node --eval="', "javascript", "console.log(42)", '"'],
	[
		"playwright-cli -s=browser run-code '",
		"javascript",
		"async page => { return 42; }",
		"'",
	],
	["deno eval --ext=ts '", "typescript", "const n: number = 42", "'"],
	[
		"uv run --with regex python -c '",
		"python",
		'import re\nprint(re.escape("hi"))',
		"'",
	],
	["perl -ne '", "perl", "print $_", "' input.txt"],
])("highlights literal inline scripts: %s", async (prefix, language, body, suffix) => {
	const command = prefix + body + suffix;
	const { tokens } = highlightBash(command)!;
	const embedded = tokens
		.flat()
		.filter(
			(token) =>
				token.offset >= prefix.length &&
				token.offset < prefix.length + body.length,
		);
	expect(styles([embedded])).toEqual(styles([native(body, language).flat()]));
	expect(
		tokens.map((line) => line.map((token) => token.content).join("")).join("\n"),
	).toBe(command);
});

test.each([
	`echo "bun -e 'print(42)'"`,
	`bun -e "console.log('$HOME')"`,
	'bun -e "console.log(\\"hello\\")"',
	"bun -e 'console.log(42)'suffix",
	"bun -e $'console.log(42)'",
	"bun -e 'console.log(42)",
	"bun run script.ts -e 'not a script'",
	"node -- -e 'not a script'",
	"awk -v 'name=value' '{print name}'",
	"awk -f 'script.awk' input.txt",
])("leaves nonliteral or ambiguous inline arguments unchanged: %s", async (command) => {
	expect(styles(highlightBash(command)!.tokens)).toEqual(
		styles(native(command, "bash")),
	);
});

test("leaves unsupported inline languages to the shell highlighter", async () => {
	const command = "awk -F: '{print $1}' input.txt";
	expect(styles(highlightBash(command)!.tokens)).toEqual(
		styles(native(command, "bash")),
	);
});

test("highlights inline scripts with shell-escaped single quotes", () => {
	const script = "const value = 'hello'; console.log(value);";
	const command = `AGENT=1 bun -e '${script.replaceAll("'", "'\\''")}'`;
	const { tokens } = highlightBash(command)!;
	const flat = tokens.flat();
	expect(flat.map((token) => token.content).join("")).toBe(command);
	const expected = native(script, "typescript").flat();
	const keyword = flat.find((token) => token.content === "const ")!;
	expect(keyword.htmlStyle).toEqual(
		expected.find((token) => token.content === "const ")!.htmlStyle,
	);
});

test("highlights multiple inline scripts without changing surrounding commands", async () => {
	const command = "node -e 'console.log(1)' && python -c 'print(2)'";
	const tokens = highlightBash(command)!.tokens.flat();
	for (const [body, language] of [
		["console.log(1)", "javascript"],
		["print(2)", "python"],
	] as const) {
		const start = command.indexOf(body);
		const embedded = tokens.filter(
			(token) => token.offset >= start && token.offset < start + body.length,
		);
		expect(styles([embedded])).toEqual(styles([native(body, language).flat()]));
	}
	expect(tokens.map((token) => token.content).join("")).toBe(command);
});

test.each([
	[
		"mcp__playwright__browser_run_code",
		"code",
		"'",
		"const n = 42; text(n);",
		"javascript",
	],
	["bash", "command", "`", "echo hello\npwd", "bash"],
])(
	"highlights literal codemode tools.%s %s strings",
	(tool, field, quote, body, language) => {
		const prefix = "text(await tools." + tool + "({" + field + ":" + quote;
		const code = prefix + body + quote + "}));";
		const result = highlightCodemode(code)!;
		expect(
			result.tokens
				.map((line) => line.map((token) => token.content).join(""))
				.join("\n"),
		).toBe(code);
		const embedded = result.tokens
			.flat()
			.filter(
				(token) =>
					token.offset >= prefix.length &&
					token.offset < prefix.length + body.length,
			);
		expect(styles([embedded])).toEqual(styles([native(body, language).flat()]));
	},
);

test.each([
	[
		"file_patch",
		{
			path: "sample.ts",
			edits: [{ newText: 'const n = 42;\nconst s = "<script>☃😀";' }],
		},
		'"',
		"typescript",
	],
	["query_runner", { language: "sql", code: "SELECT 42;" }, '"', "sql"],
	[
		"file_create",
		{ path: "sample.py", content: 'def label(value):\n    return f"${value}"\n' },
		"template",
		"python",
	],
	[
		"file_create",
		{
			path: "sample.ts",
			content: 'const text = "line\\n"; const label = `n:${42}`;',
		},
		"template",
		"typescript",
	],
	[
		"file_patch",
		{ path: "sample.ts", edits: [{ newText: String.raw`const pattern = /\w+/;` }] },
		"raw",
		"typescript",
	],
])(
	"uses parsed %s arguments to highlight code without changing source",
	async (name, args, quote, language) => {
		await loadHighlighter();
		const snippets = codeSnippets({
			calls: [{ id: "child", name, arguments: args, status: "ok" }],
			complete: true,
		});
		expect(snippets.length).toBe(1);
		const snippet = snippets[0]!;
		const encoded = JSON.stringify(snippet.value).slice(1, -1);
		const literal =
			quote === '"'
				? '"' + encoded + '"'
				: quote === "'"
					? "'" + encoded.replaceAll('\\"', '"').replaceAll("'", "\\'") + "'"
					: quote === "template"
						? "`" +
							snippet.value
								.replaceAll("\\", "\\\\")
								.replaceAll("`", "\\`")
								.replaceAll("${", "\\${") +
							"`"
						: "String.raw" + "`" + snippet.value + "`";
		const code = "tools." + name + "({" + snippet.field + ":" + literal + "})";
		const result = highlightCodemode(code, snippets)!;
		expect(
			result.tokens
				.map((line) => line.map((token) => token.content).join(""))
				.join("\n"),
		).toBe(code);
		const keyword = native(snippet.value, language)
			.flat()
			.find((token) => /^(?:const|def|SELECT)\s*$/.test(token.content))!;
		const embedded = result.tokens
			.flat()
			.find((token) => token.content === keyword.content)!;
		expect(embedded.htmlStyle).toEqual(keyword.htmlStyle);
	},
);

test("highlights large saved file payloads without losing escapes or blank lines", async () => {
	await loadHighlighter();
	const value = "const n = 42;\n\n".repeat(700);
	const nested = {
		calls: [
			{
				id: "large",
				name: "write",
				arguments: { path: "large.ts", content: value },
				status: "ok" as const,
			},
		],
		complete: true,
	};
	const code = "tools.write(" + JSON.stringify(nested.calls[0]!.arguments) + ")";
	const result = highlightCodemode(code, codeSnippets(nested))!;
	expect(
		result.tokens
			.map((line) => line.map((token) => token.content).join(""))
			.join("\n"),
	).toBe(code);
	expect(result.tokens.flat().some((token) => token.content.trim() === "const")).toBe(
		true,
	);
});

test.each([
	'// newText:"const n = 42;"',
	"text('newText:\"const n = 42;\"')",
	'const documentation = `newText:"const n = 42;"`;',
	"tools.edit({newText:`${value}`})",
])(
	"does not treat comments, documentation, or interpolation as a payload: %s",
	(code) => {
		expect(
			styles(
				highlightCodemode(code, [
					{ field: "newText", value: "const n = 42;", language: "typescript" },
				])!.tokens,
			),
		).toEqual(styles(native(code, "javascript")));
	},
);

test("codemode highlights javascript inside a literal bash playwright call", () => {
	const body = "async page => { const n = 42; return n; }";
	const code =
		'tools.bash({command:"playwright-cli run-code ' + "'" + body + "'" + '"})';
	const start = code.indexOf(body);
	const tokens = highlightCodemode(code)!
		.tokens.flat()
		.filter((token) => token.offset >= start && token.offset < start + body.length);
	expect(styles([tokens])).toEqual(styles([native(body, "javascript").flat()]));
});

test.each([
	'// tools.bash({command:"echo hi"})',
	'text("tools.bash({command:hello})")',
	String.raw`tools.bash({command:"echo \"hi\""})`,
	"tools.bash({command:`echo ${value}`})",
])("keeps escaped, dynamic, and non-call source intact: %s", (code) => {
	expect(styles(highlightCodemode(code)!.tokens)).toEqual(
		styles(native(code, "javascript")),
	);
});

test("formats shell operators without touching embedded scripts or existing newlines", () => {
	const formatBashDisplay = (command: string) =>
		highlightBash(command, { format: true })!
			.tokens.map((line) => line.map((token) => token.content).join(""))
			.join("\n");
	const javascript =
		"import { read } from 'example';\nconst obj = { value: 1 };\nfor (const x of [1, 2]) { console.log(x); }";
	const python = "data = {'value': 1};\nfor key in data:\n    print(key)";
	const command = `echo ${"x".repeat(90)} && echo ready;\nbun - <<'JS'\n${javascript}\nJS\npython - <<'PY'\n${python}\nPY`;
	expect(formatBashDisplay(command)).toBe(command.replace(" && echo", " &&\necho"));
	const piped = `cat <<'JS' | node\n${javascript}\nJS`;
	expect(formatBashDisplay(piped)).toBe(piped);
	const inline = `bun -e '${"const obj = { value: 1 }; ".repeat(5)}' && echo done`;
	expect(formatBashDisplay(inline)).toBe(inline.replace(" && echo", " &&\necho"));
	const comment = `echo ${"x".repeat(90)} # preserve ; && |`;
	expect(formatBashDisplay(comment)).toBe(comment);
	const compound = `case ${"x".repeat(90)} in x) one ;;& y) two ;& esac`;
	expect(formatBashDisplay(compound)).toBe(
		compound.replace(";;& y", ";;&\ny").replace(";& esac", ";&\nesac"),
	);
	const pipe = `echo ${"x".repeat(90)} |& tee output; echo done`;
	expect(formatBashDisplay(pipe)).toBe(
		pipe.replace(" |& tee", " |&\ntee").replace("; echo", ";\necho"),
	);
});

test("renders embedded scripts as escaped, themed text", async () => {
	const html = renderMessage({
		id: "heredoc",
		role: "tool",
		state: "success",
		toolExpanded: true,
		text: "",
		timestamp: new Date(0),
		titleParts: [
			{
				highlight: "bash",
				mono: true,
				text: `python - <<'PY'\nprint('<img src=x onerror=alert(1)>')\nPY`,
			},
		],
	});
	expect(html).not.toContain("<img");
	expect(html).toContain("&lt;img");
	expect(html).toContain("color:light-dark(");
});

test("preserves source offsets and blank lines with unicode and CRLF scripts", async () => {
	const body = '\r\nprint("😀")\r\n\r\n';
	for (const command of [`python -c '${body}'`, `python - <<'PY'\r\n${body}\r\nPY`]) {
		const { tokens } = highlightBash(command)!;
		expect(
			tokens.map((line) => line.map((token) => token.content).join("")).join("\n"),
		).toBe(command.replaceAll("\r\n", "\n"));
		for (const token of tokens.flat())
			expect(command.slice(token.offset, token.offset + token.content.length)).toBe(
				token.content,
			);
	}
});

test("preserves multiline language state, blank lines, tabs and multiple blocks", async () => {
	const python = '\ttext = """hello\n\n\tworld"""\n\tprint(text)';
	const sql = "SELECT 42;";
	const command = `python - <<-'PY'\n${python}\n\tPY\npsql <<SQL\n${sql}\nSQL`;
	const { tokens } = highlightBash(command)!;
	expect(styles(tokens.slice(1, 5))).toEqual(styles(native(python, "python")));
	expect(styles(tokens.slice(7, 8))).toEqual(styles(native(sql, "sql")));
});

test.each([
	["ssh odroid '", "zcat /usr/share/man/man5/labwc-config.5.gz | head -n 30", "'"],
	["timeout 10 ssh odroid '", "echo ok | wc -l", "'"],
	["bash -euo pipefail -c '", "rg -n foo src/ || true", "'"],
])("highlights inline ssh and subshell commands: %s%s%s", (before, body, after) => {
	const command = `${before}${body}${after}`;
	const start = before.length;
	const tokens = highlightBash(command)!
		.tokens.flat()
		.filter((token) => token.offset >= start && token.offset < start + body.length);
	expect(styles([tokens])).toEqual(styles([native(body, "bash").flat()]));
});

test("highlights ssh heredocs and nested heredocs inside them", () => {
	const python = 'import ctypes, sys\nlib = ctypes.CDLL("libnfs.so")';
	const command = [
		"ssh -o BatchMode=yes odroid 'bash -s' << 'EOF'",
		'URL="nfs://host/movie.mkv"',
		`python3 - "$URL" /tmp/out.mkv << 'PY'`,
		python,
		"PY",
		"sudo -n /usr/bin/chvt 7 && sleep 0.1",
		"EOF",
	].join("\n");
	const { tokens } = highlightBash(command)!;
	expect(
		tokens.map((line) => line.map((token) => token.content).join("")).join("\n"),
	).toBe(command);
	expect(styles(tokens.slice(3, 5))).toEqual(styles(native(python, "python")));
	expect(styles(tokens.slice(6, 7))).toEqual(
		styles(native("sudo -n /usr/bin/chvt 7 && sleep 0.1", "bash")),
	);
});

test("codemode highlights bash template literals with line continuations and nested ssh heredocs", () => {
	const python = "import sys\nprint(sys.argv[1])";
	const body = [
		"ssh odroid 'bash -s' << 'EOF'",
		"python3 - << 'PY'",
		python,
		"PY",
		"mpv --no-config \\",
		'  --vo=gpu | grep -E "vd\\]|vo/gpu\\]"',
		"EOF",
	].join("\n");
	const code = `tools.bash({ command: \`${body}\` })`;
	const { tokens } = highlightCodemode(code)!;
	expect(
		tokens.map((line) => line.map((token) => token.content).join("")).join("\n"),
	).toBe(code);
	expect(styles(tokens.slice(2, 4))).toEqual(styles(native(python, "python")));
});

test.each([
	"cat <<EOF\nunknown content\nEOF",
	"python --version; cat <<EOF\nnot python\nEOF",
	"python producer.py | cat <<EOF\nnot python\nEOF",
	"echo \"python <<'PY'\nprint(42)\nPY\"",
	"# python <<PY\nprint(42)\nPY",
	"python - <<PY\nprint(42)",
	"cat <<PY <<SQL\nprint(42)\nPY\nSELECT 42;\nSQL",
	"python <<< 'print(42)'",
])("leaves ambiguous or incomplete input unchanged: %s", (command) => {
	expect(styles(highlightBash(command)!.tokens)).toEqual(
		styles(native(command, "bash")),
	);
});
