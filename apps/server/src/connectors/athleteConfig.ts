// Athlete configuration (data/athlete.json) — the static half of the
// snapshot: profile, current block, upcoming events, and the knobs that drive
// the deterministic semantics (tracked lifts, long-run threshold, planned RPE
// band). data/ is gitignored; docs/examples/athlete.example.json is the
// copyable template.
import { readFileSync } from "node:fs";
import { z } from "zod";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const AthleteConfigSchema = z.object({
  profile: z.object({
    body_kg: z.number().positive(),
    hr_max: z.number().int().positive(),
    easy_run_hr: z.object({
      min: z.number().int().positive(),
      max: z.number().int().positive(),
      ceiling: z.number().int().positive(),
    }),
  }),
  block: z.object({
    name: z.string().min(1),
    phase: z.string().min(1),
    /** block.week in the snapshot is computed from this — never maintained by hand. */
    start_date: z.string().regex(DATE_RE),
    rules: z.array(z.string()),
    /** Target RPE band for working sets; drives last7d.rpe_trend. */
    planned_rpe: z.object({ min: z.number().min(5).max(10), max: z.number().min(5).max(10) }),
  }),
  /** Upcoming anchors (race days, test days); snapshot takes the next 3 >= date. */
  events: z.array(z.object({ date: z.string().regex(DATE_RE), label: z.string().min(1) })),
  /** canonical lift name -> title substrings (case-insensitive) for days_since. */
  tracked_lifts: z.record(z.string(), z.array(z.string().min(1))),
  /** A run of at least this distance counts as long_run in days_since / yesterday_was. */
  long_run_min_km: z.number().positive(),
  /** Provider per capability; defaults in providers.ts ({ hevy, polar, polar }). */
  providers: z
    .object({
      strength: z.string().optional(),
      endurance: z.string().optional(),
      recovery: z.string().optional(),
    })
    .optional(),
  /** Hevy write-path config; routine_folder_id is threaded into the daily
   * message so the agent files new routines into the right folder (spec 02 §3).
   * Optional — the agent falls back to get_routine_folders when absent. */
  hevy: z
    .object({
      routine_folder_id: z.string().optional(),
    })
    .optional(),
});

export type AthleteConfig = z.infer<typeof AthleteConfigSchema>;

// Resolved relative to process.cwd(); the server is expected to run from the
// repo root where data/ lives.
export function loadAthleteConfig(filePath = "data/athlete.json"): AthleteConfig {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (err) {
    throw new Error(
      `athlete config not found at ${filePath} — copy docs/examples/athlete.example.json ` +
        `to data/athlete.json and fill it in (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  return AthleteConfigSchema.parse(JSON.parse(raw));
}
