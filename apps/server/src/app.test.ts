import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp, type AppDeps } from "./app.js";
import type { Brief } from "./store/briefSchema.js";
import type { RunBriefArgs, RunBriefResult } from "./agent/runBrief.js";
import type { RunDeepDiveArgs, RunDeepDiveResult } from "./agent/runDeepDive.js";
import { openDb, type DB } from "./store/db.js";
import { insertBrief } from "./store/queries.js";
import { defaultState, writeState } from "./state.js";

function brief(over: Partial<Brief> = {}): Brief {
  return {
    schema_version: 1,
    date: "2026-06-13",
    generated_at: "2026-06-13T04:30:00.000Z",
    engine: "agent-sdk",
    model: "claude-sonnet-4-6",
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
    ...over,
  };
}

let dir: string;
let db: DB;
let runBrief: Mock<(args: RunBriefArgs) => Promise<RunBriefResult>>;
let runDeepDive: Mock<(args: RunDeepDiveArgs) => Promise<RunDeepDiveResult>>;
let app: FastifyInstance;

function makeApp(over: Partial<AppDeps> = {}): FastifyInstance {
  const deps: AppDeps = {
    db,
    dir,
    tz: "UTC",
    budgetUsd: 20,
    now: () => new Date("2026-06-14T07:00:00.000Z"),
    runBrief,
    runDeepDive,
    ...over,
  };
  return buildApp(deps);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "open-coach-app-"));
  db = openDb(join(dir, "coach.db"));
  runBrief = vi.fn<(args: RunBriefArgs) => Promise<RunBriefResult>>();
  runDeepDive = vi.fn<(args: RunDeepDiveArgs) => Promise<RunDeepDiveResult>>();
  app = makeApp();
});
afterEach(async () => {
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/brief", () => {
  it("returns the latest persisted brief with lastError state", async () => {
    insertBrief(db, brief());
    const res = await app.inject({ method: "GET", url: "/api/brief" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.brief.date).toBe("2026-06-13");
    expect(body.lastError).toBeNull();
  });

  it("returns a specific date when ?date= is given", async () => {
    insertBrief(db, brief({ date: "2026-06-12" }));
    insertBrief(db, brief({ date: "2026-06-13" }));
    const res = await app.inject({ method: "GET", url: "/api/brief?date=2026-06-12" });
    expect(res.json().brief.date).toBe("2026-06-12");
  });

  it("404s when no brief matches, still carrying lastError", async () => {
    const res = await app.inject({ method: "GET", url: "/api/brief?date=2099-01-01" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ brief: null });
  });
});

describe("GET /api/briefs", () => {
  it("lists persisted dates", async () => {
    insertBrief(db, brief({ date: "2026-06-12" }));
    insertBrief(db, brief({ date: "2026-06-13" }));
    const res = await app.inject({ method: "GET", url: "/api/briefs" });
    expect(res.json()).toEqual({ dates: ["2026-06-12", "2026-06-13"] });
  });
});

describe("POST /generate", () => {
  it("invokes runBrief and returns the brief on success", async () => {
    const result: RunBriefResult = {
      status: "ok",
      brief: brief({ date: "2026-06-14" }),
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        cache_read_input_tokens: 2000,
        cache_creation_input_tokens: 0,
        total_cost_usd: 0.42,
      },
      jsonPath: "/x.json",
      mdPath: "/x.md",
    };
    runBrief.mockResolvedValue(result);

    const res = await app.inject({ method: "POST", url: "/generate", payload: { force: true } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "ok", brief: { date: "2026-06-14" } });
    // defaulted date (today in tz) + force threaded through
    expect(runBrief).toHaveBeenCalledWith({ date: "2026-06-14", force: true });
    // run was recorded into state.json (cost accumulated)
    const usage = await app.inject({ method: "GET", url: "/usage" });
    expect(usage.json().usage.cost_usd).toBeCloseTo(0.42, 5);
  });

  it("tolerates curl's `-d '{}'` (urlencoded) body", async () => {
    runBrief.mockResolvedValue({
      status: "skipped",
      date: "2026-06-14",
    } satisfies RunBriefResult);
    const res = await app.inject({
      method: "POST",
      url: "/generate",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "{}",
    });
    expect(res.statusCode).toBe(200);
    expect(runBrief).toHaveBeenCalledWith({ date: "2026-06-14", force: false });
  });

  it("returns 500 and records lastError when generation fails", async () => {
    runBrief.mockResolvedValue({
      status: "failed",
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        total_cost_usd: 0.01,
      },
      failedPath: "/data/briefs/_failed/2026-06-14.txt",
    } satisfies RunBriefResult);

    const res = await app.inject({ method: "POST", url: "/generate", payload: {} });
    expect(res.statusCode).toBe(500);
    expect(res.json().status).toBe("failed");

    const brief404 = await app.inject({ method: "GET", url: "/api/brief?date=2026-06-14" });
    expect(brief404.json().lastError?.date).toBe("2026-06-14");
  });

  it("returns 500 when runBrief throws", async () => {
    runBrief.mockRejectedValue(new Error("snapshot exploded"));
    const res = await app.inject({ method: "POST", url: "/generate", payload: {} });
    expect(res.statusCode).toBe(500);
    expect(res.json().error).toContain("snapshot exploded");
  });
});

describe("GET /trends", () => {
  it("returns the metric series as points", async () => {
    insertBrief(db, brief({ date: "2026-06-12", readiness: { ...brief().readiness, score: 60 } }));
    insertBrief(db, brief({ date: "2026-06-13", readiness: { ...brief().readiness, score: 76 } }));
    const res = await app.inject({ method: "GET", url: "/trends?metric=readiness&days=30" });
    expect(res.json()).toEqual({
      metric: "readiness",
      days: 30,
      points: [
        { date: "2026-06-12", value: 60 },
        { date: "2026-06-13", value: 76 },
      ],
    });
  });

  it("400s without a metric param", async () => {
    const res = await app.inject({ method: "GET", url: "/trends" });
    expect(res.statusCode).toBe(400);
  });
});

describe("GET /usage", () => {
  it("reflects state.json and flags credit_low past 80% of budget", async () => {
    const s = defaultState();
    s.usage.cost_usd = 17;
    writeState(s, { dir });
    app = makeApp({ budgetUsd: 20 });

    const res = await app.inject({ method: "GET", url: "/usage" });
    const body = res.json();
    expect(body.usage.cost_usd).toBe(17);
    expect(body.budget_usd).toBe(20);
    expect(body.credit_low).toBe(true); // 17/20 = 0.85 > 0.8
    expect(body.fraction).toBeCloseTo(0.85, 5);
  });
});
