// A LAN hub's pinned certificate (4.15 cloud.json "已经钉住的连接", 5.11): the hub's self-signed
// certificate is the one trust anchor given to TLS, and the certificate presented must be it by
// its DER's SHA-256; no host name is checked. Both are needed: TLS checks the chain first and
// calls checkServerIdentity only when it passed, so a fingerprint check alone never runs against
// another certificate, and the anchor alone would take any certificate it signed (none, for a
// CA:FALSE leaf, but the fingerprint does not rely on that). rejectUnauthorized stays true.
//
// Both the token endpoint (HTTPS) and the device connection (wss) go through it: fetch cannot
// be given a trust anchor without a dependency, so the token requests are made with node:https.

import type { TLSSocket } from "node:tls";
import { pemOf } from "../hub/lan/certificate.ts";
import { observe, type PinnedTls, requestOver } from "../hub/lan/observe.ts";
import { type CloudFile, certificateFingerprint } from "./cloud-file.ts";

/** What is pinned: the certificate's DER in base64url and its SHA-256 in base64url. */
export interface Pin {
  certificate: string;
  fingerprint: string;
}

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
