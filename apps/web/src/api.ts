// Typed fetch wrappers over the M2 HTTP API (apps/server/src/routes/*). Paths
// are same-origin: Vite proxies them to the server in dev (vite.config.ts), and
// in prod the server serves this app from its own origin. These only read or
// trigger persisted-data endpoints — the dashboard never calls the model
// itself (spec 00, principle 2); generation goes through POST /generate.
import type {
  BriefResponse,
  GenerateResponse,
  TrendsResponse,
  UsageResponse,
} from "./types";

async function asJson<T>(res: Response): Promise<T> {
  // /api/brief answers 404 with a useful body (brief null + lastError), so we
  // parse the JSON regardless of status; a non-JSON body (e.g. a proxy error)
  // throws here and surfaces as a load error in App.
  return (await res.json()) as T;
}

/** Latest persisted brief (+ lastError). */
export function getLatestBrief(): Promise<BriefResponse> {
  return fetch("/api/brief").then(asJson<BriefResponse>);
}

/** A specific day's brief (+ lastError). */
export function getBrief(date: string): Promise<BriefResponse> {
  return fetch(`/api/brief?date=${encodeURIComponent(date)}`).then(
    asJson<BriefResponse>,
  );
}

/** Trigger a run (retry button / manual). Blocks until the engine returns. */
export function generate(
  opts: { date?: string; force?: boolean } = {},
): Promise<GenerateResponse> {
  return fetch("/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(opts),
  }).then(asJson<GenerateResponse>);
}

/** Cumulative Agent SDK usage for the credit gauge. */
export function getUsage(): Promise<UsageResponse> {
  return fetch("/usage").then(asJson<UsageResponse>);
}

/** A metric's recent time series (oldest-first) for trend charts. */
export function getTrends(metric: string, days = 30): Promise<TrendsResponse> {
  return fetch(
    `/trends?metric=${encodeURIComponent(metric)}&days=${days}`,
  ).then(asJson<TrendsResponse>);
}
