import { chmod, mkdir, rm } from "node:fs/promises";
import { builtinModules } from "node:module";

import { fragPlugin } from "frag/plugin";

import { serverExternals } from "./build-externals.ts";

const outputRoot = "dist/npm";
const executable = `${outputRoot}/server-main.js`;

await rm(outputRoot, { recursive: true, force: true });
await mkdir(outputRoot, { recursive: true });
const result = await Bun.build({
	entrypoints: ["src/server-main.ts"],
	outdir: outputRoot,
	target: "bun",
	format: "esm",
	packages: "bundle",
	external: serverExternals,
	minify: true,
	// Let runtime-loaded pi extensions import the core modules embedded above.
	define: { PI_BUNDLED_NODE: "true" },
	banner: "#!/usr/bin/env bun",
	plugins: [fragPlugin()],
});
for (const log of result.logs) console.warn(log);
const worker = await Bun.build({
	entrypoints: ["src/extensions/codemode/worker.ts"],
	outdir: outputRoot,
	naming: "codemode-worker.js",
	target: "bun",
	format: "esm",
	minify: true,
});
for (const log of worker.logs) console.warn(log);
await chmod(executable, 0o755);

const builtins = new Set(builtinModules);
const source = (await Bun.file(executable).text()).replace(/^#!.*\n/, "");
const leaked = [
	...new Set(
		new Bun.Transpiler({ loader: "js" })
			.scanImports(source)
			.filter(
				(entry) =>
					entry.kind === "import-statement" &&
					!entry.path.startsWith("node:") &&
					!entry.path.startsWith("bun") &&
					!builtins.has(entry.path),
			)
			.map((entry) => entry.path),
	),
];
if (leaked.length > 0) {
	throw new Error(`npm bundle has unresolved static imports: ${leaked.join(", ")}`);
}
