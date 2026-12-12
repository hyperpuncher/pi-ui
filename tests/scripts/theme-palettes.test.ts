import { expect, test } from "bun:test";

import { themes } from "@pierre/highlights/themes/loader";

import { PALETTE_PROPERTIES } from "#src/ui/theme-palette.ts";
import generatedPalettes from "#src/ui/theme-palettes.json" with { type: "json" };

import { luminance, oklch, themePalettes } from "../../scripts/theme-palettes.ts";

test("generated theme palettes match bundled themes with accessible contrast and bounded chroma", async () => {
	const palettes = await themePalettes();
	expect<Record<string, readonly string[]>>(generatedPalettes).toEqual(palettes);

	for (const [name, load] of Object.entries(themes)) {
		const { appearance } = (await load()).default;
		const pane = luminance(appearance === "dark" ? "#121212" : "#fcfcfc") + 0.05;
		const contrast = (value: string) => {
			const ink = luminance(value) + 0.05;
			return Math.max(pane / ink, ink / pane);
		};
		const values = palettes[name]!;
		expect(values.length, name).toBe(PALETTE_PROPERTIES.length);
		const series = values.slice(5);
		expect(new Set(series).size, name).toBe(8);
		for (const [index, property] of PALETTE_PROPERTIES.entries()) {
			const value = values[index]!;
			const minContrast = property.startsWith("--chart-") ? 3 : 4.5;
			expect(contrast(value), `${name} ${property}`).toBeGreaterThanOrEqual(
				minContrast,
			);
			expect(oklch(value).c, `${name} ${property} chroma`).toBeLessThanOrEqual(
				0.165,
			);
		}
	}
});
