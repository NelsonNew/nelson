// runDeepDive() — the read-only, on-click deep-dive engine (spec 02
// §"Deep-Dive engine"). The second tier on top of the cheap daily Brief: when
// the athlete deliberately clicks "Mehr Details" on a section, this invokes the
// model ONCE for vertiefte Analyse and persists the prose, so repeat views cost
// nothing. The daily render still never calls the model — this is the
// documented, cached exception to principle #2.
//
//   0 guard   return the cached deep-dive if one exists (unless force) — BEFORE
//             any agent call, so a repeat view costs zero credit (mirrors
//             runBrief's bit-0 guard).
//   1 context the persisted brief (required), a fresh snapshot, and the FULL
//             history series for the section (opt-in, so it affords more tokens
//             than the daily brief).
//   2 prompt  the coach persona + a deep-dive override (free German prose, no
//             JSON/sentinels, no tools).
//   3 agent   the shared Agent SDK call, read-only (allowedTools:[], no MCP).
//   4 persist text + cost into the deepdives cache.
//
// All I/O is injected via RunDeepDiveDeps (mirrors runBrief's defaultDeps) so
// tests run without credits, network, or disk.
import { athletePath } from "../config/env.js";
import {
  loadAthleteConfig,
  type AthleteConfig,
} from "../connectors/athleteConfig.js";
import { buildSnapshot, type SnapshotV1 } from "../connectors/snapshot.js";
import { db } from "../store/db.js";
import type { Brief } from "../store/briefSchema.js";
import {
  getBrief,
  getDeepDive,
  insertDeepDive,
  slug,
  trends,
  type DeepDiveRow,
} from "../store/queries.js";
import type { SeriesPoint } from "./insights.js";
import {
  runAgentSdk,
  ZERO_USAGE,
  type AgentUsage,
  type RunAgent,
} from "./agentSdk.js";
import { buildCoachPrompt, buildDeepDivePrompt } from "./prompt.js";

// The four brief sections a drill-down can expand. Mirrors the dashboard's
// DeepDiveButton placements (Recovery / Heute / Wochenfokus / Fortschritt).
export type DeepDiveSection = "recovery" | "session" | "week" | "progress";

export const DEEPDIVE_SECTIONS: readonly DeepDiveSection[] = [
  "recovery",
  "session",
  "week",
  "progress",
];

export function isDeepDiveSection(value: unknown): value is DeepDiveSection {
  return (
    typeof value === "string" &&
    (DEEPDIVE_SECTIONS as readonly string[]).includes(value)
  );
}

type SeriesFn = (key: string, days: number) => SeriesPoint[];

export type RunDeepDiveArgs = {
  date: string;
  section: DeepDiveSection;
  force?: boolean;
};

export type RunDeepDiveDeps = {
  runAgent: RunAgent;
  getBrief: (date: string) => Brief | null;
  getCached: (date: string, section: DeepDiveSection) => DeepDiveRow | null;
  saveDeepDive: (row: DeepDiveRow) => void;
  series: SeriesFn;
  buildSnapshot: (date: string, opts?: { config?: AthleteConfig }) => Promise<SnapshotV1>;
  buildCoachPrompt: () => string;
  buildDeepDivePrompt: (section: DeepDiveSection) => string;
  loadConfig: () => AthleteConfig;
  now: () => Date;
};

export type RunDeepDiveResult =
  | { status: "ok"; text: string; usage: AgentUsage; cached: boolean; generated_at: string }
  | { status: "failed"; error: string };

// Match the trajectory reducer's window (agent/insights.ts) so the deep-dive and
// the daily `snapshot.progress` read the same span of history.
const HISTORY_DAYS = 90;

// The metric keys whose FULL series the model gets for a section. recovery and
// progress lean on the time series; week/session anchor on block + recent
// workouts (already in the snapshot) plus the readiness backdrop for dosing.
function historyKeys(section: DeepDiveSection, config: AthleteConfig): string[] {
  switch (section) {
    case "recovery":
      return ["readiness", "sleep_h", "ans_charge", "acute_cardio_load"];
    case "progress":
      return [
        ...Object.keys(config.tracked_lifts).map((lift) => `${slug(lift)}_top_kg`),
        "distance_km",
      ];
    default:
      return ["readiness"];
  }
}

function historyFor(
  section: DeepDiveSection,
  config: AthleteConfig,
  series: SeriesFn,
): Record<string, SeriesPoint[]> {
  const out: Record<string, SeriesPoint[]> = {};
  for (const key of historyKeys(section, config)) {
    const points = series(key, HISTORY_DAYS);
    if (points.length > 0) out[key] = points;
  }
  return out;
}

// The volatile half — the section, the full snapshot, the persisted brief, and
// the section's history series. The system prompt (coach + deep-dive override)
// carries the stable instruction; the data lives here.
export function buildDeepDiveMessage(
  section: DeepDiveSection,
  ctx: { brief: Brief; snapshot: SnapshotV1; config: AthleteConfig; series: SeriesFn },
): string {
  const payload = {
    date: ctx.snapshot.date,
    section,
    snapshot: ctx.snapshot,
    brief: ctx.brief,
    history: historyFor(section, ctx.config, ctx.series),
  };
  return [
    JSON.stringify(payload),
    `Vertiefe die Analyse für die Sektion „${section}" zum ${ctx.snapshot.date}. ` +
      `Antworte gemäß den Vertiefungs-Vorgaben in freier deutscher Prosa, ohne JSON.`,
  ].join("\n");
}

export const defaultDeps: RunDeepDiveDeps = {
  runAgent: runAgentSdk,
  getBrief: (date) => getBrief(db(), date),
  getCached: (date, section) => getDeepDive(db(), date, section),
  saveDeepDive: (row) => insertDeepDive(db(), row),
  series: (key, days) => trends(db(), key, days),
  buildSnapshot: (date, opts) => buildSnapshot(date, opts),
  buildCoachPrompt,
  buildDeepDivePrompt,
  loadConfig: () => loadAthleteConfig(athletePath()),
  now: () => new Date(),
};

export async function runDeepDive(
  args: RunDeepDiveArgs,
  deps: Partial<RunDeepDiveDeps> = {},
): Promise<RunDeepDiveResult> {
  const d: RunDeepDiveDeps = { ...defaultDeps, ...deps };
  const { date, section } = args;
  const force = args.force ?? false;

  // 0 — cache guard before any agent call. A deliberate first click spends; a
  // repeat view is a free cache hit (the documented exception to principle #2).
  if (!force) {
    const hit = d.getCached(date, section);
    if (hit) {
      return {
        status: "ok",
        text: hit.text,
        usage: ZERO_USAGE,
        cached: true,
        generated_at: hit.generated_at,
      };
    }
  }

  // 1 — context. The deep-dive expands ON the persisted brief; without one
  // there is nothing to vertiefen.
  const brief = d.getBrief(date);
  if (!brief) return { status: "failed", error: `no brief for ${date}` };

  const config = d.loadConfig();
  const snapshot = await d.buildSnapshot(date, { config });

  // 2 — prompt: coach persona + deep-dive override (cacheable per section).
  const systemPrompt = `${d.buildCoachPrompt()}\n\n${d.buildDeepDivePrompt(section)}\n`;
  const userMsg = buildDeepDiveMessage(section, { brief, snapshot, config, series: d.series });

  // 3 — agent, read-only. hevyWrite:false → allowedTools:[], mcpServers:{}.
  const result = await d.runAgent(systemPrompt, userMsg, { hevyWrite: false });
  const text = result.text.trim();
  if (text === "") return { status: "failed", error: "empty deep-dive response" };

  // 4 — persist text + the run's spend (so a re-open is free; cost feeds /usage).
  const generated_at = d.now().toISOString();
  d.saveDeepDive({ date, section, text, generated_at, cost_usd: result.usage.total_cost_usd });
  return { status: "ok", text, usage: result.usage, cached: false, generated_at };
}
