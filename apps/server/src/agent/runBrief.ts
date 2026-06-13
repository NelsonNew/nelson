// runBrief() — the agent-sdk generation engine (spec 02 §1). Turns a snapshot
// into a persisted Brief:
//   0 guard   skip if a brief exists for date (unless force) — BEFORE any
//             agent call, so an existing brief costs zero credit
//   1 snapshot deterministic, code-only (connectors/snapshot.ts)
//   2 prompt   stable system prompt + volatile daily message
//   3 agent    Agent SDK query(); Hevy MCP write tools (skipped if no-hevy)
//   4 validate extract → BriefV1 → invariants, max ONE repair round
//   5 persist  .json + .md + SQLite row (store/persistBrief.ts)
//
// All I/O is injected via RunBriefDeps so tests run without credits, network,
// or disk for the real `data/`.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { query, type Options } from "@anthropic-ai/claude-agent-sdk";
import { athletePath, env, failedDir } from "../config/env.js";
import {
  loadAthleteConfig,
  type AthleteConfig,
} from "../connectors/athleteConfig.js";
import {
  buildSnapshot,
  estimateTokens,
  type SnapshotV1,
} from "../connectors/snapshot.js";
import { briefExistsForDate, persistBrief } from "../store/persistBrief.js";
import type { Brief } from "../store/briefSchema.js";
import { extractAndValidateBrief, repairMessage } from "./extractBrief.js";
import { buildDailyMessage, buildSystemPrompt } from "./prompt.js";
import { hevyMcpServers } from "./mcp.config.js";

export type AgentUsage = {
  input_tokens: number;
  output_tokens: number;
  // Under subscription OAuth auth the stable system prompt is prompt-cached, so
  // `input_tokens` reads near-zero (the real input lands in cache-read tokens).
  // Capture both cache counts so the token view isn't misleading; `total_cost_usd`
  // is the authoritative usage signal (M2 carry-over from the live M1 run).
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  total_cost_usd: number;
};

export const ZERO_USAGE: AgentUsage = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  total_cost_usd: 0,
};

export type AgentResult = {
  text: string;
  usage: AgentUsage;
  /** Session id from the result message; enables the same-session repair round. */
  sessionId: string | null;
};

export type RunAgent = (
  systemPrompt: string,
  userMsg: string,
  opts: { hevyWrite: boolean; resume?: string },
) => Promise<AgentResult>;

export type RunBriefArgs = {
  date: string;
  force?: boolean;
  dryRun?: boolean;
  /** Default true; --no-hevy passes false → no write tools, agent emits null id. */
  hevyWrite?: boolean;
};

export type RunBriefDeps = {
  runAgent: RunAgent;
  buildSnapshot: (date: string, opts?: { config?: AthleteConfig }) => Promise<SnapshotV1>;
  buildSystemPrompt: () => string;
  buildDailyMessage: (
    snapshot: SnapshotV1,
    date: string,
    opts?: { hevyFolderId?: string | null },
  ) => string;
  persistBrief: (
    brief: Brief,
    opts?: { force?: boolean; trackedLifts?: Record<string, string[]> },
  ) => {
    jsonPath: string;
    mdPath: string;
  };
  briefExists: (date: string) => boolean;
  loadConfig: () => AthleteConfig;
  writeFailed: (date: string, transcript: string) => string;
  now: () => Date;
};

export type RunBriefResult =
  | { status: "ok"; brief: Brief; usage: AgentUsage; jsonPath: string; mdPath: string }
  | { status: "skipped"; date: string }
  | {
      status: "dry-run";
      date: string;
      snapshot: SnapshotV1;
      systemPrompt: string;
      dailyMessage: string;
      tokens: number;
    }
  | { status: "failed"; usage: AgentUsage; failedPath: string };

// The real Agent SDK invocation (spec 02 §4).
//
// API surface verified against
// https://platform.claude.com/docs/en/agent-sdk/typescript (redirects to
// code.claude.com/docs/en/agent-sdk/typescript) on 2026-06-13 for
// @anthropic-ai/claude-agent-sdk@0.3.176: query() returns an async generator of
// SDKMessage; both result subtypes carry { total_cost_usd, usage, session_id };
// remote MCP write servers use { type:"http", url, headers }; permissionMode
// "bypassPermissions" is headless-safe because the tool surface is allowlisted.
// ⚠️ SDK billing changed 2026-06-15 (separate Agent SDK credit pool) — re-verify
// this call signature before changing it (CLAUDE.md mandate).
const runAgentSdk: RunAgent = async (systemPrompt, userMsg, opts) => {
  const allowedTools = opts.hevyWrite
    ? ["mcp__hevy__create_routine", "mcp__hevy__get_routine_folders"]
    : [];
  const options: Options = {
    systemPrompt,
    model: env.MODEL_DAILY,
    mcpServers: opts.hevyWrite ? hevyMcpServers() : {},
    allowedTools,
    maxTurns: 6,
    permissionMode: "bypassPermissions",
  };
  if (opts.resume) options.resume = opts.resume;

  let text = "";
  let usage: AgentUsage = { ...ZERO_USAGE };
  let sessionId: string | null = null;

  for await (const message of query({ prompt: userMsg, options })) {
    if (message.type === "assistant") {
      for (const block of message.message.content) {
        if (block.type === "text") text += block.text;
      }
    } else if (message.type === "result") {
      sessionId = message.session_id;
      usage = {
        input_tokens: message.usage.input_tokens,
        output_tokens: message.usage.output_tokens,
        cache_read_input_tokens: message.usage.cache_read_input_tokens ?? 0,
        cache_creation_input_tokens: message.usage.cache_creation_input_tokens ?? 0,
        total_cost_usd: message.total_cost_usd,
      };
    }
  }

  return { text, usage, sessionId };
};

function writeFailedDefault(date: string, transcript: string): string {
  const dir = failedDir();
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${date}.txt`);
  writeFileSync(path, transcript);
  return path;
}

export const defaultDeps: RunBriefDeps = {
  runAgent: runAgentSdk,
  buildSnapshot: (date, opts) => buildSnapshot(date, opts),
  buildSystemPrompt,
  buildDailyMessage,
  persistBrief: (brief, opts) => persistBrief(brief, opts),
  briefExists: (date) => briefExistsForDate(date),
  loadConfig: () => loadAthleteConfig(athletePath()),
  writeFailed: writeFailedDefault,
  now: () => new Date(),
};

function addUsage(a: AgentUsage, b: AgentUsage): AgentUsage {
  return {
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    cache_read_input_tokens: a.cache_read_input_tokens + b.cache_read_input_tokens,
    cache_creation_input_tokens:
      a.cache_creation_input_tokens + b.cache_creation_input_tokens,
    total_cost_usd: a.total_cost_usd + b.total_cost_usd,
  };
}

export async function runBrief(
  args: RunBriefArgs,
  deps: Partial<RunBriefDeps> = {},
): Promise<RunBriefResult> {
  const d: RunBriefDeps = { ...defaultDeps, ...deps };
  const { date } = args;
  const force = args.force ?? false;
  const dryRun = args.dryRun ?? false;
  const hevyWrite = args.hevyWrite ?? true;

  const config = d.loadConfig();
  const hevyFolderId = config.hevy?.routine_folder_id ?? null;

  // --dry-run: assemble everything but call no model (zero credit).
  if (dryRun) {
    const snapshot = await d.buildSnapshot(date, { config });
    const systemPrompt = d.buildSystemPrompt();
    const dailyMessage = d.buildDailyMessage(snapshot, date, { hevyFolderId });
    return {
      status: "dry-run",
      date,
      snapshot,
      systemPrompt,
      dailyMessage,
      tokens: estimateTokens(snapshot),
    };
  }

  // 0 — guard before any agent call.
  if (!force && d.briefExists(date)) {
    return { status: "skipped", date };
  }

  // 1 + 2 — snapshot, then prompt.
  const snapshot = await d.buildSnapshot(date, { config });
  const systemPrompt = d.buildSystemPrompt();
  const dailyMessage = d.buildDailyMessage(snapshot, date, { hevyFolderId });

  // 3 + 4 — agent run, then extract/validate with one repair round.
  const first = await d.runAgent(systemPrompt, dailyMessage, { hevyWrite });
  let usage = first.usage;

  let brief: Brief;
  try {
    brief = extractAndValidateBrief(first.text);
  } catch (firstErr) {
    const repair = await d.runAgent(systemPrompt, repairMessage(firstErr), {
      hevyWrite,
      resume: first.sessionId ?? undefined,
    });
    usage = addUsage(usage, repair.usage);
    try {
      brief = extractAndValidateBrief(repair.text);
    } catch {
      // Second failure: persist nothing, dump the transcript for inspection.
      const transcript = [
        first.text,
        "",
        "===== REPAIR MESSAGE =====",
        repairMessage(firstErr),
        "",
        "===== RETRY RESPONSE =====",
        repair.text,
      ].join("\n");
      const failedPath = d.writeFailed(date, transcript);
      return { status: "failed", usage, failedPath };
    }
  }

  // Server-authoritative engine metadata — never trust the model's self-report.
  const finalized: Brief = {
    ...brief,
    engine: "agent-sdk",
    model: env.MODEL_DAILY,
    generated_at: d.now().toISOString(),
  };

  // 5 — persist. Thread tracked_lifts so per-lift metric keys canonicalize
  // (store/queries.ts) instead of fragmenting on the verbose Hevy title.
  const { jsonPath, mdPath } = d.persistBrief(finalized, {
    force,
    trackedLifts: config.tracked_lifts,
  });
  return { status: "ok", brief: finalized, usage, jsonPath, mdPath };
}
