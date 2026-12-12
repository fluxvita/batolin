// A new confirmation key's public JWK for tests (5.11 "人在场"): P-256, {kty, crv, x, y} only.
// A new one each time: a key is registered to one device only.

import { generateKeyPairSync } from "node:crypto";

export function confirmJwk(): { kty: string; crv: string; x: string; y: string } {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { kty, crv, x, y } = publicKey.export({ format: "jwk" });
  return { kty: kty as string, crv: crv as string, x: x as string, y: y as string };
}
