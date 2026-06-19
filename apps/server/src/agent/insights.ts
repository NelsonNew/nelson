// Trajectory reducer — turns the already-persisted metrics series (store/queries
// trends()) into a handful of compact, deterministic signals the coach anchors
// the daily brief in. Pure: no DB, no clock, no model. The DB-backed history is
// injected at the call site (connectors/snapshot.ts) via the MetricHistory port,
// mirroring how buildSnapshot injects its Sources. Requires NO new connector
// fetches — it reduces history we already store.
import type { AthleteConfig } from "../connectors/athleteConfig.js";
import { slug } from "../store/queries.js";

export type Direction = "rising" | "stable" | "falling";

export type SeriesPoint = { date: string; value: number };

/** Read port over the metrics time series; oldest-first, like store trends(). */
export interface MetricHistory {
  series(key: string, days: number): SeriesPoint[];
}

export type SeriesSummary = {
  latest: number | null;
  delta: number | null; // recent-half mean minus older-half mean
  direction: Direction | null;
};

export type LiftProgress = {
  lift: string; // canonical name from config.tracked_lifts
  latest_kg: number | null;
  delta: number | null;
  direction: Direction | null;
};

export type Progress = {
  lifts: LiftProgress[];
  readiness_dir: Direction | null;
  sleep_dir: Direction | null;
  load_dir: Direction | null;
  days_to_event: Array<{ label: string; days: number }>;
};

export const EMPTY_PROGRESS: Progress = {
  lifts: [],
  readiness_dir: null,
  sleep_dir: null,
  load_dir: null,
  days_to_event: [],
};

// How many days of history to reduce, and how big a relative change counts as a
// real move (smaller swings read as "stable" — noise, not trend).
const HISTORY_DAYS = 90;
const REL_THRESHOLD = 0.03; // 3%

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function classify(older: number, recent: number): Direction {
  const diff = recent - older;
  const base = Math.abs(older);
  const rel = base === 0 ? (diff === 0 ? 0 : Infinity) : Math.abs(diff) / base;
  if (rel < REL_THRESHOLD) return "stable";
  return diff > 0 ? "rising" : "falling";
}

// Recent-half mean vs older-half mean — robust to single-day noise without a
// fitted slope. One point is its own latest (delta 0, stable); none is null.
export function summarizeSeries(points: SeriesPoint[]): SeriesSummary {
  if (points.length === 0) return { latest: null, delta: null, direction: null };
  const values = points.map((p) => p.value);
  const latest = values[values.length - 1] ?? null;
  if (values.length === 1) return { latest, delta: 0, direction: "stable" };
  const mid = Math.floor(values.length / 2);
  const olderMean = mean(values.slice(0, mid));
  const recentMean = mean(values.slice(mid));
  return {
    latest,
    delta: round1(recentMean - olderMean),
    direction: classify(olderMean, recentMean),
  };
}

// Whole days from `from` to `to` (both YYYY-MM-DD); positive when `to` is later.
function daysUntil(from: string, to: string): number {
  const ms = (d: string) => {
    const [y, m, dd] = d.split("-").map(Number);
    return Date.UTC(y ?? 0, (m ?? 1) - 1, dd ?? 1);
  };
  return Math.round((ms(to) - ms(from)) / 86_400_000);
}

// Compact trajectory for `date`. Per-lift keys are derived with the same slug()
// insertBrief uses, so they line up with what's actually in the metrics table.
export function buildProgress(
  history: MetricHistory,
  config: AthleteConfig,
  date: string,
): Progress {
  const lifts: LiftProgress[] = Object.keys(config.tracked_lifts).map((lift) => {
    const summary = summarizeSeries(history.series(`${slug(lift)}_top_kg`, HISTORY_DAYS));
    return {
      lift,
      latest_kg: summary.latest,
      delta: summary.delta,
      direction: summary.direction,
    };
  });

  const days_to_event = config.events
    .filter((e) => e.date >= date)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 3)
    .map((e) => ({ label: e.label, days: daysUntil(date, e.date) }));

  return {
    lifts,
    readiness_dir: summarizeSeries(history.series("readiness", HISTORY_DAYS)).direction,
    sleep_dir: summarizeSeries(history.series("sleep_h", HISTORY_DAYS)).direction,
    load_dir: summarizeSeries(history.series("acute_cardio_load", HISTORY_DAYS)).direction,
    days_to_event,
  };
}
