import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { Brief } from "./store/briefSchema.js";
import type { RunBriefResult } from "./agent/runBrief.js";
import {
  acquireLock,
  ensureTodayBrief,
  releaseLock,
  toCron,
  type SchedulerDeps,
} from "./scheduler.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "open-coach-sched-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const okResult: RunBriefResult = {
  status: "ok",
  brief: {} as Brief,
  usage: {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    total_cost_usd: 0.1,
  },
  jsonPath: "/x.json",
  mdPath: "/x.md",
};

type RunBriefMock = Mock<(args: { date: string }) => Promise<RunBriefResult>>;

// 2026-06-14 is the reference "today"; BRIEF_TIME 06:30 in UTC for determinism.
// The returned `runBrief` is the effective spy (honouring an `over` override).
function deps(over: Partial<SchedulerDeps> = {}): {
  deps: SchedulerDeps;
  runBrief: RunBriefMock;
} {
  const runBrief = (over.runBrief ?? vi.fn(async () => okResult)) as RunBriefMock;
  const base: SchedulerDeps = {
    now: () => new Date("2026-06-14T07:00:00.000Z"), // 07:00 UTC, after BRIEF_TIME
    tz: "UTC",
    briefTime: "06:30",
    dir,
    briefExists: () => false,
    ...over,
    runBrief,
  };
  return { deps: base, runBrief };
}

describe("toCron", () => {
  it("maps HH:MM to a daily cron expression", () => {
    expect(toCron("06:30")).toBe("30 6 * * *");
    expect(toCron("00:05")).toBe("5 0 * * *");
  });
  it("rejects a malformed time", () => {
    expect(() => toCron("6:30")).toThrow();
  });
});

describe("lockfile", () => {
  it("acquireLock is exclusive; releaseLock frees it", () => {
    expect(acquireLock("2026-06-14", dir)).toBe(true);
    expect(acquireLock("2026-06-14", dir)).toBe(false); // already held
    releaseLock("2026-06-14", dir);
    expect(acquireLock("2026-06-14", dir)).toBe(true); // free again
  });

  it("releaseLock on a missing lock is a no-op (no throw)", () => {
    expect(() => releaseLock("2026-06-14", dir)).not.toThrow();
  });
});

describe("ensureTodayBrief", () => {
  it("runs and records when due and no brief exists", async () => {
    const { deps: d, runBrief } = deps();
    await ensureTodayBrief(d);
    expect(runBrief).toHaveBeenCalledTimes(1);
    expect(runBrief).toHaveBeenCalledWith({ date: "2026-06-14" });
    expect(existsSync(join(dir, ".lock-2026-06-14"))).toBe(false); // released in finally
    expect(existsSync(join(dir, "state.json"))).toBe(true); // run recorded
  });

  it("skips (zero credit) when a brief already exists", async () => {
    const { deps: d, runBrief } = deps({ briefExists: () => true });
    await ensureTodayBrief(d);
    expect(runBrief).not.toHaveBeenCalled();
  });

  it("skips when it is before BRIEF_TIME", async () => {
    const { deps: d, runBrief } = deps({
      now: () => new Date("2026-06-14T06:00:00.000Z"), // 06:00 < 06:30
    });
    await ensureTodayBrief(d);
    expect(runBrief).not.toHaveBeenCalled();
  });

  it("does not double-run when the day's lock is already held", async () => {
    const { deps: d, runBrief } = deps();
    expect(acquireLock("2026-06-14", dir)).toBe(true); // a concurrent trigger holds it
    await ensureTodayBrief(d);
    expect(runBrief).not.toHaveBeenCalled();
    releaseLock("2026-06-14", dir);
  });

  it("records an error (and releases the lock) when runBrief throws", async () => {
    const { deps: d, runBrief } = deps({
      runBrief: vi.fn(async () => {
        throw new Error("snapshot exploded");
      }),
    });
    await ensureTodayBrief(d);
    expect(runBrief).toHaveBeenCalledTimes(1);
    expect(existsSync(join(dir, ".lock-2026-06-14"))).toBe(false);
  });
});
