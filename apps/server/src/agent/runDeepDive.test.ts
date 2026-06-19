import { describe, expect, it } from "vitest";
import type { AthleteConfig } from "../connectors/athleteConfig.js";
import type { SnapshotV1 } from "../connectors/snapshot.js";
import type { Brief } from "../store/briefSchema.js";
import type { DeepDiveRow } from "../store/queries.js";
import type { AgentResult, RunAgent } from "./agentSdk.js";
import { runDeepDive, type RunDeepDiveDeps } from "./runDeepDive.js";

// Minimal stand-in — the engine only serializes the brief into the message; it
// never validates it (deep-dives are supplementary, not the Brief contract).
function fakeBrief(): Brief {
  return { date: "2026-06-13", workout: { title: "Pull W2" } } as unknown as Brief;
}

function fakeAgent(text: string): {
  runAgent: RunAgent;
  calls: Array<{ system: string; user: string; opts: { hevyWrite: boolean } }>;
} {
  const calls: Array<{ system: string; user: string; opts: { hevyWrite: boolean } }> = [];
  const runAgent: RunAgent = async (system, user, opts) => {
    calls.push({ system, user, opts });
    return {
      text,
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        total_cost_usd: 0.05,
      },
      sessionId: "sess",
    } satisfies AgentResult;
  };
  return { runAgent, calls };
}

const FIXED_NOW = new Date("2026-06-13T05:00:00.000Z");

function harness(over: Partial<RunDeepDiveDeps> = {}) {
  const { runAgent, calls } = fakeAgent("Vertiefte Analyse deiner Erholung …");
  const store = new Map<string, DeepDiveRow>();
  const briefs: Record<string, Brief> = { "2026-06-13": fakeBrief() };

  const deps: Partial<RunDeepDiveDeps> = {
    runAgent,
    getBrief: (date) => briefs[date] ?? null,
    getCached: (date, section) => store.get(`${date}:${section}`) ?? null,
    saveDeepDive: (row) => {
      store.set(`${row.date}:${row.section}`, row);
    },
    series: () => [],
    buildSnapshot: async (date) => ({ date }) as unknown as SnapshotV1,
    buildCoachPrompt: () => "COACH",
    buildDeepDivePrompt: (s) => `DEEPDIVE:${s}`,
    loadConfig: () => ({ tracked_lifts: {} }) as unknown as AthleteConfig,
    now: () => FIXED_NOW,
    ...over,
  };
  return { deps, calls, store };
}

describe("runDeepDive", () => {
  it("generates, persists, and reports the run's cost on a cache miss", async () => {
    const h = harness();
    const result = await runDeepDive({ date: "2026-06-13", section: "recovery" }, h.deps);

    expect(result.status).toBe("ok");
    expect(h.calls).toHaveLength(1);
    if (result.status === "ok") {
      expect(result.cached).toBe(false);
      expect(result.text).toContain("Vertiefte Analyse");
      expect(result.usage.total_cost_usd).toBe(0.05);
      expect(result.generated_at).toBe(FIXED_NOW.toISOString());
    }
    // persisted with the spend, keyed by (date, section)
    const row = h.store.get("2026-06-13:recovery");
    expect(row).toMatchObject({ section: "recovery", cost_usd: 0.05 });
  });

  it("composes coach + deep-dive override and calls the agent read-only", async () => {
    const h = harness();
    await runDeepDive({ date: "2026-06-13", section: "recovery" }, h.deps);
    const call = h.calls[0]!;
    expect(call.system).toContain("COACH");
    expect(call.system).toContain("DEEPDIVE:recovery"); // per-section instruction
    expect(call.opts.hevyWrite).toBe(false); // read-only: no write tools
    expect(call.user).toContain("recovery"); // section named in the message
    expect(call.user).toContain("2026-06-13"); // for the brief date
  });

  it("returns the cached deep-dive without calling the agent (zero credit)", async () => {
    const h = harness();
    await runDeepDive({ date: "2026-06-13", section: "recovery" }, h.deps); // generate
    expect(h.calls).toHaveLength(1);

    const second = await runDeepDive({ date: "2026-06-13", section: "recovery" }, h.deps);
    expect(second.status).toBe("ok");
    expect(h.calls).toHaveLength(1); // agent NOT called again
    if (second.status === "ok") {
      expect(second.cached).toBe(true);
      expect(second.usage.total_cost_usd).toBe(0); // ZERO_USAGE
    }
  });

  it("force regenerates over a cached deep-dive", async () => {
    const h = harness();
    await runDeepDive({ date: "2026-06-13", section: "recovery" }, h.deps);
    const forced = await runDeepDive(
      { date: "2026-06-13", section: "recovery", force: true },
      h.deps,
    );
    expect(forced.status).toBe("ok");
    expect(h.calls).toHaveLength(2); // bypassed the cache guard
    if (forced.status === "ok") expect(forced.cached).toBe(false);
  });

  it("fails (no model call) when no brief exists for the date", async () => {
    const h = harness({ getBrief: () => null });
    const result = await runDeepDive({ date: "2026-06-13", section: "session" }, h.deps);

    expect(result.status).toBe("failed");
    if (result.status === "failed") expect(result.error).toContain("no brief");
    expect(h.calls).toHaveLength(0);
    expect(h.store.size).toBe(0); // nothing persisted
  });
});
