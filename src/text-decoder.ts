/**
 * A WHATWG UTF-8 `TextDecoder`, for runtimes that ship `TextEncoder` but no
 * `TextDecoder`: React Native's Hermes (APL-1180).
 *
 * `@bufbuild/protobuf` needs both on `globalThis`, and the generated
 * descriptors in `src/gen` decode themselves when their module is evaluated.
 * Without a `TextDecoder` that throws "encoding API missing" as soon as the
 * client loads. `./polyfill.ts` installs this class, and only when the
 * runtime has no `TextDecoder` of its own.
 *
 * UTF-8 only, as the WHATWG decoder:
 * - `fatal: true` throws a `TypeError` on malformed input; otherwise each
 *   maximal ill-formed subpart becomes one U+FFFD;
 * - a leading byte-order mark is dropped unless `ignoreBOM` is set;
 * - no streaming: `decode(…, { stream: true })` throws.
 *
 * Ported from Trailblaze mobile's polyfill (trailblaze#298), which was checked
 * against Node's decoder on 400k cases; `test/text-decoder.test.ts` does the
 * same here.
 */

const REPLACEMENT = 0xfffd;
const CHUNK = 8192;

// Every WHATWG label for UTF-8.
const UTF8_LABELS = new Set(["unicode-1-1-utf-8", "unicode11utf8", "unicode20utf8", "utf-8", "utf8", "x-unicode20utf8"]);

export interface Utf8TextDecoderOptions {
  fatal?: boolean;
  ignoreBOM?: boolean;
}

export class Utf8TextDecoder {
  readonly encoding = "utf-8";
  readonly fatal: boolean;
  readonly ignoreBOM: boolean;

  constructor(label = "utf-8", options: Utf8TextDecoderOptions = {}) {
    const l = String(label)
      .replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "")
      .toLowerCase();
    if (!UTF8_LABELS.has(l)) {
      throw new RangeError(`TextDecoder: unsupported encoding "${label}" (only utf-8)`);
    }
    this.fatal = !!options.fatal;
    this.ignoreBOM = !!options.ignoreBOM;
  }

  decode(input?: ArrayBuffer | ArrayBufferView | null, options?: { stream?: boolean }): string {
    if (options?.stream) {
      throw new TypeError("TextDecoder: streaming is not supported by this polyfill");
    }
    if (input === undefined || input === null) return "";
    let bytes: Uint8Array;
    if (input instanceof Uint8Array) {
      bytes = input;
    } else if (input instanceof ArrayBuffer) {
      bytes = new Uint8Array(input);
    } else if (ArrayBuffer.isView(input)) {
      bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    } else {
      throw new TypeError("TextDecoder.decode: input must be an ArrayBuffer or ArrayBufferView");
    }

    const n = bytes.length;
    const units: number[] = [];
    let text = "";
    const malformed = () => {
      if (this.fatal) throw new TypeError("The encoded data was not valid utf-8");
      units.push(REPLACEMENT);
    };

    let i = 0;
    if (!this.ignoreBOM && n >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      i = 3;
    }
    while (i < n) {
      const b0 = bytes[i]!;
      if (b0 < 0x80) {
        units.push(b0);
        i += 1;
      } else {
        // How many continuation bytes follow, and the valid range of the
        // first one (WHATWG: no overlongs, no surrogates, nothing > U+10FFFF).
        let need: number;
        let lo = 0x80;
        let hi = 0xbf;
        let cp: number;
        if (b0 >= 0xc2 && b0 <= 0xdf) {
          need = 1;
          cp = b0 & 0x1f;
        } else if (b0 >= 0xe0 && b0 <= 0xef) {
          need = 2;
          cp = b0 & 0x0f;
          if (b0 === 0xe0) lo = 0xa0;
          if (b0 === 0xed) hi = 0x9f;
        } else if (b0 >= 0xf0 && b0 <= 0xf4) {
          need = 3;
          cp = b0 & 0x07;
          if (b0 === 0xf0) lo = 0x90;
          if (b0 === 0xf4) hi = 0x8f;
        } else {
          malformed();
          i += 1;
          continue;
        }
        let j = 1;
        for (; j <= need; j++) {
          if (i + j >= n) break;
          const b = bytes[i + j]!;
          if (b < (j === 1 ? lo : 0x80) || b > (j === 1 ? hi : 0xbf)) break;
          cp = (cp << 6) | (b & 0x3f);
        }
        if (j <= need) {
          // A truncated or broken sequence: consume its valid prefix as one U+FFFD.
          malformed();
          i += j;
          continue;
        }
        if (cp > 0xffff) {
          cp -= 0x10000;
          units.push(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
        } else {
          units.push(cp);
        }
        i += need + 1;
      }
      if (units.length >= CHUNK) {
        text += String.fromCharCode(...units);
        units.length = 0;
      }
    }
    return text + String.fromCharCode(...units);
  }
}
