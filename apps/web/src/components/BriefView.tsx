import type { Brief, Run, WorkoutType } from "../types";

// Labels mirror apps/server/src/store/renderMarkdown.ts so the dashboard and the
// Obsidian .md render read the same (German prose, comma decimals).
const TYPE_EMOJI: Record<WorkoutType, string> = {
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

const RUN_KIND_LABEL: Record<Run["kind"], string> = {
  easy: "Easy Run",
  long: "Long Run",
  tempo: "Tempo Run",
  intervals: "Intervalle",
  race: "Wettkampf",
};

const SURFACE_LABEL: Record<Run["surface"], string> = {
  road: "Straße",
  gravel: "Schotter",
  trail: "Trail",
  mixed: "gemischt",
};

// Comma decimals for prose; integers stay integral ("8", not "8,0").
function de(n: number): string {
  return String(n).replace(".", ",");
}

function LoadsTable({ loads }: { loads: Brief["loads"] }) {
  return (
    <table className="loads">
      <thead>
        <tr>
          <th>Lift</th>
          <th>Last</th>
          <th>Schema</th>
          <th>RPE</th>
        </tr>
      </thead>
      <tbody>
        {loads.map((l, i) => (
          <tr key={`${l.lift}-${i}`}>
            <td>{l.lift}</td>
            <td>{de(l.kg)} kg</td>
            <td>{l.scheme}</td>
            <td>{l.rpe_target}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function RunBlock({ run }: { run: Run }) {
  const meta = [`HF ${run.hr_bpm.min}–${run.hr_bpm.max} bpm`, SURFACE_LABEL[run.surface]];
  if (run.strides) meta.push("Strides");
  return (
    <div>
      <div className="run-head">
        {de(run.distance_km)} km {RUN_KIND_LABEL[run.kind]}
      </div>
      <div className="run-meta">{meta.join(" · ")}</div>
      {run.notes.trim() !== "" && <p>{run.notes}</p>}
    </div>
  );
}

export function BriefView({ brief }: { brief: Brief }) {
  const { workout, block } = brief;
  return (
    <article className="brief">
      <h2 className="title">
        {TYPE_EMOJI[workout.type]} {workout.title}
      </h2>
      <div className="block">
        {block.name} · W{block.week} · {block.phase}
      </div>

      {brief.flags_for_user.length > 0 && (
        <ul className="flags">
          {brief.flags_for_user.map((f, i) => (
            <li key={i}>⚠️ {f}</li>
          ))}
        </ul>
      )}

      <section className="section">
        <h3>Heute</h3>
        {brief.loads.length > 0 ? (
          <LoadsTable loads={brief.loads} />
        ) : brief.run !== null ? (
          <RunBlock run={brief.run} />
        ) : (
          <p className="muted">Kein Training — Erholung.</p>
        )}
      </section>

      {workout.skill_primers.length > 0 && (
        <section className="section">
          <h3>Skill-Primer</h3>
          <ul className="tight">
            {workout.skill_primers.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        </section>
      )}

      {workout.mobility_required.length > 0 && (
        <section className="section">
          <h3>Pflicht (Mobility)</h3>
          <ul className="tight">
            {workout.mobility_required.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        </section>
      )}

      {brief.nutrition_note.trim() !== "" && (
        <section className="section">
          <h3>Ernährung</h3>
          <p>{brief.nutrition_note}</p>
        </section>
      )}

      <section className="section">
        <h3>Begründung</h3>
        <p className="rationale">{workout.rationale}</p>
      </section>

      {brief.tomorrow_preview.trim() !== "" && (
        <section className="section">
          <h3>Morgen (Vorschau)</h3>
          <p>{brief.tomorrow_preview}</p>
        </section>
      )}
    </article>
  );
}
