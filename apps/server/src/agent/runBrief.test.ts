import { describe, expect, it } from "vitest";
import { env } from "../config/env.js";
import type { AthleteConfig } from "../connectors/athleteConfig.js";
import type { SnapshotV1 } from "../connectors/snapshot.js";
import type { Brief } from "../store/briefSchema.js";
import {
  runBrief,
  type AgentResult,
  type RunAgent,
  type RunBriefDeps,
} from "./runBrief.js";

function validBrief(): Brief {
  return {
    schema_version: 1,
    date: "2026-06-13",
    generated_at: "2000-01-01T00:00:00.000Z", // deliberately stale → must be overwritten
    engine: "manual", // deliberately wrong → must be overwritten to agent-sdk
    model: "wrong-model", // deliberately wrong → must be overwritten to MODEL_DAILY
    block: { name: "Strength Peak W2", week: 2, phase: "volume" },
    readiness: {
      score: 76,
      level: "green",
      flags: [],
      inputs: {
        sleep_h: 6.4,
        nightly_recharge: "OK",
        ans_charge: 7.2,
        acute_cardio_load: 45,
        acute_muscle_load: 30,
        kubios_readiness: null,
      },
    },
    workout: {
      type: "pull",
      title: "Pull W2 – Kreuzheben",
      rationale: "Kalibriert.",
      hevy_routine_id: "ABCD1234",
      skill_primers: [],
      mobility_required: [],
    },
    loads: [
      { lift: "deadlift", exercise_template_id: null, kg: 152.5, scheme: "4x4", rpe_target: 7.5 },
    ],
    run: null,
    nutrition_note: "",
    flags_for_user: [],
    tomorrow_preview: "",
    week_focus: "",
    progress_note: "",
  };
}

function wrap(brief: Brief): string {
  return `Routine angelegt.\n\n===BRIEF_JSON===\n${JSON.stringify(brief)}\n===END_BRIEF_JSON===`;
}

const FIXED_NOW = new Date("2026-06-13T05:00:00.000Z");

// A scripted runAgent: returns the queued responses in order (repeating the
// last), recording every call so tests can assert turn count, the repair
// message, and same-session resume.
function fakeAgent(responses: Array<{ text: string; sessionId?: string }>): {
  runAgent: RunAgent;
  calls: Array<{ system: string; user: string; opts: { hevyWrite: boolean; resume?: string } }>;
} {
  const calls: Array<{
    system: string;
    user: string;
    opts: { hevyWrite: boolean; resume?: string };
  }> = [];
  let i = 0;
  const runAgent: RunAgent = async (system, user, opts) => {
    calls.push({ system, user, opts });
    const r = responses[Math.min(i, responses.length - 1)]!;
    i += 1;
    const result: AgentResult = {
      text: r.text,
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_read_input_tokens: 2000,
        cache_creation_input_tokens: 0,
        total_cost_usd: 0.01,
      },
      sessionId: r.sessionId ?? "sess",
    };
    return result;
  };
  return { runAgent, calls };
}

type Harness = {
  deps: Partial<RunBriefDeps>;
  persisted: Brief[];
  failed: Array<{ date: string; transcript: string }>;
  calls: ReturnType<typeof fakeAgent>["calls"];
};

function harness(
  responses: Array<{ text: string; sessionId?: string }>,
  over: Partial<RunBriefDeps> = {},
): Harness {
  const { runAgent, calls } = fakeAgent(responses);
  const persisted: Brief[] = [];
  const failed: Array<{ date: string; transcript: string }> = [];
  const config = { hevy: { routine_folder_id: "F1" } } as unknown as AthleteConfig;

  const deps: Partial<RunBriefDeps> = {
    runAgent,
    buildSnapshot: async () => ({}) as unknown as SnapshotV1,
    buildSystemPrompt: () => "SYS",
    buildDailyMessage: () => "DAILY",
    loadConfig: () => config,
    briefExists: () => false,
    persistBrief: (brief) => {
      persisted.push(brief);
      return { jsonPath: "/tmp/x.json", mdPath: "/tmp/x.md" };
    },
    writeFailed: (date, transcript) => {
      failed.push({ date, transcript });
      return `/tmp/_failed/${date}.txt`;
    },
    now: () => FIXED_NOW,
    ...over,
  };
  return { deps, persisted, failed, calls };
}

describe("runBrief", () => {
  it("(a) persists a valid first response with server-authoritative metadata", async () => {
    const h = harness([{ text: wrap(validBrief()) }]);
    const result = await runBrief({ date: "2026-06-13" }, h.deps);

    expect(result.status).toBe("ok");
    expect(h.calls).toHaveLength(1); // no repair round
    expect(h.persisted).toHaveLength(1);

    const brief = h.persisted[0]!;
    expect(brief.engine).toBe("agent-sdk");
    expect(brief.model).toBe(env.MODEL_DAILY);
    expect(brief.generated_at).toBe(FIXED_NOW.toISOString());
    if (result.status === "ok") {
      expect(result.usage.input_tokens).toBe(100);
    }
  });

  it("(b) sends exactly one repair message in the same session, then persists", async () => {
    const h = harness([
      { text: "kaputt — keine Sentinels hier", sessionId: "sess-1" },
      { text: wrap(validBrief()), sessionId: "sess-1" },
    ]);
    const result = await runBrief({ date: "2026-06-13" }, h.deps);

    expect(result.status).toBe("ok");
    expect(h.calls).toHaveLength(2); // initial + exactly one repair
    expect(h.calls[1]!.user).toContain("Korrigiere NUR das JSON");
    expect(h.calls[1]!.opts.resume).toBe("sess-1"); // same session
    expect(h.persisted).toHaveLength(1);
    expect(h.failed).toHaveLength(0);
  });

  it("(c) invalid twice: writes _failed transcript and persists nothing", async () => {
    const h = harness([
      { text: "erster Müll" },
      { text: "zweiter Müll" },
    ]);
    const result = await runBrief({ date: "2026-06-13" }, h.deps);

    expect(result.status).toBe("failed");
    expect(h.calls).toHaveLength(2); // initial + one repair, then give up
    expect(h.persisted).toHaveLength(0); // nothing persisted
    expect(h.failed).toHaveLength(1);
    expect(h.failed[0]!.date).toBe("2026-06-13");
    expect(h.failed[0]!.transcript).toContain("erster Müll");
    expect(h.failed[0]!.transcript).toContain("zweiter Müll");
    if (result.status === "failed") {
      expect(result.failedPath).toContain("2026-06-13");
    }
  });

  it("invalid invariants also trigger a repair round", async () => {
    const red = validBrief();
    red.readiness.level = "red"; // red + pull → invariant violation
    const h = harness([{ text: wrap(red) }, { text: wrap(validBrief()) }]);
    const result = await runBrief({ date: "2026-06-13" }, h.deps);

    expect(result.status).toBe("ok");
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]!.user).toContain("red"); // invariant message names the rule
  });

  it("skips (zero credit) when a brief already exists and not force", async () => {
    const h = harness([{ text: wrap(validBrief()) }], { briefExists: () => true });
    const result = await runBrief({ date: "2026-06-13" }, h.deps);

    expect(result.status).toBe("skipped");
    expect(h.calls).toHaveLength(0); // the agent was never called
    expect(h.persisted).toHaveLength(0);
  });

  it("regenerates over an existing brief when force is set", async () => {
    const h = harness([{ text: wrap(validBrief()) }], { briefExists: () => true });
    const result = await runBrief({ date: "2026-06-13", force: true }, h.deps);

    expect(result.status).toBe("ok");
    expect(h.calls).toHaveLength(1);
    expect(h.persisted).toHaveLength(1);
  });

  it("--dry-run assembles the prompt but calls no model", async () => {
    const h = harness([{ text: wrap(validBrief()) }]);
    const result = await runBrief({ date: "2026-06-13", dryRun: true }, h.deps);

    expect(result.status).toBe("dry-run");
    expect(h.calls).toHaveLength(0); // zero credit
    expect(h.persisted).toHaveLength(0);
    if (result.status === "dry-run") {
      expect(result.systemPrompt).toBe("SYS");
      expect(result.dailyMessage).toBe("DAILY");
      expect(typeof result.tokens).toBe("number");
    }
  });

  it("threads hevyWrite=false through to the agent (--no-hevy)", async () => {
    const h = harness([{ text: wrap(validBrief()) }]);
    await runBrief({ date: "2026-06-13", hevyWrite: false }, h.deps);
    expect(h.calls[0]!.opts.hevyWrite).toBe(false);
  });
});
