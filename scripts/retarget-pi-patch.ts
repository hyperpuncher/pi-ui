import { $ } from "bun";

import packageJson from "#package";
import { version } from "#pi/package.json";

const prefix = "@earendil-works/pi-coding-agent@";
const patch = "patches/pi-sdk-version.patch";
const sdkImport =
	'import { version as sdkVersion } from "../package.json" with { type: "json" };';
const from = 'export const VERSION = pkg.version || "0.0.0";';
const to = "export const VERSION = sdkVersion;";

const raw = await Bun.file(
	"node_modules/@earendil-works/pi-coding-agent/dist/config.js",
).text();
const lines = raw.replace(`${sdkImport}\n`, "").replace(to, from).split("\n");
const i = lines.indexOf(from);
if (i === -1) throw new Error(`Missing ${from} in dist/config.js`);

const hunk = lines.slice(i - 3, i + 4);
const diff = [
	"diff --git a/dist/config.js b/dist/config.js",
	"--- a/dist/config.js",
	"+++ b/dist/config.js",
	`@@ -${i - 2},7 +${i - 2},8 @@`,
	...hunk.slice(0, 3).map((l) => ` ${l}`),
	`-${from}`,
	`+${sdkImport}`,
	`+${to}`,
	...hunk.slice(4).map((l) => ` ${l}`),
	"",
].join("\n");

const patchedDependencies = Object.fromEntries([
	...Object.entries(packageJson.patchedDependencies).filter(
		([key, file]) => !key.startsWith(prefix) || file !== patch,
	),
	[`${prefix}${version}`, patch],
]);

await Bun.write(patch, diff);
await Bun.write(
	"package.json",
	`${JSON.stringify({ ...packageJson, patchedDependencies }, null, "\t")}\n`,
);
await $`bun install`;
await $`bun test tests/src/agent/bundled-catalog.test.ts`;
