# 01 — The Brief Contract (Output Schema)

> This is the single most important file in the project. Every engine produces it,
> every view consumes it. Implement the zod schema **verbatim** in
> `apps/server/src/store/briefSchema.ts` and export both the schema and the
> inferred TS type. The schema is the source of truth; SQL and YAML mirror it.

## 1. Files and naming

For every calendar date at most one brief exists:

```
data/briefs/2026-06-12.json   # machine truth (validated BriefV1)
data/briefs/2026-06-12.md     # human rendering with YAML frontmatter
```

The `.md` is **derived** from the `.json` by `renderBriefMarkdown()` — never
hand-edited, always regenerable. Obsidian users point their vault at this folder.

## 2. zod schema (source of truth)

```ts
// apps/server/src/store/briefSchema.ts
import { z } from "zod";

export const SCHEMA_VERSION = 1;

export const ReadinessFlag = z.enum([
  "sleep_short",        // < 6h or well below personal baseline
  "sleep_debt",         // multi-day accumulation
  "hrv_low",            // nightly recharge / ANS clearly below baseline
  "acute_load_high",    // yesterday's cardio/muscle load flagged high
  "rpe_drift",          // logged RPEs trending above plan → recalibrate loads
  "spacing_conflict",   // 48h rule between heavy posterior work & hard runs at risk
  "injury_watch",       // e.g. QL tightness signals, shin history
  "credit_low",         // engine-level: Agent SDK credit nearly exhausted
]);

export const WorkoutType = z.enum([
  "push", "pull", "lower", "shoulders_arms",
  "easy_run", "long_run", "tempo_run", "intervals",
  "rest", "mobility_skill",
]);

const Load = z.object({
  lift: z.string(),                          // "deadlift"
  exercise_template_id: z.string().nullable(), // Hevy template id when known
  kg: z.number().nonnegative(),
  scheme: z.string(),                        // "4x4", "5/5/4/4"
  rpe_target: z.number().min(5).max(10),
});

const Run = z.object({
  kind: z.enum(["easy", "long", "tempo", "intervals", "race"]),
  distance_km: z.number().positive(),
  hr_bpm: z.object({ min: z.number(), max: z.number() }), // e.g. 120–135, ceiling 140
  strides: z.boolean().default(false),
  surface: z.enum(["road", "gravel", "trail", "mixed"]).default("road"),
  notes: z.string().default(""),
});

export const BriefV1 = z.object({
  schema_version: z.literal(SCHEMA_VERSION),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  generated_at: z.string().datetime(),
  engine: z.enum(["agent-sdk", "cowork", "manual"]),
  model: z.string().nullable(),              // null for cowork/manual

  block: z.object({                          // where we are in periodization
    name: z.string(),                        // "Strength Peak W2"
    week: z.number().int().positive(),
    phase: z.string(),                       // "volume", "deload", "test", "taper"...
  }),

  readiness: z.object({
    score: z.number().min(0).max(100),       // engine-computed composite
    level: z.enum(["green", "yellow", "red"]),
    flags: z.array(ReadinessFlag),
    inputs: z.object({                       // the evidence, for the dashboard
      sleep_h: z.number().nullable(),
      nightly_recharge: z.string().nullable(),   // Polar status text
      ans_charge: z.number().nullable(),
      acute_cardio_load: z.number().nullable(),
      acute_muscle_load: z.number().nullable(),
      kubios_readiness: z.number().nullable(),   // manual entry when provided
    }),
  }),

  workout: z.object({
    type: WorkoutType,
    title: z.string(),                       // "Pull W2 – Kreuzheben"
    rationale: z.string().max(600),          // why THIS, given readiness + plan
    hevy_routine_id: z.string().nullable(),  // set after MCP creation; null for runs/rest
    skill_primers: z.array(z.string()),      // ["Muscle-Up transitions 4x4", ...]
    mobility_required: z.array(z.string()),  // ["QL 5min before session"]
  }),

  loads: z.array(Load),                      // empty for run/rest days
  run: Run.nullable(),                       // null on strength/rest days

  nutrition_note: z.string().default(""),    // "lean bulk +250 kcal, protein 2g/kg"
  flags_for_user: z.array(z.string()),       // human-readable warnings to surface
  tomorrow_preview: z.string().default(""),  // one line, helps spacing decisions
});

export type Brief = z.infer<typeof BriefV1>;
```

### Invariants (enforce in `validateBrief()` beyond zod)

1. Strength `workout.type` (`push|pull|lower|shoulders_arms`) ⇒ `loads.length > 0`
   and `run === null`. After successful MCP creation, `hevy_routine_id` must be set.
2. Run types ⇒ `run !== null` and `loads.length === 0`.
3. `rest`/`mobility_skill` ⇒ both empty/null.
4. `readiness.level` consistency: `red` ⇒ workout type must be one of
   `easy_run | rest | mobility_skill` (the engine must downgrade, never push through).
5. One brief per date: writing a brief for a date that already has one requires
   explicit `force: true` and archives the old pair to `data/briefs/_archive/`.

## 3. Markdown rendering + YAML frontmatter

Frontmatter mirrors the queryable subset (Dataview-friendly, flat keys):

```markdown
---
date: 2026-06-12
type: pull
title: "Pull W2 – Kreuzheben"
block: "Strength Peak W2"
readiness: 76
readiness_level: green
sleep_h: 6.4
flags: [rpe_drift]
engine: agent-sdk
hevy_routine_id: "ABCD1234"
distance_km:            # empty on strength days
---

# 🏋️ Pull W2 – Kreuzheben — 2026-06-12

**Readiness 76 (green)** · Schlaf 6,4 h · Recharge OK · Acute Load moderat

> ⚠️ RPE-Drift erkannt: Kreuzheben-Arbeitssätze auf 152,5 kg kalibriert
> (statt 160 kg Plan), Ziel RPE 7–7,5.

## Heute
| Lift | Last | Schema | RPE |
|---|---|---|---|
| Kreuzheben | 152,5 kg | 4×4 | 7.5 |
| Pendlay Row | 85 kg | 3×6 | 8 |
| Weighted Chin-Up | +20 kg | 3×5 | 8 |

**Skill-Primer:** Muscle-Up Transitions 4×4 (frisch, vor dem Hauptlift)
**Pflicht:** QL-Mobility 5 min vor der Session

## Begründung
<workout.rationale verbatim>

## Morgen (Vorschau)
<tomorrow_preview>
```

Rendering rules: German labels in the body (the coach speaks German), keys in
frontmatter stay English (machine-facing). Numbers use comma decimals in prose,
dot decimals in frontmatter/JSON.

## 4. SQLite schema

```sql
-- apps/server/src/store/schema.sql
CREATE TABLE IF NOT EXISTS briefs (
  date TEXT PRIMARY KEY,                -- '2026-06-12'
  generated_at TEXT NOT NULL,
  engine TEXT NOT NULL,
  model TEXT,
  block_name TEXT, block_week INTEGER, block_phase TEXT,
  readiness_score REAL, readiness_level TEXT,
  workout_type TEXT NOT NULL,
  workout_title TEXT,
  hevy_routine_id TEXT,
  distance_km REAL,
  json TEXT NOT NULL                    -- full validated BriefV1 blob
);

CREATE TABLE IF NOT EXISTS metrics (    -- flattened time series for trends
  date TEXT NOT NULL,
  key TEXT NOT NULL,                    -- 'sleep_h','ans_charge','acute_cardio_load',
                                        -- 'readiness','deadlift_top_kg','week_km',...
  value REAL,
  PRIMARY KEY (date, key)
);

CREATE TABLE IF NOT EXISTS deepdives (  -- on-click deep-dive cache (spec 02 §7b)
  date TEXT NOT NULL, section TEXT NOT NULL, text TEXT NOT NULL,
  generated_at TEXT NOT NULL, cost_usd REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (date, section)
);
```

`insertBrief()` writes the row, then explodes `readiness.inputs` and per-lift top
sets into `metrics`. Trends endpoints (`GET /trends?metric=...&days=...`) are pure
SQL — **no model involvement, ever**.

**Deep-dives are supplementary, not the contract.** The `deepdives` table caches
the on-click drill-down prose (spec 02 §7b) — a separate, billed, cached second
tier. It is **not** part of the Brief contract: the Brief (JSON/Markdown/`briefs`
row) stays the single stable interface that engines produce and the dashboard
renders. Deep-dive rows are free-text analysis keyed by `(date, section)`, never
parsed or validated as a Brief.

## 5. Versioning

- Additive changes (new optional fields) keep `schema_version: 1`.
- Breaking changes bump the literal, add `BriefV2`, and a migration in
  `store/migrations/`. The inbox watcher must reject unknown versions loudly
  (file moved to `data/inbox/_rejected/` + dashboard toast) rather than guessing.
