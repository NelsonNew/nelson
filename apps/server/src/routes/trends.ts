// GET /trends?metric=&days= — a metric's recent time series for the dashboard
// charts. Pure SQL over the flattened metrics table (queries.trends) — no clock,
// no model (principle #2). days defaults to 30 and is clamped to a sane range.
import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app.js";
import { trends } from "../store/queries.js";

export function registerTrendsRoutes(app: FastifyInstance, deps: AppDeps): void {
  app.get("/trends", async (req, reply) => {
    const { metric, days: daysRaw } = req.query as { metric?: string; days?: string };
    if (!metric) {
      return reply.code(400).send({ error: "missing required query param: metric" });
    }
    const parsed = daysRaw === undefined ? 30 : Number.parseInt(daysRaw, 10);
    const days = Number.isFinite(parsed) ? Math.max(1, Math.min(3650, parsed)) : 30;
    return { metric, days, points: trends(deps.db, metric, days) };
  });
}
