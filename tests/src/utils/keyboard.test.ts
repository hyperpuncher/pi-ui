import { test } from "bun:test";

import {
	ariaKeyshortcuts,
	canonicalShortcut,
	hasPrimaryModifier,
	parseShortcut,
} from "#src/utils/keyboard.ts";
import { matchesShortcut } from "#static/app/keybinds.js";
import { assertEquals } from "#testing/assertions";

const modifiers = (ctrlKey: boolean, metaKey: boolean) => ({ ctrlKey, metaKey });

test("primary modifier uses command exclusively on macOS", () => {
	assertEquals(hasPrimaryModifier(modifiers(false, true), "darwin"), true);
	assertEquals(hasPrimaryModifier(modifiers(true, false), "darwin"), false);
	assertEquals(hasPrimaryModifier(modifiers(true, true), "darwin"), false);
});

test("primary modifier uses control exclusively outside macOS", () => {
	assertEquals(hasPrimaryModifier(modifiers(true, false), "linux"), true);
	assertEquals(hasPrimaryModifier(modifiers(false, true), "linux"), false);
	assertEquals(hasPrimaryModifier(modifiers(true, true), "linux"), false);
});

test("shortcut parser canonicalizes modifier order and casing", () => {
	const spec = parseShortcut("ALT control o");
	assertEquals(spec && canonicalShortcut(spec), "ctrl alt O");
});

test("shortcut parser rejects malformed chords", () => {
	assertEquals(parseShortcut(""), undefined);
	assertEquals(parseShortcut("ctrl"), undefined);
	assertEquals(parseShortcut("ctrl K L"), undefined);
	assertEquals(parseShortcut("ctrl K alt"), undefined);
	assertEquals(parseShortcut("ctrl ctrl K"), undefined);
	assertEquals(parseShortcut("meta K"), undefined);
});

test("shortcut matcher matches physical keys and rejects extra modifiers on both platforms", () => {
	const spec = parseShortcut("ctrl alt O")!;
	for (const darwin of [false, true]) {
		const primary = darwin ? { metaKey: true } : { ctrlKey: true };
		assertEquals(
			matchesShortcut({ ...primary, altKey: true, code: "KeyO" }, spec, darwin),
			true,
		);
		assertEquals(
			matchesShortcut({ ...primary, altKey: true, code: "KeyP" }, spec, darwin),
			false,
		);
		assertEquals(matchesShortcut({ ...primary, code: "KeyO" }, spec, darwin), false);
		assertEquals(
			matchesShortcut(
				{ ...primary, altKey: true, shiftKey: true, code: "KeyO" },
				spec,
				darwin,
			),
			false,
		);
		assertEquals(
			matchesShortcut(
				{ ctrlKey: true, metaKey: true, altKey: true, code: "KeyO" },
				spec,
				darwin,
			),
			false,
		);
	}
});

test("non-primary shortcuts reject control and command", () => {
	const spec = parseShortcut("alt F")!;
	assertEquals(matchesShortcut({ altKey: true, code: "KeyF" }, spec, false), true);
	assertEquals(
		matchesShortcut({ altKey: true, ctrlKey: true, code: "KeyF" }, spec, false),
		false,
	);
	assertEquals(
		matchesShortcut({ altKey: true, metaKey: true, code: "KeyF" }, spec, false),
		false,
	);
});

test("symbolic shortcuts accept the shift needed to type the symbol", () => {
	const spec = parseShortcut("ctrl ^")!;
	assertEquals(
		matchesShortcut({ metaKey: true, shiftKey: true, key: "^" }, spec, true),
		true,
	);
	assertEquals(
		matchesShortcut({ metaKey: true, shiftKey: true, key: "6" }, spec, true),
		false,
	);
	assertEquals(
		matchesShortcut({ ctrlKey: true, shiftKey: true, key: "^" }, spec, true),
		false,
	);
});

test("aria-keyshortcuts lists control and meta variants for primary chords", () => {
	assertEquals(
		ariaKeyshortcuts(parseShortcut("ctrl alt O")!),
		"Control+Alt+O Meta+Alt+O",
	);
	assertEquals(ariaKeyshortcuts(parseShortcut("alt shift T")!), "Alt+Shift+T");
	assertEquals(ariaKeyshortcuts(parseShortcut("ctrl /")!), "Control+/ Meta+/");
});
