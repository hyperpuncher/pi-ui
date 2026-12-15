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
- Shared controls: use native HTML plus semantic classes and `data-*` variants or sizes; do not wrap basic elements in JSX components solely for styling.
- Packaging: keep runtime code and assets compatible with standalone `bun build --compile` binaries.

## Validation

Run targeted checks during development. Before committing code changes, run:

```sh
bun run assets:build && bun run fmt && bun run --parallel lint check test
```
