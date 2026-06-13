// GET /api/brief?date= — the day's brief (latest when date is omitted), plus the
// last-error state so the dashboard can show a failed run alongside (or instead
// of) a brief. 404 when no brief matches, still carrying lastError.
// GET /api/briefs — the list of dates that have a persisted brief.
// Pure reads of persisted data — no model call (principle #2).
import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app.js";
import { getBrief, getLatestBrief, listBriefDates } from "../store/queries.js";
import { readState } from "../state.js";

export function registerBriefRoutes(app: FastifyInstance, deps: AppDeps): void {
  app.get("/api/brief", async (req, reply) => {
    const { date } = req.query as { date?: string };
    const brief = date ? getBrief(deps.db, date) : getLatestBrief(deps.db);
    const { lastError } = readState({ dir: deps.dir });

    if (!brief) {
      return reply.code(404).send({
        brief: null,
        lastError,
        error: date ? `no brief for ${date}` : "no briefs yet",
      });
    }
    return { brief, lastError };
  });

  app.get("/api/briefs", async () => {
    return { dates: listBriefDates(deps.db) };
  });
}
