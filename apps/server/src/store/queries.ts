// SQL access to the brief store. insertBrief() writes the briefs row and
// explodes the queryable subset into the metrics time series (spec 01 §4); the
// trends reader is pure SQL with no model involvement, ever.
import type { DB } from "./db.js";
import { BriefV1, type Brief } from "./briefSchema.js";

type BriefRow = { json: string };
type MetricRow = { date: string; value: number };

export function briefExists(db: DB, date: string): boolean {
  return db.prepare("SELECT 1 FROM briefs WHERE date = ?").get(date) !== undefined;
}

export function getBrief(db: DB, date: string): Brief | null {
  const row = db.prepare("SELECT json FROM briefs WHERE date = ?").get(date) as
    | BriefRow
    | undefined;
  return row ? (JSON.parse(row.json) as Brief) : null;
}

export function getLatestBrief(db: DB): Brief | null {
  const row = db
    .prepare("SELECT json FROM briefs ORDER BY date DESC LIMIT 1")
    .get() as BriefRow | undefined;
  return row ? (JSON.parse(row.json) as Brief) : null;
}

export function listBriefDates(db: DB): string[] {
  const rows = db.prepare("SELECT date FROM briefs ORDER BY date").all() as Array<{
    date: string;
  }>;
  return rows.map((r) => r.date);
}

// canonical lift name -> metric-key-safe slug ("Weighted Chin-Up" -> "weighted_chin_up").
// Exported so the trajectory reducer (agent/insights.ts) derives per-lift metric
// keys the exact same way insertBrief writes them.
export function slug(lift: string): string {
  return lift
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** athlete.json `tracked_lifts`: canonical lift name -> matching title substrings. */
export type TrackedLifts = Record<string, string[]>;

// The metric key for a per-lift top set. The model writes the full Hevy exercise
// title into `loads[].lift` ("Rumänisches Kreuzheben (Langhantel)"), which is
// verbose AND unstable across days — splitting a lift's `*_top_kg` series and
// breaking /trends. So when the title matches a configured `tracked_lifts`
// substring set we key the metric off that canonical name instead; otherwise we
// fall back to slugifying the raw title (M2 carry-over from the live M1 run).
// The verbose title stays in the JSON/Markdown — only the metric KEY is canonicalized.
export function liftMetricKey(lift: string, tracked?: TrackedLifts): string {
  if (tracked) {
    const hay = lift.toLowerCase();
    for (const [canonical, substrings] of Object.entries(tracked)) {
      if (substrings.some((s) => hay.includes(s.toLowerCase()))) {
        return `${slug(canonical)}_top_kg`;
      }
    }
  }
  return `${slug(lift)}_top_kg`;
}

// The numeric readiness inputs that become metrics (nightly_recharge is text,
// so it lives only in the JSON blob, not the REAL-valued metrics series).
function metricRows(brief: Brief, tracked?: TrackedLifts): Array<{ key: string; value: number }> {
  const rows: Array<{ key: string; value: number }> = [
    { key: "readiness", value: brief.readiness.score },
  ];
  const inputs = brief.readiness.inputs;
  const numericInputs: Array<[string, number | null]> = [
    ["sleep_h", inputs.sleep_h],
    ["ans_charge", inputs.ans_charge],
    ["acute_cardio_load", inputs.acute_cardio_load],
    ["acute_muscle_load", inputs.acute_muscle_load],
    ["kubios_readiness", inputs.kubios_readiness],
  ];
  for (const [key, value] of numericInputs) {
    if (value !== null) rows.push({ key, value });
  }
  for (const load of brief.loads) {
    const key = liftMetricKey(load.lift, tracked);
    if (key !== "_top_kg") rows.push({ key, value: load.kg });
  }
  if (brief.run !== null) rows.push({ key: "distance_km", value: brief.run.distance_km });
  // NOTE: week_km is a snapshot fact (not present on the brief) — deferred.
  return rows;
}

export function insertBrief(
  db: DB,
  brief: Brief,
  opts: { trackedLifts?: TrackedLifts } = {},
): void {
  const upsertBrief = db.prepare(`
    INSERT OR REPLACE INTO briefs (
      date, generated_at, engine, model,
      block_name, block_week, block_phase,
      readiness_score, readiness_level,
      workout_type, workout_title, hevy_routine_id, distance_km, json
    ) VALUES (
      @date, @generated_at, @engine, @model,
      @block_name, @block_week, @block_phase,
      @readiness_score, @readiness_level,
      @workout_type, @workout_title, @hevy_routine_id, @distance_km, @json
    )
  `);
  const deleteMetrics = db.prepare("DELETE FROM metrics WHERE date = ?");
  const insertMetric = db.prepare(
    "INSERT OR REPLACE INTO metrics (date, key, value) VALUES (?, ?, ?)",
  );

  const run = db.transaction((b: Brief) => {
    upsertBrief.run({
      date: b.date,
      generated_at: b.generated_at,
      engine: b.engine,
      model: b.model,
      block_name: b.block.name,
      block_week: b.block.week,
      block_phase: b.block.phase,
      readiness_score: b.readiness.score,
      readiness_level: b.readiness.level,
      workout_type: b.workout.type,
      workout_title: b.workout.title,
      hevy_routine_id: b.workout.hevy_routine_id,
      distance_km: b.run?.distance_km ?? null,
      json: JSON.stringify(b),
    });
    // Replace (not merge) so a forced re-gen with different lifts cannot leave
    // stale per-lift metrics behind.
    deleteMetrics.run(b.date);
    for (const { key, value } of metricRows(b, opts.trackedLifts)) {
      insertMetric.run(b.date, key, value);
    }
  });
  run(brief);
}

// ---------------------------------------------------------------------------
// Deep-dive cache (spec 02 §"Deep-Dive engine"). A row is the billed, persisted
// result of an on-click drill-down; reads here never call the model. Keyed by
// (date, section) so a repeat view is a free cache hit (runDeepDive's bit-0
// guard mirrors runBrief's). Supplementary to — never part of — the Brief.
export type DeepDiveRow = {
  date: string;
  section: string;
  text: string;
  generated_at: string;
  cost_usd: number;
};

const DEEPDIVE_COLS = "date, section, text, generated_at, cost_usd";

export function getDeepDive(db: DB, date: string, section: string): DeepDiveRow | null {
  const row = db
    .prepare(`SELECT ${DEEPDIVE_COLS} FROM deepdives WHERE date = ? AND section = ?`)
    .get(date, section) as DeepDiveRow | undefined;
  return row ?? null;
}

// Every cached deep-dive for a date (full rows, so the dashboard can pre-expand
// already-generated sections without a second round-trip). Ordered by section.
export function listDeepDiveSections(db: DB, date: string): DeepDiveRow[] {
  return db
    .prepare(`SELECT ${DEEPDIVE_COLS} FROM deepdives WHERE date = ? ORDER BY section`)
    .all(date) as DeepDiveRow[];
}

export function insertDeepDive(db: DB, dd: DeepDiveRow): void {
  db.prepare(
    `INSERT OR REPLACE INTO deepdives (${DEEPDIVE_COLS})
     VALUES (@date, @section, @text, @generated_at, @cost_usd)`,
  ).run(dd);
}

// Pure SQL over the metrics series: the most recent `days` dated points for a
// metric, returned oldest-first (chart order). No clock, no model.
export function trends(db: DB, metric: string, days: number): MetricRow[] {
  const rows = db
    .prepare(
      "SELECT date, value FROM metrics WHERE key = ? ORDER BY date DESC LIMIT ?",
    )
    .all(metric, days) as MetricRow[];
  return rows.reverse();
}

// Re-exported so callers can defensively re-validate a row read back from disk.
export { BriefV1 };
