import { Code, ConnectError } from "@connectrpc/connect";
import { BinaryReader, WireType } from "@bufbuild/protobuf/wire";

// Geo's error contract (run #67 decision, implemented by geo-api's key
// middleware): every rejection from a key check carries a google.rpc.ErrorInfo
// detail with domain "geo.appleby.cloud". Match on `reason`, never on the
// message.

/** The ErrorInfo domain Geo uses. */
export const GEO_ERROR_DOMAIN = "geo.appleby.cloud";

/** Reasons geo-api puts in ErrorInfo. Values may be added; handle unknown ones. */
export type GeoErrorReason =
  | "RATE_LIMITED"
  | "QUOTA_EXHAUSTED"
  | "IP_BLOCKED"
  | "KEY_INVALID"
  | "KEY_EXPIRED"
  | "ORIGIN_NOT_ALLOWED"
  | "APP_ID_NOT_ALLOWED"
  | "NETWORK_NOT_ALLOWED"
  | "ENDPOINT_NOT_ALLOWED"
  | "SECRET_KEY_IN_BROWSER"
  | "INVALID_QUERY";

/** Reasons that mean the key or token is wrong for this caller. */
export type GeoAuthReason = Extract<
  GeoErrorReason,
  | "KEY_INVALID"
  | "KEY_EXPIRED"
  | "ORIGIN_NOT_ALLOWED"
  | "APP_ID_NOT_ALLOWED"
  | "NETWORK_NOT_ALLOWED"
  | "ENDPOINT_NOT_ALLOWED"
  | "SECRET_KEY_IN_BROWSER"
>;

/** A decoded google.rpc.ErrorInfo. */
export interface ErrorInfo {
  reason: string;
  domain: string;
  metadata: Record<string, string>;
}

/**
 * GeoError is every error the SDK throws for a failed call. `code` is the
 * Connect code, `reason` the ErrorInfo reason when Geo sent one. The
 * subclasses below are the cases worth handling on their own.
 */
export class GeoError extends Error {
  override name = "GeoError";
  readonly code: Code;
  readonly reason: string | undefined;
  readonly metadata: Record<string, string>;
  override readonly cause: ConnectError;

  constructor(err: ConnectError, info?: ErrorInfo) {
    super(err.rawMessage || err.message);
    this.code = err.code;
    this.reason = info?.reason;
    this.metadata = info?.metadata ?? {};
    this.cause = err;
  }
}

/**
 * Too many requests: the key's rate, this visitor's rate (`scope`), or the
 * visitor's IP is blocked for a while (`reason` IP_BLOCKED). Safe to try
 * again after `retryAfterMs`.
 */
export class GeoRateLimitError extends GeoError {
  override name = "GeoRateLimitError";
  /** How long to wait before trying again; 0 when Geo didn't say. */
  readonly retryAfterMs: number;
  /** Whose rate ran out: the whole key's, or this visitor IP's. */
  readonly scope: "key" | "ip" | undefined;

  constructor(err: ConnectError, info: ErrorInfo | undefined, retryAfterMs: number) {
    super(err, info);
    this.retryAfterMs = retryAfterMs;
    const scope = info?.metadata["scope"];
    this.scope = scope === "key" || scope === "ip" ? scope : undefined;
  }
}

/**
 * The key's hard daily or monthly cap is spent. Nothing will succeed until
 * `resetsAt`; the SDK never retries it.
 */
export class GeoQuotaError extends GeoError {
  override name = "GeoQuotaError";
  readonly period: "daily" | "monthly" | undefined;
  /** When the cap resets, if Geo said. */
  readonly resetsAt: Date | undefined;

  constructor(err: ConnectError, info: ErrorInfo) {
    super(err, info);
    const period = info.metadata["period"];
    this.period = period === "daily" || period === "monthly" ? period : undefined;
    const at = info.metadata["resets_at"] ? new Date(info.metadata["resets_at"]) : undefined;
    this.resetsAt = at && !Number.isNaN(at.getTime()) ? at : undefined;
  }
}

/**
 * The key or token was refused: unknown, expired, used from an origin or app
 * it isn't for, or calling an endpoint it may not. A configuration problem,
 * not something to retry (except KEY_EXPIRED on a frontend token, which the
 * client refreshes once on its own when given `getToken`).
 */
export class GeoAuthError extends GeoError {
  override name = "GeoAuthError";
  declare readonly reason: GeoAuthReason | undefined;
}

/** The request was refused as invalid (INVALID_QUERY); `field` names what. */
export class GeoInvalidQueryError extends GeoError {
  override name = "GeoInvalidQueryError";
  readonly field: string | undefined;

  constructor(err: ConnectError, info: ErrorInfo | undefined) {
    super(err, info);
    this.field = info?.metadata["field"];
  }
}

const AUTH_REASONS = new Set<string>([
  "KEY_INVALID",
  "KEY_EXPIRED",
  "ORIGIN_NOT_ALLOWED",
  "APP_ID_NOT_ALLOWED",
  "NETWORK_NOT_ALLOWED",
  "ENDPOINT_NOT_ALLOWED",
  "SECRET_KEY_IN_BROWSER",
]);

/**
 * toGeoError turns anything a Connect call threw into a GeoError subclass.
 * Errors without an ErrorInfo (a proxy's or Cloudflare's 429, a network
 * failure) map by Connect code and the Retry-After header alone.
 */
export function toGeoError(reason: unknown): GeoError {
  if (reason instanceof GeoError) return reason;
  const err = ConnectError.from(reason);
  const info = geoErrorInfo(err);
  const r = info?.reason;

  if (r === "QUOTA_EXHAUSTED" && info) return new GeoQuotaError(err, info);
  if (r === "RATE_LIMITED" || r === "IP_BLOCKED" || (!r && err.code === Code.ResourceExhausted)) {
    return new GeoRateLimitError(err, info, retryAfterMs(err, info));
  }
  if (r && AUTH_REASONS.has(r)) return new GeoAuthError(err, info);
  if (!r && (err.code === Code.Unauthenticated || err.code === Code.PermissionDenied)) {
    return new GeoAuthError(err, info);
  }
  if (r === "INVALID_QUERY") return new GeoInvalidQueryError(err, info);
  return new GeoError(err, info);
}

/** isAbort reports whether an error is a cancelled call (a superseded search). */
export function isAbort(err: unknown): boolean {
  if (err instanceof GeoError) return err.code === Code.Canceled;
  if (err instanceof ConnectError) return err.code === Code.Canceled;
  return err instanceof Error && err.name === "AbortError";
}

function retryAfterMs(err: ConnectError, info: ErrorInfo | undefined): number {
  const fromInfo = Number(info?.metadata["retry_after_ms"]);
  if (Number.isFinite(fromInfo) && fromInfo > 0) return fromInfo;
  const header = err.metadata.get("retry-after");
  if (header) {
    const secs = Number(header);
    if (Number.isFinite(secs) && secs >= 0) return secs * 1000;
    const at = Date.parse(header);
    if (!Number.isNaN(at)) return Math.max(0, at - Date.now());
  }
  return 0;
}

const ERROR_INFO_TYPE = "google.rpc.ErrorInfo";

/** geoErrorInfo returns the error's Geo ErrorInfo detail, if it has one. */
export function geoErrorInfo(err: ConnectError): ErrorInfo | undefined {
  for (const d of err.details) {
    if (!("type" in d) || d.type !== ERROR_INFO_TYPE) continue;
    const info = decodeErrorInfo(d.value) ?? fromDebug(d.debug);
    if (info && info.domain === GEO_ERROR_DOMAIN) return info;
  }
  return undefined;
}

// decodeErrorInfo reads google.rpc.ErrorInfo by hand (reason = 1,
// domain = 2, map<string, string> metadata = 3) rather than shipping
// googleapis' generated code for one three-field message.
export function decodeErrorInfo(bytes: Uint8Array): ErrorInfo | undefined {
  try {
    const r = new BinaryReader(bytes);
    const info: ErrorInfo = { reason: "", domain: "", metadata: {} };
    while (r.pos < r.len) {
      const [field, wire] = r.tag();
      if (field === 1 && wire === WireType.LengthDelimited) info.reason = r.string();
      else if (field === 2 && wire === WireType.LengthDelimited) info.domain = r.string();
      else if (field === 3 && wire === WireType.LengthDelimited) {
        const entry = new BinaryReader(r.bytes());
        let key = "";
        let value = "";
        while (entry.pos < entry.len) {
          const [f, w] = entry.tag();
          if (f === 1 && w === WireType.LengthDelimited) key = entry.string();
          else if (f === 2 && w === WireType.LengthDelimited) value = entry.string();
          else entry.skip(w);
        }
        info.metadata[key] = value;
      } else r.skip(wire);
    }
    return info;
  } catch {
    return undefined;
  }
}

function fromDebug(debug: unknown): ErrorInfo | undefined {
  if (!debug || typeof debug !== "object") return undefined;
  const o = debug as Record<string, unknown>;
  if (typeof o["reason"] !== "string") return undefined;
  const metadata: Record<string, string> = {};
  if (o["metadata"] && typeof o["metadata"] === "object") {
    for (const [k, v] of Object.entries(o["metadata"] as Record<string, unknown>)) {
      if (typeof v === "string") metadata[k] = v;
    }
  }
  return { reason: o["reason"], domain: typeof o["domain"] === "string" ? o["domain"] : "", metadata };
}
