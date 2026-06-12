import { afterEach, describe, expect, it, vi } from "vitest";
import { HevyStrengthSource } from "./hevy.js";
import { ConnectorError } from "./sources.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// Raw Hevy payload fixtures (shape verified live via MCP).

function rawSet(overrides: Record<string, unknown> = {}) {
  return { type: "normal", weight_kg: 140, reps: 4, rpe: 8, ...overrides };
}

function rawWorkout(overrides: Record<string, unknown> = {}) {
  return {
    id: "wk-1",
    title: "Pull W1 – Kreuzheben",
    start_time: "2026-06-08T16:00:00Z",
    end_time: "2026-06-08T17:10:00Z",
    exercises: [
      { title: "Kreuzheben (Langhantel)", sets: [rawSet()] },
    ],
    ...overrides,
  };
}

function page(workouts: unknown[], pageNum = 1, pageCount = 1) {
  return { page: pageNum, page_count: pageCount, workouts };
}

function source() {
  return new HevyStrengthSource({ apiKey: "test-key", timeZone: "Europe/Berlin" });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("HevyStrengthSource", () => {
  it("sends the api-key header and pages with pageSize=10", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(page([rawWorkout()])));
    vi.stubGlobal("fetch", fetchMock);

    await source().strengthWorkouts("2026-06-01");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.hevyapp.com/v1/workouts?page=1&pageSize=10");
    expect((init.headers as Record<string, string>)["api-key"]).toBe("test-key");
  });

  it("buckets UTC start times into the local timezone (CEST and CET)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(
        page([
          // 22:30 UTC in June = 00:30 next day in Berlin (UTC+2)
          rawWorkout({ start_time: "2026-06-08T22:30:00Z" }),
          // 23:30 UTC in January = 00:30 next day in Berlin (UTC+1)
          rawWorkout({ start_time: "2026-01-15T23:30:00Z" }),
        ]),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const workouts = await source().strengthWorkouts("2026-01-01");
    expect(workouts.map((w) => w.date)).toEqual(["2026-01-16", "2026-06-09"]);
  });

  it("maps sets to the normalized shape, normalizing missing values to null", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(
        page([
          rawWorkout({
            exercises: [
              {
                title: "Klimmzug",
                sets: [
                  rawSet({ type: "warmup", weight_kg: null, reps: 8, rpe: null }),
                  rawSet({ weight_kg: 20, reps: 6 }), // rpe present from fixture
                  { type: "normal" }, // everything absent → nulls
                ],
              },
            ],
          }),
        ]),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const [workout] = await source().strengthWorkouts("2026-06-01");
    expect(workout?.exercises[0]?.sets).toEqual([
      { kind: "warmup", kg: null, reps: 8, rpe: null },
      { kind: "normal", kg: 20, reps: 6, rpe: 8 },
      { kind: "normal", kg: null, reps: null, rpe: null },
    ]);
  });

  it("paginates newest-first and stops once a page reaches past `since`", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          page(
            [
              rawWorkout({ start_time: "2026-06-10T10:00:00Z" }),
              rawWorkout({ start_time: "2026-06-08T10:00:00Z" }),
            ],
            1,
            3,
          ),
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          page(
            [
              rawWorkout({ start_time: "2026-06-06T10:00:00Z" }),
              rawWorkout({ start_time: "2026-05-20T10:00:00Z" }), // older than since
            ],
            2,
            3,
          ),
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const workouts = await source().strengthWorkouts("2026-06-01");

    // Page 3 is never requested: page 2 already contained an older workout.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(workouts.map((w) => w.date)).toEqual([
      "2026-06-06",
      "2026-06-08",
      "2026-06-10",
    ]);
  });

  it("stops at page_count even when everything is recent", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse(page([rawWorkout()], 1, 1)));
    vi.stubGlobal("fetch", fetchMock);

    await source().strengthWorkouts("2026-06-01");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws ConnectorError with status on HTTP errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({}, 401)));

    const err = await source()
      .strengthWorkouts("2026-06-01")
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(ConnectorError);
    expect((err as ConnectorError).status).toBe(401);
    expect((err as ConnectorError).provider).toBe("hevy");
  });

  it("throws ConnectorError when the payload does not match the schema", async () => {
    // A Response body is single-use — build a fresh one per call.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => jsonResponse({ workouts: "nope" })),
    );

    await expect(source().strengthWorkouts("2026-06-01")).rejects.toThrow(
      ConnectorError,
    );
    await expect(source().strengthWorkouts("2026-06-01")).rejects.toThrow(
      /expected shape/,
    );
  });

  it("throws ConnectorError when fetch itself fails (network)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("fetch failed")),
    );

    await expect(source().strengthWorkouts("2026-06-01")).rejects.toThrow(
      /hevy request failed/,
    );
  });
});
