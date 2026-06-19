// SnapshotV1 — the deterministic input contract for the daily brief
// (spec 02 §2). buildSnapshot() is the entire read side of the system: it
// pulls normalized data through the capability interfaces (sources.ts),
// compresses it in code, and the agent only ever sees the result — never raw
// APIs (spec 00 principle #1). All semantics here are deterministic: windows,
// top sets, trends, and day-spacing are computed in code, not by the model.
import { buildProgress, type MetricHistory, type Progress } from "../agent/insights.js";
import { db } from "../store/db.js";
import { trends } from "../store/queries.js";
import { loadAthleteConfig, type AthleteConfig } from "./athleteConfig.js";
import { resolveSources } from "./providers.js";
import type {
  DailyActivity,
  DailyLoad,
  EnduranceSession,
  RechargeReading,
  SleepNight,
  Sources,
  StrengthWorkout,
} from "./sources.js";

export type SnapshotV1 = {
  date: string;
  profile: {
    body_kg: number;
    hr_max: number;
    easy_run_hr: { min: number; max: number; ceiling: number };
  };
  block: { name: string; week: number; phase: string; rules: string[] };
  last7d: {
    workouts: Array<{
      date: string;
      type: string;
      title: string;
      top_sets: Array<{ lift: string; kg: number; reps: number; rpe: number | null }>;
    }>;
    runs: Array<{
      date: string;
      km: number;
      avg_hr: number | null;
      cardio_load: number | null;
      muscle_load: number | null;
    }>;
    week_km: number;
    rpe_trend: "below_plan" | "on_plan" | "above_plan";
  };
  recovery: {
    sleep_h: number | null;
    sleep_trend_7d: number | null;
    nightly_recharge: string | null;
    ans_charge: number | null;
    hrv_avg_ms: number | null;
    nightly_hr_avg: number | null;
  };
  /** Provider-computed acute:chronic load (e.g. Polar Cardio Load); null when unavailable. */
  load: {
    acute: number | null;
    chronic: number | null;
    ratio: number | null;
    status: string | null;
  } | null;
  /** NEAT context for the previous day; null when unavailable. */
  activity_yesterday: { steps: number | null; active_kcal: number | null } | null;
  calendar: {
    next_events: Array<{ date: string; label: string }>;
    yesterday_was: string;
    days_since: Record<string, number>;
  };
  /** Trajectory reduced from the persisted metrics series (agent/insights.ts) —
   * deterministic directions/deltas, no new fetches. Neutral when no history. */
  progress: Progress;
  /** One note per failed source fetch (spec 02 §8) — empty on a clean run. */
  data_gaps: string[];
};

export type SnapshotInputs = {
  workouts: StrengthWorkout[]; // full 30d lookback (days_since); last7d filters again
  runs: EnduranceSession[]; // full 30d lookback
  sleepNights: SleepNight[];
  recharges: RechargeReading[];
  dailyLoad: DailyLoad | null;
  activityYesterday: DailyActivity | null;
  /** Precomputed in buildSnapshot so assembleSnapshot stays pure. */
  progress: Progress;
  dataGaps: string[];
};

const LOOKBACK_DAYS = 30;
const MAX_TOP_SET_EXERCISES = 3; // token budget
const TOKEN_BUDGET = 2_500; // spec 02 §9 hard input budget

// ---------------------------------------------------------------------------
// Date helpers — pure YYYY-MM-DD string math via Date.UTC, immune to host TZ.

function toUtcMs(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1);
}

export function addDays(date: string, delta: number): string {
  return new Date(toUtcMs(date) + delta * 86_400_000).toISOString().slice(0, 10);
}

/** Whole days a minus b. */
export function diffDays(a: string, b: string): number {
  return Math.round((toUtcMs(a) - toUtcMs(b)) / 86_400_000);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// ---------------------------------------------------------------------------
// Deterministic semantics

// Title keyword -> workout type; first match wins, fallback "strength".
const TYPE_KEYWORDS: Array<[string[], string]> = [
  [["pull"], "pull"],
  [["push", "bank"], "push"],
  [["lower", "beine", "kniebeuge"], "lower"],
  [["schulter", "arme", "ohp"], "shoulders_arms"],
];

export function workoutTypeFromTitle(title: string): string {
  const lower = title.toLowerCase();
  for (const [needles, type] of TYPE_KEYWORDS) {
    if (needles.some((n) => lower.includes(n))) return type;
  }
  return "strength";
}

// Per exercise the heaviest working set (kind "normal", kg logged; tie -> more
// reps); at most `maxExercises` exercises per workout, in workout order.
function topSetsFor(
  workout: StrengthWorkout,
  maxExercises: number,
): Array<{ lift: string; kg: number; reps: number; rpe: number | null }> {
  const result: Array<{ lift: string; kg: number; reps: number; rpe: number | null }> = [];
  for (const exercise of workout.exercises) {
    let best: { kg: number; reps: number | null; rpe: number | null } | null = null;
    for (const set of exercise.sets) {
      if (set.kind !== "normal" || set.kg === null) continue;
      if (
        best === null ||
        set.kg > best.kg ||
        (set.kg === best.kg && (set.reps ?? 0) > (best.reps ?? 0))
      ) {
        best = { kg: set.kg, reps: set.reps, rpe: set.rpe };
      }
    }
    if (best !== null) {
      result.push({
        lift: exercise.title,
        kg: round1(best.kg),
        reps: best.reps ?? 0,
        rpe: best.rpe,
      });
      if (result.length >= maxExercises) break;
    }
  }
  return result;
}

// 7-day average of logged top-set RPEs vs the block's planned band; no logged
// RPEs counts as on_plan (RPE is only maintained on main lifts).
function rpeTrend(
  rpes: number[],
  planned: { min: number; max: number },
): "below_plan" | "on_plan" | "above_plan" {
  if (rpes.length === 0) return "on_plan";
  const avg = rpes.reduce((a, b) => a + b, 0) / rpes.length;
  if (avg > planned.max) return "above_plan";
  if (avg < planned.min) return "below_plan";
  return "on_plan";
}

function yesterdayWas(
  yesterday: string,
  workouts: StrengthWorkout[],
  runs: EnduranceSession[],
  longRunMinKm: number,
): string {
  const parts: string[] = [];
  for (const run of runs.filter((r) => r.date === yesterday)) {
    const kind = run.km >= longRunMinKm ? "long_run" : "easy_run";
    let line = `${kind} ${run.km.toFixed(1)}km`;
    if (run.muscle_load_text !== null) {
      line += `, muscle_load ${run.muscle_load_text}`;
    } else if (run.muscle_load !== null) {
      line += `, muscle_load ${round1(run.muscle_load)}`;
    }
    parts.push(line);
  }
  for (const workout of workouts.filter((w) => w.date === yesterday)) {
    parts.push(workout.title);
  }
  return parts.length > 0 ? parts.join(" + ") : "rest";
}

// days_since over the 30d lookback, relative to `date`; key omitted when the
// lift/long run was never seen. This + yesterday_was is what lets the model
// enforce the 48h spacing rule without counting.
function daysSince(
  date: string,
  config: AthleteConfig,
  workouts: StrengthWorkout[],
  runs: EnduranceSession[],
): Record<string, number> {
  const lookbackStart = addDays(date, -LOOKBACK_DAYS);
  const result: Record<string, number> = {};

  for (const [lift, needles] of Object.entries(config.tracked_lifts)) {
    let last: string | null = null;
    for (const workout of workouts) {
      if (workout.date < lookbackStart || workout.date >= date) continue;
      const hit = workout.exercises.some((exercise) =>
        needles.some((needle) =>
          exercise.title.toLowerCase().includes(needle.toLowerCase()),
        ),
      );
      if (hit && (last === null || workout.date > last)) last = workout.date;
    }
    if (last !== null) result[lift] = diffDays(date, last);
  }

  let lastLongRun: string | null = null;
  for (const run of runs) {
    if (run.date < lookbackStart || run.date >= date) continue;
    if (run.km < config.long_run_min_km) continue;
    if (lastLongRun === null || run.date > lastLongRun) lastLongRun = run.date;
  }
  if (lastLongRun !== null) result["long_run"] = diffDays(date, lastLongRun);

  return result;
}

export function estimateTokens(snapshot: SnapshotV1): number {
  return Math.ceil(JSON.stringify(snapshot).length / 4);
}

// ---------------------------------------------------------------------------
// Assembly (pure — all I/O happens in buildSnapshot)

export function assembleSnapshot(
  date: string,
  config: AthleteConfig,
  inputs: SnapshotInputs,
): SnapshotV1 {
  // The brief day itself is still empty in the morning: [date-7, date-1].
  const windowStart = addDays(date, -7);
  const yesterday = addDays(date, -1);
  const inWindow = (d: string) => d >= windowStart && d <= yesterday;

  const workouts7d = inputs.workouts
    .filter((w) => inWindow(w.date))
    .map((w) => ({
      date: w.date,
      type: workoutTypeFromTitle(w.title),
      title: w.title,
      top_sets: topSetsFor(w, MAX_TOP_SET_EXERCISES),
    }));

  const runs7d = inputs.runs
    .filter((r) => inWindow(r.date))
    .map((r) => ({
      date: r.date,
      km: round1(r.km),
      avg_hr: r.avg_hr === null ? null : Math.round(r.avg_hr),
      cardio_load: r.cardio_load === null ? null : round1(r.cardio_load),
      muscle_load: r.muscle_load === null ? null : round1(r.muscle_load),
    }));

  const loggedRpes = workouts7d
    .flatMap((w) => w.top_sets.map((s) => s.rpe))
    .filter((rpe): rpe is number => rpe !== null);

  // Sleep/recharge for `date` = last night (the athlete woke up this morning);
  // the trend covers the last 7 wake-ups including today.
  const lastNight = inputs.sleepNights.find((n) => n.date === date) ?? null;
  const trendNights = inputs.sleepNights.filter(
    (n) => n.date >= addDays(date, -6) && n.date <= date,
  );
  const recharge = inputs.recharges.find((r) => r.date === date) ?? null;

  const snapshot: SnapshotV1 = {
    date,
    profile: {
      body_kg: config.profile.body_kg,
      hr_max: config.profile.hr_max,
      easy_run_hr: { ...config.profile.easy_run_hr },
    },
    block: {
      name: config.block.name,
      week: Math.max(1, Math.floor(diffDays(date, config.block.start_date) / 7) + 1),
      phase: config.block.phase,
      rules: [...config.block.rules],
    },
    last7d: {
      workouts: workouts7d,
      runs: runs7d,
      week_km: round1(runs7d.reduce((sum, r) => sum + r.km, 0)),
      rpe_trend: rpeTrend(loggedRpes, config.block.planned_rpe),
    },
    recovery: {
      sleep_h: lastNight === null ? null : round1(lastNight.sleep_h),
      sleep_trend_7d:
        trendNights.length === 0
          ? null
          : round1(trendNights.reduce((sum, n) => sum + n.sleep_h, 0) / trendNights.length),
      nightly_recharge: recharge?.status_text ?? null,
      ans_charge: recharge?.ans_charge ?? null,
      hrv_avg_ms: recharge?.hrv_avg_ms ?? null,
      nightly_hr_avg: recharge?.nightly_hr_avg ?? null,
    },
    load:
      inputs.dailyLoad === null
        ? null
        : {
            acute: inputs.dailyLoad.acute === null ? null : round1(inputs.dailyLoad.acute),
            chronic:
              inputs.dailyLoad.chronic === null ? null : round1(inputs.dailyLoad.chronic),
            ratio: inputs.dailyLoad.ratio === null ? null : round2(inputs.dailyLoad.ratio),
            status: inputs.dailyLoad.status,
          },
    activity_yesterday:
      inputs.activityYesterday === null
        ? null
        : {
            steps: inputs.activityYesterday.steps,
            active_kcal:
              inputs.activityYesterday.active_kcal === null
                ? null
                : Math.round(inputs.activityYesterday.active_kcal),
          },
    calendar: {
      next_events: config.events
        .filter((e) => e.date >= date)
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(0, 3)
        .map((e) => ({ date: e.date, label: e.label })),
      yesterday_was: yesterdayWas(yesterday, inputs.workouts, inputs.runs, config.long_run_min_km),
      days_since: daysSince(date, config, inputs.workouts, inputs.runs),
    },
    progress: inputs.progress,
    data_gaps: [...inputs.dataGaps],
  };

  // Spec 02 §9: the snapshot growing silently is how margins die.
  const tokens = estimateTokens(snapshot);
  if (tokens > TOKEN_BUDGET) {
    for (const workout of snapshot.last7d.workouts) {
      workout.top_sets = workout.top_sets.slice(0, 1);
    }
    console.warn(
      `snapshot ${date}: ~${tokens} tokens > budget ${TOKEN_BUDGET} — truncated top_sets to 1 per workout`,
    );
  }

  return snapshot;
}

// ---------------------------------------------------------------------------
// I/O wrapper: fetch all sources, degrade per-source failures (including
// missing credentials) to empty data + a data_gaps note instead of crashing
// (spec 02 §8 — readiness handling downstream falls back to yellow).

// Default trajectory source: the persisted metrics series via store trends().
// Lazy db() so importing this module touches no disk; tests inject a fake.
function dbHistory(): MetricHistory {
  return { series: (key, days) => trends(db(), key, days) };
}

export async function buildSnapshot(
  date: string,
  opts: { sources?: Sources; config?: AthleteConfig; history?: MetricHistory } = {},
): Promise<SnapshotV1> {
  const config = opts.config ?? loadAthleteConfig();
  const sources = opts.sources ?? resolveSources(config);
  const history = opts.history ?? dbHistory();
  const gaps: string[] = [];

  const attempt = async <T>(
    label: string,
    fallback: T,
    fn: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      gaps.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
      return fallback;
    }
  };

  const since = addDays(date, -LOOKBACK_DAYS);
  const yesterday = addDays(date, -1);

  const [workouts, runs, sleepNights, recharges, dailyLoad, activityYesterday] =
    await Promise.all([
      attempt<StrengthWorkout[]>("strength_workouts", [], () =>
        sources.strength.strengthWorkouts(since),
      ),
      attempt<EnduranceSession[]>("endurance_sessions", [], () =>
        sources.endurance.enduranceSessions(since),
      ),
      attempt<SleepNight[]>("sleep", [], () =>
        sources.recovery.sleepNights(addDays(date, -7)),
      ),
      attempt<RechargeReading[]>("nightly_recharge", [], () =>
        sources.recovery.recharges(yesterday),
      ),
      // This morning's value may not be synced yet — yesterday's status is
      // the latest hard evidence then.
      attempt<DailyLoad | null>("cardio_load", null, async () => {
        return (
          (await sources.recovery.dailyLoad(date)) ??
          (await sources.recovery.dailyLoad(yesterday))
        );
      }),
      attempt<DailyActivity | null>("daily_activity", null, () =>
        sources.recovery.dailyActivity(yesterday),
      ),
    ]);

  return assembleSnapshot(date, config, {
    workouts,
    runs,
    sleepNights,
    recharges,
    dailyLoad,
    activityYesterday,
    progress: buildProgress(history, config, date),
    dataGaps: gaps,
  });
}
