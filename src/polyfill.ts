/**
 * Installs a UTF-8 `TextDecoder` on `globalThis` when the runtime has none
 * (React Native's Hermes ships `TextEncoder` only). `@bufbuild/protobuf` needs
 * both, and the generated descriptors in `src/gen` use them as soon as their
 * module is evaluated (APL-1180).
 *
 * ESM evaluates a module's imports in source order, so this must be the
 * first import of every module that reaches `src/gen`: `index.ts` and
 * `client.ts`. It is the package's only side effect, listed in package.json's
 * `sideEffects` so bundlers never drop it. A runtime that has its own
 * `TextDecoder`, or an app that installed one first, keeps it.
 */

import { Utf8TextDecoder } from "./text-decoder.js";

const globals = globalThis as { TextDecoder?: unknown };
if (typeof globals.TextDecoder === "undefined") {
  globals.TextDecoder = Utf8TextDecoder;
}
