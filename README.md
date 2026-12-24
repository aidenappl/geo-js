# geo-js

TypeScript client for Geo (geo.appleby.cloud): autocomplete, forward geocoding and IP lookup for browsers and React Native.

> **appleby.cloud platform** · TypeScript SDK · `@aidenappleby/geo-js` (not yet published)

---

## Overview

`@aidenappleby/geo-js` calls Geo straight from a browser or a React Native app
with a frontend credential, sent as `X-Geo-Key`. That credential is either:
- a publishable `geo_pk_` key, locked to your origins or app ids; or
- a short-lived `geo_ft_` token that your backend mints.

It gives you:
- a typed Connect client generated from `geo-proto`;
- `createAutocomplete`: debounce, stale requests aborted, one session id per
  search, a minimum query length and automatic backoff on rate limits;
- `ipMe` and `approximatePosition`: where the visitor roughly is, for
  biasing results;
- typed errors: `GeoRateLimitError`, `GeoQuotaError`, `GeoAuthError` and
  `GeoInvalidQueryError`.

```ts
import { createGeoClient, createAutocomplete, approximatePosition, GeoQuotaError } from "@aidenappleby/geo-js";

const geo = createGeoClient({ key: "geo_pk_…" });
let bias = undefined;
approximatePosition(geo).then((p) => (bias = p));

const ac = createAutocomplete(geo, {
  minChars: 3,
  countries: ["US"],
  bias: () => bias,
  onResults: (places) => render(places),              // show place.attribution with results
  onError: (err) => {
    if (err instanceof GeoQuotaError) showMessage("Search is unavailable until " + err.resetsAt);
  },
});

input.addEventListener("input", () => ac.setQuery(input.value));
// When the user picks a suggestion: ac.endSession()
```

### Results: source and street-level answers

Every `Place` carries `source` (the `Source` enum, exported): `PHOTON` / `PLACES` for OpenStreetMap places, and for US house numbers `OPENADDRESSES` (an address point) or `TIGER` (a number estimated along its block: good to the block, not the door). `ADDRESSES` names the address index as a dataset and never appears on a result. Show `place.attribution` with results.

When a query starts with a house number no data has, `res.info.houseNumberNotFound` is `true` and the results stop at street level: pin the street, not a door.

### React Native

```tsx
const geo = useMemo(() => createGeoClient({
  key: GEO_KEY,                       // a geo_pk_ key limited to your app ids
  appId: "app.trailblaze.mobile",     // sent as X-Geo-App-Id
  // fetch: expoFetch,                // optional: expo/fetch
}), []);

const [places, setPlaces] = useState<Place[]>([]);
const ac = useMemo(() => createAutocomplete(geo, { onResults: setPlaces }), [geo]);
useEffect(() => () => ac.dispose(), [ac]);

<TextInput onChangeText={ac.setQuery} />
```

It uses only `fetch`, `Headers`, `AbortController` and timers: no DOM.

Hermes has `TextEncoder` but no `TextDecoder`, and protobuf needs both. From
0.1.3 geo-js installs a UTF-8 `TextDecoder` on `globalThis` itself when the
runtime has none, before any generated code loads, so the app needs no
polyfill. If a `TextDecoder` already exists (yours, or the runtime's), geo-js
keeps it. The decoder is UTF-8 only and doesn't stream (`stream: true`
throws). If you import `@aidenappleby/geo-js/gen/*` directly, import the
package root first (`import "@aidenappleby/geo-js"`) so the decoder is in
place before the descriptors load.

### Frontend tokens

```ts
const geo = createGeoClient({
  getToken: async () => (await fetch("/api/geo-token")).text(), // your backend mints geo_ft_ with go-geo
});
```

The client fetches the token on first use. When Geo answers `KEY_EXPIRED`,
it fetches a new one and retries the call once.

## Role in the appleby.cloud ecosystem

geo-js is the frontend SDK of Geo (Nexus APL-727), which replaces HERE,
Nominatim, ipapi.co and Mapbox Search:
- `geo-proto` is the contract;
- `geo-api` is the server;
- `go-geo` is the backend SDK.

Trailblaze mobile's AddressAutocomplete is the first consumer.

## Tech stack

- TypeScript, ESM.
- `@connectrpc/connect-web` 2 over `@bufbuild/protobuf` 2.
- vitest and eslint.
- The geo-proto TypeScript is vendored in `src/gen`.

## Getting started

### Prerequisites

Node 24 and npm.

### Setup

```sh
npm ci
npm run check
```

## Development

| Command | What it does |
|---|---|
| `dev check` | Vendored proto check, typecheck, lint, test, build |
| `dev test` | vitest |
| `dev build` | `dist/` (ESM + types) |
| `dev vet` | typecheck + lint |
| `dev proto [sha]` | Re-vendor geo-proto `gen/ts` (optionally at a new commit) |

## Project structure

```
src/client.ts        createGeoClient, headers, token refresh
src/autocomplete.ts  createAutocomplete
src/ip.ts            approximateLocation / approximatePosition
src/errors.ts        typed errors, ErrorInfo decoding
src/gen/             vendored geo-proto (PROTO_COMMIT)
test/                vitest suites against a fake Geo
```

## Deployment

Not published yet: publishing to npm is a manual, ask-first step. The steps
are in [AGENTS.md § Deploy](AGENTS.md#deploy).

## Contributing & further reading

- [AGENTS.md](AGENTS.md): conventions, the error contract and guardrails
- [geo-proto](https://github.com/aidenappl/geo-proto) · [go-geo](https://github.com/aidenappl/go-geo)
