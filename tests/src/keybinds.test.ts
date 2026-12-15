import { afterEach, test } from "bun:test";

import {
	activeKeybind,
	activeKeybindBindings,
	activeKeybindSpecs,
	keybindAria,
	parseKeybindOverrides,
	setActiveKeybinds,
} from "#src/keybinds.ts";
import { operatingSystem } from "#src/utils/platform.ts";
import { matchKeybind } from "#static/app/keybinds.js";
import { assertEquals } from "#testing/assertions";

afterEach(() => setActiveKeybinds({}));

test("default keybinds come from commands and focus actions", () => {
	assertEquals(activeKeybind("new-chat"), "ctrl O");
	assertEquals(activeKeybind("cycle-model-backward"), "ctrl shift P");
	assertEquals(activeKeybind("toggle-sessions"), "ctrl B");
	assertEquals(activeKeybind("focus-workspace-editor"), "alt E");
	assertEquals(activeKeybind("session-tree"), "");
});

test("overrides replace defaults and are canonicalized", () => {
	setActiveKeybinds(
		parseKeybindOverrides({ "new-chat": "ALT CONTROL n", "focus-prompt": "alt Q" }),
	);
	assertEquals(activeKeybind("new-chat"), "ctrl alt N");
	assertEquals(activeKeybind("focus-prompt"), "alt Q");
});

test("invalid, untyped, and unknown overrides keep the default", () => {
	setActiveKeybinds(
		parseKeybindOverrides({
			"new-chat": "n",
			"resume-session": "bogus",
			"toggle-review": 5,
			"unknown-action": "ctrl Z",
		}),
	);
	assertEquals(activeKeybind("new-chat"), "ctrl O");
	assertEquals(activeKeybind("resume-session"), "ctrl R");
	assertEquals(activeKeybind("toggle-review"), "ctrl G");
});

test("modal dialogs block guarded focus shortcuts but not new-chat actions", () => {
	const config = activeKeybindBindings();
	assertEquals(
		matchKeybind({ altKey: true, code: "KeyP" }, config, () => true),
		undefined,
	);
	const primary = operatingSystem === "darwin" ? { metaKey: true } : { ctrlKey: true };
	assertEquals(
		matchKeybind({ ...primary, code: "KeyO" }, config, () => true),
		"new-chat",
	);
});

test("dispatcher matches effective overrides on the running platform", () => {
	setActiveKeybinds({ "new-chat": "ctrl N" });
	const config = activeKeybindBindings();
	const primary = operatingSystem === "darwin" ? { metaKey: true } : { ctrlKey: true };
	assertEquals(matchKeybind({ ...primary, code: "KeyN" }, config), "new-chat");
	assertEquals(matchKeybind({ ...primary, code: "KeyO" }, config), undefined);
	assertEquals(
		matchKeybind({ ...primary, altKey: true, code: "KeyN" }, config),
		undefined,
	);
});

test("keybind aria reflects the effective chord", () => {
	setActiveKeybinds({ "new-chat": "ctrl N" });
	assertEquals(keybindAria("new-chat"), "Control+N Meta+N");
	assertEquals(keybindAria("focus-prompt"), "Alt+P");
});

test("activeKeybindSpecs includes effective overrides and session digit shortcuts", () => {
	setActiveKeybinds({ "new-chat": "ctrl alt N" });
	const { darwin, shortcuts } = activeKeybindSpecs();
	const has = (code: string, alt: boolean) =>
		shortcuts.some(
			(s) =>
				s.primary &&
				s.alt === alt &&
				!s.shift &&
				s.key.kind === "code" &&
				s.key.code === code,
		);
	assertEquals(darwin, operatingSystem === "darwin");
	assertEquals(has("KeyN", true), true);
	assertEquals(has("Digit9", false), true);
});
