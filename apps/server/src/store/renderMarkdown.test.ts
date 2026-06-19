import { describe, expect, it } from "vitest";
import type { Brief } from "./briefSchema.js";
import { renderBriefMarkdown } from "./renderMarkdown.js";

// Fresh fixtures so tests can mutate freely.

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
      rationale: "RPE-Drift erkannt: Kreuzheben auf 152,5 kg kalibriert.",
      hevy_routine_id: "ABCD1234",
      skill_primers: ["Muscle-Up Transitions 4x4"],
      mobility_required: ["QL 5min vor der Session"],
    },
    loads: [
      { lift: "Kreuzheben", exercise_template_id: null, kg: 152.5, scheme: "4x4", rpe_target: 7.5 },
      { lift: "Pendlay Row", exercise_template_id: null, kg: 85, scheme: "3x6", rpe_target: 8 },
    ],
    run: null,
    nutrition_note: "lean bulk +250 kcal, Protein 2g/kg",
    flags_for_user: ["RPE-Drift: Last auf 152,5 kg kalibriert"],
    tomorrow_preview: "Easy Run 8 km",
    week_focus: "Intensität halten, Kreuzheben Richtung 210 kg",
    progress_note: "Kreuzheben +7,5 kg über 6 Wochen — auf Kurs",
  };
}

function runBrief(): Brief {
  return {
    ...strengthBrief(),
    workout: {
      type: "easy_run",
      title: "Easy Run 8 km",
      rationale: "Lockerer Dauerlauf unter HF-Deckel.",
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
      notes: "Deckel 140 bpm",
    },
    flags_for_user: [],
    tomorrow_preview: "",
    week_focus: "",
    progress_note: "",
  };
}

describe("renderBriefMarkdown frontmatter", () => {
  it("emits the flat English queryable keys", () => {
    const md = renderBriefMarkdown(strengthBrief());
    const fm = md.slice(md.indexOf("---") + 3, md.indexOf("---", 3));
    for (const key of [
      "date:",
      "type:",
      "title:",
      "block:",
      "readiness:",
      "readiness_level:",
      "sleep_h:",
      "flags:",
      "engine:",
      "hevy_routine_id:",
      "distance_km:",
    ]) {
      expect(fm).toContain(key);
    }
    expect(fm).toContain("type: pull");
    expect(fm).toContain('title: "Pull W2 – Kreuzheben"');
    expect(fm).toContain("flags: [rpe_drift]");
    expect(fm).toContain('hevy_routine_id: "ABCD1234"');
  });

  it("uses dot decimals in frontmatter and leaves distance_km empty on strength days", () => {
    const md = renderBriefMarkdown(strengthBrief());
    expect(md).toContain("sleep_h: 6.4"); // dot decimal
    expect(md).toMatch(/distance_km:\s*\n/); // empty value on a strength day
  });

  it("fills distance_km and clears hevy_routine_id on run days", () => {
    const md = renderBriefMarkdown(runBrief());
    expect(md).toContain("distance_km: 8");
    expect(md).toMatch(/hevy_routine_id:\s*\n/);
  });
});

describe("renderBriefMarkdown body", () => {
  it("renders a German heading, readiness line, and ⚠️ blockquote", () => {
    const md = renderBriefMarkdown(strengthBrief());
    expect(md).toContain("# 🏋️ Pull W2 – Kreuzheben — 2026-06-12");
    expect(md).toContain("**Readiness 76 (green)**");
    expect(md).toContain("Schlaf 6,4 h"); // comma decimal in prose
    expect(md).toContain("Recharge OK");
    expect(md).toContain("> ⚠️ RPE-Drift: Last auf 152,5 kg kalibriert");
  });

  it("renders the loads table with comma weights and dot RPE", () => {
    const md = renderBriefMarkdown(strengthBrief());
    expect(md).toContain("## Heute");
    expect(md).toContain("| Lift | Last | Schema | RPE |");
    expect(md).toContain("| Kreuzheben | 152,5 kg | 4x4 | 7.5 |"); // comma kg, dot rpe
    expect(md).toContain("| Pendlay Row | 85 kg | 3x6 | 8 |");
    expect(md).toContain("**Skill-Primer:** Muscle-Up Transitions 4x4");
    expect(md).toContain("**Pflicht:** QL 5min vor der Session");
    expect(md).toContain("## Begründung");
    expect(md).toContain("## Morgen (Vorschau)");
    expect(md).not.toContain("HF "); // no run block on a strength day
  });

  it("renders Wochenfokus and Fortschritt when present, omits them when empty", () => {
    const md = renderBriefMarkdown(strengthBrief());
    expect(md).toContain("## Wochenfokus\nIntensität halten, Kreuzheben Richtung 210 kg");
    expect(md).toContain("## Fortschritt\nKreuzheben +7,5 kg über 6 Wochen — auf Kurs");

    const runMd = renderBriefMarkdown(runBrief());
    expect(runMd).not.toContain("## Wochenfokus");
    expect(runMd).not.toContain("## Fortschritt");
  });

  it("renders a run block instead of a table on run days", () => {
    const md = renderBriefMarkdown(runBrief());
    expect(md).toContain("# 🏃 Easy Run 8 km — 2026-06-12");
    expect(md).toContain("**8 km Easy Run** · HF 120–135 bpm · Straße");
    expect(md).toContain("Deckel 140 bpm"); // notes
    expect(md).not.toContain("| Lift | Last | Schema | RPE |");
    expect(md).not.toContain("## Morgen (Vorschau)"); // empty preview omitted
  });

  it("renders comma decimals for a fractional run distance in prose", () => {
    const brief = runBrief();
    brief.run!.distance_km = 16.1;
    brief.run!.kind = "long";
    const md = renderBriefMarkdown(brief);
    expect(md).toContain("**16,1 km Long Run**"); // comma in prose
    expect(md).toContain("distance_km: 16.1"); // dot in frontmatter
  });
});
