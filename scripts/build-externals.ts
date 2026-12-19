/** Unused dynamic Shiki backend subpaths (keeps static `shiki/core` and `shiki/textmate` bundled). */
export const shikiExternals = [
	"shiki/langs",
	"shiki/themes",
	"shiki/wasm",
	"shiki/engine/*",
	"@shikijs/themes/*",
	"@shikijs/langs/*",
	"@shikijs/engine-*",
];

/** Server packages that both the executable and the npm build leave out. */
export const serverExternals = [
	// pi-ui replaces pi's Photon image processing with Bun.Image.
	"@silvia-odwyer/photon-node",
	// Pi falls back to eager languages when its terminal-only catalog is absent.
	"highlight.js/lib/index.js",
	// All syntax highlighting uses @pierre/highlights; keep the optional Shiki backend out.
	...shikiExternals,
];
