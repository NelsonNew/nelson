// Build the Fastify app and register the HTTP API. Factored out of index.ts so
// route tests can construct it with injected deps (tmp db/dir, mocked runBrief)
// and exercise handlers via app.inject() — no listen, no scheduler, no inbox.
//
// Read endpoints render persisted data only — they NEVER call the model
// (principle #2). The model is reached solely through POST /generate → runBrief.
import Fastify, { type FastifyInstance } from "fastify";
import { dataDir, env } from "./config/env.js";
import { db as defaultDb, type DB } from "./store/db.js";
import { runBrief, type RunBriefArgs, type RunBriefResult } from "./agent/runBrief.js";
import {
  runDeepDive,
  type RunDeepDiveArgs,
  type RunDeepDiveResult,
} from "./agent/runDeepDive.js";
import { registerBriefRoutes } from "./routes/brief.js";
import { registerGenerateRoutes } from "./routes/generate.js";
import { registerUsageRoutes } from "./routes/usage.js";
import { registerTrendsRoutes } from "./routes/trends.js";
import { registerDeepDiveRoutes } from "./routes/deepdive.js";

export type AppDeps = {
  db: DB;
  dir: string; // data dir — state.json lives here
  tz: string;
  budgetUsd: number;
  now: () => Date;
  runBrief: (args: RunBriefArgs) => Promise<RunBriefResult>;
  runDeepDive: (args: RunDeepDiveArgs) => Promise<RunDeepDiveResult>;
};

export function defaultAppDeps(): AppDeps {
  return {
    db: defaultDb(),
    dir: dataDir(),
    tz: env.TZ,
    budgetUsd: env.AGENT_SDK_BUDGET_USD,
    now: () => new Date(),
    runBrief: (args) => runBrief(args),
    runDeepDive: (args) => runDeepDive(args),
  };
}

export function buildApp(deps: AppDeps = defaultAppDeps()): FastifyInstance {
  const app = Fastify({ logger: false });

  // Tolerate curl's default `-d '{}'` (application/x-www-form-urlencoded) and
  // empty bodies so `POST /generate` works without an explicit Content-Type.
  // (text/plain already has a built-in parser; only urlencoded is missing.)
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_req, body, done) => {
      const s = (body as string).trim();
      if (s === "") return done(null, {});
      try {
        done(null, JSON.parse(s));
      } catch {
        done(null, {}); // a real form body → treat as no options
      }
    },
  );

  registerBriefRoutes(app, deps);
  registerGenerateRoutes(app, deps);
  registerUsageRoutes(app, deps);
  registerTrendsRoutes(app, deps);
  registerDeepDiveRoutes(app, deps);
  return app;
}
