import { rm } from "node:fs/promises";

import { shikiExternals } from "./build-externals.ts";
import { themePalettes } from "./theme-palettes.ts";

await rm("static/build", { recursive: true, force: true });

const palettes = await themePalettes();
await Bun.write(
	new URL("../src/ui/theme-palettes.json", import.meta.url),
	`${JSON.stringify(palettes, null, "\t")}\n`,
);
const results = await Promise.all([
	Bun.build({
		entrypoints: ["static/app/main.js"],
		outdir: "static/build",
		target: "browser",
		format: "esm",
		splitting: true,
		naming: {
			entry: "[name].js",
			chunk: "chunks/[name]-[hash].js",
			asset: "assets/[name]-[hash].[ext]",
		},
		define: { "process.env.NODE_ENV": JSON.stringify("production") },
		minify: true,
		// All client highlighting uses Highlights. Keep the optional Shiki
		// backend out of the browser bundles and the compiled executable.
		external: shikiExternals,
		// Pierre registers the diffs-container custom element (and its adopted
		// base stylesheet) through an import side effect. Bun's tree shaking
		// drops that module on Windows by missing the package sideEffects entry,
		// which renders file previews unstyled.
		ignoreDCEAnnotations: true,
	}),
	Bun.build({
		entrypoints: ["src/ui/app.css"],
		outdir: "static",
		naming: "[name].[ext]",
		minify: true,
	}),
]);

for (const result of results) {
	for (const log of result.logs) console.warn(log);
}
