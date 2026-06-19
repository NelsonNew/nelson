# design-sync notes — nelson

Repo-specific gotchas for `/design-sync`. Append a bullet whenever a sync teaches
us something.

## Setup facts

- **Not a published component library.** `@open-coach/web` is a private Vite app,
  no `main`/`module`/`exports` and no built library `dist/`. The converter entry is
  a hand-written barrel, `apps/web/ds-entry.tsx`, pinned via `cfg.entry`.
- **Do NOT let it fall into synth-entry mode.** Synth-entry `export *`s every
  `.tsx` in `src/`, including `main.tsx` — which imports the Vite-virtual
  `virtual:pwa-register` (esbuild can't resolve it) and calls `createRoot` at
  module load. That breaks the bundle. The explicit `cfg.entry` barrel avoids it.
- **Entry must live inside `apps/web`.** PKG_DIR is found by walking up from the
  entry to the first named `package.json`; `apps/web/package.json` is
  `@open-coach/web`, the repo root is `open-coach`. An entry in `.design-sync/`
  would resolve PKG_DIR to the repo root and break `srcDir`/`cssEntry`.
- **Build command:** none. `--node-modules apps/web/node_modules` (react/react-dom
  resolve there). esbuild bundles the `.tsx` barrel directly.
- **Fonts:** brand families `Spline Sans Variable` + `Spline Sans Mono Variable`
  come from `@fontsource-variable/*`, imported in `main.tsx` (NOT `@import`ed from
  `styles.css`) → wired via `cfg.extraFonts` so they ship in `fonts/`.
- **CSS is global + class-based** (`src/styles.css`, `cfg.cssEntry`); components
  import no CSS, so `_ds_bundle.css` is empty — the look lives entirely in
  `styles.css`. The `:root` tokens + dark `body` background render in each card.

## Components

- Four pure presentational components, app-internal, tightly coupled to domain
  types (`src/types.ts`): `ReadinessGauge`, `CreditGauge`, `BriefView`,
  `ErrorBanner` (+ `RetryButton`, exported but not carded). No providers/context.
- Preview sample data is inlined in `.design-sync/previews/*.tsx` (ported from
  `apps/web/src/components/BriefView.test.tsx` `baseBrief()`).
- **`Brief` type has `week_focus` + `progress_note`** (the test `baseBrief()`
  predates them) — include both in any preview `Brief` object.

## Re-sync risks

- Preview sample data is inlined (not `$ref`'d) — if the `Brief`/`UsageResponse`
  shapes in `src/types.ts` change, the inlined preview objects can silently drift
  from the real contract. Re-check previews against `src/types.ts` on re-sync.
- `apps/web/ds-entry.tsx` is a committed sync input; keep its export list in step
  with the components the design system should expose.
