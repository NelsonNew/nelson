import { describe, expect, it } from "vitest";
import type { AthleteConfig } from "../connectors/athleteConfig.js";
import {
  buildProgress,
  summarizeSeries,
  type MetricHistory,
  type SeriesPoint,
} from "./insights.js";

function pts(...values: number[]): SeriesPoint[] {
  // dates only need to be ordered; summarizeSeries works on values in order.
  return values.map((value, i) => ({ date: `2026-06-${String(i + 1).padStart(2, "0")}`, value }));
}

function fakeHistory(series: Record<string, SeriesPoint[]>): MetricHistory {
  return { series: (key) => series[key] ?? [] };
}

describe("summarizeSeries", () => {
  it("returns all-null for an empty series", () => {
    expect(summarizeSeries([])).toEqual({ latest: null, delta: null, direction: null });
  });

  it("treats a single point as its own latest, delta 0, stable", () => {
    expect(summarizeSeries(pts(100))).toEqual({ latest: 100, delta: 0, direction: "stable" });
  });

  it("reads a clear climb as rising with a positive delta", () => {
    const s = summarizeSeries(pts(180, 185, 195, 200));
    expect(s.latest).toBe(200);
    expect(s.direction).toBe("rising");
    expect(s.delta).toBeGreaterThan(0);
  });

  it("reads a clear drop as falling with a negative delta", () => {
    const s = summarizeSeries(pts(80, 78, 62, 60));
    expect(s.latest).toBe(60);
    expect(s.direction).toBe("falling");
    expect(s.delta).toBeLessThan(0);
  });

  it("reads sub-threshold wobble as stable", () => {
    // recent half mean ≈ older half mean within 3%.
    expect(summarizeSeries(pts(100, 101, 100, 101)).direction).toBe("stable");
  });

  it("handles a zero baseline without dividing by zero", () => {
    expect(summarizeSeries(pts(0, 0)).direction).toBe("stable");
    expect(summarizeSeries(pts(0, 0, 5, 5)).direction).toBe("rising");
  });
});

describe("buildProgress", () => {
  const config = {
    tracked_lifts: { deadlift: ["kreuzheben", "deadlift"], squat: ["kniebeuge"] },
    events: [
      { date: "2026-05-01", label: "Vergangenes Event" },
      { date: "2026-08-30", label: "Hyrox Berlin" },
    ],
  } as unknown as AthleteConfig;

  it("derives per-lift, recovery, and event signals from history", () => {
    const history = fakeHistory({
      deadlift_top_kg: pts(180, 190, 200),
      readiness: pts(70, 60, 55),
      sleep_h: pts(7, 7, 7),
      acute_cardio_load: pts(30, 45),
    });

    const progress = buildProgress(history, config, "2026-06-12");

    expect(progress.lifts.find((l) => l.lift === "deadlift")).toMatchObject({
      latest_kg: 200,
      direction: "rising",
    });
    // squat tracked but unseen → neutral, never invented.
    expect(progress.lifts.find((l) => l.lift === "squat")).toMatchObject({
      latest_kg: null,
      direction: null,
    });
    expect(progress.readiness_dir).toBe("falling");
    expect(progress.sleep_dir).toBe("stable");
    expect(progress.load_dir).toBe("rising");
    // past event dropped; future event carries a positive day count.
    expect(progress.days_to_event).toEqual([{ label: "Hyrox Berlin", days: 79 }]);
  });

  it("returns neutral signals when history is empty", () => {
    const progress = buildProgress(fakeHistory({}), config, "2026-06-12");
    expect(progress.readiness_dir).toBeNull();
    expect(progress.lifts.every((l) => l.latest_kg === null)).toBe(true);
  });
});
