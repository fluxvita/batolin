// The device's side of the control plane's OAuth endpoints (5.10): form-encoded POSTs, each
// with a fresh DPoP proof by the device key, answered with JSON. Renewal (jwt-bearer) is here;
// `batolin device join` uses post() and tokenFrom() for the device code and join key grants.
//
// Nothing is kept on disk: an access token lives in the local process's memory, and a new one
// is had by renewing with the device key.
//
// Every reply that carries server_time (successes, refusals) tells how far the device's clock
// is from the cloud's; skew() gives the last such difference, which `batolin doctor` reports
// (a proof more than 60 s off is refused).

import type { DeviceKey } from "../device-key.ts";
import type { CloudAddress } from "./address.ts";
import { systemCode } from "./local-network.ts";
import { dpopProof, renewalAssertion } from "./proofs.ts";

/** The renewal grant (5.10). */
export const JWT_BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";
/** How long a request may take before it counts as unreachable (5.10: 30 s for a request). */
export const REQUEST_TIMEOUT_MS = 30_000;
/** The largest reply body read; a longer one is a bad reply. */
export const MAX_REPLY_BYTES = 64 * 1024;

/** What an endpoint answered. */
/** Node's codes for a certificate TLS does not trust: self-signed, or no chain to a root. */
const UNTRUSTED_CERTIFICATE: ReadonlySet<string> = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_UNTRUSTED",
]);

export type OAuthReply =
  /** 2xx with a JSON object. */
  | { kind: "ok"; status: number; body: Record<string, unknown>; serverTime: number | null }
  /** An OAuth error (RFC 6749 5.2), with batolin's own reason when it gives one. */
  | {
      kind: "error";
      status: number;
      error: string;
      description: string | null;
      batolinError: string | null;
      serverTime: number | null;
      /** Retry-After in seconds, when given as a number of seconds. */
      retryAfterS: number | null;
    }
  /**
   * No answer that can be read: the network, a timeout, a redirect, or not an OAuth reply.
   * `untrusted` when TLS refused the certificate (self-signed, or no chain to a trusted root).
   * `code`: the system's name for the error, when it was one of its, and how long that took.
   */
  | { kind: "unreachable"; reason: string; untrusted?: true; code?: string; afterMs?: number };

/** An access token as the device holds it. */
export interface AccessToken {
  token: string;
  /** When it expires by the device's clock, Unix milliseconds. */
  expiresAt: number;
  /** The device id the cloud issued it for (always this device's thumbprint). */
  deviceId: string;
}

export type RenewResult =
  | { ok: true; token: AccessToken }
  | { ok: false; reply: Exclude<OAuthReply, { kind: "ok" }> };

export interface TokenClientOptions {
  key: DeviceKey;
  address: CloudAddress;
  /** Stands in for fetch in tests (e.g. to reach a cloud on a loopback address). */
  fetch?: typeof fetch;
  /**
   * What a renewal assertion's `aud` is: a LAN hub's `lan:<network_id>` (5.11: the network, not
   * an address). Without it, the token endpoint.
   */
  audience?: string;
  now?: () => number;
  timeoutMs?: number;
  /** Ends a request at once when aborted (Ctrl-C), not at the timeout. */
  signal?: AbortSignal;
}

export class TokenClient {
  private readonly o: TokenClientOptions;
  private readonly now: () => number;
  private lastSkew: number | null = null;

  constructor(o: TokenClientOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  /**
   * The cloud's clock minus the device's, in milliseconds, from the last reply that carried
   * server_time (taken at the middle of the request); null before any.
   */
  skew(): number | null {
    return this.lastSkew;
  }

  /**
   * A form-encoded POST to `endpoint` with a fresh DPoP proof. `endpoint` must be the cloud's:
   * under its https origin (what the forms carry, a join key among them, goes nowhere else).
   */
  async post(endpoint: string, form: Record<string, string>): Promise<OAuthReply> {
    return (await this.exchange(endpoint, form)).reply;
  }

  /** post(), with when the request was sent by the device's clock. */
  private async exchange(
    endpoint: string,
    form: Record<string, string>,
  ): Promise<{ reply: OAuthReply; sent: number }> {
    const sent = this.now();
    const unreachable = (reason: string) => ({
      reply: { kind: "unreachable" as const, reason } as {
        kind: "unreachable";
        reason: string;
        untrusted?: true;
        code?: string;
        afterMs?: number;
      },
      sent,
    });
    if (!endpoint.startsWith(`${this.o.address.origin}/`)) {
      return unreachable(`${endpoint} is not under the address joined, ${this.o.address.origin}`);
    }
    let res: Response;
    let text: string;
    try {
      const proof = dpopProof(this.o.key, { htm: "POST", htu: endpoint, now: sent });
      res = await (this.o.fetch ?? fetch)(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
          dpop: proof,
        },
        body: new URLSearchParams(form).toString(),
        // A token never goes to another address than the one asked.
        redirect: "error",
        signal:
          this.o.signal === undefined
            ? AbortSignal.timeout(this.o.timeoutMs ?? REQUEST_TIMEOUT_MS)
            : AbortSignal.any([
                AbortSignal.timeout(this.o.timeoutMs ?? REQUEST_TIMEOUT_MS),
                this.o.signal,
              ]),
      });
      text = await readCapped(res, MAX_REPLY_BYTES);
    } catch (err) {
      // undici says only "fetch failed"; what failed is in its cause.
      const e = err as Error & { cause?: { message?: unknown } };
      const cause = typeof e.cause?.message === "string" ? `: ${e.cause.message}` : "";
      const code = (e.cause as { code?: unknown } | undefined)?.code;
      const r = unreachable(`${e.message}${cause}`);
      // TLS refused the certificate: said as such, for device join to say what that may mean.
      if (typeof code === "string" && UNTRUSTED_CERTIFICATE.has(code)) r.reply.untrusted = true;
      const system = systemCode(err);
      if (system !== null) Object.assign(r.reply, { code: system, afterMs: this.now() - sent });
      return r;
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return unreachable(`HTTP ${res.status}, not a JSON reply`);
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      return unreachable(`HTTP ${res.status}, not a JSON object`);
    }
    const o = body as Record<string, unknown>;
    const serverTime = isMillis(o["server_time"]) ? (o["server_time"] as number) : null;
    if (serverTime !== null) this.lastSkew = serverTime - (sent + this.now()) / 2;
    if (res.status >= 200 && res.status < 300) {
      return { reply: { kind: "ok", status: res.status, body: o, serverTime }, sent };
    }
    if (typeof o["error"] !== "string") {
      return unreachable(`HTTP ${res.status} without an OAuth error`);
    }
    const error: OAuthReply = {
      kind: "error",
      status: res.status,
      error: o["error"],
      description: typeof o["error_description"] === "string" ? o["error_description"] : null,
      batolinError: typeof o["batolin_error"] === "string" ? o["batolin_error"] : null,
      serverTime,
      retryAfterS: retryAfter(res.headers.get("retry-after")),
    };
    return { reply: error, sent };
  }

  /** A new access token by the device key (jwt-bearer). */
  async renew(): Promise<RenewResult> {
    const endpoint = this.o.address.tokenEndpoint;
    const { reply, sent } = await this.exchange(endpoint, {
      grant_type: JWT_BEARER,
      assertion: renewalAssertion(this.o.key, this.o.audience ?? endpoint, this.now()),
    });
    if (reply.kind !== "ok") return { ok: false, reply };
    // Its expiry counted from when it was asked for: an estimate on the short side.
    const token = tokenFrom(reply.body, this.o.key, sent);
    if (typeof token === "string")
      return { ok: false, reply: { kind: "unreachable", reason: token } };
    return { ok: true, token };
  }
}

/**
 * The access token in a token endpoint's success body (any grant), with its expiry by the
 * device's clock counted from `sent` (when the request went: on the short side); or why the
 * body is not one: token_type DPoP, a non-empty access_token, a positive whole expires_in, and
 * device_id this device's.
 */
export function tokenFrom(
  body: Record<string, unknown>,
  key: DeviceKey,
  sent: number,
): AccessToken | string {
  const { access_token: token, token_type: type, expires_in: expiresIn, device_id: id } = body;
  if (typeof type !== "string" || type.toLowerCase() !== "dpop") {
    return "the token reply's token_type is not DPoP";
  }
  if (typeof token !== "string" || token === "") return "the token reply has no access_token";
  if (typeof expiresIn !== "number" || !Number.isSafeInteger(expiresIn) || expiresIn <= 0) {
    return "the token reply's expires_in is not a positive whole number";
  }
  if (id !== key.thumbprint) return "the token reply's device_id is not this device's";
  return { token, expiresAt: sent + expiresIn * 1000, deviceId: id };
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (res.body === null) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new Error(`HTTP ${res.status}, the reply is over ${max} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function isMillis(v: unknown): boolean {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0;
}

function retryAfter(value: string | null): number | null {
  if (value === null || !/^\d{1,9}$/.test(value.trim())) return null;
  return Number(value.trim());
}
