import { isRecord, isString } from "#src/utils/type-guards.ts";

export type FontKind = "sans" | "mono";

export type FontSubset = "cyrillic" | "latin-ext" | "symbols2" | "latin";
export type StaticFontWeight = 400 | 500 | 600 | 700;

export type FontSource = Readonly<
	{
		kind: FontKind;
		family: string;
		id: string;
		italic: boolean;
		subsets: readonly FontSubset[];
	} & (
		| { variable: true; weights: readonly [number, number] }
		| { variable: false; weights: readonly StaticFontWeight[] }
	)
>;

export type FontPreferences = Readonly<{
	mono: string;
	sans: string;
}>;

const SYSTEM_FONT = "system";

const LATIN: readonly FontSubset[] = ["latin"];
const LATIN_EXT: readonly FontSubset[] = ["latin-ext", "latin"];
const CYRILLIC_LATIN: readonly FontSubset[] = ["cyrillic", "latin-ext", "latin"];
const SYMBOLS_LATIN: readonly FontSubset[] = ["latin-ext", "symbols2", "latin"];
const CYRILLIC_SYMBOLS_LATIN: readonly FontSubset[] = [
	"cyrillic",
	"latin-ext",
	"symbols2",
	"latin",
];

export const FONT_SOURCES: readonly FontSource[] = [
	{
		kind: "mono",
		family: "Atkinson Hyperlegible Mono",
		id: "atkinson-hyperlegible-mono",
		variable: true,
		weights: [200, 800],
		italic: true,
		subsets: LATIN_EXT,
	},
	{
		kind: "mono",
		family: "Cascadia Code",
		id: "cascadia-code",
		variable: true,
		weights: [200, 700],
		italic: true,
		subsets: CYRILLIC_SYMBOLS_LATIN,
	},
	{
		kind: "mono",
		family: "Cascadia Mono",
		id: "cascadia-mono",
		variable: true,
		weights: [200, 700],
		italic: true,
		subsets: CYRILLIC_SYMBOLS_LATIN,
	},
	{
		kind: "mono",
		family: "Commit Mono",
		id: "commit-mono",
		variable: false,
		weights: [400, 500, 600],
		italic: true,
		subsets: LATIN,
	},
	{
		kind: "mono",
		family: "Fira Code",
		id: "fira-code",
		variable: true,
		weights: [300, 700],
		italic: false,
		subsets: CYRILLIC_SYMBOLS_LATIN,
	},
	{
		kind: "mono",
		family: "Geist Mono",
		id: "geist-mono",
		variable: true,
		weights: [100, 900],
		italic: true,
		subsets: CYRILLIC_SYMBOLS_LATIN,
	},
	{
		kind: "mono",
		family: "IBM Plex Mono",
		id: "ibm-plex-mono",
		variable: false,
		weights: [400, 500, 600],
		italic: true,
		subsets: CYRILLIC_LATIN,
	},
	{
		kind: "mono",
		family: "Intel One Mono",
		id: "intel-one-mono",
		variable: true,
		weights: [300, 700],
		italic: true,
		subsets: SYMBOLS_LATIN,
	},
	{
		kind: "mono",
		family: "Iosevka",
		id: "iosevka",
		variable: false,
		weights: [400, 500, 600],
		italic: true,
		subsets: LATIN,
	},
	{
		kind: "mono",
		family: "JetBrains Mono",
		id: "jetbrains-mono",
		variable: true,
		weights: [100, 800],
		italic: true,
		subsets: CYRILLIC_LATIN,
	},
	{
		kind: "mono",
		family: "Maple Mono",
		id: "maple-mono",
		variable: false,
		weights: [400, 500, 600],
		italic: true,
		subsets: LATIN,
	},
	{
		kind: "mono",
		family: "Martian Mono",
		id: "martian-mono",
		variable: true,
		weights: [100, 800],
		italic: false,
		subsets: CYRILLIC_LATIN,
	},
	{
		kind: "mono",
		family: "Monaspace Neon",
		id: "monaspace-neon",
		variable: false,
		weights: [400, 500, 600],
		italic: true,
		subsets: LATIN,
	},
	{
		kind: "mono",
		family: "Roboto Mono",
		id: "roboto-mono",
		variable: true,
		weights: [100, 700],
		italic: true,
		subsets: CYRILLIC_LATIN,
	},
	{
		kind: "mono",
		family: "Source Code Pro",
		id: "source-code-pro",
		variable: true,
		weights: [200, 900],
		italic: true,
		subsets: CYRILLIC_LATIN,
	},
	{
		kind: "mono",
		family: "Space Mono",
		id: "space-mono",
		variable: false,
		weights: [400, 700],
		italic: true,
		subsets: LATIN_EXT,
	},
	{
		kind: "mono",
		family: "Ubuntu Mono",
		id: "ubuntu-mono",
		variable: false,
		weights: [400, 700],
		italic: true,
		subsets: CYRILLIC_LATIN,
	},
	{
		kind: "mono",
		family: "Victor Mono",
		id: "victor-mono",
		variable: true,
		weights: [100, 700],
		italic: true,
		subsets: CYRILLIC_LATIN,
	},
	{
		kind: "sans",
		family: "Atkinson Hyperlegible Next",
		id: "atkinson-hyperlegible-next",
		variable: true,
		weights: [200, 800],
		italic: true,
		subsets: LATIN_EXT,
	},
	{
		kind: "sans",
		family: "Geist",
		id: "geist",
		variable: true,
		weights: [100, 900],
		italic: true,
		subsets: CYRILLIC_LATIN,
	},
	{
		kind: "sans",
		family: "IBM Plex Sans",
		id: "ibm-plex-sans",
		variable: true,
		weights: [100, 700],
		italic: true,
		subsets: CYRILLIC_LATIN,
	},
	{
		kind: "sans",
		family: "Inter",
		id: "inter",
		variable: true,
		weights: [100, 900],
		italic: true,
		subsets: CYRILLIC_LATIN,
	},
	{
		kind: "sans",
		family: "Manrope",
		id: "manrope",
		variable: true,
		weights: [200, 800],
		italic: false,
		subsets: CYRILLIC_LATIN,
	},
	{
		kind: "sans",
		family: "Source Sans 3",
		id: "source-sans-3",
		variable: true,
		weights: [200, 900],
		italic: true,
		subsets: CYRILLIC_LATIN,
	},
];

export function fontOptions(kind: FontKind): readonly string[] {
	return [
		SYSTEM_FONT,
		...FONT_SOURCES.flatMap((font) => (font.kind === kind ? [font.family] : [])),
	];
}

const DEFAULT_FONTS = {
	mono: SYSTEM_FONT,
	sans: SYSTEM_FONT,
} satisfies FontPreferences;
let activeFonts = DEFAULT_FONTS;

export function defaultFonts(): FontPreferences {
	return { ...DEFAULT_FONTS };
}

export function findFontOption<Value>(kind: FontKind, value: Value): string | undefined {
	return isString(value) ? fontOptions(kind).find((font) => font === value) : undefined;
}

export function fontLabel(kind: FontKind, font: string): string {
	if (font !== SYSTEM_FONT) return font;
	return kind === "mono" ? "System mono" : "System";
}

export function validFonts<Value>(value: Value): FontPreferences | undefined {
	if (!isRecord(value)) return undefined;
	const mono = findFontOption("mono", value.mono);
	const sans = findFontOption("sans", value.sans);
	return mono && sans ? { mono, sans } : undefined;
}

export function getActiveFonts(): FontPreferences {
	return activeFonts;
}

export function setActiveFonts(fonts: FontPreferences): void {
	activeFonts = { mono: fonts.mono, sans: fonts.sans };
}

export function activeFontStacks() {
	return {
		mono: fontStack("mono", activeFonts.mono),
		sans: fontStack("sans", activeFonts.sans),
	};
}

export function fontStack(kind: FontKind, name: string): string {
	const fallback =
		kind === "mono"
			? 'ui-monospace, "SF Mono", "Cascadia Mono", monospace'
			: "ui-sans-serif, system-ui, sans-serif";
	return name === SYSTEM_FONT ? fallback : `${quoteFontName(name)}, ${fallback}`;
}

function quoteFontName(name: string): string {
	return `"${name.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}
