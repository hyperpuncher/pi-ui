## Docs

- Bun: `~/docs/bun/`
- Datastar: `~/docs/datastar-docs/` (`tao.md` and `opinions.md` set the defaults), `~/docs/datastar/`
- Open Props: `~/docs/open-props/`
- Modern web guidance: `~/docs/modern-web-guidance/skills/modern-web-guidance/guides/`
- pi: `~/docs/pi/`

## Conventions

- Browser target: Baseline newly available. Prefer native platform features; do not add non-Baseline features or polyfills for unsupported browsers.
- Interactivity: Datastar with SSE wrappers in `src/server/datastar.ts` (use the `frag` skill for JSX and typed Datastar expressions).
- State and writes: prefer backend-owned UI state; use frontend signals only for local UI state and writes. Send writes with `ds.post()` and signals; use `<form>` only for native validation, never for form-encoded submission.
- Content rendering: `@pierre/words` (Markdown), `@pierre/highlights` (code highlighting), `@pierre/diffs`, `@pierre/trees`, and `pele` (Mermaid).
- Styling: project-owned semantic CSS over selective Open Props primitive packs, with central foundations and colocated feature styles.
- Colors: use OKLCH for project-owned UI colors, including translucent overlays and shadows; externally supplied code-highlighting themes are exempt.
- Shared controls: use native HTML plus semantic classes and `data-*` variants or sizes; do not wrap basic elements in JSX components solely for styling. Reuse `<ShortcutKbd>` + `activeKeybind()` for keybinds (never raw `<kbd>`), `<Icon>` for icons, and shared styles (`.btn`, `.switch`, `.segmented`, `.boxed-list`). Style native `<select>` elements (prefer `appearance: base-select`) or use segmented controls / native picker dialogs.
- Typography and copy: reserve `--font-mono` for code, file paths, and commands; use UI sans with `font-variant-numeric: tabular-nums` for counts and numeric badges. Refer to "the agent" in UI copy, not "pi".
- Alignment and pixel crispness: avoid subpixel misalignments everywhere; keep centered icons, dots, and indicator lanes on even-multiple pixel dimensions (prefer multiples of 4px so parity holds at 1x, 1.5x, and 2x DPR) and avoid fractional `ex`/`em` transform nudges.
- Visual verification: when changing dialogs or controls, check both light and dark modes plus empty and populated states.
- Packaging: keep runtime code and assets compatible with standalone `bun build --compile` binaries.

## Validation

Run targeted checks during development. Before committing code changes, run:

```sh
bun run assets:build && bun run fmt && bun run --parallel lint check test
```
