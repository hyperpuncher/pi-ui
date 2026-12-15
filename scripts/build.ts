import { mkdir } from "node:fs/promises";

import { fragPlugin } from "frag/plugin";

import { serverExternals } from "./build-externals.ts";

const supportedTargets: readonly Bun.Build.CompileTarget[] = [
	"bun-darwin-x64",
	"bun-darwin-arm64",
	"bun-linux-x64",
	"bun-linux-arm64",
	"bun-linux-x64-musl",
	"bun-linux-arm64-musl",
	"bun-windows-x64",
	"bun-windows-arm64",
];

function resolveCompileTarget(
	value: string | undefined,
): Bun.Build.CompileTarget | undefined {
	if (!value) return undefined;
	const match = supportedTargets.find((candidate) => candidate === value);
	if (!match) throw new Error(`unsupported PI_UI_BUILD_TARGET: ${value}`);
	return match;
}

const target = resolveCompileTarget(process.env.PI_UI_BUILD_TARGET);
const compile = target
	? { assets: ["./static"], outfile: "./dist/pi-ui", target }
	: { assets: ["./static"], outfile: "./dist/pi-ui" };

await mkdir("dist", { recursive: true });
const result = await Bun.build({
	entrypoints: ["src/server-main.ts", "src/extensions/codemode/worker.ts"],
	root: ".",
	compile,
	external: serverExternals,
	format: "esm",
	minify: true,
	bytecode: true,
	plugins: [fragPlugin()],
});

for (const log of result.logs) console.warn(log);
if (!result.success) {
	process.exitCode = 1;
}
