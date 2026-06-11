// Extraction + validation glue for the runBrief engine (spec 02 §5).
// Agent output is sentinel-delimited; flow: extract → BriefV1.parse →
// invariants. The repair round and the SDK call itself live in runBrief.ts.
import { ZodError } from "zod";
import {
  BriefInvariantError,
  validateBrief,
  type Brief,
} from "../store/briefSchema.js";

const SENTINEL_RE = /===BRIEF_JSON===\s*([\s\S]*?)\s*===END_BRIEF_JSON===/;

// Carries the raw transcript so a second failure can write it verbatim to
// data/briefs/_failed/{date}.txt.
export class ExtractionError extends Error {
  readonly raw: string;

  constructor(message: string, raw: string) {
    super(message);
    this.name = "ExtractionError";
    this.raw = raw;
  }
}

export function extractBriefJson(text: string): unknown {
  const m = text.match(SENTINEL_RE);
  if (!m) throw new ExtractionError("sentinels missing", text);
  try {
    return JSON.parse(m[1] ?? "");
  } catch (err) {
    throw new ExtractionError(
      `invalid JSON between sentinels: ${err instanceof Error ? err.message : String(err)}`,
      text,
    );
  }
}

// The single call site for the engine: throws ExtractionError, ZodError, or
// BriefInvariantError — all three feed repairMessage() for the one retry.
export function extractAndValidateBrief(text: string): Brief {
  return validateBrief(extractBriefJson(text));
}

function errorLines(error: unknown): string[] {
  if (error instanceof ZodError) {
    return error.issues.map(
      (issue) =>
        `${issue.path.length > 0 ? issue.path.join(".") : "(root)"}: ${issue.message}`,
    );
  }
  if (error instanceof BriefInvariantError) {
    return [...error.issues];
  }
  if (error instanceof Error) {
    return [error.message];
  }
  return [String(error)];
}

// Spec 02 §5: the complete error list + the fixed German instruction, sent as
// ONE repair message in the same session. A second failure persists nothing.
export function repairMessage(error: unknown): string {
  return [
    "Dein letzter Output war kein gültiger Brief. Fehler:",
    ...errorLines(error).map((line) => `- ${line}`),
    "Korrigiere NUR das JSON, gleiche Sentinels, keine weiteren Tool-Calls.",
  ].join("\n");
}
