// First: a TextDecoder for Hermes before ./gen evaluates (see polyfill.ts).
import "./polyfill.js";
import { createClient, type Client, type Interceptor } from "@connectrpc/connect";
import { createConnectTransport } from "@connectrpc/connect-web";
import type { MessageInitShape } from "@bufbuild/protobuf";

import {
  GeocodeService,
  type AutocompleteRequestSchema,
  type AutocompleteResponse,
  type ForwardRequestSchema,
  type ForwardResponse,
} from "./gen/geo/v1/geocode_pb.js";
import { IpService, type LookupMeResponse } from "./gen/geo/v1/ip_pb.js";
import { toGeoError } from "./errors.js";

/** Geo's public endpoint. */
export const DEFAULT_BASE_URL = "https://geo-api.appleby.cloud";

/** The header frontend credentials travel in: `geo_pk_…` keys and `geo_ft_…` tokens. */
export const KEY_HEADER = "X-Geo-Key";
/** The header a mobile app names itself in, checked against the key's allowed app ids. */
export const APP_ID_HEADER = "X-Geo-App-Id";

export interface GeoClientOptions {
  /** Geo's base URL. Defaults to https://geo-api.appleby.cloud (the API; geo.appleby.cloud is the dashboard). */
  baseUrl?: string;
  /**
   * A publishable frontend key, `geo_pk_…`, limited to your origins or app
   * ids. Give this or `getToken`.
   */
  key?: string;
  /**
   * Returns a short-lived frontend token (`geo_ft_…`) your backend minted with
   * KeysService.MintFrontendToken. Called on the first request, and again
   * when Geo answers KEY_EXPIRED (that request is then retried once).
   */
  getToken?: () => string | Promise<string>;
  /**
   * The mobile app's id (iOS bundle id or Android package name), sent as
   * `X-Geo-App-Id`. Needed in React Native when the key is limited to app ids.
   */
  appId?: string;
  /** A fetch implementation, e.g. `expo/fetch`. Defaults to the global fetch. */
  fetch?: typeof globalThis.fetch;
  /** Per-call deadline. Defaults to 10 seconds. */
  timeoutMs?: number;
  /** Extra Connect interceptors, run after the SDK's own. */
  interceptors?: Interceptor[];
}

export type ForwardInput = MessageInitShape<typeof ForwardRequestSchema>;
export type AutocompleteInput = MessageInitShape<typeof AutocompleteRequestSchema>;

/** Per-call options. */
export interface CallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * GeoClient is what createGeoClient returns. `forward`, `autocomplete` and
 * `ipMe` throw GeoError subclasses; `geocode` and `ip` are the raw generated
 * Connect clients for anything else a frontend key may call (they throw
 * ConnectError; pass it to toGeoError).
 */
export interface GeoClient {
  forward(req: ForwardInput, opts?: CallOptions): Promise<ForwardResponse>;
  autocomplete(req: AutocompleteInput, opts?: CallOptions): Promise<AutocompleteResponse>;
  /** Where the caller's own IP is, roughly (city level at best). */
  ipMe(opts?: CallOptions & { language?: string }): Promise<LookupMeResponse>;
  readonly geocode: Client<typeof GeocodeService>;
  readonly ip: Client<typeof IpService>;
}

/**
 * createGeoClient makes a client for browsers and React Native. It uses only
 * fetch, Headers and AbortController, so it runs anywhere those exist.
 */
export function createGeoClient(opts: GeoClientOptions): GeoClient {
  const credentials = credentialSource(opts);
  const sdkInterceptor: Interceptor = (next) => async (req) => {
    const used = await credentials.get();
    req.header.set(KEY_HEADER, used);
    if (opts.appId) req.header.set(APP_ID_HEADER, opts.appId);
    try {
      return await next(req);
    } catch (err) {
      const geoErr = toGeoError(err);
      // A frontend token lasts at most 15 minutes: fetch a fresh one and
      // retry once. Unary requests only (every frontend RPC is unary).
      if (credentials.refreshable && geoErr.reason === "KEY_EXPIRED" && !req.stream) {
        req.header.set(KEY_HEADER, await credentials.refresh(used));
        return await next(req);
      }
      throw err;
    }
  };

  const transport = createConnectTransport({
    baseUrl: (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, ""),
    // JSON keeps responses readable in devtools and works on React Native's
    // fetch, which has no streaming body.
    useBinaryFormat: false,
    defaultTimeoutMs: opts.timeoutMs ?? 10_000,
    interceptors: [sdkInterceptor, ...(opts.interceptors ?? [])],
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
  const geocode = createClient(GeocodeService, transport);
  const ip = createClient(IpService, transport);

  return {
    geocode,
    ip,
    forward: (req, o) => wrap(geocode.forward(req, o)),
    autocomplete: (req, o) => wrap(geocode.autocomplete(req, o)),
    ipMe: (o) => wrap(ip.lookupMe({ language: o?.language ?? "" }, o)),
  };
}

async function wrap<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    throw toGeoError(err);
  }
}

interface CredentialSource {
  get(): Promise<string>;
  /** A token newer than `stale`: fetched once even when many calls expire together. */
  refresh(stale: string): Promise<string>;
  refreshable: boolean;
}

function credentialSource(opts: GeoClientOptions): CredentialSource {
  if (opts.key !== undefined && opts.getToken) {
    throw new TypeError("geo-js: give either key or getToken, not both");
  }
  if (opts.key !== undefined) {
    const key = opts.key.trim();
    if (key.startsWith("geo_sk_")) {
      // Geo refuses secret keys from browsers anyway; failing here keeps the
      // key out of the bundle's network traffic and the logs.
      throw new TypeError("geo-js: geo_sk_ keys are secret and belong on a server (use go-geo); give a geo_pk_ key or getToken");
    }
    if (!key) throw new TypeError("geo-js: key is empty");
    return { get: async () => key, refresh: async () => key, refreshable: false };
  }
  const getToken = opts.getToken;
  if (!getToken) throw new TypeError("geo-js: give a geo_pk_ key or getToken");

  let current: Promise<string> | undefined;
  let latest: string | undefined;
  let pending = false;
  const fetchToken = (): Promise<string> => {
    pending = true;
    const p = Promise.resolve()
      .then(getToken)
      .then((t) => {
        if (!t) throw new TypeError("geo-js: getToken returned an empty token");
        latest = t;
        return t;
      });
    // A failed fetch must not stick: the next call asks again.
    p.then(
      () => {
        if (current === p) pending = false;
      },
      () => {
        if (current === p) {
          current = undefined;
          pending = false;
        }
      },
    );
    current = p;
    return p;
  };
  return {
    get: () => current ?? fetchToken(),
    refresh: (stale) => {
      if (current && (pending || latest !== stale)) return current;
      return fetchToken();
    },
    refreshable: true,
  };
}

