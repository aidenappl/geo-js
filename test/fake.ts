import { BinaryWriter } from "@bufbuild/protobuf/wire";

export interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: Record<string, unknown>;
  signal: AbortSignal | undefined;
}

export type Reply =
  | { status?: 200; json: unknown }
  | { status: number; error: { code: string; message: string; info?: ErrorInfoInit }; headers?: Record<string, string> };

export interface ErrorInfoInit {
  reason: string;
  domain?: string;
  metadata?: Record<string, string>;
}

/** encodeErrorInfo writes google.rpc.ErrorInfo the way a Go server would. */
export function encodeErrorInfo(i: ErrorInfoInit): Uint8Array {
  const w = new BinaryWriter();
  w.tag(1, 2).string(i.reason);
  w.tag(2, 2).string(i.domain ?? "geo.appleby.cloud");
  for (const [k, v] of Object.entries(i.metadata ?? {})) {
    w.tag(3, 2).fork().tag(1, 2).string(k).tag(2, 2).string(v).join();
  }
  return w.finish();
}

function b64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/=+$/, "");
}

/**
 * fakeGeo is a fetch that answers like geo-api over the Connect protocol
 * (JSON), recording every call. `handler` decides each reply; it may wait on
 * the call's signal to model a slow request.
 */
export function fakeGeo(handler: (call: Call) => Reply | Promise<Reply>) {
  const calls: Call[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const req = new Request(input as RequestInfo, init);
    const text = await req.text();
    const call: Call = {
      url: req.url,
      method: req.method,
      headers: req.headers,
      body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
      signal: init?.signal ?? undefined,
    };
    calls.push(call);
    const reply = await handler(call);
    if (call.signal?.aborted) throw new DOMException("aborted", "AbortError");
    if ("json" in reply) {
      return new Response(JSON.stringify(reply.json), { status: 200, headers: { "content-type": "application/json" } });
    }
    const details = reply.error.info
      ? [{ type: "google.rpc.ErrorInfo", value: b64(encodeErrorInfo(reply.error.info)) }]
      : undefined;
    return new Response(JSON.stringify({ code: reply.error.code, message: reply.error.message, details }), {
      status: reply.status,
      headers: { "content-type": "application/json", ...(reply.headers ?? {}) },
    });
  };
  return { fetch, calls };
}

/** waitAborted resolves when the call is aborted. */
export function waitAborted(call: Call): Promise<Reply> {
  return new Promise((resolve) => {
    call.signal?.addEventListener("abort", () => resolve({ json: {} }));
  });
}

export const place = (label: string) => ({ label, dataVersion: "photon-test", attribution: "© OpenStreetMap contributors (ODbL)" });
