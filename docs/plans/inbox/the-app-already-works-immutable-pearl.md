# Deeper Insights for the Daily Brief

> **Status:** Plan A is **implemented** (lean daily enrichment, always-on, ~free).
> Plan B (the on-click billed/cached deep-dive) has been split into its own inbox plan and
> is **not yet implemented**: `docs/plans/inbox/brief-deep-dive-on-click.md`.

## Context

The app already produces a valid daily **Brief**, but it read **generic**: a point-in-time
prescription with a single ≤600-char rationale and no trajectory. Root causes, by layer:

- **Data** (`connectors/snapshot.ts`): only "today + last 7 days" raw values — no trends.
- **Contract** (`store/briefSchema.ts`): insight had nowhere to live except `workout.rationale`
  (max 600).
- **Presentation** (`web/src/components/BriefView.tsx` + `ReadinessGauge.tsx`): the dashboard
  *stored but never displayed* `readiness.inputs` and `readiness.flags`.
- **Prompt** (`agent/prompts/coach.system.md`): asked for a terse prescription, never trajectory.

**Goal:** deliver a real value proposition across four dimensions — **Recovery, Session,
Week/block, Progress** — while honoring the cost principle.

**Chosen approach (user):** keep the automatic daily brief **lean**; add an **on-click, billed,
cached deep-dive** per section for depth on demand.

**Key enabler:** the SQLite `metrics` table (`store/queries.ts` `insertBrief`/`trends`) already
persists a daily series — `readiness`, `sleep_h`, `ans_charge`, `acute_cardio_load`,
`acute_muscle_load`, per-lift `*_top_kg`, `distance_km`. Trajectory needs **no new connector
fetches** — we reduce this existing history to compact signals in code.

## Shared principles
- **#1 cost:** daily run stays lean; deep analysis is opt-in.
- **#2 "render never calls the model":** preserved for *automatic* render. The drill-down is a
  **deliberate, documented, cached** exception — an explicit user action invokes the model and
  the result is persisted, so repeat views cost nothing.
- **Spec is authority:** schema changes are **additive + optional/defaulted** (no
  `schema_version` bump; old persisted briefs still parse). Specs updated to match.

The two plans are **independent and separately shippable**. Plan A (below) shipped first — a
cheap, immediate fix for "generic". Plan B layers on top and reuses A's history reducer
(`apps/server/src/agent/insights.ts`) but does not require it.

---

# PLAN A — Lean daily enrichment (always-on, ~free) — ✅ IMPLEMENTED

### A1. Contract: lift the ceiling + add insight fields
- `apps/server/src/store/briefSchema.ts`:
  - `workout.rationale`: `.max(600)` → `.max(1200)` (the single biggest limiter on visible insight).
  - Add two top-level fields (next to `tomorrow_preview`), additive + defaulted so old JSON parses:
    - `week_focus: z.string().default("")` — one line: what this block-week builds toward.
    - `progress_note: z.string().default("")` — one line: trajectory toward goal marks.
  - Keep `schema_version: z.literal(1)`.
- `apps/server/src/store/briefSchema.test.ts`: add (a) old brief w/o new fields parses → defaults `""`,
  (b) rationale up to 1200 ok / over rejected.
- Mirror the type in `apps/web/src/types.ts` (`week_focus: string; progress_note: string;`).

### A2. Data: compact trend reducer + `snapshot.progress`
- New pure module `apps/server/src/agent/insights.ts`:
  - `type Direction = "rising" | "stable" | "falling"`.
  - `summarizeSeries(points: {date,value}[]): { latest: number|null; delta: number|null; direction: Direction|null }`
    — deterministic (recent-half mean vs older-half mean, small relative threshold). Pure.
  - `MetricHistory` interface `{ series(key: string, days: number): {date,value}[] }`.
  - `buildProgress(history, config, date): Progress` — pulls series for `readiness`, `sleep_h`,
    `acute_cardio_load`, and per-lift `<slug>_top_kg` keys derived from `config.tracked_lifts`;
    computes `days_to_event` from `config.events`.
- Reuse, don't duplicate: **exported** the private `slug()` / `liftMetricKey()` from
  `store/queries.ts` so the per-lift metric keys match what `insertBrief` writes.
- `apps/server/src/connectors/snapshot.ts`:
  - Added a compact `progress` object to `SnapshotV1`:
    `{ lifts: {lift, latest_kg, delta, direction}[]; readiness_dir; sleep_dir; load_dir;
    days_to_event: {label, days}[] }`.
  - `assembleSnapshot` stays pure: `progress` is precomputed in `buildSnapshot` and passed via
    `SnapshotInputs`. `buildSnapshot` injects `opts.history?: MetricHistory` (default = DB-backed
    `trends()` wrapper), mirroring `opts.sources`. No history → neutral/empty `progress`.
  - `estimateTokens` stays under `TOKEN_BUDGET` (2500) — dry-run measured ~755 tokens.
- Tests: `apps/server/src/agent/insights.test.ts`, `connectors/snapshot.test.ts` (progress via
  injected fake history; budget still OK).

### A3. Prompt: ask for trajectory
- `apps/server/src/agent/prompt.ts`: the inline `BRIEF_JSON_SCHEMA` auto-includes the new fields.
  Added to OUTPUT_CONTRACT: fill `week_focus`/`progress_note`, rationale may run longer
  (bis ~1200 Z.) to include trajectory; both fields added to the "Deutsche Prosa" line.
- `apps/server/src/agent/prompts/coach.system.md`: added `## Trajektorie & Fortschritt` — uses
  `snapshot.progress` (Lift-Deltas, Readiness-/Schlaf-/Last-Richtung, `days_to_event`) to anchor
  the Begründung in the *development* and to fill `week_focus`/`progress_note`. Added `progress`
  to the `## Datenbasis` field list.
  - Follow-up: this file is gitignored and is *compiled* by onboarding (`docs/specs/03-ONBOARDING.md`,
    wizard + `coach.system.template.md` not yet built). When that template is created, mirror the
    `## Trajektorie & Fortschritt` guidance into it so a future recompile keeps it.

### A4. Surface it (render + web)
- `apps/server/src/store/renderMarkdown.ts`: added `## Wochenfokus` (from `week_focus`, if non-empty)
  and `## Fortschritt` (from `progress_note`). Updated `renderMarkdown.test.ts`.
- `apps/web/src/components/BriefView.tsx`: a `ReadinessDetail` block renders `readiness.inputs`
  (nulls skipped) + `readiness.flags` as chips with German labels (`sleep_short`→"Kurzer Schlaf",
  `sleep_debt`→"Schlafdefizit", `hrv_low`→"Niedrige HRV", `acute_load_high`→"Hohe akute Last",
  `rpe_drift`→"RPE-Drift", `spacing_conflict`→"Spacing-Konflikt", `injury_watch`→"Verletzungs-Watch",
  `credit_low`→"Credit niedrig"); plus `week_focus` ("Wochenfokus") and `progress_note`
  ("Fortschritt") sections. Chip styles added to `apps/web/src/styles.css`. Updated `BriefView.test.tsx`.

### Plan A verification (done)
1. `pnpm typecheck && pnpm test` → green (server 204, web 13).
2. `pnpm --filter @open-coach/server exec tsx src/cli.ts 2026-06-16 --dry-run` → `snapshot.progress`
   populated from real history (deadlift rising, readiness falling, `days_to_event` computed),
   token estimate ~755 < 2500 (**no credit spent**).
3. Remaining (manual, spends credit / needs running app): `... --force` to regenerate a brief and
   confirm a longer, trajectory-anchored rationale + `week_focus`/`progress_note` in
   `data/briefs/2026-06-16.{json,md}`; run server + web to eyeball readiness chips + new sections.

---

# PLAN B — On-click deep-dive (billed, cached)

Split into its own inbox plan — **not yet implemented**:
**`docs/plans/inbox/brief-deep-dive-on-click.md`**.
