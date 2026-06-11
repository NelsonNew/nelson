import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { BriefInvariantError } from "../store/briefSchema.js";
import {
  ExtractionError,
  extractAndValidateBrief,
  extractBriefJson,
  repairMessage,
} from "./extractBrief.js";

// Fixtures return fresh plain objects so tests can mutate/spread freely.

function restBrief() {
  return {
    schema_version: 1,
    date: "2026-06-12",
    generated_at: "2026-06-12T04:30:00.000Z",
    engine: "agent-sdk",
    model: "claude-sonnet-4-6",
    block: { name: "Strength Peak W2", week: 2, phase: "volume" },
    readiness: {
      score: 42,
      level: "yellow",
      flags: ["sleep_short"],
      inputs: {
        sleep_h: 5.4,
        nightly_recharge: "Compromised",
        ans_charge: -2.1,
        acute_cardio_load: 80,
        acute_muscle_load: 65,
        kubios_readiness: null,
      },
    },
    workout: {
      type: "rest",
      title: "Rest Day",
      rationale: "Kurzer Schlaf und hohe akute Last – heute bewusst Pause.",
      hevy_routine_id: null,
      skill_primers: [],
      mobility_required: ["QL 5min abends"],
    },
    loads: [],
    run: null,
    nutrition_note: "",
    flags_for_user: ["Schlaf < 6h – früh ins Bett"],
    tomorrow_preview: "Pull W2 – Kreuzheben",
  };
}

function wrap(payload: string) {
  return `===BRIEF_JSON===\n${payload}\n===END_BRIEF_JSON===`;
}

describe("extractBriefJson", () => {
  it("extracts the JSON between sentinels", () => {
    const text = wrap(JSON.stringify(restBrief()));
    expect(extractBriefJson(text)).toEqual(restBrief());
  });

  it("tolerates prose before the sentinels (agent preamble)", () => {
    const text =
      "Routine angelegt. Hier der Brief:\n\n" +
      wrap(JSON.stringify(restBrief()));
    expect(extractBriefJson(text)).toEqual(restBrief());
  });

  it("tolerates missing/extra whitespace around the JSON", () => {
    const tight = `===BRIEF_JSON==={"a":1}===END_BRIEF_JSON===`;
    expect(extractBriefJson(tight)).toEqual({ a: 1 });
    const padded = `===BRIEF_JSON===\n\n\t {"a":1} \n\n===END_BRIEF_JSON===`;
    expect(extractBriefJson(padded)).toEqual({ a: 1 });
  });

  it("uses the first sentinel block when several exist", () => {
    const text = `${wrap('{"first":true}')}\n${wrap('{"second":true}')}`;
    expect(extractBriefJson(text)).toEqual({ first: true });
  });

  it("throws ExtractionError when sentinels are missing entirely", () => {
    expect(() => extractBriefJson('{"a":1}')).toThrow(ExtractionError);
    expect(() => extractBriefJson('{"a":1}')).toThrow(/sentinels missing/);
  });

  it("throws ExtractionError when only the opening sentinel is present", () => {
    expect(() => extractBriefJson('===BRIEF_JSON===\n{"a":1}')).toThrow(
      ExtractionError,
    );
  });

  it("throws ExtractionError on malformed JSON between sentinels", () => {
    expect(() => extractBriefJson(wrap("{not json"))).toThrow(ExtractionError);
    expect(() => extractBriefJson(wrap("{not json"))).toThrow(/invalid JSON/);
  });

  it("throws ExtractionError on an empty sentinel block", () => {
    expect(() => extractBriefJson(wrap(""))).toThrow(ExtractionError);
  });

  it("preserves the raw transcript on the error (for _failed/ artifacts)", () => {
    const text = "kaputt, keine Sentinels";
    try {
      extractBriefJson(text);
      expect.unreachable("extractBriefJson should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ExtractionError);
      expect((err as ExtractionError).raw).toBe(text);
    }
  });
});

describe("extractAndValidateBrief", () => {
  it("returns the validated brief for a well-formed transcript", () => {
    const brief = extractAndValidateBrief(wrap(JSON.stringify(restBrief())));
    expect(brief.date).toBe("2026-06-12");
    expect(brief.workout.type).toBe("rest");
  });

  it("propagates ExtractionError for sentinel-less text", () => {
    expect(() => extractAndValidateBrief("kein Brief hier")).toThrow(
      ExtractionError,
    );
  });

  it("propagates ZodError for schema violations", () => {
    const input = { ...restBrief(), schema_version: 2 };
    expect(() => extractAndValidateBrief(wrap(JSON.stringify(input)))).toThrow(
      ZodError,
    );
  });

  it("propagates BriefInvariantError for cross-field violations", () => {
    const input = restBrief();
    input.readiness.level = "red";
    input.workout.type = "pull"; // red ⇒ easy_run | rest | mobility_skill only
    input.loads = [
      {
        lift: "deadlift",
        exercise_template_id: null,
        kg: 150,
        scheme: "4x4",
        rpe_target: 7,
      },
    ] as never;
    expect(() => extractAndValidateBrief(wrap(JSON.stringify(input)))).toThrow(
      BriefInvariantError,
    );
  });
});

describe("repairMessage", () => {
  const INSTRUCTION =
    "Korrigiere NUR das JSON, gleiche Sentinels, keine weiteren Tool-Calls.";

  function caught(fn: () => unknown): unknown {
    try {
      fn();
      expect.unreachable("expected the call to throw");
    } catch (err) {
      return err;
    }
  }

  it("lists every zod issue with its path", () => {
    const err = caught(() =>
      extractAndValidateBrief(
        wrap(JSON.stringify({ ...restBrief(), date: "12.06.2026", model: 7 })),
      ),
    );
    const msg = repairMessage(err);
    expect(msg).toContain("date:");
    expect(msg).toContain("model:");
    expect(msg).toContain(INSTRUCTION);
  });

  it("lists every invariant violation", () => {
    const input = restBrief();
    input.readiness.level = "red";
    input.workout.type = "pull";
    input.loads = [
      {
        lift: "deadlift",
        exercise_template_id: null,
        kg: 150,
        scheme: "4x4",
        rpe_target: 7,
      },
    ] as never;
    input.run = {
      kind: "easy",
      distance_km: 8,
      hr_bpm: { min: 120, max: 135 },
    } as never;
    const err = caught(() =>
      extractAndValidateBrief(wrap(JSON.stringify(input))),
    );
    expect(err).toBeInstanceOf(BriefInvariantError);
    const msg = repairMessage(err);
    // pull + run object + red level → run-must-be-null and red-downgrade issues
    expect(msg).toContain("run === null");
    expect(msg).toContain("red");
    expect(msg).toContain(INSTRUCTION);
  });

  it("formats extraction failures", () => {
    const err = caught(() => extractBriefJson("kein JSON"));
    const msg = repairMessage(err);
    expect(msg).toContain("sentinels missing");
    expect(msg).toContain(INSTRUCTION);
  });

  it("stringifies unknown thrown values", () => {
    expect(repairMessage("boom")).toContain("- boom");
  });
});
