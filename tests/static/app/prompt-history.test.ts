import { test } from "bun:test";

import { PromptHistoryNavigator } from "#static/app/prompt-history.js";
import { assertEquals } from "#testing/assertions";

test("prompt history browses newest first and restores the empty draft", () => {
	const history = new PromptHistoryNavigator();
	history.sync(JSON.stringify(["third", "second", "first"]));

	assertEquals(history.navigate("", "up"), { value: "third", cursor: "start" });
	assertEquals(history.navigate("third", "up"), {
		value: "second",
		cursor: "start",
	});
	assertEquals(history.navigate("second", "up"), {
		value: "first",
		cursor: "start",
	});
	assertEquals(history.navigate("first", "up"), {
		value: "first",
		cursor: "start",
	});
	assertEquals(history.navigate("first", "down"), {
		value: "second",
		cursor: "end",
	});
	assertEquals(history.navigate("second", "down"), {
		value: "third",
		cursor: "end",
	});
	assertEquals(history.navigate("third", "down"), { value: "", cursor: "end" });
});

test("prompt history only starts from an empty prompt", () => {
	const history = new PromptHistoryNavigator();
	history.sync(JSON.stringify(["previous"]));

	assertEquals(history.navigate("draft", "up"), undefined);
	assertEquals(history.navigate("", "down"), undefined);
	assertEquals(history.navigate("", "up"), { value: "previous", cursor: "start" });
});

test("prompt history resets when the session history changes", () => {
	const history = new PromptHistoryNavigator();
	history.sync(JSON.stringify(["session one"]));
	assertEquals(history.navigate("", "up")?.value, "session one");

	history.sync(JSON.stringify(["session two"]));
	assertEquals(history.navigate("", "up")?.value, "session two");
});
