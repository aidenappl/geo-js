import type { MessageInitShape } from "@bufbuild/protobuf";

import type { GeoClient } from "./client.js";
import type { LatLngSchema, LookupInfo, Place } from "./gen/geo/v1/common_pb.js";
import { GeoError, GeoQuotaError, GeoRateLimitError, isAbort, toGeoError } from "./errors.js";

export type LatLngInput = MessageInitShape<typeof LatLngSchema>;

export interface AutocompleteOptions {
  /** Wait this long after the last keystroke before searching. Default 250 ms. */
  debounceMs?: number;
  /**
   * Don't search below this many characters (after trimming). Default 3.
   * Geo applies the key's own minimum too; this one saves the round trip.
   */
  minChars?: number;
  /** At most this many suggestions; 0 or unset means the key's default. */
  limit?: number;
  /** ISO 3166-1 alpha-2 codes; narrows the app's country filter. */
  countries?: string[];
  /** Prefer results near here, e.g. the map's centre or `ipMe()`'s position. */
  bias?: LatLngInput | (() => LatLngInput | undefined);
  /** BCP 47 language for labels, e.g. "en". */
  language?: string;
  /** Wait at least this long after a rate limit that named no Retry-After. Default 1 s. */
  minBackoffMs?: number;

  /**
   * Suggestions for `query`, newest search only: answers to a superseded
   * query are dropped. An empty list for a query shorter than minChars.
   */
  onResults(results: Place[], ctx: { query: string; info: LookupInfo | undefined }): void;
  /**
   * A search failed. GeoRateLimitError: the helper waits retryAfterMs and
   * then runs the newest query by itself. GeoQuotaError: no more searches
   * until resetsAt (or reset()). GeoAuthError: the key is misconfigured.
   * Superseded (aborted) searches never land here.
   */
  onError?(err: GeoError, ctx: { query: string }): void;
  /** True while a search is in flight. */
  onLoading?(loading: boolean): void;
}

export interface Autocomplete {
  /** Feed every change of the search box. */
  setQuery(text: string): void;
  /**
   * The user picked a suggestion (or gave up): the search session ends and
   * the next keystroke starts a new one. Usage counts whole sessions.
   */
  endSession(): void;
  /** Clear: cancel pending work, forget the query, start a new session. */
  reset(): void;
  /** Stop for good (component unmount). */
  dispose(): void;
  /** The current session id, sent with every request of this search. */
  readonly sessionId: string;
}

/**
 * createAutocomplete wires a search box to Geo the way Geo wants to be
 * called: debounced, one in-flight request at a time (a newer keystroke
 * aborts the older request), a session id per search, nothing below
 * minChars, and backing off on 429s instead of hammering.
 */
export function createAutocomplete(client: GeoClient, opts: AutocompleteOptions): Autocomplete {
  const debounceMs = opts.debounceMs ?? 250;
  const minChars = opts.minChars ?? 3;
  const minBackoffMs = opts.minBackoffMs ?? 1000;

  let sessionId = newSessionId();
  let query = "";
  let lastSent: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  let seq = 0;
  let blockedUntil = 0;
  let quota: GeoQuotaError | undefined;
  let disposed = false;
  let loading = false;

  const setLoading = (v: boolean) => {
    if (v !== loading) {
      loading = v;
      opts.onLoading?.(v);
    }
  };
  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const abort = () => {
    controller?.abort();
    controller = undefined;
    setLoading(false);
  };

  const schedule = (delay: number) => {
    clearTimer();
    timer = setTimeout(() => {
      timer = undefined;
      void run();
    }, delay);
  };

  const run = async () => {
    if (disposed) return;
    const q = query;
    if (q === lastSent) return;

    const now = Date.now();
    if (quota) {
      if (quota.resetsAt && quota.resetsAt.getTime() <= now) quota = undefined;
      else {
        opts.onError?.(quota, { query: q });
        return;
      }
    }
    if (blockedUntil > now) {
      schedule(blockedUntil - now);
      return;
    }

    abort();
    const ctl = new AbortController();
    controller = ctl;
    const mine = ++seq;
    lastSent = q;
    setLoading(true);
    try {
      const bias = typeof opts.bias === "function" ? opts.bias() : opts.bias;
      const res = await client.autocomplete(
        {
          query: q,
          sessionId,
          limit: opts.limit ?? 0,
          countries: opts.countries ?? [],
          language: opts.language ?? "",
          ...(bias ? { bias } : {}),
        },
        { signal: ctl.signal },
      );
      if (mine !== seq || disposed) return;
      setLoading(false);
      opts.onResults(res.results, { query: q, info: res.info });
    } catch (e) {
      if (mine !== seq || disposed || isAbort(e)) return;
      setLoading(false);
      const err = toGeoError(e);
      // Let the same query be tried again later (after a backoff or a retype).
      lastSent = undefined;
      if (err instanceof GeoQuotaError) {
        quota = err;
      } else if (err instanceof GeoRateLimitError) {
        blockedUntil = Date.now() + Math.max(err.retryAfterMs, minBackoffMs);
        schedule(blockedUntil - Date.now());
      }
      opts.onError?.(err, { query: q });
    } finally {
      if (controller === ctl) controller = undefined;
    }
  };

  return {
    setQuery(text: string) {
      if (disposed) return;
      query = text.trim();
      if (query.length < minChars) {
        clearTimer();
        abort();
        seq++;
        const changed = lastSent !== "";
        lastSent = "";
        if (changed) opts.onResults([], { query, info: undefined });
        return;
      }
      if (query === lastSent && !timer) return;
      schedule(debounceMs);
    },
    endSession() {
      sessionId = newSessionId();
    },
    reset() {
      clearTimer();
      abort();
      seq++;
      query = "";
      lastSent = undefined;
      sessionId = newSessionId();
    },
    dispose() {
      disposed = true;
      clearTimer();
      abort();
    },
    get sessionId() {
      return sessionId;
    },
  };
}

/**
 * newSessionId makes a random UUID v4. It uses crypto.getRandomValues where
 * there is one, and Math.random otherwise (React Native without a crypto
 * polyfill): a session id only groups keystrokes, it isn't a secret.
 */
export function newSessionId(): string {
  const b = new Uint8Array(16);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
