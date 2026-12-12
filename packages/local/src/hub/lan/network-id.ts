// A LAN hub's network identifier (5.11): 128 bits in base64url, 22 characters, its one spelling
// only. A second spelling of the same bytes (the last character's unused bits set) is refused,
// as a JWK's coordinates are: the id goes into what is signed (lan:<network_id>, the
// confirmation's preimage), and two texts for one network would let them disagree.

import { b64url, JwsError } from "../jws.ts";

/** Whether `text` is a network id: 22 base64url characters, canonical, 16 bytes. */
export function isNetworkId(text: unknown): text is string {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(text)) return false;
  try {
    return b64url(text).length === 16;
  } catch (e) {
    if (e instanceof JwsError) return false;
    throw e;
  }
}
