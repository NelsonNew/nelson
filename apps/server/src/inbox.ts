// Cowork inbox (spec 02 §7) — the zero-credit engine. A Cowork scheduled task
// runs the same coach prompt + output contract elsewhere and drops the resulting
// Brief JSON into data/inbox/ (e.g. via a synced filesystem). This watcher picks
// each file up and funnels it through the SAME persistBrief() the SDK engine uses
// — the Brief contract is the only interface (principle #2). See docs/COWORK_MODE.md.
//
// Valid file   → persisted, source moved to data/inbox/_done/.
// Bad file     → source moved to data/inbox/_rejected/, error recorded for a toast.
import { mkdirSync, readFileSync, renameSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { watch, type FSWatcher } from "chokidar";
import { athletePath, dataDir, inboxDir, inboxDoneDir, inboxRejectedDir } from "./config/env.js";
import { loadAthleteConfig } from "./connectors/athleteConfig.js";
import { SCHEMA_VERSION, validateBrief, type Brief } from "./store/briefSchema.js";
import { persistBrief } from "./store/persistBrief.js";
import type { DB } from "./store/db.js";
import type { TrackedLifts } from "./store/queries.js";
import { recordRun } from "./state.js";

export type InboxOpts = {
  dir?: string;
  db?: DB;
  trackedLifts?: TrackedLifts;
  now?: () => Date;
};

export type InboxResult =
  | { status: "persisted"; brief: Brief; dest: string }
  | { status: "rejected"; dest: string; reason: string };

function moveTo(srcPath: string, destDir: string): string {
  mkdirSync(destDir, { recursive: true });
  const dest = join(destDir, basename(srcPath));
  renameSync(srcPath, dest);
  return dest;
}

// Hand-authored Cowork briefs may omit the engine/model metadata. Default them
// before validation (engine "cowork", model null) so the contract still parses
// — everything else must be present and valid (spec 02 §7).
function applyInboxDefaults(parsed: unknown): unknown {
  if (typeof parsed !== "object" || parsed === null) return parsed;
  const obj = parsed as Record<string, unknown>;
  return { ...obj, engine: obj.engine ?? "cowork", model: obj.model ?? null };
}

/** Process a single inbox file. Always terminal: the source ends in _done or _rejected. */
export function processInboxFile(srcPath: string, opts: InboxOpts = {}): InboxResult {
  const dir = opts.dir ?? dataDir();
  const name = basename(srcPath);

  const reject = (reason: string): InboxResult => {
    const dest = moveTo(srcPath, inboxRejectedDir(dir));
    recordRun(
      { error: { date: basename(srcPath, ".json"), message: `inbox ${name}: ${reason}` } },
      { dir, now: opts.now },
    );
    console.warn(`[inbox] rejected ${name} → ${reason}`);
    return { status: "rejected", dest, reason };
  };

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(srcPath, "utf8"));
  } catch (err) {
    return reject(`invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Reject unknown schema_version loudly (spec 01 §5) — never coerce.
  const version = (parsed as { schema_version?: unknown }).schema_version;
  if (version !== SCHEMA_VERSION) {
    return reject(`unknown schema_version ${JSON.stringify(version)} (expected ${SCHEMA_VERSION})`);
  }

  let brief: Brief;
  try {
    brief = validateBrief(applyInboxDefaults(parsed));
  } catch (err) {
    return reject(err instanceof Error ? err.message : String(err));
  }

  try {
    persistBrief(brief, { dir, db: opts.db, trackedLifts: opts.trackedLifts });
  } catch (err) {
    // e.g. BriefExistsError — refuse to silently overwrite a day's brief.
    return reject(err instanceof Error ? err.message : String(err));
  }

  const dest = moveTo(srcPath, inboxDoneDir(dir));
  recordRun({ error: null }, { dir, now: opts.now }); // a fresh valid brief landed
  console.log(`[inbox] persisted ${name} (${brief.date})`);
  return { status: "persisted", brief, dest };
}

function loadTrackedLifts(): TrackedLifts | undefined {
  try {
    return loadAthleteConfig(athletePath()).tracked_lifts;
  } catch {
    return undefined; // no config → fall back to slugified metric keys
  }
}

export function startInbox(opts: { dir?: string } = {}): FSWatcher {
  const dir = opts.dir ?? dataDir();
  const watchDir = inboxDir(dir);
  mkdirSync(watchDir, { recursive: true });

  // chokidar v4 dropped glob support, so watch the directory (depth 0, no
  // recursion into _done/_rejected) and filter to top-level *.json ourselves.
  const watcher = watch(watchDir, {
    ignoreInitial: false, // pick up files dropped while the server was down
    awaitWriteFinish: true, // don't read a half-synced file
    depth: 0,
  });

  watcher.on("add", (path: string) => {
    if (extname(path) !== ".json") return;
    if (resolve(dirname(path)) !== resolve(watchDir)) return; // ignore _done/_rejected
    try {
      processInboxFile(path, { dir, trackedLifts: loadTrackedLifts() });
    } catch (err) {
      console.error(`[inbox] failed to process ${path}:`, err);
    }
  });

  return watcher;
}
