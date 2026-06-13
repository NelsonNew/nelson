# M1 — runBrief engine + store + CLI

> Phase 1 of 3 for making open-coach runnable end-to-end. Siblings:
> `runbrief-m2-server-scheduler-inbox.md`, `runbrief-m3-web-dashboard.md`.
> Spec authority: `docs/specs/01-OUTPUT-SCHEMA.md`, `docs/specs/02-RUNBRIEF-CORE.md`.

## Context

The Brief contract, extraction/repair glue, and the connector/snapshot read side
exist and are unit-tested, but nothing turns a snapshot into a persisted Brief.
This phase builds the smallest vertical slice that produces a real
`data/briefs/<date>.json` + `.md` (+ SQLite row) from live data:

```
runBrief({date,force?,dryRun?,hevyWrite?})
 ├ 0 guard: brief exists? → early return unless force (archive old pair)
 ├ 1 snapshot = await buildSnapshot(date,{config})        // existing, code-only
 ├ 2 prompt   = buildSystemPrompt() + buildDailyMessage(snapshot,date)
 ├ 3 messages = runAgent(...)  // Agent SDK; Hevy MCP write tools (skipped if no-hevy)
 ├ 4 brief    = extractAndValidateBrief(text)  // existing; 1 repair round max
 ├ 5 persist  = persistBrief(brief,{force})    // .json + .md + insertBrief
 └ 6 return { brief, usage }
```

Outcome: `tsx src/cli.ts` (and `--dry-run` / `--no-hevy`) yields a valid Brief on
disk. No HTTP/scheduler/web yet (M2/M3).

## Prerequisites (shared with M2/M3)

- **Add server deps:** `@anthropic-ai/claude-agent-sdk`, `better-sqlite3`,
  `zod-to-json-schema`; dev: `tsx`, `@types/better-sqlite3`. (Fastify/cron/chokidar
  come in M2; react/vite in M3.)
- **Tooling:** add `tsx` for running ESM TS directly; add `tsconfig.build.json` +
  `"build": "tsc -p tsconfig.build.json"` for later prod use. Keep NodeNext `.js`
  import extensions.
- **`config/env.ts`** — zod-validate env (`PORT`, `BRIEF_TIME`, `TZ`,
  `MODEL_DAILY`, `MODEL_WEEKLY`, `HEVY_API_KEY`, `HEVY_MCP_URL`,
  `POLAR_ACCESS_TOKEN`, `POLAR_USER_ID`, `CLAUDE_CODE_OAUTH_TOKEN`). Export
  `localDate(tz)` (replaces the live test's inline `localToday()`). Warn if both
  `ANTHROPIC_API_KEY` and `CLAUDE_CODE_OAUTH_TOKEN` are set (spec 02 §4).
- **⚠️ Agent SDK is volatile** (API + billing changed 2026-06-15). Before locking
  `query()` options, WebFetch https://platform.claude.com/docs/en/agent-sdk/typescript
  and cite it in `runBrief.ts` comments (CLAUDE.md mandate).
- **Hevy folder_id gap:** `AthleteConfigSchema` has no folder field, but spec 02 §3
  needs `folder_id` for routine creation. Add optional
  `hevy: { routine_folder_id?: string }` to `connectors/athleteConfig.ts` +
  `docs/examples/athlete.example.json`; thread into the daily message; keep
  allowlisted `get_routine_folders` as runtime fallback.
- **Hevy MCP endpoint:** write path uses an MCP server (`{ "hevy": { url, headers }}`)
  distinct from the REST `HEVY_API_KEY` read connector. Add `HEVY_MCP_URL` (+ auth
  header) to `.env.example`; confirm header shape against Hevy MCP docs.

## Files

### `apps/server/src/agent/mcp.config.ts` (new)
`export const hevyMcpConfig = { hevy: { url: env.HEVY_MCP_URL, headers: {…} } }`.
The only MCP server exposing write tools.

### `apps/server/src/agent/prompt.ts` (new)
- `buildSystemPrompt(): string` — read `prompts/coach.system.md`, append the
  OUTPUT CONTRACT (spec 02 §3): inline `BriefV1` via `zod-to-json-schema(BriefV1)`,
  the sentinels block, the strength-day Hevy instruction (`folder_id`), the
  `red ⇒ easy_run|rest|mobility_skill` rule, the "data_gaps ⇒ never green" rule,
  "no markdown inside JSON, German prose". Must be byte-stable across days
  (cache-friendly) — no dates/volatile values here.
- `buildDailyMessage(snapshot, date): string` — `JSON.stringify(snapshot)` + a
  newline + `"Plane den ${date}. Antworte gemäß OUTPUT CONTRACT."`

### `apps/server/src/agent/runBrief.ts` (new)
```ts
type RunBriefArgs = { date: string; force?: boolean; dryRun?: boolean; hevyWrite?: boolean };
type RunBriefDeps = { runAgent; buildSnapshot; persistBrief; now };  // injected for tests
export async function runBrief(args, deps = defaults): Promise<{ brief?; usage?; status }>
```
- `runAgent(systemPrompt, userMsg, { hevyWrite }): Promise<{ text; usage }>` — the
  Agent SDK `query()` loop (spec 02 §4): `model: env.MODEL_DAILY`,
  `mcpServers: hevyMcpConfig`, `allowedTools` = `["mcp__hevy__create_routine",
  "mcp__hevy__get_routine_folders"]` when `hevyWrite`, else `[]`; `maxTurns: 6`,
  `permissionMode: "bypassPermissions"`. Concatenate assistant text; collect usage.
- **Repair loop (max 1):** `extractAndValidateBrief(text)` from `extractBrief.ts`;
  on `ExtractionError | ZodError | BriefInvariantError`, send one follow-up
  `repairMessage(err)` in the same session, re-extract. Second failure → write the
  raw transcript to `data/briefs/_failed/{date}.txt`, persist nothing, return
  `{ status: "failed" }`.
- **Flags:** `--dry-run` ⇒ build snapshot + assemble prompt + `estimateTokens`,
  print, **no** agent call (zero credit). `--no-hevy` ⇒ `hevyWrite=false`; agent
  emits `hevy_routine_id:null` + a flag (mirrors the Hevy-down failure mode, §8).
- Idempotent per date; failed run leaves `data/` unchanged except `_failed/` (DoD).

### `apps/server/src/store/schema.sql` (new)
`briefs` + `metrics` tables verbatim from spec 01 §4.

### `apps/server/src/store/db.ts` (new)
better-sqlite3 singleton opening `data/coach.db`; apply `schema.sql` idempotently
(`CREATE TABLE IF NOT EXISTS`). Pragmas: `journal_mode=WAL`.

### `apps/server/src/store/renderMarkdown.ts` (new)
`renderBriefMarkdown(brief): string` — flat **English** YAML frontmatter
(`date,type,title,block,readiness,readiness_level,sleep_h,flags,engine,
hevy_routine_id,distance_km`) + **German** body per spec 01 §3: readiness line,
optional `> ⚠️` blockquote from `flags_for_user`, `## Heute` table for `loads`
(Lift | Last | Schema | RPE) **or** a run block, Skill-Primer, `**Pflicht:**`
mobility, `## Begründung` = `rationale`, `## Morgen (Vorschau)` = `tomorrow_preview`.
Comma decimals in prose, dot decimals in frontmatter.

### `apps/server/src/store/queries.ts` (new)
- `briefExists(date): boolean`, `getBrief(date)`, `getLatestBrief()`,
  `listBriefDates()`.
- `insertBrief(brief)` — upsert the `briefs` row, then explode into `metrics`:
  `readiness.score` as `readiness`, each `readiness.inputs.*`, each
  `loads[].kg` as `<lift>_top_kg`, `run.distance_km`. (week_km needs the snapshot,
  not the brief — defer; note it.)
- `trends(metric, days)` — pure SQL over `metrics` (used by M2's `/trends`).

### `apps/server/src/store/persistBrief.ts` (new)
`persistBrief(brief, { force }): void` (reuses `validateBrief` defensively):
1. one-per-date guard (invariant 5): if `briefExists(date)` or
   `data/briefs/<date>.json` exists and not `force` → throw `BriefExistsError`.
2. on `force`: move old `<date>.json` + `.md` to `data/briefs/_archive/`.
3. write pretty `<date>.json`, `renderBriefMarkdown` → `<date>.md`,
   `insertBrief(brief)`. Order so a crash can't leave a row without files.

### `apps/server/src/cli.ts` (new)
Parse `date` (default `localDate(env.TZ)`), `--force`, `--dry-run`, `--no-hevy`;
call `runBrief`; print status + usage + written paths. Script:
`"brief": "tsx src/cli.ts"`.

## Reuse (do not re-implement)
- `agent/extractBrief.ts`: `extractAndValidateBrief`, `repairMessage`, `ExtractionError`.
- `store/briefSchema.ts`: `BriefV1`, `validateBrief`, `Brief`, error classes.
- `connectors/snapshot.ts`: `buildSnapshot`, `estimateTokens`, `SnapshotV1`.
- `connectors/athleteConfig.ts`: `loadAthleteConfig` (+ new `hevy.routine_folder_id`).

## Tests (vitest, no real credits)
- `runBrief.test.ts` — inject a fake `runAgent`: (a) valid first response;
  (b) invalid-then-valid → exactly one repair message sent; (c) invalid twice →
  `_failed/<date>.txt` written + nothing persisted + `data/` otherwise unchanged.
- `persistBrief.test.ts` — invariant 5 (second write without `force` throws);
  `force` archives old pair; idempotent re-persist.
- `renderMarkdown.test.ts` — frontmatter keys, German body, comma vs dot decimals,
  loads-table vs run-block branches.
- `queries.test.ts` — `insertBrief` metric explosion rows; `trends` SQL shape.
Run a tmp-dir SQLite + tmp `data/` per test.

## Verification
1. `pnpm install`; `pnpm typecheck`; `pnpm --filter @open-coach/server test`.
2. **Zero credit:** `pnpm --filter @open-coach/server exec tsx src/cli.ts --dry-run`
   → snapshot + assembled messages + token estimate printed.
3. **Read-only agent:** `… tsx src/cli.ts --no-hevy` → minimal credit, no Hevy
   mutation; verify `data/briefs/<today>.{json,md}` + `briefs` row in `coach.db`
   (`sqlite3 data/coach.db 'select date,workout_type from briefs'`).
4. **Full live:** `… tsx src/cli.ts` → on a strength day the agent creates the Hevy
   routine and sets `hevy_routine_id`; confirm in the Hevy app. Re-run same date →
   refused; `--force` archives the old pair.

## Open questions
- Add `hevy.routine_folder_id` to athlete config vs. rely solely on the
  `get_routine_folders` fallback?
- Hevy MCP URL/auth header shape (confirm against Hevy docs).
