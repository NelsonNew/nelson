// Headless server entry (spec 02 §6–8). Leaves open-coach running as a daemon:
//   - HTTP API (routes/*) — reads render persisted data only (principle #2)
//   - scheduler — boot catch-up + cron + interval, so a missed morning still runs
//   - Cowork inbox watcher — the zero-credit engine
//   - @fastify/static — serves the web PWA (M3) with SPA fallback, when built
// Missing connector keys degrade to data_gaps, never a boot crash (spec 02 §8).
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import fastifyStatic from "@fastify/static";
import {
  archiveDir,
  briefsDir,
  dataDir,
  env,
  failedDir,
  findRepoRoot,
  inboxDir,
  inboxDoneDir,
  inboxRejectedDir,
} from "./config/env.js";
import { buildApp } from "./app.js";
import { startScheduler } from "./scheduler.js";
import { startInbox } from "./inbox.js";

// API path prefixes that must never be swallowed by the SPA fallback.
const API_PREFIXES = ["/api", "/generate", "/usage", "/trends"];

function ensureDataDirs(): void {
  const dir = dataDir();
  for (const d of [
    briefsDir(dir),
    archiveDir(dir),
    failedDir(dir),
    inboxDir(dir),
    inboxDoneDir(dir),
    inboxRejectedDir(dir),
  ]) {
    mkdirSync(d, { recursive: true });
  }
}

// Degrade-not-crash boot warnings. The ANTHROPIC_API_KEY-vs-OAuth precedence
// warning already fires from config/env.ts on import; here we flag missing keys
// that turn into data_gaps or failed runs (spec 02 §8).
function bootWarnings(): void {
  if (!env.CLAUDE_CODE_OAUTH_TOKEN && !env.ANTHROPIC_API_KEY) {
    console.warn(
      "[boot] neither CLAUDE_CODE_OAUTH_TOKEN nor ANTHROPIC_API_KEY is set — SDK " +
        "generation (POST /generate, scheduler) will fail. Use the Cowork inbox or " +
        "`pnpm brief --dry-run` until auth is configured.",
    );
  }
  if (!env.HEVY_API_KEY && !env.HEVY_MCP_URL) {
    console.warn(
      "[boot] no HEVY_API_KEY / HEVY_MCP_URL — Hevy strength data becomes a " +
        "data_gap and no routine is created.",
    );
  }
  if (!env.POLAR_ACCESS_TOKEN) {
    console.warn(
      "[boot] no POLAR_ACCESS_TOKEN — Polar recovery/endurance data becomes a " +
        "data_gap (readiness falls back to yellow).",
    );
  }
}

async function main(): Promise<void> {
  ensureDataDirs();
  bootWarnings();

  const app = buildApp();

  // Serve the web PWA (M3) if built; SPA fallback routes unknown GETs to
  // index.html so client-side routing works, but never API paths.
  const webDist = join(findRepoRoot(), "apps", "web", "dist");
  if (existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist });
    app.setNotFoundHandler((req, reply) => {
      const url = (req.url.split("?")[0] ?? "").replace(/\/+$/, "") || "/";
      const isApi = API_PREFIXES.some((p) => url === p || url.startsWith(`${p}/`));
      if (req.method !== "GET" || isApi) {
        return reply.code(404).send({ error: "not found" });
      }
      return reply.sendFile("index.html");
    });
  } else {
    console.warn(
      `[boot] web build not found at ${webDist} — dashboard not served ` +
        "(build it in M3 with `pnpm --filter @open-coach/web build`).",
    );
  }

  startScheduler();
  startInbox();

  // Local-first, single user (spec 00): bind to loopback. LAN/phone access is an
  // M3 concern (the PWA would need an auth story before binding more widely).
  const host = "127.0.0.1";
  await app.listen({ port: env.PORT, host });
  console.log(`[boot] open-coach server listening on http://${host}:${env.PORT}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
