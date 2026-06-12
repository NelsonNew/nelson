// Polar AccessLink REST connector — first EnduranceSource + RecoverySource
// implementation, against www.polaraccesslink.com/v3. Endpoint paths verified
// against https://www.polar.com/accesslink-api/ on 2026-06-12; payload facts
// verified live (read-only, via MCP) the same day:
// - /v3/exercises: start_time is LOCAL (separate start_time_utc_offset),
//   distance in meters, training_load_pro uses kebab-case keys
//   ("cardio-load", "muscle-load"); muscle-load -1 means "not available".
// - /v3/users/sleep: no ready-made duration — sleep_h is the sum of the
//   stages (light+deep+rem+unrecognized)/3600; date is the wake-up day.
// - /v3/users/nightly-recharge: nightly_recharge_status is numeric 1–6;
//   payload already carries heart_rate_variability_avg and heart_rate_avg.
// - /v3/users/cardio-load/{date}: Polar's own acute:chronic logic
//   (strain=acute, tolerance=chronic, cardio_load_ratio, cardio_load_status).
//   Returns an ARRAY of day entries even for a single date (verified live
//   2026-06-12), so we pick the entry matching the requested date.
// - /v3/users/activities/{date}: non-transactional daily activity summary
//   (steps, active_calories) — no activity-transactions flow needed.
import { z } from "zod";
import {
  ConnectorError,
  type DailyActivity,
  type DailyLoad,
  type EnduranceSession,
  type EnduranceSource,
  type RechargeReading,
  type RecoverySource,
  type SleepNight,
} from "./sources.js";

// nightly_recharge_status 1–6 -> spec's status text.
const RECHARGE_STATUS: Record<number, string> = {
  1: "VERY_POOR",
  2: "POOR",
  3: "COMPROMISED",
  4: "OK",
  5: "GOOD",
  6: "VERY_GOOD",
};

const PolarExercise = z.object({
  start_time: z.string(), // local time; offset lives in start_time_utc_offset
  sport: z.string(),
  distance: z.number().nullish(), // meters
  heart_rate: z.object({ average: z.number().nullish() }).nullish(),
  training_load_pro: z
    .object({
      "cardio-load": z.number().nullish(),
      "muscle-load": z.number().nullish(),
      "muscle-load-interpretation": z.string().nullish(),
    })
    .nullish(),
});

const PolarSleepNight = z.object({
  date: z.string(), // wake-up day
  light_sleep: z.number().nullish(), // all stages in seconds
  deep_sleep: z.number().nullish(),
  rem_sleep: z.number().nullish(),
  unrecognized_sleep_time: z.number().nullish(),
});

const PolarRecharge = z.object({
  date: z.string(),
  nightly_recharge_status: z.number().nullish(),
  ans_charge: z.number().nullish(),
  heart_rate_avg: z.number().nullish(),
  heart_rate_variability_avg: z.number().nullish(),
});

const PolarCardioLoad = z.object({
  date: z.string().nullish(),
  cardio_load: z.number().nullish(),
  strain: z.number().nullish(),
  tolerance: z.number().nullish(),
  cardio_load_ratio: z.number().nullish(),
  cardio_load_status: z.string().nullish(),
});

const PolarActivity = z.object({
  steps: z.number().nullish(),
  active_calories: z.number().nullish(),
});

export class PolarRecoverySource implements EnduranceSource, RecoverySource {
  private readonly accessToken: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch | null;

  constructor(opts: {
    accessToken: string;
    baseUrl?: string;
    fetchImpl?: typeof fetch;
  }) {
    this.accessToken = opts.accessToken;
    this.baseUrl = opts.baseUrl ?? "https://www.polaraccesslink.com";
    this.fetchImpl = opts.fetchImpl ?? null;
  }

  async enduranceSessions(since: string): Promise<EnduranceSession[]> {
    // Covers the last 30 days — enough for the 30d days_since lookback.
    const raw = await this.get("/v3/exercises", z.array(PolarExercise), []);
    return raw
      .filter((e) => e.sport === "RUNNING")
      .map((e) => {
        const load = e.training_load_pro;
        const muscleLoad = load?.["muscle-load"];
        return {
          date: e.start_time.slice(0, 10), // already local
          km: (e.distance ?? 0) / 1000,
          avg_hr: e.heart_rate?.average ?? null,
          cardio_load: load?.["cardio-load"] ?? null,
          // -1 = "not available" on this device
          muscle_load: muscleLoad == null || muscleLoad === -1 ? null : muscleLoad,
          muscle_load_text: load?.["muscle-load-interpretation"] ?? null,
        };
      })
      .filter((session) => session.date >= since)
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  async sleepNights(since: string): Promise<SleepNight[]> {
    const data = await this.get(
      "/v3/users/sleep",
      z.object({ nights: z.array(PolarSleepNight) }),
      { nights: [] },
    );
    return data.nights
      .filter((n) => n.date >= since)
      .map((n) => ({
        date: n.date,
        sleep_h:
          ((n.light_sleep ?? 0) +
            (n.deep_sleep ?? 0) +
            (n.rem_sleep ?? 0) +
            (n.unrecognized_sleep_time ?? 0)) /
          3600,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  async recharges(since: string): Promise<RechargeReading[]> {
    const data = await this.get(
      "/v3/users/nightly-recharge",
      z.object({ recharges: z.array(PolarRecharge) }),
      { recharges: [] },
    );
    return data.recharges
      .filter((r) => r.date >= since)
      .map((r) => ({
        date: r.date,
        status_text:
          r.nightly_recharge_status == null
            ? null
            : (RECHARGE_STATUS[r.nightly_recharge_status] ?? null),
        ans_charge: r.ans_charge ?? null,
        hrv_avg_ms: r.heart_rate_variability_avg ?? null,
        nightly_hr_avg: r.heart_rate_avg ?? null,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  async dailyLoad(date: string): Promise<DailyLoad | null> {
    const raw = await this.get(
      `/v3/users/cardio-load/${date}`,
      z.array(PolarCardioLoad),
      null,
    );
    if (raw === null) return null;
    const entry = raw.find((e) => e.date === date) ?? raw[0];
    if (entry === undefined) return null;
    return {
      acute: entry.strain ?? null,
      chronic: entry.tolerance ?? null,
      ratio: entry.cardio_load_ratio ?? null,
      status: entry.cardio_load_status ?? null,
    };
  }

  async dailyActivity(date: string): Promise<DailyActivity | null> {
    const raw = await this.get(
      `/v3/users/activities/${date}`,
      PolarActivity,
      null,
    );
    if (raw === null) return null;
    return { steps: raw.steps ?? null, active_kcal: raw.active_calories ?? null };
  }

  // GET + auth + zod subset parse. 204/404 mean "no data" and yield `empty`
  // (lists stay usable, single-date lookups become null); everything else
  // throws ConnectorError for buildSnapshot's data_gaps handling.
  private async get<T, E>(
    endpoint: string,
    schema: z.ZodType<T>,
    empty: E,
  ): Promise<T | E> {
    const doFetch = this.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await doFetch(`${this.baseUrl}${endpoint}`, {
        headers: {
          authorization: `Bearer ${this.accessToken}`,
          accept: "application/json",
        },
      });
    } catch (err) {
      throw new ConnectorError(
        `polar request failed: ${err instanceof Error ? err.message : String(err)}`,
        { provider: "polar", endpoint },
      );
    }
    if (response.status === 204 || response.status === 404) return empty;
    if (!response.ok) {
      throw new ConnectorError(`polar responded ${response.status}`, {
        provider: "polar",
        endpoint,
        status: response.status,
      });
    }
    const parsed = schema.safeParse(await response.json());
    if (!parsed.success) {
      throw new ConnectorError(
        `polar payload did not match expected shape: ${parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ")}`,
        { provider: "polar", endpoint },
      );
    }
    return parsed.data;
  }
}
