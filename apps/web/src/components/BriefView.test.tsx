import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { BriefView } from "./BriefView";
import type { Brief } from "../types";

function baseBrief(): Brief {
  return {
    schema_version: 1,
    date: "2026-06-13",
    generated_at: "2026-06-13T04:30:00.000Z",
    engine: "agent-sdk",
    model: "claude-sonnet-4-6",
    block: { name: "PB-Block", week: 1, phase: "intensity" },
    readiness: {
      score: 70,
      level: "yellow",
      flags: ["sleep_short"],
      inputs: {
        sleep_h: 6.2,
        nightly_recharge: "GOOD",
        ans_charge: 4.5,
        acute_cardio_load: 30.4,
        acute_muscle_load: null,
        kubios_readiness: null,
      },
    },
    workout: {
      type: "lower",
      title: "Lower W1 – Kniebeuge",
      rationale: "Kniebeuge priorisiert; Readiness gelb, daher RPE-Kappung.",
      hevy_routine_id: null,
      skill_primers: ["Handstand Balance 5×30 s"],
      mobility_required: ["Hüftbeuger 2×60 s"],
    },
    loads: [],
    run: null,
    nutrition_note: "",
    flags_for_user: ["Hevy nicht erreichbar – Routine manuell anlegen"],
    tomorrow_preview: "Easy Run 8–10 km",
  };
}

describe("BriefView", () => {
  it("renders the loads table on a strength day", () => {
    const brief = baseBrief();
    brief.loads = [
      {
        lift: "Kniebeuge (Langhantel)",
        exercise_template_id: null,
        kg: 130,
        scheme: "4×4",
        rpe_target: 8,
      },
    ];
    render(<BriefView brief={brief} />);

    const table = screen.getByRole("table");
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((th) => th.textContent);
    expect(headers).toEqual(["Lift", "Last", "Schema", "RPE"]);

    expect(within(table).getByText("Kniebeuge (Langhantel)")).toBeTruthy();
    expect(within(table).getByText("130 kg")).toBeTruthy();
    expect(within(table).getByText("4×4")).toBeTruthy();
  });

  it("renders the run block on a run day (no table)", () => {
    const brief = baseBrief();
    brief.workout = { ...brief.workout, type: "easy_run", title: "Easy Run W1" };
    brief.run = {
      kind: "easy",
      distance_km: 9.5,
      hr_bpm: { min: 126, max: 145 },
      strides: true,
      surface: "gravel",
      notes: "locker bleiben",
    };
    render(<BriefView brief={brief} />);

    expect(screen.queryByRole("table")).toBeNull();
    // 9.5 km → comma decimals in prose, the run kind/surface labels, strides.
    expect(screen.getByText(/9,5 km Easy Run/)).toBeTruthy();
    expect(screen.getByText(/HF 126–145 bpm/)).toBeTruthy();
    expect(screen.getByText(/Schotter/)).toBeTruthy();
    expect(screen.getByText(/Strides/)).toBeTruthy();
    expect(screen.getByText("locker bleiben")).toBeTruthy();
  });

  it("renders user-facing flags", () => {
    render(<BriefView brief={baseBrief()} />);
    expect(
      screen.getByText(/Hevy nicht erreichbar – Routine manuell anlegen/),
    ).toBeTruthy();
  });
});
