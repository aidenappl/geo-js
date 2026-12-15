import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAutocomplete, createGeoClient, GeoQuotaError, GeoRateLimitError, newSessionId, type GeoError, type Place } from "../src/index.js";
import { fakeGeo, place, waitAborted, type Call, type Reply } from "./fake.js";

const pk = () => ["geo", "pk", "test".repeat(4)].join("_");

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(handler: (call: Call) => Reply | Promise<Reply>, opts: { minChars?: number; debounceMs?: number } = {}) {
  const geo = fakeGeo(handler);
  const client = createGeoClient({ key: pk(), fetch: geo.fetch });
  const results: { query: string; labels: string[] }[] = [];
  const errors: GeoError[] = [];
  const loading: boolean[] = [];
  const ac = createAutocomplete(client, {
    ...opts,
    countries: ["US"],
    onResults: (r: Place[], ctx) => results.push({ query: ctx.query, labels: r.map((p) => p.label) }),
    onError: (e) => errors.push(e),
    onLoading: (l) => loading.push(l),
  });
  return { geo, ac, results, errors, loading };
}

const echo = (call: Call): Reply => ({ json: { results: [place(`${String(call.body["query"])}!`)] } });

describe("createAutocomplete", () => {
  it("debounces keystrokes into one request", async () => {
    const { geo, ac, results } = setup(echo);
    for (const q of ["den", "denv", "denve", "denver"]) {
      ac.setQuery(q);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(geo.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(250);
    expect(geo.calls).toHaveLength(1);
    expect(geo.calls[0]!.body).toMatchObject({ query: "denver", countries: ["US"] });
    expect(results).toEqual([{ query: "denver", labels: ["denver!"] }]);
  });

  it("does not search below minChars, and clears results", async () => {
    const { geo, ac, results } = setup(echo, { minChars: 4 });
    ac.setQuery("  bo ");
    ac.setQuery("bou");
    await vi.advanceTimersByTimeAsync(1000);
    expect(geo.calls).toHaveLength(0);
    expect(results).toEqual([{ query: "bo", labels: [] }]);
  });

  it("aborts the stale request and drops its answer", async () => {
    const { geo, ac, results } = setup((call) => (call.body["query"] === "bould" ? waitAborted(call) : echo(call)));
    ac.setQuery("bould");
    await vi.advanceTimersByTimeAsync(250);
    expect(geo.calls).toHaveLength(1);
    ac.setQuery("boulder");
    await vi.advanceTimersByTimeAsync(250);
    expect(geo.calls[0]!.signal?.aborted).toBe(true);
    expect(results).toEqual([{ query: "boulder", labels: ["boulder!"] }]);
  });

  it("keeps one session id per search and starts a new one after endSession", async () => {
    const { geo, ac } = setup(echo);
    ac.setQuery("aus");
    await vi.advanceTimersByTimeAsync(250);
    ac.setQuery("austin");
    await vi.advanceTimersByTimeAsync(250);
    const first = ac.sessionId;
    ac.endSession();
    ac.setQuery("dallas");
    await vi.advanceTimersByTimeAsync(250);
    const ids = geo.calls.map((c) => c.body["sessionId"]);
    expect(ids).toEqual([first, first, ac.sessionId]);
    expect(ac.sessionId).not.toBe(first);
  });

  it("does not repeat a query it already answered", async () => {
    const { geo, ac } = setup(echo);
    ac.setQuery("denver");
    await vi.advanceTimersByTimeAsync(250);
    ac.setQuery("denver ");
    await vi.advanceTimersByTimeAsync(250);
    expect(geo.calls).toHaveLength(1);
  });

  it("backs off on a rate limit and then runs the newest query by itself", async () => {
    let limited = true;
    const { geo, ac, errors, results } = setup((call) => {
      if (limited) {
        limited = false;
        return {
          status: 429,
          error: { code: "resource_exhausted", message: "slow", info: { reason: "RATE_LIMITED", metadata: { scope: "key", retry_after_ms: "3000" } } },
        };
      }
      return echo(call);
    });
    ac.setQuery("seattle");
    await vi.advanceTimersByTimeAsync(250);
    expect(errors[0]).toBeInstanceOf(GeoRateLimitError);
    ac.setQuery("seattle wa");
    await vi.advanceTimersByTimeAsync(1000);
    expect(geo.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2500);
    expect(geo.calls).toHaveLength(2);
    expect(results.at(-1)).toEqual({ query: "seattle wa", labels: ["seattle wa!"] });
  });

  it("stops searching once the quota is spent, without retrying", async () => {
    const { geo, ac, errors } = setup(() => ({
      status: 429,
      error: {
        code: "resource_exhausted",
        message: "cap",
        info: { reason: "QUOTA_EXHAUSTED", metadata: { period: "daily", resets_at: new Date(Date.now() + 3_600_000).toISOString() } },
      },
    }));
    ac.setQuery("portland");
    await vi.advanceTimersByTimeAsync(250);
    ac.setQuery("portland or");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(geo.calls).toHaveLength(1);
    expect(errors).toHaveLength(2);
    expect(errors.every((e) => e instanceof GeoQuotaError)).toBe(true);
  });

  it("reports loading and stops after dispose", async () => {
    const { geo, ac, loading } = setup(echo);
    ac.setQuery("miami");
    await vi.advanceTimersByTimeAsync(250);
    expect(loading).toEqual([true, false]);
    ac.dispose();
    ac.setQuery("miami beach");
    await vi.advanceTimersByTimeAsync(1000);
    expect(geo.calls).toHaveLength(1);
  });
});

describe("newSessionId", () => {
  it("is a UUID v4, with or without crypto", () => {
    const re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(newSessionId()).toMatch(re);
    const saved = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
    try {
      expect(newSessionId()).toMatch(re);
    } finally {
      Object.defineProperty(globalThis, "crypto", { value: saved, configurable: true });
    }
  });
});
