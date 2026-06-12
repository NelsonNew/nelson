import { afterEach, describe, expect, it, vi } from "vitest";
import { PolarRecoverySource } from "./polar.js";
import { ConnectorError } from "./sources.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function emptyResponse(status: number): Response {
  return new Response(null, { status });
}

// Raw AccessLink payload fixtures (shapes verified live via MCP; note the
// kebab-case keys inside training_load_pro).

function rawExercise(overrides: Record<string, unknown> = {}) {
  return {
    id: "ex-1",
    start_time: "2026-06-10T18:04:33", // local time, no offset suffix
    start_time_utc_offset: 120,
    sport: "RUNNING",
    distance: 8040,
    heart_rate: { average: 142, maximum: 161 },
    training_load_pro: {
      "cardio-load": 62.3,
      "muscle-load": 38.6,
      "muscle-load-interpretation": "MEDIUM",
    },
    ...overrides,
  };
}

function source() {
  return new PolarRecoverySource({ accessToken: "test-token" });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PolarRecoverySource.enduranceSessions", () => {
  it("sends the bearer token", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);

    await source().enduranceSessions("2026-06-01");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://www.polaraccesslink.com/v3/exercises");
    expect((init.headers as Record<string, string>)["authorization"]).toBe(
      "Bearer test-token",
    );
  });

  it("keeps only RUNNING, converts m→km, and reads the kebab-case load keys", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse([
          rawExercise(),
          rawExercise({ sport: "STRENGTH_TRAINING", start_time: "2026-06-09T10:00:00" }),
        ]),
      ),
    );

    const sessions = await source().enduranceSessions("2026-06-01");
    expect(sessions).toEqual([
      {
        date: "2026-06-10",
        km: 8.04,
        avg_hr: 142,
        cardio_load: 62.3,
        muscle_load: 38.6,
        muscle_load_text: "MEDIUM",
      },
    ]);
  });

  it("normalizes muscle-load -1 (not available on this device) to null", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse([
          rawExercise({
            training_load_pro: { "cardio-load": 50, "muscle-load": -1 },
          }),
        ]),
      ),
    );

    const [session] = await source().enduranceSessions("2026-06-01");
    expect(session?.muscle_load).toBeNull();
    expect(session?.muscle_load_text).toBeNull();
  });

  it("tolerates missing heart_rate / training_load_pro and filters by since", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse([
          rawExercise({
            start_time: "2026-05-20T08:00:00", // before since → dropped
          }),
          rawExercise({
            start_time: "2026-06-08T08:00:00",
            heart_rate: undefined,
            training_load_pro: undefined,
          }),
        ]),
      ),
    );

    const sessions = await source().enduranceSessions("2026-06-01");
    expect(sessions).toEqual([
      {
        date: "2026-06-08",
        km: 8.04,
        avg_hr: null,
        cardio_load: null,
        muscle_load: null,
        muscle_load_text: null,
      },
    ]);
  });

  it("returns [] on 204 No Content", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(emptyResponse(204)));
    expect(await source().enduranceSessions("2026-06-01")).toEqual([]);
  });
});

describe("PolarRecoverySource.sleepNights", () => {
  it("sums the sleep stages into sleep_h and filters by since", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          nights: [
            {
              date: "2026-06-12",
              light_sleep: 14400, // 4h
              deep_sleep: 5400, // 1.5h
              rem_sleep: 6300, // 1.75h
              unrecognized_sleep_time: 900, // 0.25h
            },
            { date: "2026-05-01", light_sleep: 10000 },
          ],
        }),
      ),
    );

    const nights = await source().sleepNights("2026-06-01");
    expect(nights).toEqual([{ date: "2026-06-12", sleep_h: 7.5 }]);
  });
});

describe("PolarRecoverySource.recharges", () => {
  it("maps the numeric 1–6 status to text and passes HRV / nightly HR through", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          recharges: [
            {
              date: "2026-06-10",
              nightly_recharge_status: 1,
              ans_charge: -3.2,
              heart_rate_avg: 55,
              heart_rate_variability_avg: 41,
            },
            {
              date: "2026-06-11",
              nightly_recharge_status: 3,
              ans_charge: -0.4,
              heart_rate_avg: 52,
              heart_rate_variability_avg: 49,
            },
            {
              date: "2026-06-12",
              nightly_recharge_status: 6,
              ans_charge: 1.8,
              heart_rate_avg: 48,
              heart_rate_variability_avg: 62,
            },
          ],
        }),
      ),
    );

    const readings = await source().recharges("2026-06-01");
    expect(readings.map((r) => r.status_text)).toEqual([
      "VERY_POOR",
      "COMPROMISED",
      "VERY_GOOD",
    ]);
    expect(readings[2]).toEqual({
      date: "2026-06-12",
      status_text: "VERY_GOOD",
      ans_charge: 1.8,
      hrv_avg_ms: 62,
      nightly_hr_avg: 48,
    });
  });

  it("maps missing or out-of-range status to null", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          recharges: [
            { date: "2026-06-12", nightly_recharge_status: 9 },
            { date: "2026-06-11" },
          ],
        }),
      ),
    );

    const readings = await source().recharges("2026-06-01");
    expect(readings.map((r) => r.status_text)).toEqual([null, null]);
  });
});

describe("PolarRecoverySource.dailyLoad", () => {
  // The single-date endpoint returns an ARRAY of day entries (verified live).
  function rawCardioLoad(overrides: Record<string, unknown> = {}) {
    return {
      date: "2026-06-12",
      cardio_load_level: { very_low: 0, low: 19.7, medium: 29.5, high: 49.2 },
      cardio_load: 71.2,
      strain: 35.4,
      tolerance: 30.1,
      cardio_load_ratio: 1.18,
      cardio_load_status: "PRODUCTIVE",
      ...overrides,
    };
  }

  it("maps strain→acute and tolerance→chronic (Polar's ACWR fields)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse([rawCardioLoad()]));
    vi.stubGlobal("fetch", fetchMock);

    const load = await source().dailyLoad("2026-06-12");
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://www.polaraccesslink.com/v3/users/cardio-load/2026-06-12",
    );
    expect(load).toEqual({
      acute: 35.4,
      chronic: 30.1,
      ratio: 1.18,
      status: "PRODUCTIVE",
    });
  });

  it("picks the entry matching the requested date when several come back", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse([
          rawCardioLoad({ date: "2026-06-11", cardio_load_status: "OVERREACHING" }),
          rawCardioLoad({ date: "2026-06-12" }),
        ]),
      ),
    );

    const load = await source().dailyLoad("2026-06-12");
    expect(load?.status).toBe("PRODUCTIVE");
  });

  it("returns null on 404 or an empty array (no data for that date)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(emptyResponse(404)));
    expect(await source().dailyLoad("2026-06-12")).toBeNull();

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse([])));
    expect(await source().dailyLoad("2026-06-12")).toBeNull();
  });
});

describe("PolarRecoverySource.dailyActivity", () => {
  it("maps steps and active_calories→active_kcal", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ date: "2026-06-11", steps: 8456, active_calories: 523, calories: 2410 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const activity = await source().dailyActivity("2026-06-11");
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://www.polaraccesslink.com/v3/users/activities/2026-06-11",
    );
    expect(activity).toEqual({ steps: 8456, active_kcal: 523 });
  });

  it("returns null on 204", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(emptyResponse(204)));
    expect(await source().dailyActivity("2026-06-11")).toBeNull();
  });
});

describe("PolarRecoverySource error handling", () => {
  it("throws ConnectorError with status on HTTP errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({}, 503)));

    const err = await source()
      .sleepNights("2026-06-01")
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(ConnectorError);
    expect((err as ConnectorError).status).toBe(503);
    expect((err as ConnectorError).provider).toBe("polar");
  });

  it("throws ConnectorError when the payload does not match the schema", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ nights: [{ date: 42 }] })),
    );

    await expect(source().sleepNights("2026-06-01")).rejects.toThrow(
      ConnectorError,
    );
  });
});
