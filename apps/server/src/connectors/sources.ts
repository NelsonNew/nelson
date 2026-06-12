// Normalized domain types + capability interfaces for the snapshot read path
// (spec 00 principle #1: read in code). Snapshot assembly consumes ONLY these
// types — nothing Hevy- or Polar-specific. New providers (Garmin, Apple
// Health, …) implement these interfaces and register in providers.ts; the
// interfaces are transport-agnostic, so an implementation may use REST or an
// MCP client internally, as long as it is called from code.

/** One strength session, dates already bucketed to the local timezone. */
export type StrengthWorkout = {
  date: string; // YYYY-MM-DD, local
  title: string;
  exercises: Array<{
    title: string;
    sets: Array<{
      /** Working sets are "normal"; everything else (warmup, dropset, …) is excluded from top sets. */
      kind: string;
      kg: number | null; // null = bodyweight / not logged
      reps: number | null;
      rpe: number | null;
    }>;
  }>;
};

/** One endurance session (run). */
export type EnduranceSession = {
  date: string; // YYYY-MM-DD, local
  km: number;
  avg_hr: number | null;
  cardio_load: number | null;
  muscle_load: number | null; // provider's "not available" markers normalized to null
  /** Provider's textual load interpretation (e.g. Polar "MEDIUM"); used for yesterday_was. */
  muscle_load_text: string | null;
};

/** One night of sleep, keyed by wake-up day. */
export type SleepNight = {
  date: string; // YYYY-MM-DD, the day the athlete woke up
  sleep_h: number;
};

/** Overnight recovery reading (Polar Nightly Recharge, Garmin Body Battery, …). */
export type RechargeReading = {
  date: string; // YYYY-MM-DD, the day the athlete woke up
  status_text: string | null; // e.g. "OK", "COMPROMISED"
  ans_charge: number | null;
  hrv_avg_ms: number | null;
  nightly_hr_avg: number | null;
};

/** Provider-computed acute:chronic training load (Polar Cardio Load, …). */
export type DailyLoad = {
  acute: number | null; // short-term load average ("strain")
  chronic: number | null; // long-term load average ("tolerance")
  ratio: number | null; // acute / chronic
  status: string | null; // e.g. "PRODUCTIVE", "OVERREACHING"
};

/** Non-exercise activity for one day (NEAT context). */
export type DailyActivity = {
  steps: number | null;
  active_kcal: number | null;
};

export interface StrengthSource {
  /** All strength workouts with local date >= since (YYYY-MM-DD). */
  strengthWorkouts(since: string): Promise<StrengthWorkout[]>;
}

export interface EnduranceSource {
  /** All endurance sessions with local date >= since (YYYY-MM-DD). */
  enduranceSessions(since: string): Promise<EnduranceSession[]>;
}

export interface RecoverySource {
  /** Sleep nights with wake-up date >= since. */
  sleepNights(since: string): Promise<SleepNight[]>;
  /** Recharge readings with date >= since. */
  recharges(since: string): Promise<RechargeReading[]>;
  /** Provider-computed daily load for one date; null when no data. */
  dailyLoad(date: string): Promise<DailyLoad | null>;
  /** Daily activity summary for one date; null when no data. */
  dailyActivity(date: string): Promise<DailyActivity | null>;
}

/** All capabilities the snapshot needs; resolved per athlete.json in providers.ts. */
export type Sources = {
  strength: StrengthSource;
  endurance: EnduranceSource;
  recovery: RecoverySource;
};

// Thrown by connectors on any failed read (HTTP error, bad payload, missing
// credentials). buildSnapshot catches it per fetch and degrades to nulls +
// a data_gaps note (spec 02 §8) instead of crashing the run.
export class ConnectorError extends Error {
  readonly provider: string;
  readonly endpoint: string | null;
  readonly status: number | null;

  constructor(
    message: string,
    opts: { provider: string; endpoint?: string; status?: number } = {
      provider: "unknown",
    },
  ) {
    super(message);
    this.name = "ConnectorError";
    this.provider = opts.provider;
    this.endpoint = opts.endpoint ?? null;
    this.status = opts.status ?? null;
  }
}
