// Scheduler with catch-up (spec 02 §6) — the laptop reality. cron does NOT fire
// on a sleeping machine, so reliability comes from three triggers calling the
// same idempotent ensureTodayBrief():
//   1. boot          — catch up a brief missed while the laptop was asleep/off
//   2. cron at BRIEF_TIME
//   3. a 15-min interval — wake-from-sleep safety net
// A lockfile (data/.lock-<date>, exclusive create) guards the cron/interval race
// so the three triggers can never start two runs for the same day.
import { closeSync, openSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import cron from "node-cron";
import { dataDir, env, localDate, localTime } from "./config/env.js";
import { runBrief, type RunBriefResult } from "./agent/runBrief.js";
import { briefExistsForDate } from "./store/persistBrief.js";
import { recordRun, recordRunResult } from "./state.js";

function lockPath(dir: string, date: string): string {
  return join(dir, `.lock-${date}`);
}

/** Exclusive-create the day's lockfile. Returns false if it already exists. */
export function acquireLock(date: string, dir: string = dataDir()): boolean {
  try {
    const fd = openSync(lockPath(dir, date), "wx"); // wx = create, fail if present
    writeSync(fd, `${process.pid}\n`);
    closeSync(fd);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
}

export function releaseLock(date: string, dir: string = dataDir()): void {
  try {
    unlinkSync(lockPath(dir, date));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

/** "06:30" → "30 6 * * *" (node-cron: minute hour day month weekday). */
export function toCron(time: string): string {
  const m = /^(\d{2}):(\d{2})$/.exec(time);
  if (!m) throw new Error(`bad BRIEF_TIME "${time}" — expected HH:MM`);
  return `${Number(m[2])} ${Number(m[1])} * * *`;
}

export type SchedulerDeps = {
  now: () => Date;
  tz: string;
  briefTime: string; // "HH:MM"
  dir: string; // for lockfiles + state.json
  briefExists: (date: string) => boolean;
  runBrief: (args: { date: string }) => Promise<RunBriefResult>;
};

function defaultDeps(): SchedulerDeps {
  return {
    now: () => new Date(),
    tz: env.TZ,
    briefTime: env.BRIEF_TIME,
    dir: dataDir(),
    briefExists: (date) => briefExistsForDate(date),
    runBrief: (args) => runBrief(args),
  };
}

// Generate today's brief iff it is due and not already present. Idempotent and
// self-guarding so it is safe to call from boot, cron, and the interval.
export async function ensureTodayBrief(
  deps: SchedulerDeps = defaultDeps(),
): Promise<void> {
  const now = deps.now();
  const today = localDate(deps.tz, now);

  if (deps.briefExists(today)) return; // already have it → zero credit
  if (localTime(deps.tz, now) < deps.briefTime) return; // not due yet
  if (!acquireLock(today, deps.dir)) return; // another trigger holds the lock

  try {
    const result = await deps.runBrief({ date: today });
    recordRunResult(today, result, { dir: deps.dir, now: deps.now });
  } catch (err) {
    // runBrief should resolve to a "failed" result rather than throw, but a
    // snapshot/config error can still surface here — record it for the dashboard.
    recordRun(
      { error: { date: today, message: err instanceof Error ? err.message : String(err) } },
      { dir: deps.dir, now: deps.now },
    );
  } finally {
    releaseLock(today, deps.dir);
  }
}

export type SchedulerHandle = { stop: () => void };

export function startScheduler(deps: SchedulerDeps = defaultDeps()): SchedulerHandle {
  const tick = (): void => {
    void ensureTodayBrief(deps).catch((err: unknown) => {
      console.error("[scheduler] ensureTodayBrief failed:", err);
    });
  };

  tick(); // 1) boot catch-up
  const task = cron.schedule(toCron(deps.briefTime), tick, { timezone: deps.tz });
  const interval = setInterval(tick, 15 * 60_000); // 2) wake-from-sleep safety net
  interval.unref?.(); // don't keep the process alive solely for the interval

  return {
    stop: () => {
      task.stop();
      clearInterval(interval);
    },
  };
}
