// Fixture-driven tests against assembleSnapshot/buildSnapshot — synthetic
// data only, no personal data in the repo.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AthleteConfig } from "./athleteConfig.js";
import { resolveSources } from "./providers.js";
import type {
  EnduranceSession,
  Sources,
  StrengthWorkout,
} from "./sources.js";
import {
  addDays,
  assembleSnapshot,
  buildSnapshot,
  diffDays,
  estimateTokens,
  workoutTypeFromTitle,
  type SnapshotInputs,
} from "./snapshot.js";
import {
  EMPTY_PROGRESS,
  type MetricHistory,
  type SeriesPoint,
} from "../agent/insights.js";

const DATE = "2026-06-12"; // window = [2026-06-05, 2026-06-11]

function config(overrides: Partial<AthleteConfig> = {}): AthleteConfig {
  return {
    profile: {
      body_kg: 82,
      hr_max: 197,
      easy_run_hr: { min: 120, max: 135, ceiling: 140 },
    },
    block: {
      name: "Strength Peak",
      phase: "volume",
      start_date: "2026-06-01",
      rules: ["48h zwischen schwerem Posterior-Chain und harten Läufen"],
      planned_rpe: { min: 7, max: 8.5 },
    },
    events: [{ date: "2026-08-30", label: "Hyrox Berlin" }],
    tracked_lifts: {
      deadlift: ["kreuzheben", "deadlift"],
      squat: ["kniebeuge", "squat"],
    },
    long_run_min_km: 12,
    ...overrides,
  };
}

function inputs(overrides: Partial<SnapshotInputs> = {}): SnapshotInputs {
  return {
    workouts: [],
    runs: [],
    sleepNights: [],
    recharges: [],
    dailyLoad: null,
    activityYesterday: null,
    progress: EMPTY_PROGRESS,
    dataGaps: [],
    ...overrides,
  };
}

function fakeHistory(series: Record<string, SeriesPoint[]> = {}): MetricHistory {
  return { series: (key) => series[key] ?? [] };
}

function set(
  kind: string,
  kg: number | null,
  reps: number | null = 5,
  rpe: number | null = null,
) {
  return { kind, kg, reps, rpe };
}

function workout(
  date: string,
  title = "Pull W1 – Kreuzheben",
  exercises: StrengthWorkout["exercises"] = [
    { title: "Kreuzheben (Langhantel)", sets: [set("normal", 140, 4, 8)] },
  ],
): StrengthWorkout {
  return { date, title, exercises };
}

function run(date: string, km: number, overrides: Partial<EnduranceSession> = {}): EnduranceSession {
  return {
    date,
    km,
    avg_hr: 142,
    cardio_load: 60,
    muscle_load: 38.6,
    muscle_load_text: "MEDIUM",
    ...overrides,
  };
}

function fakeSources(overrides: Partial<Sources> = {}): Sources {
  return {
    strength: { strengthWorkouts: async () => [] },
    endurance: { enduranceSessions: async () => [] },
    recovery: {
      sleepNights: async () => [],
      recharges: async () => [],
      dailyLoad: async () => null,
      dailyActivity: async () => null,
    },
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("date helpers", () => {
  it("addDays crosses month boundaries", () => {
    expect(addDays("2026-06-12", -30)).toBe("2026-05-13");
    expect(addDays("2026-06-30", 1)).toBe("2026-07-01");
  });

  it("diffDays is a minus b in whole days", () => {
    expect(diffDays("2026-06-12", "2026-06-09")).toBe(3);
    expect(diffDays("2026-06-12", "2026-06-12")).toBe(0);
  });
});

describe("workoutTypeFromTitle", () => {
  it("maps title keywords to workout types", () => {
    expect(workoutTypeFromTitle("Pull W1 – Kreuzheben")).toBe("pull");
    expect(workoutTypeFromTitle("Push W0 – Bank")).toBe("push");
    expect(workoutTypeFromTitle("Lower – Kniebeuge")).toBe("lower");
    expect(workoutTypeFromTitle("Beine & Core")).toBe("lower");
    expect(workoutTypeFromTitle("Schultern & Arme (OHP)")).toBe("shoulders_arms");
    expect(workoutTypeFromTitle("Ganzkörper")).toBe("strength");
  });
});

describe("last7d window", () => {
  it("includes date−7, excludes date−8 and the brief day itself", () => {
    const snapshot = assembleSnapshot(
      DATE,
      config(),
      inputs({
        workouts: [
          workout("2026-06-04"), // date−8 → out
          workout("2026-06-05"), // date−7 → in
          workout(DATE), // brief day → out
        ],
        runs: [
          run("2026-06-04", 5),
          run("2026-06-05", 8),
          run(DATE, 10),
        ],
      }),
    );

    expect(snapshot.last7d.workouts.map((w) => w.date)).toEqual(["2026-06-05"]);
    expect(snapshot.last7d.runs.map((r) => r.date)).toEqual(["2026-06-05"]);
    expect(snapshot.last7d.week_km).toBe(8);
  });
});

describe("top sets", () => {
  it("ignores warmup/dropset/bodyweight sets and picks the heaviest (tie → more reps)", () => {
    const snapshot = assembleSnapshot(
      DATE,
      config(),
      inputs({
        workouts: [
          workout("2026-06-10", "Pull W1 – Kreuzheben", [
            {
              title: "Kreuzheben (Langhantel)",
              sets: [
                set("warmup", 100, 8),
                set("normal", 140, 4, 8),
                set("normal", 140, 5, 8.5), // tie on kg → more reps wins
                set("dropset", 150, 3),
              ],
            },
            { title: "Klimmzug", sets: [set("normal", null, 10)] }, // bodyweight → no top set
          ]),
        ],
      }),
    );

    expect(snapshot.last7d.workouts[0]?.top_sets).toEqual([
      { lift: "Kreuzheben (Langhantel)", kg: 140, reps: 5, rpe: 8.5 },
    ]);
  });

  it("caps top sets at 3 exercises per workout, in workout order", () => {
    const exercises = ["A", "B", "C", "D"].map((title) => ({
      title,
      sets: [set("normal", 60, 8, 7)],
    }));
    const snapshot = assembleSnapshot(
      DATE,
      config(),
      inputs({ workouts: [workout("2026-06-10", "Push – Bank", exercises)] }),
    );

    expect(snapshot.last7d.workouts[0]?.top_sets.map((s) => s.lift)).toEqual([
      "A",
      "B",
      "C",
    ]);
  });
});

describe("rpe_trend", () => {
  function withRpes(rpes: Array<number | null>) {
    const workouts = rpes.map((rpe, i) =>
      workout(addDays(DATE, -1 - i), "Pull", [
        { title: `Lift ${i}`, sets: [set("normal", 100, 5, rpe)] },
      ]),
    );
    return assembleSnapshot(DATE, config(), inputs({ workouts }));
  }

  it("above_plan when the 7d top-set RPE average exceeds the planned band", () => {
    expect(withRpes([9, 9.5]).last7d.rpe_trend).toBe("above_plan");
  });

  it("below_plan when it undercuts the band", () => {
    expect(withRpes([6, 6.5]).last7d.rpe_trend).toBe("below_plan");
  });

  it("on_plan inside the band", () => {
    expect(withRpes([7.5, 8]).last7d.rpe_trend).toBe("on_plan");
  });

  it("on_plan when no RPEs were logged at all", () => {
    expect(withRpes([null, null]).last7d.rpe_trend).toBe("on_plan");
  });
});

describe("recovery", () => {
  it("takes last night's sleep and recharge for `date` and averages the 7d trend over gaps", () => {
    const snapshot = assembleSnapshot(
      DATE,
      config(),
      inputs({
        sleepNights: [
          { date: "2026-06-05", sleep_h: 9 }, // outside the [date−6, date] trend window
          { date: "2026-06-06", sleep_h: 6 },
          { date: "2026-06-09", sleep_h: 7 },
          { date: DATE, sleep_h: 7.43 },
        ],
        recharges: [
          { date: "2026-06-11", status_text: "POOR", ans_charge: -3, hrv_avg_ms: 40, nightly_hr_avg: 55 },
          { date: DATE, status_text: "OK", ans_charge: 0.8, hrv_avg_ms: 56, nightly_hr_avg: 52 },
        ],
      }),
    );

    expect(snapshot.recovery).toEqual({
      sleep_h: 7.4,
      sleep_trend_7d: 6.8, // (6 + 7 + 7.43) / 3 = 6.81
      nightly_recharge: "OK",
      ans_charge: 0.8,
      hrv_avg_ms: 56,
      nightly_hr_avg: 52,
    });
  });

  it("is all-null without data (sleep missing ≠ data gap)", () => {
    const snapshot = assembleSnapshot(DATE, config(), inputs());
    expect(snapshot.recovery).toEqual({
      sleep_h: null,
      sleep_trend_7d: null,
      nightly_recharge: null,
      ans_charge: null,
      hrv_avg_ms: null,
      nightly_hr_avg: null,
    });
  });
});

describe("load & activity_yesterday", () => {
  it("rounds the load section and passes status through", () => {
    const snapshot = assembleSnapshot(
      DATE,
      config(),
      inputs({
        dailyLoad: { acute: 35.46, chronic: 30.123, ratio: 1.1774, status: "PRODUCTIVE" },
        activityYesterday: { steps: 8456, active_kcal: 523.6 },
      }),
    );

    expect(snapshot.load).toEqual({
      acute: 35.5,
      chronic: 30.1,
      ratio: 1.18,
      status: "PRODUCTIVE",
    });
    expect(snapshot.activity_yesterday).toEqual({ steps: 8456, active_kcal: 524 });
  });

  it("stays null when the provider had no data", () => {
    const snapshot = assembleSnapshot(DATE, config(), inputs());
    expect(snapshot.load).toBeNull();
    expect(snapshot.activity_yesterday).toBeNull();
  });
});

describe("calendar", () => {
  it("computes days_since per tracked lift over the 30d lookback and omits unseen keys", () => {
    const snapshot = assembleSnapshot(
      DATE,
      config(),
      inputs({
        workouts: [
          workout("2026-06-09", "Pull", [
            { title: "Kreuzheben (Langhantel)", sets: [set("normal", 140)] },
          ]),
          workout("2026-05-20", "Pull", [
            { title: "Kreuzheben (Langhantel)", sets: [set("normal", 130)] },
          ]),
          workout(DATE, "Lower", [
            // on the brief day itself → must not count
            { title: "Kniebeuge", sets: [set("normal", 100)] },
          ]),
        ],
        runs: [run("2026-06-10", 14), run("2026-06-11", 8)],
      }),
    );

    expect(snapshot.calendar.days_since).toEqual({
      deadlift: 3,
      long_run: 2, // 14 km ≥ long_run_min_km; the 8 km run doesn't count
      // squat: seen only on the brief day → omitted
    });
  });

  it("matches tracked lifts case-insensitively via title substrings", () => {
    const snapshot = assembleSnapshot(
      DATE,
      config(),
      inputs({
        workouts: [
          workout("2026-06-08", "Lower", [
            { title: "KNIEBEUGE (Langhantel)", sets: [set("normal", 100)] },
          ]),
        ],
      }),
    );
    expect(snapshot.calendar.days_since["squat"]).toBe(4);
  });

  it("lists at most 3 upcoming events, sorted, past ones dropped", () => {
    const snapshot = assembleSnapshot(
      DATE,
      config({
        events: [
          { date: "2026-05-01", label: "Vergangener Lauf" },
          { date: "2026-09-15", label: "Test Day" },
          { date: "2026-08-30", label: "Hyrox Berlin" },
          { date: DATE, label: "Heute" },
          { date: "2026-10-01", label: "Marathon" },
        ],
      }),
      inputs(),
    );

    expect(snapshot.calendar.next_events).toEqual([
      { date: DATE, label: "Heute" },
      { date: "2026-08-30", label: "Hyrox Berlin" },
      { date: "2026-09-15", label: "Test Day" },
    ]);
  });

  describe("yesterday_was", () => {
    it("formats a run with the provider's muscle load text", () => {
      const snapshot = assembleSnapshot(
        DATE,
        config(),
        inputs({ runs: [run("2026-06-11", 8.04)] }),
      );
      expect(snapshot.calendar.yesterday_was).toBe(
        "easy_run 8.0km, muscle_load MEDIUM",
      );
    });

    it("falls back to the numeric muscle load and classifies long runs", () => {
      const snapshot = assembleSnapshot(
        DATE,
        config(),
        inputs({
          runs: [run("2026-06-11", 14, { muscle_load_text: null, muscle_load: 45.27 })],
        }),
      );
      expect(snapshot.calendar.yesterday_was).toBe(
        "long_run 14.0km, muscle_load 45.3",
      );
    });

    it("uses the workout title for strength days and joins multiple sessions", () => {
      const both = assembleSnapshot(
        DATE,
        config(),
        inputs({
          workouts: [workout("2026-06-11", "Push W0 – Bank")],
          runs: [run("2026-06-11", 5, { muscle_load_text: null, muscle_load: null })],
        }),
      );
      expect(both.calendar.yesterday_was).toBe("easy_run 5.0km + Push W0 – Bank");
    });

    it("is 'rest' when nothing happened", () => {
      expect(assembleSnapshot(DATE, config(), inputs()).calendar.yesterday_was).toBe(
        "rest",
      );
    });
  });
});

describe("block & profile", () => {
  it("computes block.week from start_date", () => {
    const snapshot = assembleSnapshot(DATE, config(), inputs());
    // 2026-06-01 → 2026-06-12 is 11 days = week 2
    expect(snapshot.block.week).toBe(2);
  });

  it("clamps the week to 1 when the block has not started yet", () => {
    const snapshot = assembleSnapshot(
      DATE,
      config({ block: { ...config().block, start_date: "2026-07-01" } }),
      inputs(),
    );
    expect(snapshot.block.week).toBe(1);
  });

  it("copies profile and block rules from the config", () => {
    const snapshot = assembleSnapshot(DATE, config(), inputs());
    expect(snapshot.profile.hr_max).toBe(197);
    expect(snapshot.block.rules).toEqual([
      "48h zwischen schwerem Posterior-Chain und harten Läufen",
    ]);
  });
});

describe("token budget", () => {
  it("truncates top_sets to 1 per workout and warns when the estimate exceeds 2500", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const longTitle = (i: number) => `Übung ${i} ${"x".repeat(150)}`;
    const workouts = Array.from({ length: 20 }, (_, i) =>
      workout("2026-06-10", `Workout ${i}`, [
        { title: longTitle(1), sets: [set("normal", 100, 5, 7.5)] },
        { title: longTitle(2), sets: [set("normal", 90, 5, 7.5)] },
        { title: longTitle(3), sets: [set("normal", 80, 5, 7.5)] },
      ]),
    );

    const snapshot = assembleSnapshot(DATE, config(), inputs({ workouts }));

    expect(snapshot.last7d.workouts.every((w) => w.top_sets.length === 1)).toBe(true);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toMatch(/truncated top_sets/);
  });

  it("leaves snapshots under budget untouched", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const snapshot = assembleSnapshot(
      DATE,
      config(),
      inputs({ workouts: [workout("2026-06-10")] }),
    );
    expect(estimateTokens(snapshot)).toBeLessThanOrEqual(2500);
    expect(snapshot.last7d.workouts[0]?.top_sets).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("buildSnapshot", () => {
  it("assembles from injected sources without data gaps", async () => {
    const sources = fakeSources({
      strength: {
        strengthWorkouts: async () => [workout("2026-06-10")],
      },
      endurance: {
        enduranceSessions: async () => [run("2026-06-09", 8)],
      },
      recovery: {
        sleepNights: async () => [{ date: DATE, sleep_h: 7.5 }],
        recharges: async () => [
          { date: DATE, status_text: "OK", ans_charge: 1, hrv_avg_ms: 55, nightly_hr_avg: 50 },
        ],
        dailyLoad: async () => ({ acute: 35, chronic: 30, ratio: 1.17, status: "PRODUCTIVE" }),
        dailyActivity: async () => ({ steps: 9000, active_kcal: 600 }),
      },
    });

    const snapshot = await buildSnapshot(DATE, { sources, config: config(), history: fakeHistory() });

    expect(snapshot.data_gaps).toEqual([]);
    expect(snapshot.last7d.workouts).toHaveLength(1);
    expect(snapshot.last7d.runs).toHaveLength(1);
    expect(snapshot.recovery.sleep_h).toBe(7.5);
    expect(snapshot.load?.status).toBe("PRODUCTIVE");
    expect(snapshot.activity_yesterday).toEqual({ steps: 9000, active_kcal: 600 });
  });

  it("requests the 30d lookback for workouts/runs and yesterday's activity", async () => {
    const strengthWorkouts = vi.fn().mockResolvedValue([]);
    const dailyActivity = vi.fn().mockResolvedValue(null);
    const sources = fakeSources();
    sources.strength = { strengthWorkouts };
    sources.recovery = { ...sources.recovery, dailyActivity };

    await buildSnapshot(DATE, { sources, config: config(), history: fakeHistory() });

    expect(strengthWorkouts).toHaveBeenCalledWith("2026-05-13");
    expect(dailyActivity).toHaveBeenCalledWith("2026-06-11");
  });

  it("falls back to yesterday's cardio load when today has none yet", async () => {
    const dailyLoad = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ acute: 33, chronic: 30, ratio: 1.1, status: "MAINTAINING" });
    const sources = fakeSources();
    sources.recovery = { ...sources.recovery, dailyLoad };

    const snapshot = await buildSnapshot(DATE, { sources, config: config(), history: fakeHistory() });

    expect(dailyLoad).toHaveBeenNthCalledWith(1, DATE);
    expect(dailyLoad).toHaveBeenNthCalledWith(2, "2026-06-11");
    expect(snapshot.load?.status).toBe("MAINTAINING");
  });

  it("degrades a failing source to empty data + a data_gaps note", async () => {
    const sources = fakeSources({
      strength: {
        strengthWorkouts: async () => {
          throw new Error("hevy responded 500");
        },
      },
      endurance: {
        enduranceSessions: async () => [run("2026-06-09", 8)],
      },
    });

    const snapshot = await buildSnapshot(DATE, { sources, config: config(), history: fakeHistory() });

    expect(snapshot.last7d.workouts).toEqual([]);
    expect(snapshot.last7d.runs).toHaveLength(1); // other sources unaffected
    expect(snapshot.data_gaps).toEqual(["strength_workouts: hevy responded 500"]);
  });

  it("still produces a snapshot when every source fails", async () => {
    const boom = async () => {
      throw new Error("offline");
    };
    const sources: Sources = {
      strength: { strengthWorkouts: boom },
      endurance: { enduranceSessions: boom },
      recovery: {
        sleepNights: boom,
        recharges: boom,
        dailyLoad: boom,
        dailyActivity: boom,
      },
    };

    const snapshot = await buildSnapshot(DATE, { sources, config: config(), history: fakeHistory() });

    expect(snapshot.date).toBe(DATE);
    expect(snapshot.recovery.sleep_h).toBeNull();
    expect(snapshot.load).toBeNull();
    // Order follows microtask completion, not call order — compare as a set.
    expect([...snapshot.data_gaps].sort()).toEqual(
      [
        "strength_workouts: offline",
        "endurance_sessions: offline",
        "sleep: offline",
        "nightly_recharge: offline",
        "cardio_load: offline",
        "daily_activity: offline",
      ].sort(),
    );
  });
});

describe("progress", () => {
  it("reduces injected history into trajectory signals and stays under budget", async () => {
    const history = fakeHistory({
      deadlift_top_kg: [
        { date: "2026-05-01", value: 180 },
        { date: "2026-05-15", value: 185 },
        { date: "2026-06-01", value: 195 },
        { date: "2026-06-10", value: 200 },
      ],
      readiness: [
        { date: "2026-06-01", value: 80 },
        { date: "2026-06-10", value: 60 },
      ],
    });

    const snapshot = await buildSnapshot(DATE, {
      sources: fakeSources(),
      config: config(),
      history,
    });

    const deadlift = snapshot.progress.lifts.find((l) => l.lift === "deadlift");
    expect(deadlift).toMatchObject({ latest_kg: 200, direction: "rising" });
    expect(snapshot.progress.readiness_dir).toBe("falling");

    // squat is tracked but unseen in history → neutral, never invented.
    const squat = snapshot.progress.lifts.find((l) => l.lift === "squat");
    expect(squat).toMatchObject({ latest_kg: null, delta: null, direction: null });

    expect(snapshot.progress.days_to_event).toEqual([
      { label: "Hyrox Berlin", days: diffDays("2026-08-30", DATE) },
    ]);
    expect(estimateTokens(snapshot)).toBeLessThanOrEqual(2500);
  });

  it("is neutral/empty when no history is available", async () => {
    const snapshot = await buildSnapshot(DATE, {
      sources: fakeSources(),
      config: config(),
      history: fakeHistory(),
    });
    expect(snapshot.progress.readiness_dir).toBeNull();
    expect(snapshot.progress.lifts.every((l) => l.direction === null)).toBe(true);
  });
});

describe("resolveSources", () => {
  it("notes missing credentials as data gaps instead of crashing the run", async () => {
    const sources = resolveSources(config(), {}); // no env keys at all

    const snapshot = await buildSnapshot(DATE, { sources, config: config(), history: fakeHistory() });

    expect(snapshot.data_gaps.join("\n")).toContain("HEVY_API_KEY not set");
    expect(snapshot.data_gaps.join("\n")).toContain("POLAR_ACCESS_TOKEN not set");
    expect(snapshot.last7d.workouts).toEqual([]);
  });

  it("rejects unknown provider names from athlete.json", () => {
    expect(() =>
      resolveSources(
        config({ providers: { strength: "garmin" } }),
        {},
      ),
    ).toThrow(/unknown strength provider "garmin"/);
  });
});
