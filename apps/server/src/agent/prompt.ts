// Prompt assembly, deliberately split for prompt caching (spec 02 §3):
//   - buildSystemPrompt(): the compiled, byte-stable coach.system.md + the
//     OUTPUT CONTRACT. No dates or volatile values → cacheable across days.
//   - buildDailyMessage(): the volatile half — the serialized snapshot, the
//     per-day folder id, and the "plan this date" line.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { zodToJsonSchema } from "zod-to-json-schema";
import { BriefV1 } from "../store/briefSchema.js";
import type { SnapshotV1 } from "../connectors/snapshot.js";

const PROMPT_DIR = join(dirname(fileURLToPath(import.meta.url)), "prompts");
const COACH_SYSTEM_PATH = join(PROMPT_DIR, "coach.system.md");

// Compact so it stays a small, stable slice of the cached system prompt.
const BRIEF_JSON_SCHEMA = JSON.stringify(zodToJsonSchema(BriefV1, "BriefV1"));

// Appended in code (spec 02 §3) — kept out of coach.system.md so the file
// stays a pure coaching artifact. Byte-stable: no dates, no per-day values.
const OUTPUT_CONTRACT = `## OUTPUT CONTRACT (verbindlich)

- Lege GENAU ein Training für das in der Tagesnachricht genannte Datum fest, konsistent mit \`block\` und \`readiness\`. Einzige Datenquelle ist der \`snapshot\`.
- Krafttag (\`push|pull|lower|shoulders_arms\`): Lege die Routine in Hevy über das Tool \`mcp__hevy__create_routine\` an. Nutze die \`routine_folder_id\` aus der Tagesnachricht; fehlt sie, ermittle sie mit \`mcp__hevy__get_routine_folders\`. Trage die zurückgegebene Routine-ID in \`workout.hevy_routine_id\` ein. Genau EIN Tool-Aufruf wird erwartet.
- Ist kein Hevy-Tool verfügbar oder schlägt der Aufruf fehl: setze \`workout.hevy_routine_id\` auf \`null\` und ergänze \`flags_for_user\` um \`"Hevy nicht erreichbar – Routine manuell anlegen"\`. Liefere trotzdem gültiges JSON.
- \`readiness.level: "red"\` ⇒ \`workout.type\` ist \`easy_run\`, \`rest\` oder \`mobility_skill\`. Niemals durch einen roten Tag durchdrücken.
- Fehlt Evidenz (\`null\`-Werte oder Einträge in \`snapshot.data_gaps\`): stufe NICHT auf \`green\` — im Zweifel \`yellow\`.
- Kein Markdown im JSON. Deutsche Prosa in \`rationale\`, \`nutrition_note\`, \`flags_for_user\`. Dezimalzahlen im JSON mit Punkt.
- Deine Antwort MUSS mit dem Brief als JSON zwischen den Sentinels enden; danach kommt nichts mehr:

===BRIEF_JSON===
{ ...BriefV1... }
===END_BRIEF_JSON===

JSON-Schema (zod, Version 1):
${BRIEF_JSON_SCHEMA}`;

export function buildSystemPrompt(): string {
  let coach: string;
  try {
    coach = readFileSync(COACH_SYSTEM_PATH, "utf8").trimEnd();
  } catch (err) {
    throw new Error(
      `coach system prompt not found at ${COACH_SYSTEM_PATH} — run the ` +
        `onboarding interview (docs/specs/03-ONBOARDING.md) to compile it ` +
        `(${err instanceof Error ? err.message : String(err)})`,
    );
  }
  return `${coach}\n\n${OUTPUT_CONTRACT}\n`;
}

export function buildDailyMessage(
  snapshot: SnapshotV1,
  date: string,
  opts: { hevyFolderId?: string | null } = {},
): string {
  const lines = [JSON.stringify(snapshot)];
  if (opts.hevyFolderId) lines.push(`Hevy routine_folder_id: ${opts.hevyFolderId}`);
  lines.push(`Plane den ${date}. Antworte gemäß OUTPUT CONTRACT.`);
  return lines.join("\n");
}
