// renderBriefMarkdown(brief) — the human rendering of a Brief (spec 01 §3).
// Derived from the JSON, never hand-edited, always regenerable. Frontmatter
// keys are English and flat (Dataview-friendly, dot decimals); the body is
// German prose (the coach speaks German, comma decimals).
import type { Brief } from "./briefSchema.js";

// Comma decimals for prose; integers stay integral ("8", not "8,0").
function de(n: number): string {
  return String(n).replace(".", ",");
}

function yamlStr(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

// `key:` when the value is absent, `key: value` otherwise (matches the spec's
// empty `distance_km:` on strength days).
function fm(key: string, value: string | number | null): string {
  return value === null ? `${key}:` : `${key}: ${value}`;
}

const TYPE_EMOJI: Record<Brief["workout"]["type"], string> = {
  push: "🏋️",
  pull: "🏋️",
  lower: "🏋️",
  shoulders_arms: "🏋️",
  easy_run: "🏃",
  long_run: "🏃",
  tempo_run: "🏃",
  intervals: "🏃",
  rest: "😴",
  mobility_skill: "🧘",
};

const RUN_KIND_LABEL: Record<NonNullable<Brief["run"]>["kind"], string> = {
  easy: "Easy Run",
  long: "Long Run",
  tempo: "Tempo Run",
  intervals: "Intervalle",
  race: "Wettkampf",
};

const SURFACE_LABEL: Record<NonNullable<Brief["run"]>["surface"], string> = {
  road: "Straße",
  gravel: "Schotter",
  trail: "Trail",
  mixed: "gemischt",
};

function frontmatter(brief: Brief): string {
  const lines = [
    "---",
    fm("date", brief.date),
    fm("type", brief.workout.type),
    fm("title", yamlStr(brief.workout.title)),
    fm("block", yamlStr(brief.block.name)),
    fm("readiness", brief.readiness.score),
    fm("readiness_level", brief.readiness.level),
    fm("sleep_h", brief.readiness.inputs.sleep_h),
    `flags: [${brief.readiness.flags.join(", ")}]`,
    fm("engine", brief.engine),
    fm(
      "hevy_routine_id",
      brief.workout.hevy_routine_id === null
        ? null
        : yamlStr(brief.workout.hevy_routine_id),
    ),
    fm("distance_km", brief.run === null ? null : brief.run.distance_km),
    "---",
  ];
  return lines.join("\n");
}

function readinessLine(brief: Brief): string {
  const { score, level, inputs } = brief.readiness;
  const segments: string[] = [];
  if (inputs.sleep_h !== null) segments.push(`Schlaf ${de(inputs.sleep_h)} h`);
  if (inputs.nightly_recharge !== null) segments.push(`Recharge ${inputs.nightly_recharge}`);
  if (inputs.acute_cardio_load !== null) {
    segments.push(`Acute Load ${de(inputs.acute_cardio_load)}`);
  }
  const suffix = segments.length > 0 ? ` · ${segments.join(" · ")}` : "";
  return `**Readiness ${score} (${level})**${suffix}`;
}

function loadsTable(brief: Brief): string {
  const header = ["| Lift | Last | Schema | RPE |", "|---|---|---|---|"];
  const rows = brief.loads.map(
    (l) => `| ${l.lift} | ${de(l.kg)} kg | ${l.scheme} | ${l.rpe_target} |`,
  );
  return ["## Heute", ...header, ...rows].join("\n");
}

function runBlock(run: NonNullable<Brief["run"]>): string {
  const parts = [
    `HF ${run.hr_bpm.min}–${run.hr_bpm.max} bpm`,
    SURFACE_LABEL[run.surface],
  ];
  if (run.strides) parts.push("Strides");
  const head = `**${de(run.distance_km)} km ${RUN_KIND_LABEL[run.kind]}** · ${parts.join(" · ")}`;
  const lines = ["## Heute", head];
  if (run.notes.trim() !== "") lines.push(run.notes);
  return lines.join("\n");
}

export function renderBriefMarkdown(brief: Brief): string {
  const blocks: string[] = [
    frontmatter(brief),
    `# ${TYPE_EMOJI[brief.workout.type]} ${brief.workout.title} — ${brief.date}`,
    readinessLine(brief),
  ];

  if (brief.flags_for_user.length > 0) {
    blocks.push(brief.flags_for_user.map((f) => `> ⚠️ ${f}`).join("\n"));
  }

  if (brief.week_focus.trim() !== "") {
    blocks.push(`## Wochenfokus\n${brief.week_focus}`);
  }

  if (brief.loads.length > 0) {
    blocks.push(loadsTable(brief));
  } else if (brief.run !== null) {
    blocks.push(runBlock(brief.run));
  }

  if (brief.workout.skill_primers.length > 0) {
    blocks.push(`**Skill-Primer:** ${brief.workout.skill_primers.join(", ")}`);
  }
  if (brief.workout.mobility_required.length > 0) {
    blocks.push(`**Pflicht:** ${brief.workout.mobility_required.join(", ")}`);
  }
  if (brief.nutrition_note.trim() !== "") {
    blocks.push(`**Ernährung:** ${brief.nutrition_note}`);
  }

  blocks.push(`## Begründung\n${brief.workout.rationale}`);

  if (brief.progress_note.trim() !== "") {
    blocks.push(`## Fortschritt\n${brief.progress_note}`);
  }

  if (brief.tomorrow_preview.trim() !== "") {
    blocks.push(`## Morgen (Vorschau)\n${brief.tomorrow_preview}`);
  }

  return blocks.join("\n\n") + "\n";
}
