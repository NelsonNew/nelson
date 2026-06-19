import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { BriefView } from "./BriefView";
import type { Brief } from "../types";

// The drill-down is the one model-touching call from the dashboard; mock it so
// these tests stay pure (no fetch, no server).
vi.mock("../api", () => ({ generateDeepDive: vi.fn() }));
import { generateDeepDive } from "../api";
const mockGenerate = vi.mocked(generateDeepDive);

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
    week_focus: "Intensität halten, Kniebeuge Richtung PR",
    progress_note: "Kniebeuge +5 kg über 4 Wochen — auf Kurs",
  };
}

describe("BriefView", () => {
  beforeEach(() => {
    mockGenerate.mockReset();
  });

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

  it("renders the readiness inputs (nulls skipped) and flags as German chips", () => {
    render(<BriefView brief={baseBrief()} />);
    // inputs present → chips; nulls (acute_muscle_load, kubios_readiness) skipped.
    expect(screen.getByText("Schlaf 6,2 h")).toBeTruthy();
    expect(screen.getByText("Recharge GOOD")).toBeTruthy();
    expect(screen.getByText("Acute Cardio 30,4")).toBeTruthy();
    expect(screen.queryByText(/Acute Muscle/)).toBeNull();
    expect(screen.queryByText(/Kubios/)).toBeNull();
    // flag rendered with its German label, not the raw enum.
    expect(screen.getByText("Kurzer Schlaf")).toBeTruthy();
    expect(screen.queryByText("sleep_short")).toBeNull();
  });

  it("renders Wochenfokus and Fortschritt when present", () => {
    render(<BriefView brief={baseBrief()} />);
    expect(screen.getByText("Wochenfokus")).toBeTruthy();
    expect(screen.getByText("Intensität halten, Kniebeuge Richtung PR")).toBeTruthy();
    expect(screen.getByText("Fortschritt")).toBeTruthy();
    expect(screen.getByText("Kniebeuge +5 kg über 4 Wochen — auf Kurs")).toBeTruthy();
  });

  it("omits Wochenfokus and Fortschritt when empty", () => {
    const brief = baseBrief();
    brief.week_focus = "";
    brief.progress_note = "";
    render(<BriefView brief={brief} />);
    expect(screen.queryByText("Wochenfokus")).toBeNull();
    expect(screen.queryByText("Fortschritt")).toBeNull();
  });

  it("generates a deep-dive on click: idle → loading → prose", async () => {
    mockGenerate.mockResolvedValue({
      status: "ok",
      section: "recovery",
      text: "Deine HRV liegt seit zwei Wochen niedrig — daher Vorsicht.",
      cached: false,
      generated_at: "2026-06-13T05:00:00.000Z",
    });
    const onGenerated = vi.fn();
    render(<BriefView brief={baseBrief()} onGenerated={onGenerated} />);

    // The Recovery section carries an idle drill-down with the cost hint.
    const recovery = screen.getByText("Readiness").closest("section")!;
    expect(within(recovery).getByText(/kostet Tokens/)).toBeTruthy();
    fireEvent.click(within(recovery).getByRole("button", { name: /Mehr Details/ }));

    // loading state, then the persisted prose appears
    expect(within(recovery).getByText("Analysiere…")).toBeTruthy();
    expect(
      await screen.findByText("Deine HRV liegt seit zwei Wochen niedrig — daher Vorsicht."),
    ).toBeTruthy();
    expect(mockGenerate).toHaveBeenCalledWith("2026-06-13", "recovery");
    expect(onGenerated).toHaveBeenCalledTimes(1); // lets App refetch /usage
  });

  it("pre-expands a section that is already cached (no click, no model call)", () => {
    render(
      <BriefView
        brief={baseBrief()}
        deepDives={{
          recovery: {
            section: "recovery",
            text: "Bereits erzeugte Erholungs-Analyse",
            generated_at: "2026-06-13T05:00:00.000Z",
          },
        }}
      />,
    );
    expect(screen.getByText("Bereits erzeugte Erholungs-Analyse")).toBeTruthy();
    const recovery = screen.getByText("Readiness").closest("section")!;
    // cached → starts expanded with a collapse toggle, not the generate button
    expect(within(recovery).getByRole("button", { name: /Einklappen/ })).toBeTruthy();
    expect(within(recovery).queryByRole("button", { name: /Mehr Details/ })).toBeNull();
    expect(mockGenerate).not.toHaveBeenCalled();
  });
});
