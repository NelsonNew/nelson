// POST /deepdive { date, section, force? } — the on-click drill-down trigger.
// The ONLY other model-touching endpoint besides /generate: it generates a
// section deep-dive (or returns the cached one) and persists the prose, so
// repeat views cost nothing. Records the run's spend so the credit gauge moves.
//   ok     → 200 { status:"ok", section, text, cached, generated_at }
//   bad    → 400 (invalid date / section)
//   failed → 500 { status:"failed", error }  (no brief, empty response, throw)
//
// GET /deepdive?date= — the cached deep-dives for a date (pure read of persisted
// data, no model). Lets the dashboard pre-expand already-generated sections.
import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app.js";
import { isDeepDiveSection } from "../agent/runDeepDive.js";
import { listDeepDiveSections } from "../store/queries.js";
import { recordRun } from "../state.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function registerDeepDiveRoutes(app: FastifyInstance, deps: AppDeps): void {
  app.post("/deepdive", async (req, reply) => {
    const body = (req.body ?? {}) as { date?: string; section?: string; force?: boolean };
    if (!body.date || !DATE_RE.test(body.date)) {
      return reply.code(400).send({ status: "failed", error: "invalid or missing date" });
    }
    if (!isDeepDiveSection(body.section)) {
      return reply.code(400).send({ status: "failed", error: "invalid or missing section" });
    }
    const { date, section } = body;
    const force = body.force === true;

    let result;
    try {
      result = await deps.runDeepDive({ date, section, force });
    } catch (err) {
      // A throw (snapshot/config/prompt error) — surface it for the UI.
      const message = err instanceof Error ? err.message : String(err);
      return reply.code(500).send({ status: "failed", error: message });
    }

    if (result.status === "failed") {
      return reply.code(500).send({ status: "failed", error: result.error });
    }

    // A real generation spent credit — accumulate it so the CreditGauge updates.
    // A cache hit carries ZERO_USAGE, so this is a harmless no-op then.
    recordRun({ usage: result.usage }, { dir: deps.dir, now: deps.now });

    return {
      status: "ok",
      section,
      text: result.text,
      cached: result.cached,
      generated_at: result.generated_at,
    };
  });

  app.get("/deepdive", async (req, reply) => {
    const { date } = req.query as { date?: string };
    if (!date || !DATE_RE.test(date)) {
      return reply.code(400).send({ error: "invalid or missing date" });
    }
    const sections = listDeepDiveSections(deps.db, date).map((d) => ({
      section: d.section,
      text: d.text,
      generated_at: d.generated_at,
    }));
    return { date, sections };
  });
}
