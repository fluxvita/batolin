// A LAN hub's pinned certificate (4.15 cloud.json "已经钉住的连接", 5.11): the hub's self-signed
// certificate is the one trust anchor given to TLS, and the certificate presented must be it by
// its DER's SHA-256; no host name is checked. Both are needed: TLS checks the chain first and
// calls checkServerIdentity only when it passed, so a fingerprint check alone never runs against
// another certificate, and the anchor alone would take any certificate it signed (none, for a
// CA:FALSE leaf, but the fingerprint does not rely on that). rejectUnauthorized stays true.
//
// Both the token endpoint (HTTPS) and the device connection (wss) go through it: fetch cannot
// be given a trust anchor without a dependency, so the token requests are made with node:https.

import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { type PeerCertificate, type TLSSocket, connect as tlsConnect } from "node:tls";
import { pemOf } from "../hub/lan/certificate.ts";
import { type CloudFile, certificateFingerprint } from "./cloud-file.ts";

/** What is pinned: the certificate's DER in base64url and its SHA-256 in base64url. */
export interface Pin {
  certificate: string;
  fingerprint: string;
}

/** The TLS options of a pinned connection. */
export interface PinnedTls {
  ca: string[];
  checkServerIdentity: (host: string, cert: PeerCertificate) => Error | undefined;
  rejectUnauthorized: true;
  /** A LAN hub speaks TLS 1.3 only (5.11). */
  minVersion: "TLSv1.3";
}

/** The most a pinned fetch reads of a reply (the token endpoint's are far smaller). */
export const MAX_PINNED_REPLY_BYTES = 1024 * 1024;

/** cloud.json's pin, or null for a public deployment's. */
export function pinOf(file: CloudFile): Pin | null {
  if (file.mode !== "lan" || file.certificate === undefined || file.fingerprint === undefined) {
    return null;
  }
  return { certificate: file.certificate, fingerprint: file.fingerprint };
}

/** The TLS options that pin `pin`: it alone as the trust anchor, and its fingerprint compared. */
export function pinnedTls(pin: Pin): PinnedTls {
  return {
    ca: [pemOf(Buffer.from(pin.certificate, "base64url"))],
    checkServerIdentity: (_host, cert) =>
      cert.raw !== undefined && certificateFingerprint(cert.raw) === pin.fingerprint
        ? undefined
        : new Error("the hub presented another certificate than the pinned one"),
    rejectUnauthorized: true,
    minVersion: "TLSv1.3",
  };
}

/**
 * A fetch for the token client over a pinned connection: POST (or GET) with a string body, the
 * headers given, no redirect followed, the reply read up to MAX_PINNED_REPLY_BYTES.
 */
export function pinnedFetch(pin: Pin): typeof fetch {
  const tls = pinnedTls(pin);
  return ((input: string | URL | Request, init: RequestInit = {}) =>
    requestOver(input, init, () => tls)) as typeof fetch;
}

/**
 * A join's fetch (4.15 "加入的那一次连接", 5.11 "加入的端点"): nothing is pinned yet. The first
 * request's connection takes the certificate the hub presents (self-signed: no chain to check)
 * and records it, once the handshake is done and before a byte of the request is written; every
 * later request goes over pinnedTls of that certificate, so a connection presenting another
 * fails its handshake before anything is sent. The check code (or a pairing code) is what tells
 * whether the certificate recorded is the hub's. The record is this join's alone.
 */
export function observingFetch(): { fetch: typeof fetch; pin(): Pin | null } {
  let seen: Pin | null = null;
  let first: Promise<void> | null = null;
  const f = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (seen === null && first === null) {
      // The first one: a connection made here, its certificate recorded, then given to the
      // request (nothing written on it before).
      let socket: TLSSocket | null = null;
      first = (async () => {
        socket = await observe(url, init.signal ?? undefined);
        const der = socket.getPeerCertificate(true).raw;
        seen = { certificate: der.toString("base64url"), fingerprint: certificateFingerprint(der) };
      })();
      try {
        await first;
      } catch (err) {
        first = null;
        throw err;
      }
      const given = socket as unknown as TLSSocket;
      return requestOver(input, init, () => ({ createConnection: () => given }));
    }
    await first;
    if (seen === null) throw new TypeError("the join's first connection failed");
    const tls = pinnedTls(seen);
    return requestOver(input, init, () => tls);
  }) as typeof fetch;
  return { fetch: f, pin: () => seen };
}

/** How long the observing handshake, and then GET /lan/moved, may each take (5.11). */
export const OBSERVE_MS = 5000;

/** A hub found by its broadcast, seen on one connection: its certificate, and its hub.moved. */
export interface ObservedHub {
  /** The certificate it presented (DER). */
  certificate: Buffer;
  /**
   * GET /lan/moved on that same connection, once: its hub.moved as given, null when it has none
   * (404). Nothing else is ever sent on the connection: no token, no DPoP proof (5.11).
   */
  moved(): Promise<unknown>;
  close(): void;
}

/**
 * A connection to a hub found by its broadcast (5.11 "地址变了"), its certificate recorded and
 * not checked (the caller compares it with the one pinned, or with a hub.moved's).
 */
export async function observeHub(
  origin: string,
  signal?: AbortSignal,
  timeoutMs: number = OBSERVE_MS,
): Promise<ObservedHub> {
  const url = new URL(origin);
  const socket = await observe(url, signal, timeoutMs);
  const der = socket.getPeerCertificate(true).raw;
  let asked = false;
  return {
    certificate: der,
    moved: async () => {
      if (asked) throw new Error("one request on an observed connection");
      asked = true;
      // A peer that never answers: given up in time, the connection closed (5.11).
      const limit = AbortSignal.timeout(timeoutMs);
      try {
        const res = await requestOver(
          new URL("/lan/moved", url).href,
          {
            method: "GET",
            signal: signal === undefined ? limit : AbortSignal.any([signal, limit]),
          },
          () => ({ createConnection: () => socket }),
        );
        if (res.status === 404) return null;
        if (res.status !== 200) throw new Error(`/lan/moved answered ${res.status}`);
        return (await res.json()) as unknown;
      } catch (err) {
        socket.destroy();
        throw err;
      }
    },
    close: () => socket.destroy(),
  };
}

/** A TLS connection to `url`'s host, any certificate taken; resolves once its handshake is done. */
function observe(
  url: URL,
  signal: AbortSignal | undefined,
  timeoutMs?: number,
): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    if (url.protocol !== "https:") {
      reject(new TypeError(`only https:// is used: ${url.href}`));
      return;
    }
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const socket = tlsConnect({
      host,
      port: url.port === "" ? 443 : Number(url.port),
      // SNI names a host, never an address (RFC 6066).
      ...(isIP(host) === 0 ? { servername: host } : {}),
      // Nothing to check it against yet: recorded, and the check code decides.
      rejectUnauthorized: false,
      // A LAN hub speaks TLS 1.3 only (5.11).
      minVersion: "TLSv1.3",
    });
    // A peer that takes the connection and never finishes the handshake: given up (5.11).
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => fail(new Error("no TLS handshake in time")), timeoutMs);
    const fail = (err: Error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    };
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(socket);
    });
    socket.once("error", fail);
    const onAbort = () => fail(new Error("aborted"));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** One request over https with `options()` (TLS options, or a connection made already). */
function requestOver(
  input: string | URL | Request,
  init: RequestInit,
  options: () => PinnedTls | { createConnection: () => TLSSocket },
): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  return new Promise<Response>((resolve, reject) => {
    if (url.protocol !== "https:") {
      reject(new TypeError(`only https:// is used: ${url.href}`));
      return;
    }
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const body = typeof init.body === "string" ? init.body : undefined;
    const given = options();
    const req = httpsRequest(
      {
        ...given,
        host: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port === "" ? 443 : Number(url.port),
        path: `${url.pathname}${url.search}`,
        method: init.method ?? "GET",
        headers:
          body === undefined ? headers : { ...headers, "content-length": Buffer.byteLength(body) },
        // A connection given is used only without an agent (agent: false would make one, and its
        // own connection).
        ...("createConnection" in given ? {} : { agent: false }),
        ...(init.signal ? { signal: init.signal } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_PINNED_REPLY_BYTES) {
            res.destroy(new Error("the reply is too large"));
            return;
          }
          chunks.push(c);
        });
        res.on("error", reject);
        res.on("end", () => {
          const h = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === "string") h.set(k, v);
            else if (Array.isArray(v)) for (const x of v) h.append(k, x);
          }
          const status = res.statusCode ?? 0;
          // A Response with a null-body status takes no body.
          const nullBody = status === 204 || status === 205 || status === 304;
          resolve(new Response(nullBody ? null : Buffer.concat(chunks), { status, headers: h }));
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
