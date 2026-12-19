import { mkdir } from "node:fs/promises";

import { fragPlugin } from "frag/plugin";

import { serverExternals } from "./build-externals.ts";

await mkdir("dist", { recursive: true });
const result = await Bun.build({
	entrypoints: ["src/server-main.ts", "src/extensions/codemode/worker.ts"],
	root: ".",
	compile: {
		aot: true,
		aotAllowCodeFromDisk: true,
		aotOrder: process.env.PI_UI_AOT_ORDER || undefined,
		aotRecordOrder: process.env.PI_UI_AOT_RECORD_ORDER === "1",
		assets: ["./static"],
		autoloadBunfig: false,
		outfile: "./dist/pi-ui",
	},
	external: serverExternals,
	format: "esm",
	minify: true,
	plugins: [fragPlugin()],
});

for (const log of result.logs) console.warn(log);
if (!result.success) {
	process.exitCode = 1;
}
