# M2 — Headless server: HTTP + scheduler + inbox

> Phase 2 of 3. Depends on M1 (`runbrief-m1-engine-store-cli.md`).
> Sibling: `runbrief-m3-web-dashboard.md`. Spec: `docs/specs/02-RUNBRIEF-CORE.md` §6–8.

## Context

M1 gives `runBrief` + persistence + a CLI. M2 makes open-coach a **daemon** you
can leave running: a Fastify HTTP API, a `node-cron` scheduler with boot-time
catch-up + lockfile (the laptop never sleeps through a brief), and the Cowork
inbox watcher (zero-credit engine). Read endpoints render persisted data only —
**never** call the model (principle #2).

## Prerequisites

- **Add server deps:** `fastify`, `@fastify/static`, `node-cron`, `chokidar`.
- **Scripts:** `"dev": "tsx watch src/index.ts"`, `"start": "node dist/index.js"`,
  `"build": "tsc -p tsconfig.build.json"`.
- Reuses M1: `runBrief`, `persistBrief`, `queries.*`, `config/env.ts`,
  `validateBrief`/`briefSchema.ts`.

## Files

### `apps/server/src/index.ts` (new — entry point)
- `ensureDataDirs()`: create `data/briefs/{,_archive,_failed}`,
  `data/inbox/{,_done,_rejected}` if missing.
- Build Fastify app, register routes (below), register `@fastify/static` to serve
  the web build `apps/web/dist` (M3) with SPA fallback.
- `startScheduler()` + `startInbox()`; `listen({ port: env.PORT })`.
- Boot warnings: token precedence (`ANTHROPIC_API_KEY` vs `CLAUDE_CODE_OAUTH_TOKEN`),
  missing connector keys → degrade, not crash.

### `apps/server/src/routes/` (new)
Keep spec-exact paths.
- `brief.ts` — `GET /api/brief?date=` (→ `getBrief` or latest when omitted; 404 if
  none), `GET /api/briefs` (→ `listBriefDates`). Include the last-error state so
  the dashboard can show a failed run.
- `generate.ts` — `POST /generate` `{ date?, force? }` → `runBrief`; returns
  `{ brief }` on success or `{ status:"failed", error }` (4xx/5xx). Retry-button target.
- `usage.ts` — `GET /usage` → cumulative Agent SDK usage/cost + `credit_low`
  heuristic (>80%). Source: `data/state.json` (below).
- `trends.ts` — `GET /trends?metric=&days=` → `queries.trends()`, pure SQL.

### `apps/server/src/state.ts` (new — small runtime state)
`BriefV1` has no usage field, so persist run-level state separately:
`data/state.json` `{ lastError: {date,message,at}|null, usage: {input_tokens,
output_tokens,cost_usd,...cumulative} }`. `runBrief`/routes update it; `/usage`
and `/api/brief` (error state) read it. Keep writes atomic (tmp + rename).

### `apps/server/src/scheduler.ts` (new — spec 02 §6)
- `startScheduler()`: `ensureTodayBrief()` on boot (catch-up) →
  `cron.schedule(toCron(env.BRIEF_TIME), ensureTodayBrief, { timezone: env.TZ })`
  → `setInterval(ensureTodayBrief, 15*60_000)` (wake-from-sleep safety net).
- `ensureTodayBrief()`: `today = localDate(env.TZ)`; return if `briefExists(today)`;
  return if `nowLocal() < BRIEF_TIME`; `acquireLock(today)` (`data/.lock-<date>`,
  exclusive create) else return; `try runBrief({date:today}) finally releaseLock`.
- Helpers `acquireLock`/`releaseLock`/`toCron`, factored for tests (inject clock).

### `apps/server/src/inbox.ts` (new — spec 02 §7)
- `startInbox()`: `chokidar.watch("data/inbox/*.json", { ignoreInitial:false,
  awaitWriteFinish:true })`. On add: read JSON; **reject unknown
  `schema_version` loudly** (spec 01 §5) → `_rejected/`; else `validateBrief`,
  default `engine:"cowork"`/`model:null` if absent, `persistBrief` (same path as
  SDK), move source to `_done/`. Invalid → `_rejected/` + record error state for a
  dashboard toast.

## Tests (vitest)
- `scheduler.test.ts` — lockfile race (`acquireLock` twice → 2nd false; release
  works); `ensureTodayBrief` branches with injected clock + mocked
  `briefExists`/`runBrief`: skip-if-exists, skip-if-before-`BRIEF_TIME`,
  runs-and-locks otherwise.
- `inbox.test.ts` — valid file → persisted + moved to `_done`; invalid &
  unknown-version → `_rejected`, not persisted.
- Light route tests — `GET /api/brief` returns a persisted brief; `POST /generate`
  invokes `runBrief` (mock); `/trends` returns rows; `/usage` reflects `state.json`.

## Verification
1. `pnpm --filter @open-coach/server dev`.
2. `curl localhost:5599/api/brief`, `curl -XPOST localhost:5599/generate -d '{}'`,
   `curl 'localhost:5599/trends?metric=readiness&days=30'`, `curl localhost:5599/usage`.
3. **Catch-up:** set `BRIEF_TIME` to a past time, restart → today's brief generated
   on boot; restart again → skipped (already exists); lockfile prevents a
   cron/interval double-run.
4. **Inbox:** drop a valid Brief JSON in `data/inbox/` → moves to `_done/`, served
   at `/api/brief`; drop an invalid/wrong-version one → `_rejected/`.

## Carry-over from the live M1 run (2026-06-13)

Two findings surfaced when M1 generated its first real brief; both land on M2
surface, so fix them here rather than retrofitting M1.

- **Canonicalize per-lift metric keys before trends ship.** The model fills
  `loads[].lift` with the full Hevy exercise title, so `insertBrief`'s metric
  explosion produced noisy, umlaut-mangled keys (`rum_nisches_kreuzheben_
  langhantel_top_kg`). Worse, they are **unstable**: "Kniebeuge (Langhantel)" one
  day vs "Kniebeuge" the next splits a lift's series — and `/trends?metric=
  <lift>_top_kg` depends on stable keys. Fix in M1's `store/queries.ts`
  `insertBrief`: map `loads[].lift` → its canonical `tracked_lifts` name from
  `athlete.json` when it matches a configured substring set, else fall back to
  the current slug. Thread the config (or just the `tracked_lifts` map) into
  `insertBrief`. Keep the verbose `lift` in the JSON/Markdown (it reads well in
  the German `## Heute` table) — canonicalize **only** the metric key.
  `briefSchema.ts` is locked (spec 01), so do not add a field.
- **Cost is the authoritative usage signal; token counts are cache-skewed.**
  With subscription OAuth auth the stable system prompt is prompt-cached, so the
  result's `usage.input_tokens` reads near-zero (the real input lands in
  cache-read tokens); `total_cost_usd` ($0.42 in the live run) is the true
  figure. For `state.ts` + `usage.ts`: persist cumulative `total_cost_usd` as the
  primary gauge value, and extend M1's `AgentUsage` capture in `runBrief.ts` to
  also record `cache_read_input_tokens` / `cache_creation_input_tokens` so the
  token view isn't misleading. The `credit_low` (>80%) heuristic needs a known
  ceiling: the separate Agent SDK credit pool launches **2026-06-15** (Pro
  ~$20/mo) — make it configurable (`AGENT_SDK_BUDGET_USD`, default 20) and
  compute against cumulative cost. Until that pool is activated, usage draws from
  normal subscription limits, not a hard metered balance — say so in the gauge
  copy rather than implying a separate balance.

## Open questions
- Usage persistence shape: `data/state.json` (proposed) vs. dedicated `metrics`
  rows / a `runs` table.
- Should `/generate` run synchronously (simpler; request blocks ~seconds) or return
  `202` + poll? Start synchronous; revisit if it feels slow.
