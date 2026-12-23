import { test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import {
	appConfigSchemaUrl,
	defaultToolsConfig,
	parseAppPreferences,
	parseToolsConfig,
} from "#src/config-schema.ts";
import { ensureAppConfig, updateAppConfig } from "#src/server/app-config.ts";
import { assertEquals } from "#testing/assertions";
import { makeTempDir } from "#testing/temp";

test("app config is created with its schema", async () => {
	const directory = await makeTempDir();
	const path = join(directory, "nested", "config.json");
	try {
		const config = await ensureAppConfig(path);
		assertEquals(config, { $schema: appConfigSchemaUrl });
		assertEquals(JSON.parse(await Bun.file(path).text()), config);
	} finally {
		await rm(directory, { recursive: true });
	}
});

test("app config creation preserves an existing file", async () => {
	const directory = await makeTempDir();
	const path = join(directory, "config.json");
	const existing = { future: true };
	try {
		await Bun.write(path, JSON.stringify(existing));
		assertEquals(await ensureAppConfig(path), existing);
		assertEquals(JSON.parse(await Bun.file(path).text()), existing);
	} finally {
		await rm(directory, { recursive: true });
	}
});

test("app config updates preserve existing fields and schema", async () => {
	const directory = await makeTempDir();
	const path = join(directory, "config.json");
	try {
		await Bun.write(path, JSON.stringify({ future: true }));
		await updateAppConfig((config) => {
			config.fonts = { mono: "Fira Code", sans: "IBM Plex Sans" };
		}, path);
		assertEquals(JSON.parse(await Bun.file(path).text()), {
			future: true,
			fonts: { mono: "Fira Code", sans: "IBM Plex Sans" },
			$schema: appConfigSchemaUrl,
		});
	} finally {
		await rm(directory, { recursive: true });
	}
});

test("parseAppPreferences supports updates mode and legacy updateCheck false", () => {
	assertEquals(parseAppPreferences({}).updates, "auto");
	assertEquals(parseAppPreferences({ updates: "check" }).updates, "check");
	assertEquals(parseAppPreferences({ updates: "off" }).updates, "off");
	assertEquals(parseAppPreferences({ updateCheck: false }).updates, "off");
	assertEquals(
		parseAppPreferences({ updates: "check", updateCheck: false }).updates,
		"check",
	);
});

test("parseToolsConfig defaults all built-in tools to true and applies boolean overrides", () => {
	assertEquals(parseToolsConfig(undefined), defaultToolsConfig);
	assertEquals(
		parseToolsConfig({
			codemode: false,
			fetchUrl: false,
			renderHtml: "invalid",
		}),
		{
			codemode: false,
			fetchUrl: false,
			mcp: true,
			renderHtml: true,
		},
	);
});
