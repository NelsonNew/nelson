// POST /generate { date?, force? } — the retry-button / manual trigger. Runs the
// engine synchronously (simpler than 202 + poll; the request blocks ~seconds —
// revisit if it feels slow, spec 02 open question) and records run state so the
// usage gauge and error banner stay current.
//   ok      → 200 { status:"ok", brief }
//   skipped → 200 { status:"skipped", brief }   (a brief already exists; pass force to redo)
//   failed  → 500 { status:"failed", error }
import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app.js";
import { localDate } from "../config/env.js";
import { getBrief } from "../store/queries.js";
import { recordRun, recordRunResult } from "../state.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function registerGenerateRoutes(app: FastifyInstance, deps: AppDeps): void {
  app.post("/generate", async (req, reply) => {
    const body = (req.body ?? {}) as { date?: string; force?: boolean };
    const date =
      body.date && DATE_RE.test(body.date) ? body.date : localDate(deps.tz, deps.now());
    const force = body.force === true;

    let result;
    try {
      result = await deps.runBrief({ date, force });
    } catch (err) {
      // A throw (snapshot/config error) — record it and surface it for retry.
      const message = err instanceof Error ? err.message : String(err);
      recordRun({ error: { date, message } }, { dir: deps.dir, now: deps.now });
      return reply.code(500).send({ status: "failed", error: message });
    }

    recordRunResult(date, result, { dir: deps.dir, now: deps.now });

    switch (result.status) {
      case "ok":
        return { status: "ok", brief: result.brief };
      case "skipped":
        return { status: "skipped", brief: getBrief(deps.db, date) };
      case "failed":
        return reply
          .code(500)
          .send({ status: "failed", error: `invalid JSON twice — ${result.failedPath}` });
      default:
        return reply
          .code(500)
          .send({ status: "failed", error: `unexpected run status: ${result.status}` });
    }
  });
}
