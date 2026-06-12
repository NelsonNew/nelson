// Hevy REST connector — first StrengthSource implementation.
// GET api.hevyapp.com/v1/workouts: header `api-key`, paginated (pageSize max
// 10), workouts ordered newest-first; start_time is UTC, so dates must be
// bucketed into the local timezone before any windowing. Payload facts
// verified live (read-only, via MCP) on 2026-06-12.
import { z } from "zod";
import {
  ConnectorError,
  type StrengthSource,
  type StrengthWorkout,
} from "./sources.js";

const PAGE_SIZE = 10; // Hevy API maximum
const MAX_PAGES = 30; // safety cap; 300 workouts is far beyond any 30d lookback

// Subset schemas: zod strips unknown keys, so payload growth is harmless.
// weight_kg/reps/rpe are null for bodyweight / unlogged sets (RPE is only
// maintained on main lifts); nullish() also tolerates absent keys.
const HevySet = z.object({
  type: z.string(), // "warmup" | "normal" | "dropset" | ...
  weight_kg: z.number().nullish(),
  reps: z.number().nullish(),
  rpe: z.number().nullish(),
});

const HevyExercise = z.object({
  title: z.string(),
  sets: z.array(HevySet),
});

const HevyWorkout = z.object({
  title: z.string(),
  start_time: z.string(), // UTC ISO timestamp
  exercises: z.array(HevyExercise),
});

const HevyWorkoutsPage = z.object({
  page: z.number(),
  page_count: z.number(),
  workouts: z.array(HevyWorkout),
});

/** UTC ISO timestamp -> local YYYY-MM-DD (en-CA formats as ISO date). */
function localDate(utcIso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(utcIso));
}

export class HevyStrengthSource implements StrengthSource {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeZone: string;
  private readonly fetchImpl: typeof fetch | null;

  constructor(opts: {
    apiKey: string;
    timeZone?: string;
    baseUrl?: string;
    fetchImpl?: typeof fetch;
  }) {
    this.apiKey = opts.apiKey;
    this.baseUrl = opts.baseUrl ?? "https://api.hevyapp.com";
    this.timeZone = opts.timeZone ?? "Europe/Berlin";
    this.fetchImpl = opts.fetchImpl ?? null;
  }

  async strengthWorkouts(since: string): Promise<StrengthWorkout[]> {
    const result: StrengthWorkout[] = [];

    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const data = await this.fetchPage(page);
      let sawOlderThanSince = false;

      for (const workout of data.workouts) {
        const date = localDate(workout.start_time, this.timeZone);
        if (date < since) {
          sawOlderThanSince = true;
          continue;
        }
        result.push({
          date,
          title: workout.title,
          exercises: workout.exercises.map((exercise) => ({
            title: exercise.title,
            sets: exercise.sets.map((set) => ({
              kind: set.type,
              kg: set.weight_kg ?? null,
              reps: set.reps ?? null,
              rpe: set.rpe ?? null,
            })),
          })),
        });
      }

      // Newest-first ordering: once a page reaches past `since`, later pages
      // are older still.
      if (sawOlderThanSince || page >= data.page_count) break;
    }

    return result.sort((a, b) => a.date.localeCompare(b.date));
  }

  private async fetchPage(page: number) {
    const endpoint = `/v1/workouts?page=${page}&pageSize=${PAGE_SIZE}`;
    const doFetch = this.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await doFetch(`${this.baseUrl}${endpoint}`, {
        headers: { "api-key": this.apiKey, accept: "application/json" },
      });
    } catch (err) {
      throw new ConnectorError(
        `hevy request failed: ${err instanceof Error ? err.message : String(err)}`,
        { provider: "hevy", endpoint },
      );
    }
    if (!response.ok) {
      throw new ConnectorError(`hevy responded ${response.status}`, {
        provider: "hevy",
        endpoint,
        status: response.status,
      });
    }
    const parsed = HevyWorkoutsPage.safeParse(await response.json());
    if (!parsed.success) {
      throw new ConnectorError(
        `hevy payload did not match expected shape: ${parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ")}`,
        { provider: "hevy", endpoint },
      );
    }
    return parsed.data;
  }
}
