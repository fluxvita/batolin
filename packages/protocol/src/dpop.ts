// The parts of a DPoP proof (RFC 9449, 5.10) the device makes and the cloud checks the same
// way: the canonical form of an address htu is compared in, and the ath of an access token.

import { createHash } from "node:crypto";

/**
 * An address in the canonical form 5.10 compares htu by: no query or fragment, scheme and host
 * lower case, the default port left out. Null when it is not an https, http, wss or ws address,
 * or carries a user name or password.
 */
export function canonicalUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!["https:", "http:", "wss:", "ws:"].includes(url.protocol)) return null;
  if (url.username !== "" || url.password !== "") return null;
  // URL already lower-cases scheme and host and drops a default port.
  return `${url.protocol}//${url.host}${url.pathname}`;
}

/** The ath of an access token: base64url(SHA-256(token)). */
export function accessTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}
