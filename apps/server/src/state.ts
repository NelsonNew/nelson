// Small runtime state the Brief contract deliberately does not carry (spec 01
// has no usage/error field). Persisted separately in data/state.json:
//   - usage:     cumulative Agent SDK usage; total_cost_usd is the authoritative
//                gauge value (token counts are cache-skewed under OAuth auth —
//                M2 carry-over). The /usage route renders this.
//   - lastError: the most recent failed run, so the dashboard can show a failure
//                banner + retry button even though nothing was persisted (spec 02 §8).
// Writes are atomic (tmp + rename) so a crash mid-write can never corrupt the file.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { statePath } from "./config/env.js";
import type { AgentUsage } from "./agent/runBrief.js";
import type { RunBriefResult } from "./agent/runBrief.js";

const UsageSchema = z.object({
  input_tokens: z.number(),
  output_tokens: z.number(),
  cache_read_input_tokens: z.number(),
  cache_creation_input_tokens: z.number(),
  cost_usd: z.number(), // cumulative total_cost_usd — the authoritative signal
});

const LastErrorSchema = z.object({
  date: z.string(),
  message: z.string(),
  at: z.string(), // ISO timestamp the error was recorded
});

const RunStateSchema = z.object({
  usage: UsageSchema,
  lastError: LastErrorSchema.nullable(),
});

export type RunUsage = z.infer<typeof UsageSchema>;
export type LastError = z.infer<typeof LastErrorSchema>;
export type RunState = z.infer<typeof RunStateSchema>;

export function defaultState(): RunState {
  return {
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      cost_usd: 0,
    },
    lastError: null,
  };
}

export type StateOpts = { dir?: string; now?: () => Date };

/** Read data/state.json, tolerating a missing or corrupt file (→ defaults). */
export function readState(opts: StateOpts = {}): RunState {
  const path = statePath(opts.dir);
  if (!existsSync(path)) return defaultState();
  try {
    return RunStateSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    // A hand-edited or partially written file should never crash a read path.
    return defaultState();
  }
}

/** Write data/state.json atomically (write tmp, then rename over the target). */
export function writeState(state: RunState, opts: StateOpts = {}): void {
  const path = statePath(opts.dir);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, path);
}

function accumulate(usage: RunUsage, run: AgentUsage): RunUsage {
  return {
    input_tokens: usage.input_tokens + run.input_tokens,
    output_tokens: usage.output_tokens + run.output_tokens,
    cache_read_input_tokens: usage.cache_read_input_tokens + run.cache_read_input_tokens,
    cache_creation_input_tokens:
      usage.cache_creation_input_tokens + run.cache_creation_input_tokens,
    cost_usd: usage.cost_usd + run.total_cost_usd,
  };
}

// A read-modify-write mutator. `error` is omitted to leave lastError untouched,
// passed as null to clear it (a fresh good brief), or as {date,message} to set
// it (stamped with `at` here). `usage` accumulates a run's spend when present.
// Single user, single process, low frequency → a plain RMW is race-free enough.
export function recordRun(
  patch: { usage?: AgentUsage; error?: { date: string; message: string } | null },
  opts: StateOpts = {},
): RunState {
  const now = opts.now ?? (() => new Date());
  const state = readState(opts);
  if (patch.usage) state.usage = accumulate(state.usage, patch.usage);
  if ("error" in patch) {
    state.lastError = patch.error
      ? { ...patch.error, at: now().toISOString() }
      : null;
  }
  writeState(state, opts);
  return state;
}

// Map a runBrief outcome onto a state update, shared by the scheduler and the
// /generate route so they record runs identically:
//   ok      → accumulate usage, clear lastError
//   failed  → accumulate the (still-spent) usage, set lastError
//   skipped / dry-run → no change (no credit spent, no error)
export function recordRunResult(
  date: string,
  result: RunBriefResult,
  opts: StateOpts = {},
): RunState {
  switch (result.status) {
    case "ok":
      return recordRun({ usage: result.usage, error: null }, opts);
    case "failed":
      return recordRun(
        {
          usage: result.usage,
          error: { date, message: `invalid JSON twice — ${result.failedPath}` },
        },
        opts,
      );
    default:
      return readState(opts);
  }
}
