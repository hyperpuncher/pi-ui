import { test } from "bun:test";

import {
	completeFileValue,
	extractFilePrefix,
	extractSlashPrefix,
	nextPickerIndex,
} from "#static/app/pickers.js";
import { assertEquals } from "#testing/assertions";

test("extractFilePrefix finds the @ token at the caret", () => {
	assertEquals(extractFilePrefix("open @src/ui after", 12), {
		start: 5,
		end: 12,
		query: "src/ui",
	});
	assertEquals(extractFilePrefix("plain text", 10), undefined);
	assertEquals(extractFilePrefix("x=@src", 6), {
		start: 2,
		end: 6,
		query: "src",
	});
});

test("quoted file completions keep cursor inside directory quotes and consume closing quotes", () => {
	const firstMatch = extractFilePrefix("see @sp", 7);
	if (!firstMatch) throw new Error("Missing @ prefix");
	const dirDone = completeFileValue("see @sp", firstMatch, '"space dir/"');
	assertEquals(dirDone, { text: 'see "space dir/"', cursor: 15 });

	assertEquals(firstMatch.start, 4);
	const continuation = { start: 4, isQuoted: true };
	assertEquals(
		extractFilePrefix(dirDone.text, dirDone.cursor, continuation)?.query,
		'"space dir/',
	);

	const nestedInput = 'see "space dir/ne"';
	const nestedMatch = extractFilePrefix(nestedInput, 17, continuation);
	if (!nestedMatch) throw new Error("Missing quoted continuation");
	assertEquals(completeFileValue(nestedInput, nestedMatch, '"space dir/nested dir/"'), {
		text: 'see "space dir/nested dir/"',
		cursor: 26,
	});

	const fileInput = 'see "space dir/sp" after';
	const fileMatch = extractFilePrefix(fileInput, 17, continuation);
	if (!fileMatch) throw new Error("Missing quoted file continuation");
	assertEquals(completeFileValue(fileInput, fileMatch, '"space dir/space file.txt"'), {
		text: 'see "space dir/space file.txt"  after',
		cursor: 31,
	});
});

test("picker navigation stops at both visual boundaries", () => {
	assertEquals(nextPickerIndex(4, -1, -1), 0);
	assertEquals(nextPickerIndex(4, 0, 1), 0);
	assertEquals(nextPickerIndex(4, 3, -1), 3);
	assertEquals(nextPickerIndex(4, 0, -1), 1);
	assertEquals(nextPickerIndex(4, 1, -1), 2);
	assertEquals(nextPickerIndex(4, 1, 1), 0);
});

test("file completion preserves surrounding prompt text and directory flow", () => {
	const match = { start: 4, end: 7, query: "sr" };
	assertEquals(completeFileValue("see @sr now", match, "src/app.ts"), {
		text: "see src/app.ts  now",
		cursor: 15,
	});
	assertEquals(completeFileValue("see @sr", match, "src/"), {
		text: "see src/",
		cursor: 8,
	});
	// Continuing inside a completed directory works without a leading "@".
	assertEquals(extractFilePrefix("see src/ui", 10, { start: 4, isQuoted: false }), {
		start: 4,
		end: 10,
		query: "src/ui",
	});
	assertEquals(
		extractFilePrefix("see src/ after", 14, { start: 4, isQuoted: false }),
		undefined,
	);
});

test("extractSlashPrefix matches the current line and yields to @file", () => {
	const prompt = "/skill:native \n/docs pi\nkeep this line";
	assertEquals(extractSlashPrefix(prompt, "/skill:native \n/docs pi".length), {
		start: 15,
		end: 23,
		query: "docs pi",
	});
	assertEquals(extractSlashPrefix(prompt, prompt.length), undefined);
	assertEquals(extractSlashPrefix("/docs @src/ui", 13), undefined);
});
