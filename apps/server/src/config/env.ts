// Validated environment + filesystem layout for the server.
//
// `data/` lives at the repo root (spec 00). The CLI is run via
// `pnpm --filter @open-coach/server exec tsx src/cli.ts`, whose cwd is
// apps/server — so paths are resolved against the repo root (located by walking
// up to pnpm-workspace.yaml), never against cwd, and can be overridden with
// OPEN_COACH_DATA_DIR (used by the store tests for tmp dirs).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";

// ---------------------------------------------------------------------------
// Repo-root + data layout (read lazily so tests can set OPEN_COACH_DATA_DIR).

export function findRepoRoot(start: string = process.cwd()): string {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return resolve(start); // fallback: original cwd
    dir = parent;
  }
}

export function dataDir(): string {
  return process.env.OPEN_COACH_DATA_DIR ?? join(findRepoRoot(), "data");
}
export function athletePath(dir: string = dataDir()): string {
  return join(dir, "athlete.json");
}
export function dbPath(dir: string = dataDir()): string {
  return join(dir, "coach.db");
}
export function briefsDir(dir: string = dataDir()): string {
  return join(dir, "briefs");
}
export function archiveDir(dir: string = dataDir()): string {
  return join(briefsDir(dir), "_archive");
}
export function failedDir(dir: string = dataDir()): string {
  return join(briefsDir(dir), "_failed");
}
export function inboxDir(dir: string = dataDir()): string {
  return join(dir, "inbox");
}
export function inboxDoneDir(dir: string = dataDir()): string {
  return join(inboxDir(dir), "_done");
}
export function inboxRejectedDir(dir: string = dataDir()): string {
  return join(inboxDir(dir), "_rejected");
}
export function statePath(dir: string = dataDir()): string {
  return join(dir, "state.json");
}

// ---------------------------------------------------------------------------
// Minimal .env loader — local-first ergonomics so the CLI just works without
// the user exporting every variable. Already-set process.env values win (shell
// overrides file), and inline `# comments` after an unquoted value are stripped
// (Node's own --env-file does not, and the committed .env uses them).

function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!;
    let value = match[2]!;
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      const hash = value.search(/\s#/); // inline comment starts at whitespace+#
      if (hash !== -1) value = value.slice(0, hash);
      value = value.trim();
    }
    out[key] = value;
  }
  return out;
}

export function loadDotenv(file: string = join(findRepoRoot(), ".env")): void {
  if (!existsSync(file)) return;
  const parsed = parseEnvFile(readFileSync(file, "utf8"));
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadDotenv();

// ---------------------------------------------------------------------------
// Validated env. Behaviour vars get defaults; secrets are optional (a missing
// secret degrades to a data_gap / failed run downstream, never a boot crash).

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(5599),
  BRIEF_TIME: z.string().regex(/^\d{2}:\d{2}$/).default("06:30"),
  TZ: z.string().default("Europe/Berlin"),
  MODEL_DAILY: z.string().default("claude-sonnet-4-6"),
  MODEL_WEEKLY: z.string().default("claude-opus-4-8"),

  // Ceiling for the /usage credit_low (>80%) heuristic. The separate Agent SDK
  // credit pool launches 2026-06-15 (Pro ~$20/mo); until it is activated, usage
  // draws from normal subscription limits, not a hard metered balance (spec 02
  // §8, M2 carry-over). Compared against cumulative total_cost_usd.
  AGENT_SDK_BUDGET_USD: z.coerce.number().positive().default(20),

  HEVY_API_KEY: z.string().optional(),
  HEVY_MCP_URL: z.string().url().optional(),
  HEVY_MCP_AUTH: z.string().optional(), // full Authorization header value, if the MCP needs one
  POLAR_ACCESS_TOKEN: z.string().optional(),
  POLAR_USER_ID: z.string().optional(),

  CLAUDE_CODE_OAUTH_TOKEN: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
});

export type Env = z.infer<typeof EnvSchema>;

export const env: Env = EnvSchema.parse(process.env);

// Spec 02 §4: ANTHROPIC_API_KEY takes precedence over the OAuth token in the
// SDK and bills the API account, not the subscription's Agent SDK credit.
if (env.ANTHROPIC_API_KEY && env.CLAUDE_CODE_OAUTH_TOKEN) {
  console.warn(
    "[env] both ANTHROPIC_API_KEY and CLAUDE_CODE_OAUTH_TOKEN are set — the SDK " +
      "will use ANTHROPIC_API_KEY (API billing), not your subscription's Agent " +
      "SDK credit. Unset ANTHROPIC_API_KEY to use the OAuth token.",
  );
}

// ---------------------------------------------------------------------------

/** Today's date as YYYY-MM-DD in the configured timezone (en-CA = ISO order). */
export function localDate(tz: string = env.TZ, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(now);
}

/** Wall-clock time as zero-padded HH:MM in the configured timezone (24h). */
export function localTime(tz: string = env.TZ, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23", // 00–23, never "24:00", so HH:MM compares lexicographically
  }).formatToParts(now);
  const hh = parts.find((p) => p.type === "hour")?.value ?? "00";
  const mm = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${hh}:${mm}`;
}
