import { resolveTheme } from "@pierre/diffs";
import { themes } from "@pierre/highlights/themes/loader";

const MAX_CHROMA = 0.158;
const ANSI_SERIES = ["blue", "yellow", "red", "magenta", "cyan", "green"] as const;

type Oklch = { l: number; c: number; h: number };

// A 100% mix converts hex and display-p3 to the same space without changing hue.
export function oklch(value: string): Oklch {
	const css = Bun.color(`color-mix(in oklch, ${value} 100%, black)`, "css");
	const match = css?.match(/^oklch\((\S+)% (\S+) ([^ )]+)/);
	if (!match) throw new Error(`Cannot convert ${value} to OKLCH: ${css}`);
	return {
		l: Number(match[1]),
		c: Number(match[2]),
		h: match[3] === "none" ? 0 : Number(match[3]),
	};
}

export function luminance(hex: string): number {
	const [r, g, b] = Bun.color(hex, "[rgb]")!;
	const linear = (byte: number) => {
		const channel = byte / 255;
		return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

async function palette(name: string): Promise<string[]> {
	const { colors, type } = await resolveTheme(name, "highlights");
	if (!colors) throw new Error(`Missing theme colors: ${name}`);
	const dark = type === "dark";
	// --surface-pane: Open Props gray-14 / gray-0.
	const pane = luminance(dark ? "#121212" : "#fcfcfc") + 0.05;
	const ansi = ANSI_SERIES.map((key) => oklch(colors[`terminal.ansi.${key}`]));
	const scale = Math.min(1, MAX_CHROMA / Math.max(...ansi.map((color) => color.c)));

	const fit = ({ l, c, h }: Oklch, contrast = 3): string => {
		for (; l >= 0 && l <= 100; l += dark ? 1 : -1) {
			const hex = Bun.color(`oklch(${l}% ${c} ${h})`, "hex")!;
			const ink = luminance(hex) + 0.05;
			if ((dark ? ink / pane : pane / ink) >= contrast + 0.05) return hex;
		}
		throw new Error(`Invalid palette: ${name}`);
	};
	const fitInk = (value: string, contrast = 4.5): string => {
		const { l, c, h } = oklch(value);
		return fit({ l, c: Math.min(c, MAX_CHROMA), h }, contrast);
	};

	const charts = ansi.map(({ l, c, h }) =>
		fit({
			l: dark ? l + Math.max(0, 80 - l) * (1 - scale) * 1.6 : l,
			c: c * scale,
			h,
		}),
	);
	for (const [a, b] of [
		[0, 3],
		[1, 2],
	] as const) {
		charts.push(fit(oklch(`color-mix(in oklch, ${charts[a]} 55%, ${charts[b]})`)));
	}

	// Prefer a syntax color far from the other series when ANSI slots repeat.
	if (new Set(charts).size < charts.length) {
		const { style } = (await themes[name]()).default;
		const syntaxColors = Object.values(style.syntax ?? {})
			.map((token) => (typeof token === "string" ? token : token?.color))
			.filter((raw): raw is string => Boolean(raw))
			.map((raw) => fitInk(raw, 3));
		for (const [i, value] of charts.entries()) {
			if (charts.indexOf(value) === i) continue;
			const used = charts.map(oklch);
			let best = 0;
			for (const candidate of syntaxColors) {
				const { l, c, h } = oklch(candidate);
				// Squared OKLab distance in polar coordinates.
				const distance = Math.min(
					...used.map(
						(p) =>
							((p.l - l) / 100) ** 2 +
							p.c ** 2 +
							c ** 2 -
							2 * p.c * c * Math.cos(((p.h - h) * Math.PI) / 180),
					),
				);
				if (distance > best) {
					best = distance;
					charts[i] = candidate;
				}
			}
		}
	}

	const deleted = fitInk(colors["gitDecoration.deletedResourceForeground"]);
	// Order must match PALETTE_PROPERTIES in src/ui/theme-palette.ts.
	return [
		deleted,
		fitInk(colors["gitDecoration.modifiedResourceForeground"]),
		fitInk(colors["gitDecoration.addedResourceForeground"]),
		fitInk(colors["editorWarning.foreground"] ?? charts[1]),
		fitInk(colors["editorError.foreground"] ?? deleted),
		...charts,
	];
}

export async function themePalettes(): Promise<Record<string, string[]>> {
	return Object.fromEntries(
		await Promise.all(
			Object.keys(themes).map(async (name): Promise<[string, string[]]> => [
				name,
				await palette(name),
			]),
		),
	);
}
