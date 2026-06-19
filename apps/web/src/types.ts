// Hand-mirrored from apps/server/src/store/briefSchema.ts (BriefV1). The Brief
// contract is owned by the server's zod schema; we keep a minimal structural
// copy here so the web app does not bundle server/node deps (M3 plan §
// Prerequisites). KEEP IN SYNC with the schema until a shared
// @open-coach/contract package is extracted (M3 open question).

export type ReadinessFlag =
  | "sleep_short"
  | "sleep_debt"
  | "hrv_low"
  | "acute_load_high"
  | "rpe_drift"
  | "spacing_conflict"
  | "injury_watch"
  | "credit_low";

export type WorkoutType =
  | "push"
  | "pull"
  | "lower"
  | "shoulders_arms"
  | "easy_run"
  | "long_run"
  | "tempo_run"
  | "intervals"
  | "rest"
  | "mobility_skill";

export type ReadinessLevel = "green" | "yellow" | "red";

export type Load = {
  lift: string;
  exercise_template_id: string | null;
  kg: number;
  scheme: string;
  rpe_target: number;
};

export type Run = {
  kind: "easy" | "long" | "tempo" | "intervals" | "race";
  distance_km: number;
  hr_bpm: { min: number; max: number };
  strides: boolean;
  surface: "road" | "gravel" | "trail" | "mixed";
  notes: string;
};

export type Brief = {
  schema_version: 1;
  date: string;
  generated_at: string;
  engine: "agent-sdk" | "cowork" | "manual";
  model: string | null;
  block: { name: string; week: number; phase: string };
  readiness: {
    score: number;
    level: ReadinessLevel;
    flags: ReadinessFlag[];
    inputs: {
      sleep_h: number | null;
      nightly_recharge: string | null;
      ans_charge: number | null;
      acute_cardio_load: number | null;
      acute_muscle_load: number | null;
      kubios_readiness: number | null;
    };
  };
  workout: {
    type: WorkoutType;
    title: string;
    rationale: string;
    hevy_routine_id: string | null;
    skill_primers: string[];
    mobility_required: string[];
  };
  loads: Load[];
  run: Run | null;
  nutrition_note: string;
  flags_for_user: string[];
  tomorrow_preview: string;
  week_focus: string;
  progress_note: string;
};

// ---------------------------------------------------------------------------
// HTTP response shapes (mirrors of the M2 route handlers in apps/server/src/routes).

/** state.lastError — the most recent failed run (apps/server/src/state.ts). */
export type LastError = { date: string; message: string; at: string } | null;

/** GET /api/brief — 404 still carries this body (brief null + lastError). */
export type BriefResponse = {
  brief: Brief | null;
  lastError: LastError;
  error?: string;
};

export type Usage = {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  cost_usd: number;
};

/** GET /usage — the credit gauge source. */
export type UsageResponse = {
  usage: Usage;
  budget_usd: number;
  fraction: number;
  credit_low: boolean;
  note: string;
  last_error: LastError;
};

/** POST /generate outcomes. */
export type GenerateResponse =
  | { status: "ok"; brief: Brief }
  | { status: "skipped"; brief: Brief | null }
  | { status: "failed"; error: string };

export type TrendPoint = { date: string; value: number };

/** GET /trends?metric=&days= */
export type TrendsResponse = {
  metric: string;
  days: number;
  points: TrendPoint[];
};

// ---------------------------------------------------------------------------
// On-click deep-dives (apps/server/src/routes/deepdive.ts). Supplementary to the
// Brief — a billed, cached drill-down per section, not part of the Brief
// contract. Mirrors runDeepDive's DeepDiveSection.

export type DeepDiveSection = "recovery" | "session" | "week" | "progress";

/** One persisted deep-dive (a GET /deepdive sections[] item). */
export type DeepDive = {
  section: DeepDiveSection;
  text: string;
  generated_at: string;
};

/** GET /deepdive?date= — the cached deep-dives for a date. */
export type DeepDivesResponse = {
  date: string;
  sections: DeepDive[];
};

/** POST /deepdive outcomes. */
export type DeepDiveResponse =
  | {
      status: "ok";
      section: DeepDiveSection;
      text: string;
      cached: boolean;
      generated_at: string;
    }
  | { status: "failed"; error: string };
