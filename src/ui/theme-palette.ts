import { type CodeThemes, DEFAULT_CODE_THEMES } from "#src/pierre-theme.ts";
import themePalettes from "#src/ui/theme-palettes.json" with { type: "json" };

export const PALETTE_PROPERTIES = [
	"--git-deleted",
	"--git-modified",
	"--status-success",
	"--status-warning",
	"--status-error",
	"--chart-1",
	"--chart-2",
	"--chart-3",
	"--chart-4",
	"--chart-5",
	"--chart-6",
	"--chart-7",
	"--chart-8",
] as const;

export type ThemePaletteValues = readonly string[];

const palettes: Readonly<Record<string, ThemePaletteValues>> = themePalettes;

/** Returns CSS custom property entries combining the active light and dark syntax themes via light-dark(). */
export function themePaletteEntries(themes: CodeThemes): [string, string][] {
	const light = palettes[themes.light] ?? palettes[DEFAULT_CODE_THEMES.light]!;
	const dark = palettes[themes.dark] ?? palettes[DEFAULT_CODE_THEMES.dark]!;
	return PALETTE_PROPERTIES.map((name, index) => [
		name,
		`light-dark(${light[index]!}, ${dark[index]!})`,
	]);
}

export function themePaletteStyle(themes: CodeThemes): string {
	return themePaletteEntries(themes)
		.map(([name, value]) => `${name}: ${value};`)
		.join(" ");
}
