// persistBrief() — the single write path every engine (agent-sdk, cowork,
// manual) funnels through. Enforces invariant 5 (one brief per date) and the
// force-archive rule (spec 01 §2), then writes the .json + .md and the SQLite
// row. Files are written before the DB row so a crash can never leave a briefs
// row without its on-disk pair.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { archiveDir, briefsDir, dataDir } from "../config/env.js";
import { validateBrief, type Brief } from "./briefSchema.js";
import { db as defaultDb, type DB } from "./db.js";
import { briefExists, insertBrief, type TrackedLifts } from "./queries.js";
import { renderBriefMarkdown } from "./renderMarkdown.js";

export class BriefExistsError extends Error {
  readonly date: string;
  constructor(date: string) {
    super(
      `a brief for ${date} already exists — pass force to overwrite ` +
        `(the old pair is archived)`,
    );
    this.name = "BriefExistsError";
    this.date = date;
  }
}

export type PersistOptions = {
  force?: boolean;
  /** Repo-root data dir override (tests point this at a tmp dir). */
  dir?: string;
  /** SQLite connection override (tests pass an isolated tmp db). */
  db?: DB;
  /** athlete.json `tracked_lifts`, for canonical per-lift metric keys (queries.ts). */
  trackedLifts?: TrackedLifts;
};

/** True if a brief for `date` exists as a DB row or an on-disk .json. */
export function briefExistsForDate(
  date: string,
  opts: { dir?: string; db?: DB } = {},
): boolean {
  const dir = opts.dir ?? dataDir();
  const database = opts.db ?? defaultDb();
  return briefExists(database, date) || existsSync(join(briefsDir(dir), `${date}.json`));
}

// Move an existing <date>.{json,md} pair into _archive/, suffixed with the old
// brief's generation time so successive --force runs never collide.
function archivePair(dir: string, date: string): void {
  const bDir = briefsDir(dir);
  const jsonPath = join(bDir, `${date}.json`);
  const mdPath = join(bDir, `${date}.md`);
  if (!existsSync(jsonPath) && !existsSync(mdPath)) return;

  let stamp = String(Date.now());
  try {
    const old = JSON.parse(readFileSync(jsonPath, "utf8")) as { generated_at?: string };
    if (typeof old.generated_at === "string") {
      stamp = old.generated_at.replace(/[:.]/g, "-");
    }
  } catch {
    // unreadable old json — fall back to the wall clock stamp
  }

  const aDir = archiveDir(dir);
  mkdirSync(aDir, { recursive: true });
  if (existsSync(jsonPath)) renameSync(jsonPath, join(aDir, `${date}.${stamp}.json`));
  if (existsSync(mdPath)) renameSync(mdPath, join(aDir, `${date}.${stamp}.md`));
}

export function persistBrief(
  brief: Brief,
  opts: PersistOptions = {},
): { jsonPath: string; mdPath: string } {
  const dir = opts.dir ?? dataDir();
  const database = opts.db ?? defaultDb();
  const valid = validateBrief(brief); // defensive: never persist an invalid brief

  const bDir = briefsDir(dir);
  const jsonPath = join(bDir, `${valid.date}.json`);
  const mdPath = join(bDir, `${valid.date}.md`);

  const exists = briefExistsForDate(valid.date, { dir, db: database });
  if (exists && !opts.force) throw new BriefExistsError(valid.date);

  mkdirSync(bDir, { recursive: true });
  if (exists && opts.force) archivePair(dir, valid.date);

  writeFileSync(jsonPath, `${JSON.stringify(valid, null, 2)}\n`);
  writeFileSync(mdPath, renderBriefMarkdown(valid));
  insertBrief(database, valid, { trackedLifts: opts.trackedLifts });

  return { jsonPath, mdPath };
}
