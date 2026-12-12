// What a confirmation or rejection on a LAN hub signs (5.11 "人在场"; test vectors in
// docs/zh-CN/research/lan-hub-test-vectors.md): the domain's UTF-8, 0x00, the network id's 16
// bytes, the proposal content's SHA-256 (32 bytes, over the content's JCS text) and the nonce's
// bytes. ES256 hashes it once itself. One copy, for the command line that signs and the hub that
// checks: the two cannot drift apart.

import { b64url } from "../jws.ts";

/** What a signature is over: confirming or rejecting a proposal. */
export type ConfirmKind = "confirm" | "reject";

const DOMAIN: Record<ConfirmKind, string> = {
  confirm: "batolin-lan-confirm-v1",
  reject: "batolin-lan-reject-v1",
};

/** A network id (5.10): 22 base64url characters, 16 bytes. */
const NETWORK_ID = /^[A-Za-z0-9_-]{22}$/;

/** A preimage that cannot be made: an id, a nonce or a hash not of its form. */
export class PreimageError extends Error {}

/**
 * The bytes a confirmation (or rejection) signs. The network id and the nonce are decoded
 * strictly: one spelling of each. Throws PreimageError.
 */
export function confirmationPreimage(
  kind: ConfirmKind,
  networkId: string,
  contentHash: Buffer,
  nonce: string,
): Buffer {
  if (contentHash.length !== 32) throw new PreimageError("the content's hash is 32 bytes");
  if (!NETWORK_ID.test(networkId)) {
    throw new PreimageError("a network id is 22 base64url characters");
  }
  let id: Buffer;
  let n: Buffer;
  try {
    id = b64url(networkId);
    n = b64url(nonce);
  } catch (e) {
    throw new PreimageError(`not base64url: ${(e as Error).message}`);
  }
  if (id.length !== 16) throw new PreimageError("a network id is 16 bytes");
  // 5.11: the hub's nonce is 32 random bytes; nothing shorter is signed.
  if (n.length !== 32) throw new PreimageError("the nonce is 32 bytes");
  return Buffer.concat([Buffer.from(DOMAIN[kind], "utf8"), Buffer.from([0]), id, contentHash, n]);
}
