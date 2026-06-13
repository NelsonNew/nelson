// GET /usage — cumulative Agent SDK usage + cost for the dashboard credit gauge.
// total_cost_usd (state.usage.cost_usd) is the authoritative gauge value; token
// counts are cache-skewed under subscription OAuth auth, so they are reported but
// not used for the credit_low heuristic. credit_low fires at >80% of the
// configured AGENT_SDK_BUDGET_USD (spec 02 §8, M2 carry-over).
import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../app.js";
import { readState } from "../state.js";

export function registerUsageRoutes(app: FastifyInstance, deps: AppDeps): void {
  app.get("/usage", async () => {
    const { usage, lastError } = readState({ dir: deps.dir });
    const budgetUsd = deps.budgetUsd;
    const fraction = budgetUsd > 0 ? usage.cost_usd / budgetUsd : 0;

    return {
      usage,
      budget_usd: budgetUsd,
      fraction,
      credit_low: fraction > 0.8,
      // The separate Agent SDK credit pool launched 2026-06-15; until it is
      // activated for this subscription, usage draws from normal subscription
      // limits, not a hard metered balance — so this is a budget estimate, not
      // a billed balance. Cost is the authoritative signal; tokens are
      // cache-skewed.
      note:
        "Schätzung gegen AGENT_SDK_BUDGET_USD, kein abgerechnetes Guthaben. " +
        "Kosten sind maßgeblich; Token-Zahlen sind durch Prompt-Caching verzerrt.",
      last_error: lastError,
    };
  });
}
