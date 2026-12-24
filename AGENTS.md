# AGENTS.md — geo-js

## 1. What this repo is

`@aidenappleby/geo-js`, the TypeScript SDK for Geo, appleby.cloud's self-hosted
geocoding and IP-location platform (API `geo-api.appleby.cloud`, dashboard
`geo.appleby.cloud`). It is for **browsers and React Native**, which call
Geo directly with a frontend credential: a publishable `geo_pk_` key or a
short-lived `geo_ft_` token in `X-Geo-Key`. It makes the right call pattern
the default: debounced autocomplete, aborted stale requests, a session id per
search, a minimum query length, and typed rate-limit and quota errors.

It owns: the Connect-Web client, the autocomplete helper, the `ip/me`
helpers and the mapping of Geo's error contract to typed errors.
It does not own:
- the wire contract (`geo-proto`, vendored here);
- server-side use with `geo_sk_` secret keys (`go-geo`), which this SDK
  refuses;
- any UI component.

Plan and tasks live in Nexus: project **APL-727**, this repo **APL-737**.

## 2. Stack & dependencies

- TypeScript 5.9, ESM only (`"type": "module"`), built with `tsc` to `dist/`.
- Runtime dependencies, pinned exactly:
  - `@bufbuild/protobuf` 2.17.0, which must match geo-proto's protoc-gen-es;
  - `@connectrpc/connect` and `@connectrpc/connect-web` 2.4.1.
- Dev: vitest 5, eslint 10 with typescript-eslint 8, `@types/node` 24 (tests only).
- Node 24 in CI. Consumers need `fetch`, `Headers`, `AbortController`,
  timers and `TextEncoder`, nothing else: every modern browser, React Native
  (Hermes), Node ≥ 20. `@bufbuild/protobuf` also needs `TextDecoder`, which
  Hermes lacks: geo-js installs its own when it's missing (see §5).
- Generated code: geo-proto's `gen/ts`, vendored into `src/gen` at the
  commit in `PROTO_COMMIT`. geo-proto is `private` and never published, so the
  SDK ships its own copy.

## 3. Project structure

```
src/
  index.ts          public API: everything exported from here is the contract
  client.ts         createGeoClient: Connect-Web transport, X-Geo-Key / X-Geo-App-Id
                    interceptor, frontend-token refresh, forward/autocomplete/ipMe
  autocomplete.ts   createAutocomplete: debounce, abort, session ids, minChars, backoff;
                    newSessionId
  ip.ts             approximateLocation / approximatePosition (cached ip/me)
  errors.ts         GeoError and subclasses, toGeoError, ErrorInfo decoding
  polyfill.ts       installs Utf8TextDecoder on globalThis when missing (Hermes). The
                    package's only side effect: first import of index.ts and client.ts
  text-decoder.ts   Utf8TextDecoder: a WHATWG UTF-8 TextDecoder (fatal, ignoreBOM, no streaming)
  gen/geo/v1/       vendored geo-proto gen/ts. NEVER edit: run scripts/sync-proto.sh
test/
  fake.ts           a fetch that answers like geo-api over Connect JSON (+ ErrorInfo)
  *.test.ts         vitest suites; hermes.test.ts loads the package with no TextDecoder,
                    text-decoder.test.ts checks Utf8TextDecoder against Node's
scripts/sync-proto.sh   vendor gen/ts at PROTO_COMMIT; --check for CI
PROTO_COMMIT        the geo-proto commit src/gen comes from (full sha)
eslint.config.js    bans browser-only globals in src/ (React Native safety)
.github/workflows/ci.yml   proto check, typecheck, lint, test, build (no publish)
```

## 4. Running, building & testing

```sh
npm ci
npm run proto:check   # src/gen == geo-proto gen/ts @ PROTO_COMMIT (needs network)
npm run typecheck
npm run lint
npm test              # vitest; no network, Geo is faked at the fetch layer
npm run build         # dist/: ESM + .d.ts + source maps
dev check             # all of the above
```

To move to a newer contract, run `scripts/sync-proto.sh <full geo-proto sha>`. It
rewrites `PROTO_COMMIT` and `src/gen`. Then run `npm run check` and commit both.

## 5. How code is written here

- **No DOM.** Only `fetch`, `Headers`, `AbortController`, timers and (optionally)
  `crypto.getRandomValues`. eslint's `no-restricted-globals` bans `window`,
  `document`, `navigator`, `location`, storage and XHR in `src/`. The `DOM`
  lib is in tsconfig for the fetch types only.
- **TextDecoder on Hermes (APL-1180).** The generated descriptors decode
  themselves when their module is evaluated, and protobuf throws "encoding API
  missing" without a global `TextDecoder`. `import "./polyfill.js"` must stay
  the **first** import of `index.ts` and of any module that imports `./gen`
  values (today `client.ts`): ESM evaluates imports in source order. It only
  installs when `globalThis.TextDecoder` is undefined. It is listed in
  `package.json` `sideEffects` (everything else is side-effect free): keep the
  two in step. Don't use protobuf's `configureTextEncoding`: deprecated, and it
  configures only one copy of the library.
- **JSON Connect protocol** (`useBinaryFormat: false`). React Native's fetch has
  no streaming body; unary JSON works everywhere.
- **Errors:** every helper throws a `GeoError` subclass (via `toGeoError`).
  Match Geo's errors on ErrorInfo `reason`, never on the message.
- **Secrets never in tests:** test keys are joined at runtime
  (`["geo","pk",…].join("_")`), so no literal looks like a key.
- Exported API changes are additive within a minor version; anything removed
  or renamed is a major version and a README note.

## 6. Domain & architecture

**Credentials.** `createGeoClient({ key })` sends `X-Geo-Key: geo_pk_…`;
`createGeoClient({ getToken })` sends a `geo_ft_…` token minted by the app's
backend (`KeysService.MintFrontendToken`, ≤ 15 min). The token is fetched
lazily. On `KEY_EXPIRED` the client fetches one new token, shared by every
call that expired together, and retries the call once. A `geo_sk_` key throws
at construction. `appId` adds `X-Geo-App-Id` (bundle id / package name),
checked against the key's `allowed_app_ids`. Browsers are checked by `Origin`,
which the browser sets.

**Error contract** (run #67 decision, implemented by geo-api's key middleware).
Rejections carry a `google.rpc.ErrorInfo` with domain `geo.appleby.cloud`,
decoded by hand in `errors.ts`:

| reason | SDK error | notes |
|---|---|---|
| `RATE_LIMITED` | `GeoRateLimitError` | `scope` key/ip, `retryAfterMs` from `retry_after_ms` or `Retry-After` |
| `IP_BLOCKED` | `GeoRateLimitError` | `retryAfterMs` |
| `QUOTA_EXHAUSTED` | `GeoQuotaError` | `period` daily/monthly, `resetsAt`. **Never retried** |
| `KEY_INVALID`, `KEY_EXPIRED`, `ORIGIN_NOT_ALLOWED`, `APP_ID_NOT_ALLOWED`, `NETWORK_NOT_ALLOWED`, `ENDPOINT_NOT_ALLOWED`, `SECRET_KEY_IN_BROWSER` | `GeoAuthError` | config problems |
| `INVALID_QUERY` | `GeoInvalidQueryError` | `field` |
| none, 429 / resource_exhausted (e.g. Cloudflare) | `GeoRateLimitError` | `Retry-After` only |
| none, unauthenticated / permission_denied | `GeoAuthError` | `reason` undefined |

ErrorInfo from any other domain is ignored.

**Autocomplete** (`createAutocomplete`):
- feed `setQuery` on every change;
- trimmed text shorter than `minChars` (default 3) sends nothing and reports
  empty results;
- `debounceMs` (default 250) collapses keystrokes, and one request is in
  flight at a time: a newer query aborts the older request, and answers to a
  superseded query are dropped;
- the session id stays fixed until `endSession()` or `reset()`, so Geo counts
  whole searches, not keystrokes;
- a rate limit pauses for `retryAfterMs` (at least `minBackoffMs`, 1 s) and
  then runs the newest query by itself;
- a quota error stops all requests until `resetsAt` and re-reports the error
  on input.

**ip/me.** `client.ipMe()` calls `IpService.LookupMe`.
`approximateLocation(client)` caches one lookup per client, resolves
`undefined` instead of throwing, and feeds autocomplete's `bias`.

## 7. Ecosystem & related repos

- `geo-proto`: the contract, vendored at `PROTO_COMMIT`.
- `geo-api`: the server, which implements the key checks and the error contract above.
- `go-geo`: the Go SDK for backends (`geo_sk_`, and minting `geo_ft_` tokens).
- Consumers, planned:
  - Trailblaze mobile's AddressAutocomplete (React Native, APL-741);
  - Atlas, Rooted, Forta (APL-742).

## 8. Operations

A library: nothing runs. CI (`ubuntu-latest`, public repo) runs on PRs and
pushes to `main`. **Publishing is not automated.**

### Deploy

When a person decides to publish (ask-first):
1. Bump `version` in `package.json` (semver), then run `npm run check`.
2. Run `npm publish --access public` from a clean checkout of `main`. This
   needs npm 2FA, and `@aidenappl` must be an npm scope the publisher owns.
   `prepublishOnly` is deliberately absent: build first.
3. Tag the release (`vX.Y.Z`) and note the `PROTO_COMMIT` in the release notes.

Until then, consumers can install from git
(`npm i github:aidenappl/geo-js#<sha>`), but must then run `npm run build`
themselves, because `dist/` is not committed.

## 9. Rules & guardrails

- Never edit `src/gen` by hand; never point `PROTO_COMMIT` at a branch name.
- Never add a DOM-only API to `src/` (lint will refuse; don't disable the rule).
- Never auto-retry `QUOTA_EXHAUSTED`. Never accept `geo_sk_` keys.
- Never add a workflow that publishes, tags or deploys on push. Publishing
  stays manual and ask-first.
- Never commit anything that looks like a real key, even in tests.

### Nexus

Namespace `appleby` (`.nexus.toml`), tag `repo:geo-js`. Check Nexus
(`nexus_search "is:ready tag:repo:geo-js"`) before starting, and record pain
points and follow-ups there.

## 10. Verification

```sh
npm run proto:check && npm run typecheck && npm run lint && npm test && npm run build
```

All must pass (that is `dev check`). For a change to the autocomplete or
error behaviour, add or update a test in `test/` that drives it through the
fake fetch.

## 11. Keeping this file updated

Any change to structure, stack, commands, the public API, the error mapping
or the vendored contract updates this file (and README.md if usage changed)
in the same PR.
