import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generate, getBrief, getLatestBrief, getTrends, getUsage } from "./api";

// A fetch stub that records the call and returns a JSON body. We assert on the
// request shape (path / method / body), not on a live server.
function stubFetch(body: unknown) {
  const fn = vi.fn(async () => ({ ok: true, status: 200, json: async () => body }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

describe("api fetch wrappers", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("getLatestBrief reads /api/brief", async () => {
    const body = { brief: null, lastError: null };
    const fn = stubFetch(body);
    await expect(getLatestBrief()).resolves.toEqual(body);
    expect(fn).toHaveBeenCalledWith("/api/brief");
  });

  it("getBrief encodes the date query param", async () => {
    const fn = stubFetch({ brief: null, lastError: null });
    await getBrief("2026-06-13");
    expect(fn).toHaveBeenCalledWith("/api/brief?date=2026-06-13");
  });

  it("generate POSTs JSON options to /generate", async () => {
    const fn = stubFetch({ status: "ok", brief: {} });
    await generate({ date: "2026-06-13", force: true });
    expect(fn).toHaveBeenCalledWith("/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date: "2026-06-13", force: true }),
    });
  });

  it("generate sends an empty body object by default", async () => {
    const fn = stubFetch({ status: "ok", brief: {} });
    await generate();
    expect(fn).toHaveBeenCalledWith("/generate", expect.objectContaining({ body: "{}" }));
  });

  it("getUsage reads /usage", async () => {
    const fn = stubFetch({ usage: {}, credit_low: false });
    await getUsage();
    expect(fn).toHaveBeenCalledWith("/usage");
  });

  it("getTrends builds the metric/days query", async () => {
    const fn = stubFetch({ metric: "readiness", days: 7, points: [] });
    await getTrends("readiness", 7);
    expect(fn).toHaveBeenCalledWith("/trends?metric=readiness&days=7");
  });

  it("getTrends defaults to 30 days", async () => {
    const fn = stubFetch({ metric: "readiness", days: 30, points: [] });
    await getTrends("readiness");
    expect(fn).toHaveBeenCalledWith("/trends?metric=readiness&days=30");
  });
});
