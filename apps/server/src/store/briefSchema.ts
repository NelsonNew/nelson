// The Brief contract — source of truth for every engine and every view.
// Schema implemented verbatim from docs/specs/01-OUTPUT-SCHEMA.md; SQL and
// YAML frontmatter mirror it, never the other way around.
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
    rationale: z.string().max(1200),         // why THIS, given readiness + plan + trajectory
    hevy_routine_id: z.string().nullable(),  // set after MCP creation; null for runs/rest
    skill_primers: z.array(z.string()),      // ["Muscle-Up transitions 4x4", ...]
    mobility_required: z.array(z.string()),  // ["QL 5min before session"]
  }),

  loads: z.array(Load),                      // empty for run/rest days
  run: Run.nullable(),                       // null on strength/rest days

  nutrition_note: z.string().default(""),    // "lean bulk +250 kcal, protein 2g/kg"
  flags_for_user: z.array(z.string()),       // human-readable warnings to surface
  tomorrow_preview: z.string().default(""),  // one line, helps spacing decisions

  // Trajectory fields (additive + defaulted so older persisted briefs still
  // parse; no schema_version bump). Filled from snapshot.progress.
  week_focus: z.string().default(""),        // one line: what this block-week builds toward
  progress_note: z.string().default(""),     // one line: trajectory toward goal marks
});

export type Brief = z.infer<typeof BriefV1>;

type WorkoutTypeValue = z.infer<typeof WorkoutType>;

const STRENGTH_TYPES: readonly WorkoutTypeValue[] = [
  "push", "pull", "lower", "shoulders_arms",
];
const RUN_TYPES: readonly WorkoutTypeValue[] = [
  "easy_run", "long_run", "tempo_run", "intervals",
];
const RED_ALLOWED_TYPES: readonly WorkoutTypeValue[] = [
  "easy_run", "rest", "mobility_skill",
];

export class BriefInvariantError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Brief invariant violation:\n- ${issues.join("\n- ")}`);
    this.name = "BriefInvariantError";
    this.issues = issues;
  }
}

// Cross-field invariants 1–4 from docs/specs/01-OUTPUT-SCHEMA.md. Not covered
// here: the hevy_routine_id-after-MCP-creation part of invariant 1 (only the
// engine knows whether creation happened) and invariant 5, one-brief-per-date
// (enforced at persist time, where the existing files/rows are visible).
function invariantIssues(brief: Brief): string[] {
  const issues: string[] = [];
  const { type } = brief.workout;

  if (STRENGTH_TYPES.includes(type)) {
    if (brief.loads.length === 0) {
      issues.push(`strength workout "${type}" requires loads.length > 0`);
    }
    if (brief.run !== null) {
      issues.push(`strength workout "${type}" requires run === null`);
    }
  }

  if (RUN_TYPES.includes(type)) {
    if (brief.run === null) {
      issues.push(`run workout "${type}" requires run !== null`);
    }
    if (brief.loads.length > 0) {
      issues.push(`run workout "${type}" requires loads.length === 0`);
    }
  }

  if (type === "rest" || type === "mobility_skill") {
    if (brief.loads.length > 0) {
      issues.push(`workout "${type}" requires loads.length === 0`);
    }
    if (brief.run !== null) {
      issues.push(`workout "${type}" requires run === null`);
    }
  }

  if (brief.readiness.level === "red" && !RED_ALLOWED_TYPES.includes(type)) {
    issues.push(
      `readiness level red requires workout type easy_run, rest, or ` +
        `mobility_skill (got "${type}") — downgrade, never push through`,
    );
  }

  return issues;
}

// Schema failures throw ZodError; invariant failures throw BriefInvariantError
// with all violations collected, so the repair round (spec 02 §5) can feed the
// model the complete error list in one message.
export function validateBrief(input: unknown): Brief {
  const brief = BriefV1.parse(input);
  const issues = invariantIssues(brief);
  if (issues.length > 0) {
    throw new BriefInvariantError(issues);
  }
  return brief;
}
