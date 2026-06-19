import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp, type AppDeps } from "../app.js";
import type { RunBriefArgs, RunBriefResult } from "../agent/runBrief.js";
import type { RunDeepDiveArgs, RunDeepDiveResult } from "../agent/runDeepDive.js";
import { openDb, type DB } from "../store/db.js";
import { insertDeepDive } from "../store/queries.js";

let dir: string;
let db: DB;
let runDeepDive: Mock<(args: RunDeepDiveArgs) => Promise<RunDeepDiveResult>>;
let app: FastifyInstance;

function makeApp(over: Partial<AppDeps> = {}): FastifyInstance {
  const deps: AppDeps = {
    db,
    dir,
    tz: "UTC",
    budgetUsd: 20,
    now: () => new Date("2026-06-14T07:00:00.000Z"),
    runBrief: vi.fn<(args: RunBriefArgs) => Promise<RunBriefResult>>(),
    runDeepDive,
    ...over,
  };
  return buildApp(deps);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "open-coach-deepdive-"));
  db = openDb(join(dir, "coach.db"));
  runDeepDive = vi.fn<(args: RunDeepDiveArgs) => Promise<RunDeepDiveResult>>();
  app = makeApp();
});
afterEach(async () => {
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("POST /deepdive", () => {
  it("generates a deep-dive and accumulates the run's cost into /usage", async () => {
    runDeepDive.mockResolvedValue({
      status: "ok",
      text: "Vertiefte Analyse …",
      cached: false,
      generated_at: "2026-06-14T07:00:00.000Z",
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        total_cost_usd: 0.08,
      },
    });

    const res = await app.inject({
      method: "POST",
      url: "/deepdive",
      payload: { date: "2026-06-13", section: "recovery" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: "ok",
      section: "recovery",
      text: "Vertiefte Analyse …",
      cached: false,
    });
    expect(runDeepDive).toHaveBeenCalledWith({
      date: "2026-06-13",
      section: "recovery",
      force: false,
    });

    // the spend moved the credit gauge
    const usage = await app.inject({ method: "GET", url: "/usage" });
    expect(usage.json().usage.cost_usd).toBeCloseTo(0.08, 5);
  });

  it("returns a cache hit without changing the credit gauge", async () => {
    runDeepDive.mockResolvedValue({
      status: "ok",
      text: "schon da",
      cached: true,
      generated_at: "2026-06-13T05:00:00.000Z",
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        total_cost_usd: 0,
      },
    });

    const res = await app.inject({
      method: "POST",
      url: "/deepdive",
      payload: { date: "2026-06-13", section: "week" },
    });
    expect(res.json()).toMatchObject({ status: "ok", cached: true });

    const usage = await app.inject({ method: "GET", url: "/usage" });
    expect(usage.json().usage.cost_usd).toBe(0);
  });

  it("400s on an invalid section (never reaches the engine)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/deepdive",
      payload: { date: "2026-06-13", section: "nonsense" },
    });
    expect(res.statusCode).toBe(400);
    expect(runDeepDive).not.toHaveBeenCalled();
  });

  it("400s on a missing/invalid date", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/deepdive",
      payload: { section: "recovery" },
    });
    expect(res.statusCode).toBe(400);
    expect(runDeepDive).not.toHaveBeenCalled();
  });

  it("500s when the engine reports failed (e.g. no brief)", async () => {
    runDeepDive.mockResolvedValue({ status: "failed", error: "no brief for 2026-06-13" });
    const res = await app.inject({
      method: "POST",
      url: "/deepdive",
      payload: { date: "2026-06-13", section: "session" },
    });
    expect(res.statusCode).toBe(500);
    expect(res.json().error).toContain("no brief");
  });
});

describe("GET /deepdive", () => {
  it("lists the cached deep-dives for a date (pure read)", async () => {
    insertDeepDive(db, {
      date: "2026-06-13",
      section: "recovery",
      text: "Erholungs-Analyse",
      generated_at: "2026-06-13T05:00:00.000Z",
      cost_usd: 0.05,
    });
    const res = await app.inject({ method: "GET", url: "/deepdive?date=2026-06-13" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.date).toBe("2026-06-13");
    expect(body.sections).toEqual([
      {
        section: "recovery",
        text: "Erholungs-Analyse",
        generated_at: "2026-06-13T05:00:00.000Z",
      },
    ]);
    // cost_usd is internal accounting — not leaked to the client
    expect(body.sections[0]).not.toHaveProperty("cost_usd");
  });

  it("returns an empty list when nothing is cached", async () => {
    const res = await app.inject({ method: "GET", url: "/deepdive?date=2026-06-13" });
    expect(res.json()).toEqual({ date: "2026-06-13", sections: [] });
  });
});
