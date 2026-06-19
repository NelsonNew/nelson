import { useState } from "react";
import { generateDeepDive } from "../api";
import type {
  Brief,
  DeepDive,
  DeepDiveSection,
  ReadinessFlag,
  Run,
  WorkoutType,
} from "../types";

/** Cached deep-dives keyed by section, so the App can pre-expand them. */
export type DeepDiveMap = Partial<Record<DeepDiveSection, DeepDive>>;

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

// German labels for the readiness flags — the evidence the engine persisted but
// the dashboard never surfaced before (Plan A: recovery transparency, zero cost).
const FLAG_LABEL: Record<ReadinessFlag, string> = {
  sleep_short: "Kurzer Schlaf",
  sleep_debt: "Schlafdefizit",
  hrv_low: "Niedrige HRV",
  acute_load_high: "Hohe akute Last",
  rpe_drift: "RPE-Drift",
  spacing_conflict: "Spacing-Konflikt",
  injury_watch: "Verletzungs-Watch",
  credit_low: "Credit niedrig",
};

// Comma decimals for prose; integers stay integral ("8", not "8,0").
function de(n: number): string {
  return String(n).replace(".", ",");
}

// The on-click drill-down under a brief section (Plan B). Render never calls the
// model, but THIS is the documented exception: a deliberate click invokes the
// model once and the result is persisted, so repeat views cost nothing. A
// section already cached (passed from App) starts expanded; otherwise the button
// carries a subtle "kostet Tokens" hint to keep the cost explicit.
function DeepDiveBlock({
  section,
  date,
  cached,
  onGenerated,
}: {
  section: DeepDiveSection;
  date: string;
  cached?: DeepDive;
  onGenerated: () => void;
}) {
  const [text, setText] = useState<string | null>(cached?.text ?? null);
  const [open, setOpen] = useState<boolean>(cached != null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const generate = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await generateDeepDive(date, section);
      if (res.status === "ok") {
        setText(res.text);
        setOpen(true);
        onGenerated(); // let App refetch /usage so the CreditGauge moves
      } else {
        setError(res.error);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="deepdive">
      {open && text !== null ? (
        <>
          <p className="deepdive-text">{text}</p>
          <button className="deepdive-toggle" onClick={() => setOpen(false)}>
            Einklappen
          </button>
        </>
      ) : text !== null ? (
        <button className="deepdive-toggle" onClick={() => setOpen(true)}>
          Details anzeigen
        </button>
      ) : (
        <button
          className="deepdive-toggle"
          onClick={() => void generate()}
          disabled={loading}
        >
          {loading ? "Analysiere…" : "Mehr Details"}
          {!loading && <span className="deepdive-hint"> · kostet Tokens</span>}
        </button>
      )}
      {error !== null && <p className="deepdive-error">Fehler: {error}</p>}
    </div>
  );
}

// Renders readiness.inputs (nulls skipped) + readiness.flags as chips — both are
// persisted on every Brief but were stored and never displayed until now. Hosts
// the Recovery deep-dive drill-down.
function ReadinessDetail({
  readiness,
  date,
  deepDive,
  onGenerated,
}: {
  readiness: Brief["readiness"];
  date: string;
  deepDive?: DeepDive;
  onGenerated: () => void;
}) {
  const { inputs, flags } = readiness;
  const chips: string[] = [];
  if (inputs.sleep_h !== null) chips.push(`Schlaf ${de(inputs.sleep_h)} h`);
  if (inputs.nightly_recharge !== null) chips.push(`Recharge ${inputs.nightly_recharge}`);
  if (inputs.ans_charge !== null) chips.push(`ANS ${de(inputs.ans_charge)}`);
  if (inputs.acute_cardio_load !== null) chips.push(`Acute Cardio ${de(inputs.acute_cardio_load)}`);
  if (inputs.acute_muscle_load !== null) chips.push(`Acute Muscle ${de(inputs.acute_muscle_load)}`);
  if (inputs.kubios_readiness !== null) chips.push(`Kubios ${de(inputs.kubios_readiness)}`);

  if (chips.length === 0 && flags.length === 0) return null;

  return (
    <section className="section readiness-detail">
      <h3>Readiness</h3>
      {chips.length > 0 && (
        <ul className="chips">
          {chips.map((c, i) => (
            <li key={i} className="chip">
              {c}
            </li>
          ))}
        </ul>
      )}
      {flags.length > 0 && (
        <ul className="chips">
          {flags.map((f) => (
            <li key={f} className="chip chip-flag">
              {FLAG_LABEL[f]}
            </li>
          ))}
        </ul>
      )}
      <DeepDiveBlock
        section="recovery"
        date={date}
        cached={deepDive}
        onGenerated={onGenerated}
      />
    </section>
  );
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

export function BriefView({
  brief,
  deepDives = {},
  onGenerated = () => {},
}: {
  brief: Brief;
  deepDives?: DeepDiveMap;
  onGenerated?: () => void;
}) {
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

      <ReadinessDetail
        readiness={brief.readiness}
        date={brief.date}
        deepDive={deepDives.recovery}
        onGenerated={onGenerated}
      />

      {brief.week_focus.trim() !== "" && (
        <section className="section">
          <h3>Wochenfokus</h3>
          <p>{brief.week_focus}</p>
          <DeepDiveBlock
            section="week"
            date={brief.date}
            cached={deepDives.week}
            onGenerated={onGenerated}
          />
        </section>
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
        <DeepDiveBlock
          section="session"
          date={brief.date}
          cached={deepDives.session}
          onGenerated={onGenerated}
        />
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

      {brief.progress_note.trim() !== "" && (
        <section className="section">
          <h3>Fortschritt</h3>
          <p>{brief.progress_note}</p>
          <DeepDiveBlock
            section="progress"
            date={brief.date}
            cached={deepDives.progress}
            onGenerated={onGenerated}
          />
        </section>
      )}

      {brief.tomorrow_preview.trim() !== "" && (
        <section className="section">
          <h3>Morgen (Vorschau)</h3>
          <p>{brief.tomorrow_preview}</p>
        </section>
      )}
    </article>
  );
}
