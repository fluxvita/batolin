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
import type { PeerCertificate } from "node:tls";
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
  return ((input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return new Promise<Response>((resolve, reject) => {
      if (url.protocol !== "https:") {
        reject(new TypeError(`only https:// is used: ${url.href}`));
        return;
      }
      const headers = Object.fromEntries(new Headers(init.headers).entries());
      const body = typeof init.body === "string" ? init.body : undefined;
      const req = httpsRequest(
        {
          ...tls,
          host: url.hostname.replace(/^\[|\]$/g, ""),
          port: url.port === "" ? 443 : Number(url.port),
          path: `${url.pathname}${url.search}`,
          method: init.method ?? "GET",
          headers:
            body === undefined
              ? headers
              : { ...headers, "content-length": Buffer.byteLength(body) },
          agent: false,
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
  }) as typeof fetch;
}
