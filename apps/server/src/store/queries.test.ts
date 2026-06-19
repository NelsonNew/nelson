import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Brief } from "./briefSchema.js";
import { openDb, type DB } from "./db.js";
import {
  briefExists,
  getBrief,
  getDeepDive,
  getLatestBrief,
  insertBrief,
  insertDeepDive,
  listBriefDates,
  listDeepDiveSections,
  trends,
} from "./queries.js";

function strengthBrief(): Brief {
  return {
    schema_version: 1,
    date: "2026-06-12",
    generated_at: "2026-06-12T04:30:00.000Z",
    engine: "agent-sdk",
    model: "claude-sonnet-4-6",
    block: { name: "Strength Peak W2", week: 2, phase: "volume" },
    readiness: {
      score: 76,
      level: "green",
      flags: ["rpe_drift"],
      inputs: {
        sleep_h: 6.4,
        nightly_recharge: "OK",
        ans_charge: 7.2,
        acute_cardio_load: 45,
        acute_muscle_load: 30,
        kubios_readiness: null,
      },
    },
    workout: {
      type: "pull",
      title: "Pull W2 – Kreuzheben",
      rationale: "Kalibriert.",
      hevy_routine_id: "ABCD1234",
      skill_primers: [],
      mobility_required: [],
    },
    loads: [
      { lift: "deadlift", exercise_template_id: null, kg: 152.5, scheme: "4x4", rpe_target: 7.5 },
    ],
    run: null,
    nutrition_note: "",
    flags_for_user: [],
    tomorrow_preview: "",
    week_focus: "",
    progress_note: "",
  };
}

function runDayBrief(): Brief {
  return {
    ...strengthBrief(),
    date: "2026-06-13",
    workout: {
      type: "easy_run",
      title: "Easy Run 8 km",
      rationale: "Locker.",
      hevy_routine_id: null,
      skill_primers: [],
      mobility_required: [],
    },
    loads: [],
    run: {
      kind: "easy",
      distance_km: 8,
      hr_bpm: { min: 120, max: 135 },
      strides: false,
      surface: "road",
      notes: "",
    },
  };
}

let dir: string;
let db: DB;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "open-coach-queries-"));
  db = openDb(join(dir, "coach.db"));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function metricsFor(date: string): Record<string, number> {
  const rows = db
    .prepare("SELECT key, value FROM metrics WHERE date = ?")
    .all(date) as Array<{ key: string; value: number }>;
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

describe("insertBrief metric explosion", () => {
  it("explodes readiness, numeric inputs, and per-lift top sets", () => {
    insertBrief(db, strengthBrief());
    const m = metricsFor("2026-06-12");
    expect(m).toMatchObject({
      readiness: 76,
      sleep_h: 6.4,
      ans_charge: 7.2,
      acute_cardio_load: 45,
      acute_muscle_load: 30,
      deadlift_top_kg: 152.5, // loads[].kg keyed by slugified lift name
    });
  });

  it("slugifies the lift name into the metric key", () => {
    const brief = strengthBrief();
    brief.loads[0]!.lift = "Weighted Chin-Up";
    brief.loads[0]!.kg = 22.5;
    insertBrief(db, brief);
    expect(metricsFor("2026-06-12")).toHaveProperty("weighted_chin_up_top_kg", 22.5);
  });

  it("omits null inputs (kubios_readiness) from metrics", () => {
    insertBrief(db, strengthBrief());
    expect(metricsFor("2026-06-12")).not.toHaveProperty("kubios_readiness");
  });

  it("canonicalizes the verbose lift title to its tracked_lifts key (M2 carry-over)", () => {
    const brief = strengthBrief();
    brief.loads[0]!.lift = "Rumänisches Kreuzheben (Langhantel)";
    brief.loads[0]!.kg = 142.5;
    insertBrief(db, brief, {
      trackedLifts: { deadlift: ["kreuzheben", "deadlift"], squat: ["kniebeuge", "squat"] },
    });
    const m = metricsFor("2026-06-12");
    expect(m).toHaveProperty("deadlift_top_kg", 142.5); // stable canonical key
    expect(m).not.toHaveProperty("rum_nisches_kreuzheben_langhantel_top_kg");
  });

  it("keeps a stable key across title variants of the same lift", () => {
    const a = strengthBrief();
    a.date = "2026-06-10";
    a.loads[0]!.lift = "Kniebeuge (Langhantel)";
    a.loads[0]!.kg = 110;
    const b = strengthBrief();
    b.date = "2026-06-11";
    b.loads[0]!.lift = "Kniebeuge";
    b.loads[0]!.kg = 112.5;
    const tracked = { squat: ["kniebeuge", "squat"] };
    insertBrief(db, a, { trackedLifts: tracked });
    insertBrief(db, b, { trackedLifts: tracked });
    // Both variants land on one series, so /trends?metric=squat_top_kg is whole.
    expect(trends(db, "squat_top_kg", 30)).toEqual([
      { date: "2026-06-10", value: 110 },
      { date: "2026-06-11", value: 112.5 },
    ]);
  });

  it("falls back to the slugified title when no tracked_lifts match", () => {
    const brief = strengthBrief();
    brief.loads[0]!.lift = "Atlasstein über Bar";
    brief.loads[0]!.kg = 90;
    insertBrief(db, brief, { trackedLifts: { deadlift: ["kreuzheben"] } });
    expect(metricsFor("2026-06-12")).toHaveProperty("atlasstein_ber_bar_top_kg", 90);
  });

  it("records run distance and no lift metrics on run days", () => {
    insertBrief(db, runDayBrief());
    const m = metricsFor("2026-06-13");
    expect(m).toHaveProperty("distance_km", 8);
    expect(Object.keys(m).some((k) => k.endsWith("_top_kg"))).toBe(false);
  });

  it("replaces stale metrics on re-insert (no leftover keys)", () => {
    insertBrief(db, strengthBrief());
    const next = strengthBrief();
    next.loads = [
      { lift: "squat", exercise_template_id: null, kg: 110, scheme: "5x5", rpe_target: 8 },
    ];
    insertBrief(db, next);
    const m = metricsFor("2026-06-12");
    expect(m).toHaveProperty("squat_top_kg", 110);
    expect(m).not.toHaveProperty("deadlift_top_kg"); // old lift key gone
  });
});

describe("brief row accessors", () => {
  it("upserts the row and reads it back", () => {
    expect(briefExists(db, "2026-06-12")).toBe(false);
    insertBrief(db, strengthBrief());
    expect(briefExists(db, "2026-06-12")).toBe(true);
    expect(getBrief(db, "2026-06-12")?.workout.title).toBe("Pull W2 – Kreuzheben");
    expect(getBrief(db, "2026-06-99")).toBeNull();
  });

  it("getLatestBrief returns the newest date; listBriefDates is sorted", () => {
    insertBrief(db, strengthBrief()); // 2026-06-12
    insertBrief(db, runDayBrief()); // 2026-06-13
    expect(getLatestBrief(db)?.date).toBe("2026-06-13");
    expect(listBriefDates(db)).toEqual(["2026-06-12", "2026-06-13"]);
  });
});

describe("deep-dive cache", () => {
  it("roundtrips a deep-dive and lists it by section", () => {
    expect(getDeepDive(db, "2026-06-12", "recovery")).toBeNull();
    insertDeepDive(db, {
      date: "2026-06-12",
      section: "recovery",
      text: "Deine HRV liegt seit zwei Wochen niedrig …",
      generated_at: "2026-06-12T05:00:00.000Z",
      cost_usd: 0.07,
    });
    const got = getDeepDive(db, "2026-06-12", "recovery");
    expect(got).toMatchObject({ section: "recovery", cost_usd: 0.07 });
    expect(got?.text).toContain("HRV");
  });

  it("INSERT OR REPLACE overwrites the same (date, section)", () => {
    const base = {
      date: "2026-06-12",
      section: "progress" as const,
      generated_at: "2026-06-12T05:00:00.000Z",
      cost_usd: 0.05,
    };
    insertDeepDive(db, { ...base, text: "alt" });
    insertDeepDive(db, { ...base, text: "neu", cost_usd: 0.06 });
    expect(getDeepDive(db, "2026-06-12", "progress")?.text).toBe("neu");
    // one row, not two
    expect(listDeepDiveSections(db, "2026-06-12")).toHaveLength(1);
  });

  it("lists every cached section for a date, ordered by section", () => {
    const at = "2026-06-12T05:00:00.000Z";
    insertDeepDive(db, { date: "2026-06-12", section: "week", text: "w", generated_at: at, cost_usd: 0 });
    insertDeepDive(db, { date: "2026-06-12", section: "recovery", text: "r", generated_at: at, cost_usd: 0 });
    insertDeepDive(db, { date: "2026-06-13", section: "session", text: "s", generated_at: at, cost_usd: 0 });
    expect(listDeepDiveSections(db, "2026-06-12").map((d) => d.section)).toEqual([
      "recovery",
      "week",
    ]);
  });
});

describe("trends", () => {
  it("returns {date,value} points oldest-first for a metric", () => {
    const a = strengthBrief();
    a.date = "2026-06-11";
    a.readiness.score = 60;
    const b = strengthBrief();
    b.date = "2026-06-12";
    b.readiness.score = 76;
    insertBrief(db, a);
    insertBrief(db, b);

    expect(trends(db, "readiness", 30)).toEqual([
      { date: "2026-06-11", value: 60 },
      { date: "2026-06-12", value: 76 },
    ]);
  });

  it("caps to the most recent N points", () => {
    for (const [date, score] of [
      ["2026-06-10", 50],
      ["2026-06-11", 60],
      ["2026-06-12", 76],
    ] as const) {
      const brief = strengthBrief();
      brief.date = date;
      brief.readiness.score = score;
      insertBrief(db, brief);
    }
    const last2 = trends(db, "readiness", 2);
    expect(last2).toEqual([
      { date: "2026-06-11", value: 60 },
      { date: "2026-06-12", value: 76 },
    ]);
  });
});
