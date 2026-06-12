// Optional live smoke test against the real Hevy + Polar APIs (read-only).
// Skipped unless real credentials are present in the environment:
//   HEVY_API_KEY=... POLAR_ACCESS_TOKEN=... \
//   pnpm --filter @open-coach/server exec vitest run src/connectors/snapshot.live.test.ts
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadAthleteConfig } from "./athleteConfig.js";
import { buildSnapshot, estimateTokens } from "./snapshot.js";

const HAS_KEYS = Boolean(
  process.env.HEVY_API_KEY && process.env.POLAR_ACCESS_TOKEN,
);

// cwd is apps/server under `pnpm --filter`, the repo root otherwise.
const CONFIG_CANDIDATES = [
  "data/athlete.json",
  "../../data/athlete.json",
  "docs/examples/athlete.example.json",
  "../../docs/examples/athlete.example.json",
];

function localToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: process.env.TZ ?? "Europe/Berlin",
  }).format(new Date());
}

describe.skipIf(!HAS_KEYS)("snapshot live smoke", () => {
  it("builds a real snapshot within the token budget", { timeout: 60_000 }, async () => {
    const configPath = CONFIG_CANDIDATES.find((p) => existsSync(p));
    expect(configPath, "no athlete config found").toBeDefined();
    const config = loadAthleteConfig(configPath);

    const date = localToday();
    const snapshot = await buildSnapshot(date, { config });

    const tokens = estimateTokens(snapshot);
    console.log(
      `live snapshot ${date}: ~${tokens} tokens, ` +
        `${snapshot.last7d.workouts.length} workouts, ${snapshot.last7d.runs.length} runs, ` +
        `data_gaps: ${snapshot.data_gaps.length ? snapshot.data_gaps.join(" | ") : "none"}`,
    );

    expect(snapshot.date).toBe(date);
    // Target ≤ ~1,500 (spec 02 §2); 2,500 is the hard budget where truncation kicks in.
    expect(tokens).toBeLessThanOrEqual(2_500);
  });
});
