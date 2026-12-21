import { describe, expect, it } from "vitest";

import {
  APP_ID_HEADER,
  approximateLocation,
  createGeoClient,
  GeoAuthError,
  GeoError,
  GeoInvalidQueryError,
  GeoQuotaError,
  GeoRateLimitError,
  KEY_HEADER,
  Source,
} from "../src/index.js";
import { fakeGeo, place, type Reply } from "./fake.js";

// Test credentials are assembled at runtime so no literal looks like a key.
const pk = () => ["geo", "pk", "test".repeat(4)].join("_");
const ft = (n: number) => ["geo", "ft", `tok${n}`].join("_");

describe("createGeoClient", () => {
  it("sends X-Geo-Key and X-Geo-App-Id on every call", async () => {
    const geo = fakeGeo(() => ({ json: { results: [place("Boulder, CO")] } }));
    const client = createGeoClient({ key: pk(), appId: "app.trailblaze.mobile", fetch: geo.fetch, baseUrl: "https://geo.test/" });
    const res = await client.autocomplete({ query: "boul", sessionId: "s1" });
    expect(res.results[0]?.label).toBe("Boulder, CO");
    const call = geo.calls[0]!;
    expect(call.url).toBe("https://geo.test/geo.v1.GeocodeService/Autocomplete");
    expect(call.headers.get(KEY_HEADER)).toBe(pk());
    expect(call.headers.get(APP_ID_HEADER)).toBe("app.trailblaze.mobile");
    expect(call.body).toMatchObject({ query: "boul", sessionId: "s1" });
  });

  it("decodes the address sources and house_number_not_found (APL-794)", async () => {
    const geo = fakeGeo(() => ({
      json: {
        results: [{ ...place("1600 Pearl St, Boulder, CO"), source: "SOURCE_TIGER" }],
        info: { houseNumberNotFound: true },
      },
    }));
    const res = await createGeoClient({ key: pk(), fetch: geo.fetch }).forward({ query: "1600 pearl st boulder" });
    expect(res.results[0]?.source).toBe(Source.TIGER);
    expect(res.info?.houseNumberNotFound).toBe(true);
    expect(Source.OPENADDRESSES).toBe(9);
    expect(Source.ADDRESSES).toBe(11);
  });

  it("omits X-Geo-App-Id without appId", async () => {
    const geo = fakeGeo(() => ({ json: {} }));
    await createGeoClient({ key: pk(), fetch: geo.fetch }).forward({ query: "x" });
    expect(geo.calls[0]!.headers.has(APP_ID_HEADER)).toBe(false);
    expect(geo.calls[0]!.url).toBe("https://geo-api.appleby.cloud/geo.v1.GeocodeService/Forward");
  });

  it("refuses secret keys and missing credentials", () => {
    expect(() => createGeoClient({ key: ["geo", "sk", "x"].join("_") })).toThrow(/secret/);
    expect(() => createGeoClient({})).toThrow(/geo_pk_ key or getToken/);
    expect(() => createGeoClient({ key: pk(), getToken: () => ft(1) })).toThrow(/not both/);
  });

  it("calls ip/me", async () => {
    const geo = fakeGeo(() => ({ json: { location: { ip: "203.0.113.9", found: true, position: { lat: 40, lng: -105 } } } }));
    const client = createGeoClient({ key: pk(), fetch: geo.fetch });
    const res = await client.ipMe({ language: "en" });
    expect(res.location?.position?.lat).toBe(40);
    expect(geo.calls[0]!.url).toMatch(/geo\.v1\.IpService\/LookupMe$/);
    expect(geo.calls[0]!.body).toEqual({ language: "en" });
  });

  it("approximateLocation looks up once and swallows failures", async () => {
    let fail = true;
    const geo = fakeGeo(() =>
      fail
        ? { status: 503, error: { code: "unavailable", message: "down" } }
        : { json: { location: { found: true, position: { lat: 1, lng: 2 } } } },
    );
    const client = createGeoClient({ key: pk(), fetch: geo.fetch });
    expect(await approximateLocation(client)).toBeUndefined();
    fail = false;
    const [a, b] = await Promise.all([approximateLocation(client), approximateLocation(client)]);
    expect(a?.position?.lng).toBe(2);
    expect(b).toBe(a);
    await approximateLocation(client);
    expect(geo.calls).toHaveLength(2);
  });
});

describe("frontend tokens", () => {
  it("fetches a token lazily and refreshes it once on KEY_EXPIRED", async () => {
    let minted = 0;
    const geo = fakeGeo((call): Reply =>
      call.headers.get(KEY_HEADER) === ft(1)
        ? { status: 401, error: { code: "unauthenticated", message: "expired", info: { reason: "KEY_EXPIRED" } } }
        : { json: { results: [] } },
    );
    const client = createGeoClient({ getToken: async () => ft(++minted), fetch: geo.fetch });
    expect(minted).toBe(0);
    await Promise.all([client.forward({ query: "a" }), client.forward({ query: "b" }), client.forward({ query: "c" })]);
    // One expired token, refreshed once for all three calls.
    expect(minted).toBe(2);
    expect(geo.calls.map((c) => c.headers.get(KEY_HEADER)).filter((k) => k === ft(2))).toHaveLength(3);
  });

  it("does not loop when the fresh token is refused too", async () => {
    let minted = 0;
    const geo = fakeGeo(() => ({ status: 401, error: { code: "unauthenticated", message: "expired", info: { reason: "KEY_EXPIRED" } } }));
    const client = createGeoClient({ getToken: () => ft(++minted), fetch: geo.fetch });
    await expect(client.forward({ query: "a" })).rejects.toBeInstanceOf(GeoAuthError);
    expect(geo.calls).toHaveLength(2);
  });

  it("asks again after getToken fails", async () => {
    let n = 0;
    const geo = fakeGeo(() => ({ json: {} }));
    const client = createGeoClient({
      getToken: () => {
        if (++n === 1) throw new Error("backend down");
        return ft(n);
      },
      fetch: geo.fetch,
    });
    await expect(client.forward({ query: "a" })).rejects.toThrow(/backend down/);
    await client.forward({ query: "a" });
    expect(geo.calls[0]!.headers.get(KEY_HEADER)).toBe(ft(2));
  });
});

describe("errors", () => {
  const call = async (reply: Reply) => {
    const geo = fakeGeo(() => reply);
    try {
      await createGeoClient({ key: pk(), fetch: geo.fetch }).forward({ query: "x" });
    } catch (e) {
      return e;
    }
    throw new Error("expected a failure");
  };

  it("RATE_LIMITED is a GeoRateLimitError with retryAfterMs and scope", async () => {
    const e = await call({
      status: 429,
      headers: { "retry-after": "2" },
      error: { code: "resource_exhausted", message: "slow down", info: { reason: "RATE_LIMITED", metadata: { scope: "ip", retry_after_ms: "1500" } } },
    });
    expect(e).toBeInstanceOf(GeoRateLimitError);
    const r = e as GeoRateLimitError;
    expect(r.retryAfterMs).toBe(1500);
    expect(r.scope).toBe("ip");
    expect(r.reason).toBe("RATE_LIMITED");
  });

  it("a bare 429 falls back to Retry-After", async () => {
    const e = await call({ status: 429, headers: { "retry-after": "3" }, error: { code: "resource_exhausted", message: "cf" } });
    expect(e).toBeInstanceOf(GeoRateLimitError);
    expect((e as GeoRateLimitError).retryAfterMs).toBe(3000);
    expect((e as GeoRateLimitError).reason).toBeUndefined();
  });

  it("IP_BLOCKED is a rate limit", async () => {
    const e = await call({
      status: 429,
      error: { code: "resource_exhausted", message: "blocked", info: { reason: "IP_BLOCKED", metadata: { retry_after_ms: "60000" } } },
    });
    expect(e).toBeInstanceOf(GeoRateLimitError);
    expect((e as GeoRateLimitError).retryAfterMs).toBe(60000);
  });

  it("QUOTA_EXHAUSTED is a GeoQuotaError with period and resetsAt", async () => {
    const e = await call({
      status: 429,
      error: {
        code: "resource_exhausted",
        message: "cap",
        info: { reason: "QUOTA_EXHAUSTED", metadata: { period: "monthly", resets_at: "2027-01-01T00:00:00Z" } },
      },
    });
    expect(e).toBeInstanceOf(GeoQuotaError);
    const q = e as GeoQuotaError;
    expect(q.period).toBe("monthly");
    expect(q.resetsAt?.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(e).not.toBeInstanceOf(GeoRateLimitError);
  });

  it.each(["KEY_INVALID", "ORIGIN_NOT_ALLOWED", "APP_ID_NOT_ALLOWED", "ENDPOINT_NOT_ALLOWED", "SECRET_KEY_IN_BROWSER"])(
    "%s is a GeoAuthError",
    async (reason) => {
      const e = await call({ status: 403, error: { code: "permission_denied", message: "no", info: { reason } } });
      expect(e).toBeInstanceOf(GeoAuthError);
      expect((e as GeoAuthError).reason).toBe(reason);
    },
  );

  it("INVALID_QUERY names the field", async () => {
    const e = await call({
      status: 400,
      error: { code: "invalid_argument", message: "too long", info: { reason: "INVALID_QUERY", metadata: { field: "query" } } },
    });
    expect(e).toBeInstanceOf(GeoInvalidQueryError);
    expect((e as GeoInvalidQueryError).field).toBe("query");
  });

  it("ignores ErrorInfo from another domain", async () => {
    const e = await call({
      status: 403,
      error: { code: "permission_denied", message: "no", info: { reason: "QUOTA_EXHAUSTED", domain: "example.com" } },
    });
    expect(e).toBeInstanceOf(GeoAuthError);
    expect((e as GeoError).reason).toBeUndefined();
  });
});
