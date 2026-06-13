import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentUsage, RunBriefResult } from "./agent/runBrief.js";
import type { Brief } from "./store/briefSchema.js";
import { defaultState, readState, recordRun, recordRunResult, writeState } from "./state.js";

let dir: string;
const now = () => new Date("2026-06-14T05:00:00.000Z");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "open-coach-state-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function usage(cost: number): AgentUsage {
  return {
    input_tokens: 10,
    output_tokens: 5,
    cache_read_input_tokens: 2000,
    cache_creation_input_tokens: 100,
    total_cost_usd: cost,
  };
}

describe("readState / writeState", () => {
  it("returns defaults when the file is missing", () => {
    expect(readState({ dir })).toEqual(defaultState());
  });

  it("falls back to defaults on a corrupt file rather than throwing", () => {
    writeFileSync(join(dir, "state.json"), "{ not json");
    expect(readState({ dir })).toEqual(defaultState());
  });

  it("writes atomically (no .tmp left behind) and round-trips", () => {
    const s = defaultState();
    s.usage.cost_usd = 0.42;
    writeState(s, { dir });
    expect(readState({ dir }).usage.cost_usd).toBe(0.42);
    expect(readdirSync(dir).some((f) => f.endsWith(".tmp"))).toBe(false);
  });
});

describe("recordRun", () => {
  it("accumulates usage across runs; cost is the cumulative total", () => {
    recordRun({ usage: usage(0.42) }, { dir, now });
    const s = recordRun({ usage: usage(0.18) }, { dir, now });
    expect(s.usage.cost_usd).toBeCloseTo(0.6, 5);
    expect(s.usage.input_tokens).toBe(20);
    expect(s.usage.cache_read_input_tokens).toBe(4000);
  });

  it("sets and clears lastError, stamping `at`", () => {
    const set = recordRun({ error: { date: "2026-06-14", message: "boom" } }, { dir, now });
    expect(set.lastError).toEqual({
      date: "2026-06-14",
      message: "boom",
      at: now().toISOString(),
    });
    const cleared = recordRun({ error: null }, { dir, now });
    expect(cleared.lastError).toBeNull();
  });

  it("leaves lastError untouched when `error` is omitted", () => {
    recordRun({ error: { date: "2026-06-14", message: "boom" } }, { dir, now });
    const after = recordRun({ usage: usage(0.1) }, { dir, now });
    expect(after.lastError?.message).toBe("boom"); // usage-only update kept the error
  });
});

describe("recordRunResult", () => {
  const okResult: RunBriefResult = {
    status: "ok",
    brief: {} as Brief,
    usage: usage(0.3),
    jsonPath: "/x.json",
    mdPath: "/x.md",
  };

  it("ok: accumulates usage and clears lastError", () => {
    recordRun({ error: { date: "2026-06-13", message: "old" } }, { dir, now });
    const s = recordRunResult("2026-06-14", okResult, { dir, now });
    expect(s.lastError).toBeNull();
    expect(s.usage.cost_usd).toBeCloseTo(0.3, 5);
  });

  it("failed: records the error and still accounts the spent usage", () => {
    const failed: RunBriefResult = {
      status: "failed",
      usage: usage(0.05),
      failedPath: "/data/briefs/_failed/2026-06-14.txt",
    };
    const s = recordRunResult("2026-06-14", failed, { dir, now });
    expect(s.lastError?.date).toBe("2026-06-14");
    expect(s.lastError?.message).toContain("invalid JSON twice");
    expect(s.usage.cost_usd).toBeCloseTo(0.05, 5);
  });

  it("skipped: no state change", () => {
    recordRun({ usage: usage(0.2) }, { dir, now });
    const s = recordRunResult("2026-06-14", { status: "skipped", date: "2026-06-14" }, { dir, now });
    expect(s.usage.cost_usd).toBeCloseTo(0.2, 5); // unchanged
    expect(existsSync(join(dir, "state.json"))).toBe(true);
  });
});
