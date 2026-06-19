# 02 — runBrief Core (Generation Engine)

> Implements `apps/server/src/agent/runBrief.ts` plus the scheduler and the
> Cowork inbox. Depends on the Brief contract from `01-OUTPUT-SCHEMA.md`.
> ⚠️ The Agent SDK API surface and billing changed on 2026-06-15 (separate
> Agent SDK credit pool per subscription). Verify the current `query()` options
> against https://platform.claude.com/docs/en/agent-sdk/typescript before coding.

## 1. Sequence of one run

```
runBrief({ date, force? })
 ├─ 0. guard: brief exists for date? → return early unless force (then archive old)
 ├─ 1. snapshot = await buildSnapshot(date)        // deterministic, code only
 ├─ 2. prompt   = systemPrompt (stable) + dailyMessage(snapshot)
 ├─ 3. result   = agent run (Agent SDK, tools: Hevy MCP write path only)
 │       └─ agent MAY call hevy create_routine once for strength days
 ├─ 4. json     = extractBriefJson(result)          // sentinel-delimited
 ├─ 5. brief    = BriefV1.parse(json) + invariants  // 1 repair round max
 ├─ 6. persist: write .json, render .md, insertBrief(), update metrics
 └─ 7. return { brief, usage }                      // usage → credit gauge in UI
```

## 2. Snapshot (input contract)

`buildSnapshot()` lives in `connectors/snapshot.ts`. It returns `SnapshotV1` —
already aggregated, **never raw API payloads**. Target ≤ ~1,500 tokens serialized.

```ts
export type SnapshotV1 = {
  date: string;
  profile: {                      // from onboarding, rarely changes
    body_kg: number;
    hr_max: number;               // e.g. 197
    easy_run_hr: { min: number; max: number; ceiling: number }; // 120-135 / 140
  };
  block: { name: string; week: number; phase: string; rules: string[] };
  last7d: {
    workouts: Array<{            // from Hevy, one line each
      date: string; type: string; title: string;
      top_sets: Array<{ lift: string; kg: number; reps: number; rpe: number | null }>;
    }>;
    runs: Array<{ date: string; km: number; avg_hr: number;
                  cardio_load: number | null; muscle_load: number | null }>;
    week_km: number;
    rpe_trend: "below_plan" | "on_plan" | "above_plan";   // computed!
  };
  recovery: {
    sleep_h: number | null;
    sleep_trend_7d: number | null;        // avg
    nightly_recharge: string | null;      // recharge status text (e.g. Polar "OK")
    ans_charge: number | null;
    hrv_avg_ms: number | null;            // overnight HRV (from the recharge payload)
    nightly_hr_avg: number | null;        // overnight HR (from the recharge payload)
  };
  load: {                                  // provider-computed acute:chronic load
    acute: number | null;                  // e.g. Polar Cardio Load "strain"
    chronic: number | null;                // e.g. Polar Cardio Load "tolerance"
    ratio: number | null;                  // acute / chronic (ACWR)
    status: string | null;                 // e.g. "PRODUCTIVE", "OVERREACHING"
  } | null;                                // null when unavailable
  activity_yesterday: {                    // NEAT context for the previous day
    steps: number | null;
    active_kcal: number | null;
  } | null;                                // null when unavailable
  calendar: {                              // upcoming anchors, max 3 lines
    next_events: Array<{ date: string; label: string }>; // race days, test day
    yesterday_was: string;                 // "easy_run 8km, muscle_load HIGH"
    days_since: Record<string, number>;    // { deadlift: 3, squat: 6, long_run: 2 }
  };
  data_gaps: string[];                     // one note per failed source fetch (§8)
};
```

`days_since` + `yesterday_was` are what lets the model enforce the 48h spacing
rule cheaply — compute them in code, don't make the model count.

**Provider abstraction.** Snapshot assembly consumes only normalized domain
types behind three capability interfaces (`connectors/sources.ts`):
`StrengthSource`, `EnduranceSource`, `RecoverySource`. Hevy and Polar are just
the first implementations; `connectors/providers.ts` holds the registry and
`resolveSources()` (selection via an optional `providers` block in
`data/athlete.json`, default `{ strength: "hevy", endurance: "polar",
recovery: "polar" }`). A later Garmin/Apple Health provider is one new file
implementing the interfaces plus a registry entry — `snapshot.ts` stays
untouched. The interfaces are transport-agnostic (REST today; an
implementation may use an MCP client internally, as long as it is *called
from code* — principle #1 "read in code" is unaffected). Provider-flavored
fields (`nightly_recharge`, `ans_charge`, …) are deliberately nullable: other
providers map equivalents (e.g. Body Battery) or return null.

## 3. Prompt assembly

Two parts, deliberately split for prompt caching:

**System prompt** = `prompts/coach.system.md` (compiled by onboarding; contains
goals, periodization blocks, spacing rules, load-calibration policy "derive from
recent logged sets + RPE, not stale maxima", nutrition phase, language=German).
Append the **output contract**:

```
OUTPUT CONTRACT (mandatory):
- Decide ONE workout for {date} consistent with the block plan and readiness.
- If it is a strength day: create the routine in Hevy via the available tool
  (folder_id from config), then put the returned routine id into the JSON.
- Reply MUST end with the brief as JSON between sentinels, nothing after:

===BRIEF_JSON===
{ ...BriefV1... }
===END_BRIEF_JSON===

- Schema (zod, version 1): <inline the schema as compact TS or JSON Schema>
- readiness.level red ⇒ workout must be easy_run, rest, or mobility_skill.
- No markdown inside the JSON. German prose in rationale/notes fields.
```

**Daily user message** = `JSON.stringify(snapshot)` + one line:
`"Plane den ${date}. Antworte gemäß OUTPUT CONTRACT."`

## 4. Agent SDK invocation

```ts
// apps/server/src/agent/runBrief.ts
import { query } from "@anthropic-ai/claude-agent-sdk";
import { hevyMcpConfig } from "./mcp.config";   // ONLY server exposing write tools

export async function runAgent(systemPrompt: string, userMsg: string) {
  const messages: SDKMessage[] = [];
  for await (const m of query({
    prompt: userMsg,
    options: {
      systemPrompt,                       // stable → cacheable
      model: process.env.MODEL_DAILY,     // sonnet-class for daily briefs
      mcpServers: hevyMcpConfig,          // { "hevy": { url, headers } }
      allowedTools: [                     // explicit allowlist = cost & safety
        "mcp__hevy__create_routine",
        "mcp__hevy__get_routine_folders", // fallback: folder id lookup only
      ],
      maxTurns: 6,                        // snapshot is pre-digested; 6 is generous
      permissionMode: "bypassPermissions" // headless; tools are allowlisted above
    },
  })) messages.push(m);
  return messages;
}
```

Notes for the implementer:
- Auth: SDK resolves `CLAUDE_CODE_OAUTH_TOKEN` (or local Claude Code login).
  If `ANTHROPIC_API_KEY` is set it takes precedence → warn at boot if both exist.
- Collect `usage`/cost info from the result messages if the SDK surfaces it;
  store in `briefs.json` meta and expose via `GET /usage` for the credit gauge.
- Exactly ONE tool round-trip is expected on strength days (create_routine).
  If the agent tries more than `maxTurns`, fail the run — that signals a prompt
  bug, not a need for more turns.

## 5. Extraction, validation, repair (max 1 retry)

```ts
export function extractBriefJson(text: string): unknown {
  const m = text.match(/===BRIEF_JSON===\s*([\s\S]*?)\s*===END_BRIEF_JSON===/);
  if (!m) throw new ExtractionError("sentinels missing", text);
  return JSON.parse(m[1]);
}
```

Flow: `extract → BriefV1.parse → invariants`. On any failure, send ONE repair
message in the same session: the zod error list + "Korrigiere NUR das JSON,
gleiche Sentinels, keine weiteren Tool-Calls." Second failure ⇒ persist nothing,
write the raw transcript to `data/briefs/_failed/{date}.txt`, surface a dashboard
error state. Never store an invalid brief.

## 6. Scheduler with catch-up (the laptop reality)

```ts
// apps/server/src/scheduler.ts
import cron from "node-cron";

export function startScheduler() {
  ensureTodayBrief();                          // 1) on boot (catch-up)
  cron.schedule(toCron(env.BRIEF_TIME), ensureTodayBrief, { timezone: env.TZ });
  setInterval(ensureTodayBrief, 15 * 60_000);  // 2) wake-from-sleep safety net
}

async function ensureTodayBrief() {
  const today = localDate(env.TZ);
  if (briefExists(today)) return;
  if (nowLocal() < env.BRIEF_TIME) return;     // not due yet
  if (!acquireLock(today)) return;             // data/.lock-{date}: no double runs
  try { await runBrief({ date: today }); }
  finally { releaseLock(today); }
}
```

cron does NOT fire on a sleeping laptop — the boot + interval catch-up is what
makes the app feel reliable. The lockfile guards the cron/interval race.

## 7. Cowork inbox (zero-credit engine)

`inbox.ts`: chokidar watches `data/inbox/*.json`. On file: parse → same
`BriefV1.parse` + invariants → set `engine:"cowork"` if absent → persist via the
SAME `persistBrief()` as the SDK path → move source file to `data/inbox/_done/`.
Invalid → `data/inbox/_rejected/` + dashboard toast with the zod errors.
Document in `docs/COWORK_MODE.md`: the user's Cowork scheduled task uses the
same coach prompt + output contract, but writes the JSON to the inbox folder
(e.g. via the synced filesystem) instead of being called by this server.

## 7b. Deep-Dive engine (on-click, read-only second tier)

The daily brief stays lean (principle #1). On top of it sits an opt-in, **billed,
cached** drill-down: when the user deliberately clicks "Mehr Details" on a brief
section, `runDeepDive()` (`agent/runDeepDive.ts`) invokes the model **once** for
vertiefte Analyse and persists the prose, so repeat views cost nothing. This is
the documented, narrow **exception to principle #2** ("render never calls the
model"): the *automatic* render still never does — only an explicit user action
spends, and only on the first generation per `(date, section)`.

- **Sections:** `recovery | session | week | progress` (mirror the dashboard's four
  drill-downs).
- **Cache guard (bit 0):** `getDeepDive(date, section)` hit → return it with
  `ZERO_USAGE`, no model call (mirrors `runBrief`'s skip guard). `force` bypasses.
- **Context:** the persisted brief (required; missing ⇒ `failed`), a fresh
  `buildSnapshot()`, and the **full** history series for the section via `trends()`
  (recovery → `sleep_h`/`ans_charge`/`readiness`/`acute_cardio_load`; progress →
  per-lift `<slug>_top_kg` + `distance_km`; week/session → block + recent workouts
  from the snapshot). Opt-in, so it affords more tokens than the daily brief.
- **Prompt:** the coach persona (`buildCoachPrompt()`, the shared "coach half") + a
  deep-dive override (`prompts/deepdive.system.md` + per-section focus in code) that
  **replaces the OUTPUT CONTRACT** → free German prose, **no JSON/sentinels, no
  tools**. The SDK call is **read-only** (`allowedTools: []`, `mcpServers: {}`) via
  the shared `runAgentSdk` (`agent/agentSdk.ts`).
- **Persistence & accounting:** `insertDeepDive()` stores `text` + `cost_usd` in the
  `deepdives` cache table (spec 01 §4). The route accumulates the run's usage via the
  same `recordRun({usage})` as `/generate`, so the credit gauge stays honest.
- **Routes:** `POST /deepdive {date,section,force?}` (generate or return cached;
  400 on bad date/section, 500 on engine failure) and `GET /deepdive?date=` (pure
  read of cached sections, for pre-expansion). Deep-dives are **supplementary** —
  never part of the Brief contract (spec 01).

## 8. Failure modes (handle all of these explicitly)

| Failure | Detection | Behaviour |
|---|---|---|
| Agent SDK credit exhausted | SDK error / quota response | Brief marked `failed:credit`; dashboard banner suggests Cowork mode; add `credit_low` flag earlier when usage gauge > 80% |
| Hevy MCP down / 401 | tool error in transcript | Agent instructed to STILL emit valid JSON with `hevy_routine_id: null` + flag `"Hevy nicht erreichbar – Routine manuell anlegen"`; server retries routine creation via REST connector on next boot |
| Polar/Hevy REST fail in snapshot | connector throws | Build snapshot with nulls + `data_gaps` note; readiness falls back to yellow, never green |
| Invalid JSON twice | validator | `_failed/` transcript, error state, no partial writes |
| Two briefs same date | guard in step 0 | refuse unless `force`, archive old pair |

## 9. Token & model policy

- Daily brief: `MODEL_DAILY` (sonnet-class). Weekly review (later feature):
  `MODEL_WEEKLY` (opus-class), Sundays, reads last 7 briefs from SQLite — not
  from the APIs.
- Hard input budget: serialized snapshot > 2,500 tokens ⇒ truncate `last7d.workouts`
  to top-set lines only and log a warning. The snapshot growing silently is how
  margins die.
- System prompt stays byte-identical across days (cache-friendly): dates and
  any volatile values belong in the daily message, never in the system prompt.

## 10. Definition of done (engine)

- [ ] `pnpm test` covers: extraction (sentinels), zod invariants 1–5,
      lockfile race, catch-up trigger logic, inbox happy/reject paths.
- [ ] `runBrief` is idempotent per date; `--force` archives.
- [ ] A failed run leaves `data/` in the same state as before the run
      (except `_failed/` artifacts).
- [ ] Dashboard shows: today's brief, readiness gauge, credit/usage gauge,
      last error (if any) with retry button → `POST /generate`.
