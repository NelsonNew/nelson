import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import {
  BriefInvariantError,
  BriefV1,
  SCHEMA_VERSION,
  validateBrief,
} from "./briefSchema.js";

// Fixtures return fresh plain objects so tests can mutate/spread freely.

const readinessInputs = {
  sleep_h: 6.4,
  nightly_recharge: "OK",
  ans_charge: 7.2,
  acute_cardio_load: 45,
  acute_muscle_load: 30,
  kubios_readiness: null,
};

function strengthBrief() {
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
      inputs: { ...readinessInputs },
    },
    workout: {
      type: "pull",
      title: "Pull W2 – Kreuzheben",
      rationale:
        "RPE-Drift erkannt: Kreuzheben-Arbeitssätze auf 152,5 kg kalibriert.",
      hevy_routine_id: "ABCD1234",
      skill_primers: ["Muscle-Up Transitions 4x4"],
      mobility_required: ["QL 5min vor der Session"],
    },
    loads: [
      {
        lift: "deadlift",
        exercise_template_id: null,
        kg: 152.5,
        scheme: "4x4",
        rpe_target: 7.5,
      },
    ],
    run: null,
    nutrition_note: "lean bulk +250 kcal, protein 2g/kg",
    flags_for_user: [],
    tomorrow_preview: "Easy Run 8 km",
  };
}

function easyRunBrief() {
  const brief = strengthBrief();
  return {
    ...brief,
    workout: {
      ...brief.workout,
      type: "easy_run",
      title: "Easy Run 8 km",
      hevy_routine_id: null,
    },
    loads: [],
    run: {
      kind: "easy",
      distance_km: 8,
      hr_bpm: { min: 120, max: 135 },
      strides: false,
      surface: "road",
      notes: "Deckel 140 bpm",
    },
  };
}

function restBrief() {
  const brief = strengthBrief();
  return {
    ...brief,
    workout: {
      ...brief.workout,
      type: "rest",
      title: "Rest Day",
      hevy_routine_id: null,
    },
    loads: [],
    run: null,
  };
}

describe("SCHEMA_VERSION", () => {
  it("is 1", () => {
    expect(SCHEMA_VERSION).toBe(1);
  });
});

describe("BriefV1 schema", () => {
  it("parses a valid strength brief", () => {
    const parsed = BriefV1.parse(strengthBrief());
    expect(parsed.workout.type).toBe("pull");
    expect(parsed.loads).toHaveLength(1);
    expect(parsed.run).toBeNull();
  });

  it("parses a valid run brief", () => {
    const parsed = BriefV1.parse(easyRunBrief());
    expect(parsed.run?.distance_km).toBe(8);
    expect(parsed.loads).toHaveLength(0);
  });

  it("parses a valid rest brief", () => {
    const parsed = BriefV1.parse(restBrief());
    expect(parsed.workout.type).toBe("rest");
  });

  it("applies defaults for nutrition_note and tomorrow_preview", () => {
    const input: Record<string, unknown> = strengthBrief();
    delete input.nutrition_note;
    delete input.tomorrow_preview;
    const parsed = BriefV1.parse(input);
    expect(parsed.nutrition_note).toBe("");
    expect(parsed.tomorrow_preview).toBe("");
  });

  it("parses an older brief without the trajectory fields and defaults them to ''", () => {
    const input: Record<string, unknown> = strengthBrief();
    expect("week_focus" in input).toBe(false);
    expect("progress_note" in input).toBe(false);
    const parsed = BriefV1.parse(input);
    expect(parsed.week_focus).toBe("");
    expect(parsed.progress_note).toBe("");
  });

  it("applies defaults inside run (strides, surface, notes)", () => {
    const input = easyRunBrief();
    input.run = {
      kind: "easy",
      distance_km: 8,
      hr_bpm: { min: 120, max: 135 },
    } as never;
    const parsed = BriefV1.parse(input);
    expect(parsed.run).toMatchObject({
      strides: false,
      surface: "road",
      notes: "",
    });
  });

  it("accepts null model (cowork/manual engines)", () => {
    const parsed = BriefV1.parse({
      ...strengthBrief(),
      engine: "cowork",
      model: null,
    });
    expect(parsed.model).toBeNull();
  });

  it("rejects a wrong schema_version", () => {
    expect(() =>
      BriefV1.parse({ ...strengthBrief(), schema_version: 2 }),
    ).toThrow(ZodError);
  });

  it.each(["12.06.2026", "2026-6-12", "2026-06-12T00:00:00Z", ""])(
    "rejects malformed date %j",
    (date) => {
      expect(() => BriefV1.parse({ ...strengthBrief(), date })).toThrow(
        ZodError,
      );
    },
  );

  it("rejects a non-ISO generated_at", () => {
    expect(() =>
      BriefV1.parse({ ...strengthBrief(), generated_at: "gestern früh" }),
    ).toThrow(ZodError);
  });

  it("rejects an unknown engine", () => {
    expect(() =>
      BriefV1.parse({ ...strengthBrief(), engine: "carrier-pigeon" }),
    ).toThrow(ZodError);
  });

  it.each([-1, 101])("rejects readiness score %d outside 0..100", (score) => {
    const input = strengthBrief();
    input.readiness.score = score;
    expect(() => BriefV1.parse(input)).toThrow(ZodError);
  });

  it("rejects unknown readiness flags", () => {
    const input = strengthBrief();
    input.readiness.flags = ["mercury_retrograde"];
    expect(() => BriefV1.parse(input)).toThrow(ZodError);
  });

  it("rejects an unknown workout type", () => {
    const input = strengthBrief();
    input.workout.type = "crossfit";
    expect(() => BriefV1.parse(input)).toThrow(ZodError);
  });

  it("accepts a rationale up to 1200 characters", () => {
    const input = strengthBrief();
    input.workout.rationale = "x".repeat(1200);
    expect(() => BriefV1.parse(input)).not.toThrow();
  });

  it("rejects a rationale longer than 1200 characters", () => {
    const input = strengthBrief();
    input.workout.rationale = "x".repeat(1201);
    expect(() => BriefV1.parse(input)).toThrow(ZodError);
  });

  it.each([4.9, 10.1])("rejects rpe_target %d outside 5..10", (rpe) => {
    const input = strengthBrief();
    input.loads[0]!.rpe_target = rpe;
    expect(() => BriefV1.parse(input)).toThrow(ZodError);
  });

  it("rejects negative kg in loads", () => {
    const input = strengthBrief();
    input.loads[0]!.kg = -5;
    expect(() => BriefV1.parse(input)).toThrow(ZodError);
  });

  it("rejects a non-positive run distance", () => {
    const input = easyRunBrief();
    input.run.distance_km = 0;
    expect(() => BriefV1.parse(input)).toThrow(ZodError);
  });

  it("rejects an unknown run kind", () => {
    const input = easyRunBrief();
    input.run.kind = "fartlek" as never;
    expect(() => BriefV1.parse(input)).toThrow(ZodError);
  });
});

describe("validateBrief", () => {
  it("returns the parsed brief (defaults applied) for valid input", () => {
    const input: Record<string, unknown> = strengthBrief();
    delete input.tomorrow_preview;
    const brief = validateBrief(input);
    expect(brief.date).toBe("2026-06-12");
    expect(brief.tomorrow_preview).toBe("");
  });

  it("propagates schema failures as ZodError", () => {
    expect(() => validateBrief({})).toThrow(ZodError);
  });

  // Invariant 1: strength types ⇒ loads.length > 0 and run === null.
  it.each(["push", "pull", "lower", "shoulders_arms"])(
    "rejects strength type %s with empty loads",
    (type) => {
      const input = strengthBrief();
      input.workout.type = type;
      input.loads = [];
      expect(() => validateBrief(input)).toThrow(BriefInvariantError);
      expect(() => validateBrief(input)).toThrow(/loads/);
    },
  );

  it("rejects a strength brief carrying a run", () => {
    const input = strengthBrief();
    input.run = easyRunBrief().run as never;
    expect(() => validateBrief(input)).toThrow(BriefInvariantError);
  });

  it("accepts a strength brief with hevy_routine_id null (Hevy down / pre-creation)", () => {
    const base = strengthBrief();
    const input = {
      ...base,
      workout: { ...base.workout, hevy_routine_id: null },
    };
    expect(() => validateBrief(input)).not.toThrow();
  });

  // Invariant 2: run types ⇒ run !== null and loads.length === 0.
  it.each(["easy_run", "long_run", "tempo_run", "intervals"])(
    "rejects run type %s without a run object",
    (type) => {
      const input = easyRunBrief();
      input.workout.type = type;
      input.run = null as never;
      expect(() => validateBrief(input)).toThrow(BriefInvariantError);
      expect(() => validateBrief(input)).toThrow(/run/);
    },
  );

  it("rejects a run brief carrying loads", () => {
    const input = easyRunBrief();
    input.loads = strengthBrief().loads as never;
    expect(() => validateBrief(input)).toThrow(BriefInvariantError);
  });

  it("accepts a valid long_run brief", () => {
    const input = easyRunBrief();
    input.workout.type = "long_run";
    input.run.kind = "long";
    input.run.distance_km = 16;
    expect(() => validateBrief(input)).not.toThrow();
  });

  // Invariant 3: rest / mobility_skill ⇒ both empty/null.
  it.each(["rest", "mobility_skill"])(
    "rejects %s with loads present",
    (type) => {
      const input = restBrief();
      input.workout.type = type;
      input.loads = strengthBrief().loads as never;
      expect(() => validateBrief(input)).toThrow(BriefInvariantError);
    },
  );

  it.each(["rest", "mobility_skill"])(
    "rejects %s with a run present",
    (type) => {
      const input = restBrief();
      input.workout.type = type;
      input.run = easyRunBrief().run as never;
      expect(() => validateBrief(input)).toThrow(BriefInvariantError);
    },
  );

  it("accepts a plain rest brief", () => {
    expect(() => validateBrief(restBrief())).not.toThrow();
  });

  // Invariant 4: readiness red ⇒ easy_run | rest | mobility_skill only.
  it("rejects readiness red with a strength workout", () => {
    const input = strengthBrief();
    input.readiness.level = "red";
    expect(() => validateBrief(input)).toThrow(BriefInvariantError);
    expect(() => validateBrief(input)).toThrow(/red/);
  });

  it("rejects readiness red with a hard run (tempo_run)", () => {
    const input = easyRunBrief();
    input.workout.type = "tempo_run";
    input.run.kind = "tempo";
    input.readiness.level = "red";
    expect(() => validateBrief(input)).toThrow(BriefInvariantError);
  });

  it.each(["easy_run", "rest", "mobility_skill"])(
    "accepts readiness red with downgraded type %s",
    (type) => {
      const input = type === "easy_run" ? easyRunBrief() : restBrief();
      input.workout.type = type;
      input.readiness.level = "red";
      expect(() => validateBrief(input)).not.toThrow();
    },
  );

  it("accepts readiness yellow with a strength workout", () => {
    const input = strengthBrief();
    input.readiness.level = "yellow";
    expect(() => validateBrief(input)).not.toThrow();
  });

  it("collects all invariant violations, not just the first", () => {
    const input = strengthBrief();
    input.loads = []; // violates invariant 1 (loads)
    input.run = easyRunBrief().run as never; // violates invariant 1 (run)
    input.readiness.level = "red"; // violates invariant 4
    try {
      validateBrief(input);
      expect.unreachable("validateBrief should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(BriefInvariantError);
      expect((err as BriefInvariantError).issues.length).toBeGreaterThanOrEqual(
        3,
      );
    }
  });
});
