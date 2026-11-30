import {
	FONT_SOURCES,
	type FontSource,
	type FontSubset,
	type StaticFontWeight,
} from "#src/fonts.ts";

const FONTSOURCE_CDN = "https://cdn.jsdelivr.net/fontsource/fonts";
const FONTSOURCE_VERSION = "5.3.0";

const UNICODE_RANGES: Readonly<Record<FontSubset, string>> = {
	cyrillic: "U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116",
	"latin-ext":
		"U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF",
	symbols2: "U+2000-2001, U+2004-2008, U+200A, U+23B8-23BD, U+2500-259F",
	latin: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
};

const WEIGHT_NAMES = {
	400: "Regular",
	500: "Medium",
	600: "SemiBold",
	700: "Bold",
} as const satisfies Record<StaticFontWeight, string>;

function localSources(
	family: string,
	style: "normal" | "italic",
	variable: boolean,
	weight?: StaticFontWeight,
): string[] {
	if (variable) {
		return style === "normal"
			? [`local("${family} Variable")`, `local("${family}")`]
			: [`local("${family} Variable Italic")`, `local("${family} Italic")`];
	}
	const weightName = weight === undefined ? "" : WEIGHT_NAMES[weight];
	if (style === "normal") {
		return weight === 400
			? [`local("${family} Regular")`, `local("${family}")`]
			: [`local("${family} ${weightName}")`];
	}
	return weight === 400
		? [`local("${family} Italic")`]
		: [`local("${family} ${weightName} Italic")`];
}

function renderRule(
	family: string,
	style: "normal" | "italic",
	weight: string,
	locals: readonly string[],
	url: string,
	format: string,
	unicodeRange?: string,
): string {
	const lines = [
		"@font-face {",
		`\tfont-family: "${family}";`,
		`\tfont-style: ${style};`,
		`\tfont-weight: ${weight};`,
		"\tfont-display: swap;",
		"\tsrc:",
		...locals.map((local) => `\t\t${local},`),
		`\t\turl("${url}")`,
		`\t\t\tformat("${format}");`,
	];
	if (unicodeRange) lines.push(`\tunicode-range: ${unicodeRange};`);
	lines.push("}");
	return lines.join("\n");
}

function renderFont(font: FontSource): string[] {
	const styles: readonly ("normal" | "italic")[] = font.italic
		? ["normal", "italic"]
		: ["normal"];
	const useUnicodeRange = font.subsets.length > 1;
	const rules: string[] = [];

	for (const style of styles) {
		if (font.variable) {
			const locals = localSources(font.family, style, true);
			const weight = `${font.weights[0]} ${font.weights[1]}`;
			for (const subset of font.subsets) {
				rules.push(
					renderRule(
						font.family,
						style,
						weight,
						locals,
						`${FONTSOURCE_CDN}/${font.id}:vf@${FONTSOURCE_VERSION}/${subset}-wght-${style}.woff2`,
						"woff2-variations",
						useUnicodeRange ? UNICODE_RANGES[subset] : undefined,
					),
				);
			}
		} else {
			for (const weight of font.weights) {
				const locals = localSources(font.family, style, false, weight);
				for (const subset of font.subsets) {
					rules.push(
						renderRule(
							font.family,
							style,
							String(weight),
							locals,
							`${FONTSOURCE_CDN}/${font.id}@${FONTSOURCE_VERSION}/${subset}-${weight}-${style}.woff2`,
							"woff2",
							useUnicodeRange ? UNICODE_RANGES[subset] : undefined,
						),
					);
				}
			}
		}
	}

	return rules;
}

const css = `${FONT_SOURCES.flatMap(renderFont).join("\n\n")}\n`;
await Bun.write(new URL("../src/ui/fonts.css", import.meta.url), css);
