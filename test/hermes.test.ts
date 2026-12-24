/// <reference types="node" />
// React Native's Hermes has TextEncoder but no TextDecoder, and
// @bufbuild/protobuf needs both: the generated descriptors decode themselves
// when their module loads, so the client used to throw "encoding API missing"
// on import (APL-1180). The package now installs a UTF-8 TextDecoder first.
//
// Nothing is imported statically from src/ or from test/fake.ts (which loads
// protobuf): every import below runs after TextDecoder is removed.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const pk = () => ["geo", "pk", "test".repeat(4)].join("_");
const globals = globalThis as { TextDecoder?: unknown };
const nativeTextDecoder = globals.TextDecoder;

describe("on a runtime without TextDecoder (Hermes)", () => {
  beforeAll(() => {
    delete globals.TextDecoder;
    vi.resetModules();
  });

  afterAll(() => {
    globals.TextDecoder = nativeTextDecoder;
  });

  it("loads, creates a client and autocompletes without the app adding a polyfill", async () => {
    expect(globals.TextDecoder).toBeUndefined();

    const geoJs = await import("../src/index.js");
    const { Utf8TextDecoder } = await import("../src/text-decoder.js");
    expect(globals.TextDecoder).toBe(Utf8TextDecoder);

    const { fakeGeo, place } = await import("./fake.js");
    const geo = fakeGeo((call) => ({ json: { results: [place(`${String(call.body["query"])}, CO`)] } }));
    const client = geoJs.createGeoClient({ key: pk(), appId: "app.trailblaze.mobile", fetch: geo.fetch });

    const res = await client.autocomplete({ query: "Boulder ☕", sessionId: "s1" });
    expect(res.results[0]?.label).toBe("Boulder ☕, CO");

    const labels = await new Promise<string[]>((resolve, reject) => {
      const ac = geoJs.createAutocomplete(client, {
        debounceMs: 0,
        onResults: (places) => {
          if (places.length > 0) resolve(places.map((p) => p.label));
        },
        onError: reject,
      });
      ac.setQuery("Denver");
    });
    expect(labels).toEqual(["Denver, CO"]);
  });
});

describe("on a runtime with its own TextDecoder", () => {
  it("keeps it", async () => {
    expect(globals.TextDecoder).toBe(nativeTextDecoder);
    vi.resetModules();
    await import("../src/index.js");
    expect(globals.TextDecoder).toBe(nativeTextDecoder);
  });
});

describe("package.json", () => {
  it("lists the polyfill as a side effect, so bundlers keep it", async () => {
    const { readFile } = await import("node:fs/promises");
    const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as { sideEffects?: unknown };
    expect(pkg.sideEffects).toEqual(["./dist/polyfill.js"]);
  });
});
