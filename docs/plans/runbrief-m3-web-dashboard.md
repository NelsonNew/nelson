# M3 — Web dashboard (apps/web PWA)

> Phase 3 of 3. Depends on M2 (`runbrief-m2-server-scheduler-inbox.md`) for the API.
> Spec: `docs/specs/00-PROJECT-CONTEXT.md` (principle #2), `02-RUNBRIEF-CORE.md` §10.

## Context

M2 serves the persisted Brief + gauges over HTTP. M3 scaffolds the React + Vite
PWA that renders them. The dashboard **renders persisted data only — it never
calls the model** (principle #2): today's brief, a readiness gauge, a credit/usage
gauge, the last error (if any) with a retry button → `POST /generate`.

`apps/web` currently contains only a `package.json` placeholder.

## Prerequisites
- **Add web deps:** `react`, `react-dom`; dev: `vite`, `@vitejs/plugin-react`,
  `typescript`, `@types/react`, `@types/react-dom`, `vite-plugin-pwa`. Light test
  deps: `@testing-library/react`, `jsdom`.
- The **Brief type** is owned by the server (zod). To avoid bundling server/node
  deps into the web app, **hand-mirror** a minimal `Brief` TS type in
  `apps/web/src/types.ts` for now (note: extract a shared `@open-coach/contract`
  package later, generated from `BriefV1`, as the proper fix).

## Files
- `index.html`, `src/main.tsx`, `tsconfig.json`.
- `vite.config.ts` — `@vitejs/plugin-react` + `vite-plugin-pwa`
  (`registerType:"autoUpdate"`); dev `server.proxy` for `/api`, `/generate`,
  `/usage`, `/trends` → `http://localhost:${PORT}`.
- `src/api.ts` — typed fetch wrappers: `getLatestBrief()`, `generate({date?,force?})`,
  `getUsage()`, `getTrends(metric,days)`.
- `src/App.tsx` — fetch latest brief + usage on mount; layout the components below;
  surface error state.
- Components:
  - `BriefView` — workout title/type, `loads` table (Lift · Last · Schema · RPE)
    **or** the run block, `rationale`, `skill_primers`, `mobility_required`,
    `flags_for_user`, `tomorrow_preview`. German labels matching the `.md` render.
  - `ReadinessGauge` — `readiness.score` + level color (green/yellow/red).
  - `CreditGauge` — from `/usage`; highlight when `credit_low`.
  - `ErrorBanner` + `RetryButton` — shows `lastError`; retry calls `POST /generate`
    then refetches.
- PWA: `manifest.webmanifest` + icons; offline app-shell renders the last cached
  brief (workbox via `vite-plugin-pwa`).

## Build & serve
- Dev: two processes — `pnpm --filter @open-coach/web dev` (Vite, proxies to the
  server) + `pnpm --filter @open-coach/server dev`.
- Prod: `pnpm --filter @open-coach/web build` → `dist/`; M2's `@fastify/static`
  serves it from the server origin (no proxy needed).

## Tests (light)
- `BriefView.test.tsx` — renders a sample Brief: strength-day shows the loads
  table; run-day shows the run block; flags render.
- `api.test.ts` — fetch wrappers hit the right paths/shapes (mock `fetch`).

## Verification
1. `pnpm --filter @open-coach/web dev` (with the server running) → open the Vite
   URL; today's Brief renders with readiness + credit gauges.
2. Retry button triggers `POST /generate` and refreshes the view.
3. Reload offline → cached brief still shows (PWA shell).
4. Prod path: build web, `pnpm --filter @open-coach/server start`, open
   `http://localhost:5599` → server-served dashboard works without the Vite proxy.

## Open questions
- Share the Brief type via a small `@open-coach/contract` package (generated from
  `BriefV1`) vs. the hand-mirror above — recommend the package once M1–M3 settle.
- Source for PWA icon assets.
