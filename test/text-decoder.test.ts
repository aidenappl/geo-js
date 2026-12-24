// The UTF-8 TextDecoder geo-js installs on Hermes (APL-1180), checked against
// Node's own TextDecoder: same output, and in fatal mode a TypeError exactly
// where Node throws.
import { describe, expect, it } from "vitest";

import { Utf8TextDecoder } from "../src/text-decoder.js";

type Options = { fatal?: boolean; ignoreBOM?: boolean };
const MODES: Options[] = [{}, { ignoreBOM: true }, { fatal: true }, { fatal: true, ignoreBOM: true }];

function decodeWith(make: () => { decode(b: Uint8Array): string }, bytes: Uint8Array): { text?: string; error?: string } {
  try {
    return { text: make().decode(bytes) };
  } catch (e) {
    return { error: (e as Error).constructor.name };
  }
}

/** The cases where the polyfill and Node disagree; [] when they all agree. */
function mismatches(cases: Iterable<Uint8Array>, opts: Options, limit = 5): string[] {
  const native = new TextDecoder("utf-8", opts);
  const ours = new Utf8TextDecoder("utf-8", opts);
  const out: string[] = [];
  for (const bytes of cases) {
    const want = decodeWith(() => native, bytes);
    const got = decodeWith(() => ours, bytes);
    if (want.text !== got.text || want.error !== got.error) {
      out.push(`${JSON.stringify(opts)} [${[...bytes].map((b) => b.toString(16)).join(" ")}]: want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
      if (out.length >= limit) break;
    }
  }
  return out;
}

function* everyPair(): Generator<Uint8Array> {
  for (let a = 0; a < 256; a++) for (let b = 0; b < 256; b++) yield Uint8Array.of(a, b);
}

// Lead bytes against the bytes either side of every range boundary.
const EDGES = [0x00, 0x41, 0x7f, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbf, 0xc0, 0xc1, 0xc2, 0xdf, 0xe0, 0xed, 0xef, 0xf0, 0xf4, 0xf5, 0xff];
function* leadsAgainstEdges(): Generator<Uint8Array> {
  for (let a = 0x80; a < 256; a++)
    for (const b of EDGES)
      for (const c of EDGES) {
        yield Uint8Array.of(a, b, c);
        if (a >= 0xf0) for (const d of EDGES) yield Uint8Array.of(a, b, c, d);
      }
}

// Deterministic random byte strings that are mostly near-valid UTF-8.
function* randomCases(count: number): Generator<Uint8Array> {
  let seed = 0x1180;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  for (let n = 0; n < count; n++) {
    const len = 1 + (next() % 16);
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      const r = next();
      bytes[i] = r % 3 === 0 ? 0x80 | ((r >>> 8) & 0x3f) : EDGES[(r >>> 8) % EDGES.length]! ^ ((r >>> 16) & 1);
    }
    yield bytes;
  }
}

describe("Utf8TextDecoder vs Node's TextDecoder", () => {
  it.each(MODES)("agrees on every two-byte input %j", (opts) => {
    expect(mismatches(everyPair(), opts)).toEqual([]);
  }, 30_000);

  it.each(MODES)("agrees on three- and four-byte sequences around every boundary %j", (opts) => {
    expect(mismatches(leadsAgainstEdges(), opts)).toEqual([]);
  }, 30_000);

  it.each(MODES)("agrees on 100k random, mostly near-valid inputs %j", (opts) => {
    expect(mismatches(randomCases(100_000), opts)).toEqual([]);
  }, 30_000);

  it("decodes valid text of every width, including astral characters and a BOM", () => {
    const text = "\uFEFFa é ☕ 日本 𝄞 🧭 \u0000 end";
    const bytes = new TextEncoder().encode(text);
    expect(new Utf8TextDecoder().decode(bytes)).toBe(new TextDecoder().decode(bytes));
    expect(new Utf8TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)).toBe(text);
    expect(new Utf8TextDecoder("utf-8", { fatal: true }).decode(bytes)).toBe(text.slice(1));
  });

  it("decodes input longer than its internal chunk", () => {
    const text = "Boulder, CO ☕ 🧭 ".repeat(5000);
    const bytes = new TextEncoder().encode(text);
    expect(new Utf8TextDecoder().decode(bytes)).toBe(text);
  });

  it("throws a TypeError on malformed input in fatal mode, and replaces it otherwise", () => {
    const bad = Uint8Array.of(0x61, 0xe2, 0x98, 0x62, 0xff, 0xed, 0xa0, 0x80);
    expect(() => new Utf8TextDecoder("utf-8", { fatal: true }).decode(bad)).toThrow(TypeError);
    expect(new Utf8TextDecoder().decode(bad)).toBe(new TextDecoder().decode(bad));
    expect(new Utf8TextDecoder().decode(bad)).toBe("a\uFFFDb\uFFFD\uFFFD\uFFFD\uFFFD");
  });

  it("accepts every BufferSource", () => {
    const bytes = new TextEncoder().encode("xx☕yy");
    const sub = bytes.subarray(2, 5);
    const d = new Utf8TextDecoder();
    expect(d.decode(sub)).toBe("☕");
    expect(d.decode(bytes.buffer)).toBe("xx☕yy");
    expect(d.decode(new DataView(bytes.buffer, 2, 3))).toBe("☕");
    expect(d.decode(new Uint16Array(Uint8Array.of(0x68, 0x69).buffer))).toBe("hi");
    expect(d.decode()).toBe("");
    expect(() => d.decode("text" as unknown as Uint8Array)).toThrow(TypeError);
  });

  it("knows only UTF-8 and has no streaming", () => {
    for (const label of ["utf-8", "UTF8", " utf-8\n", "unicode-1-1-utf-8", "x-unicode20utf8"]) {
      expect(new Utf8TextDecoder(label).encoding).toBe("utf-8");
    }
    expect(() => new Utf8TextDecoder("latin1")).toThrow(RangeError);
    expect(() => new Utf8TextDecoder().decode(Uint8Array.of(0x61), { stream: true })).toThrow(TypeError);
    const d = new Utf8TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    expect([d.fatal, d.ignoreBOM]).toEqual([true, true]);
  });
});
