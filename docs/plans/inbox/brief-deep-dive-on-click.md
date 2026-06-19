# On-Click Deep-Dive for the Daily Brief (Plan B)

## Context

The daily **Brief** is now lean but trajectory-aware: **Plan A** shipped — the contract
carries `week_focus`/`progress_note` and a wider `rationale` (1200), the snapshot carries
a compact `progress` object reduced from the persisted `metrics` series, the prompt asks
for trajectory, and the dashboard surfaces readiness inputs/flags + the new sections.
(See the implemented Plan A in `docs/plans/inbox/the-app-already-works-immutable-pearl.md`.)

This plan layers the **second tier** on top: an **on-click, billed, cached deep-dive** per
section, for depth on demand. The automatic daily brief stays cheap; when the user wants
more, a deliberate click invokes the model once and the result is persisted, so repeat
views cost nothing.

**Plan B is independent and separately shippable.** It reuses Plan A's history reducer
(`apps/server/src/agent/insights.ts`) and the existing `trends()` reader, but does not
require any further changes to Plan A.

## Shared principles
- **#1 cost:** the daily run stays lean; deep analysis is strictly opt-in.
- **#2 "render never calls the model":** preserved for the *automatic* render. The drill-down
  is a **deliberate, documented, cached** exception — an explicit user action invokes the
  model and the result is persisted, so repeat views cost nothing.
- **Spec is authority:** deep-dives are **supplementary**, never part of the Brief contract;
  the Brief stays the stable interface. Specs are updated to match (B6).

---

## B1. Persisted cache store
- `apps/server/src/store/schema.sql`: add (applied idempotently by `db.ts` — `openDb()` execs
  the schema on every open, `CREATE TABLE IF NOT EXISTS`; no migration code):
  ```sql
  CREATE TABLE IF NOT EXISTS deepdives (
    date TEXT NOT NULL, section TEXT NOT NULL, text TEXT NOT NULL,
    generated_at TEXT NOT NULL, cost_usd REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (date, section)
  );
  ```
- `apps/server/src/store/queries.ts`: `getDeepDive(db,date,section)`,
  `listDeepDiveSections(db,date)`, `insertDeepDive(db,{...})` (INSERT OR REPLACE). Test roundtrip
  (`store/queries.test.ts` already uses `openDb(tempPath)` + temp dirs — follow that pattern).

## B2. Share the SDK runner
- Extract `runAgentSdk` + `AgentUsage`/`ZERO_USAGE`/`AgentResult`/`RunAgent` from
  `apps/server/src/agent/runBrief.ts` into `apps/server/src/agent/agentSdk.ts` (re-export from
  runBrief for back-compat). Keep the **2026-06-15 billing caveat** comment verbatim (CLAUDE.md
  mandate). Lets the deep-dive reuse the exact SDK call with read-only options.

## B3. Read-only engine `runDeepDive`
- New `apps/server/src/agent/runDeepDive.ts`:
  - `type DeepDiveSection = "recovery" | "session" | "week" | "progress"`.
  - `runDeepDive({date,section,force?}, deps): Promise<{status:"ok",text,usage,cached} | {status:"failed",error}>`.
  - Guard: `if (!force)` and `getDeepDive` hit → return cached (`usage: ZERO_USAGE`, `cached:true`) —
    no model call, mirrors runBrief's bit-0 guard.
  - Context: `getBrief(db,date)` (missing → failed), `buildSnapshot(date,{config})`, and full
    history via `trends(db,key,90)` for the section's relevant keys (recovery→sleep_h/ans_charge/
    readiness/acute_cardio_load; progress→per-lift `<slug>_top_kg` + distance_km; week/session→block
    + recent workouts). Opt-in call, so it can afford more tokens than the daily brief.
  - Prompt: reuse the coach persona (`buildSystemPrompt`'s coach half) + a **deep-dive instruction
    that overrides the OUTPUT CONTRACT** → free German prose, vertiefte Analyse for `section`,
    **no JSON/sentinels**. Add `buildDeepDivePrompt(section)` + a `prompts/deepdive.system.md`
    (per-section focus lines in code).
  - SDK call **read-only**: `allowedTools: []`, `mcpServers: {}`.
  - Persist via `insertDeepDive` (text + `usage.total_cost_usd`). Return text + usage.
  - Injected deps (mirror `runBrief`'s `defaultDeps`) so tests run credit-free.
- `apps/server/src/agent/runDeepDive.test.ts`: fake agent generates+persists; second call returns
  cached without calling the agent; missing brief → failed.

## B4. Route
- New `apps/server/src/routes/deepdive.ts`:
  - `POST /deepdive {date,section,force?}` → validate date regex + section enum (400 else) →
    `deps.runDeepDive(...)`; on ok `recordRun({usage})` (so CreditGauge updates) →
    `{status:"ok",section,text,cached,generated_at}`; on failed → 500.
  - `GET /deepdive?date=` → `{date, sections: listDeepDiveSections(db,date)}` (pure read).
- `apps/server/src/app.ts`: add `runDeepDive` to `AppDeps` + `defaultAppDeps`; call
  `registerDeepDiveRoutes(app, deps)`.
- `apps/server/src/routes/deepdive.test.ts` (`app.inject`): cache miss (mocked runDeepDive) generates,
  cache hit returns cached, bad section → 400.

## B5. Dashboard drill-down
- `apps/web/src/types.ts`: `DeepDiveSection`, `DeepDive`, request/response shapes.
- `apps/web/src/api.ts`: `getDeepDives(date)`, `generateDeepDive(date,section)` (follow the existing
  same-origin `fetch` + `asJson<T>` pattern).
- `apps/web/src/components/BriefView.tsx`: a `DeepDiveButton` under each of the four sections
  (Recovery/readiness-detail, Heute/session, Wochenfokus/week, Fortschritt/progress). State:
  idle → loading → expanded(text), collapsible; subtle "kostet Tokens" hint on idle; pre-expand
  sections already cached (from App). Uses `brief.date`.
- `apps/web/src/App.tsx`: on brief load also `getDeepDives(brief.date)` to mark cached sections;
  pass to BriefView; pass `onGenerated={refresh}` so a generate refetches `/usage` (CreditGauge moves).
- `BriefView.test.tsx`: click → loading → text; cached pre-expand.

## B6. Spec updates (authority)
- `docs/specs/02-RUNBRIEF-CORE.md`: new "Deep-Dive engine" section — read-only path, `deepdives`
  cache, the cached exception to principle #2, usage accounting via `recordRun`.
- `docs/specs/00-PROJECT-CONTEXT.md`: the two-tier model; explicit user drill-down may call the model
  (cached).
- `docs/specs/01-OUTPUT-SCHEMA.md`: deep-dives are **supplementary**, not part of the Brief contract
  (the Brief stays the stable interface).

---

## Plan B verification
1. `pnpm typecheck && pnpm test`.
2. Run server + web: click **"Mehr Details"** on each section → generates once (CreditGauge moves);
   second open is instant with no cost change (cache hit). Restart server → cached deep-dives still
   load (persisted in SQLite).
