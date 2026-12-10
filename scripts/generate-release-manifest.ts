import { readdir } from "node:fs/promises";
import { join } from "node:path";

import type { ReleaseAsset, ReleaseManifest } from "#src/update-check.ts";

const assetNamePattern =
	/^pi-ui-((?:linux|darwin|windows)-(?:x64|arm64))\.(?:tar\.zst|tar\.gz|zip)$/;

export async function generateReleaseManifest(
	directory: string,
	rawVersion: string,
): Promise<ReleaseManifest> {
	const version = rawVersion.replace(/^v/, "");
	const entries = (await readdir(directory)).sort();
	const assets: Record<string, ReleaseAsset> = {};

	for (const name of entries) {
		const match = assetNamePattern.exec(name);
		if (!match) continue;
		const key = match[1];
		if (!key) continue;
		const bytes = await Bun.file(join(directory, name)).bytes();
		const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
		assets[key] = { name, sha256, size: bytes.byteLength };
	}

	if (Object.keys(assets).length === 0) {
		throw new Error(`no release archives found in ${directory}`);
	}

	const manifest: ReleaseManifest = { version, assets };
	await Bun.write(
		join(directory, "manifest.json"),
		`${JSON.stringify(manifest, null, "\t")}\n`,
	);
	return manifest;
}

if (import.meta.main) {
	const [directory, rawVersion] = process.argv.slice(2);
	if (!directory || !rawVersion) {
		throw new Error(
			"usage: bun scripts/generate-release-manifest.ts <dir> <version>",
		);
	}
	const manifest = await generateReleaseManifest(directory, rawVersion);
	console.log(
		`wrote manifest.json for v${manifest.version} (${Object.keys(manifest.assets).length} assets)`,
	);
}
