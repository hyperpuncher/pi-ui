import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const UI_DIR = join(import.meta.dir, "../../../src/ui");
const uiSources = readdirSync(UI_DIR)
	.filter((name) => name.endsWith(".tsx"))
	.sort()
	.map((file) => ({ file, source: readFileSync(join(UI_DIR, file), "utf8") }));

describe("UI style conventions", () => {
	test("shortcuts use ShortcutKbd instead of raw <kbd>", () => {
		const violations = uiSources
			.filter(
				({ file, source }) => file !== "keyboard.tsx" && /<kbd\b/.test(source),
			)
			.map(({ file }) => file);
		expect(violations).toEqual([]);
	});

	test("native <select> elements are explicitly styled with a class", () => {
		const violations = uiSources
			.filter(({ source }) =>
				[...source.matchAll(/<select\b([^>]*)>/g)].some(
					(match) => !/\bclass\s*=/.test(match[1] ?? ""),
				),
			)
			.map(({ file }) => file);
		expect(violations).toEqual([]);
	});
});
