import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type { PasskeyAnswer } from "../src/local/setup-passkey.ts";

// An authenticator of a test's own: what a browser hands back of a passkey, made here. Anything of it
// can be made wrong.

export interface Wrong {
  type?: string;
  challenge?: string;
  origin?: string;
  crossOrigin?: boolean;
  rp?: string;
  flags?: number;
}

export function authenticator() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x = "", y = "" } = publicKey.export({ format: "jwk" });
  const id = randomBytes(20);
  const data = (type: string, challenge: string, origin: string, wrong: Wrong) => {
    const said = { type, challenge, origin, crossOrigin: false, ...wrong };
    const { rp = "localhost", flags: _f, ...client } = said;
    return {
      client: Buffer.from(JSON.stringify(client)),
      rp: createHash("sha256").update(rp).digest(),
    };
  };
  return {
    id: id.toString("base64url"),
    make(challenge: string, origin: string, wrong: Wrong = {}): PasskeyAnswer {
      const { client, rp } = data("webauthn.create", challenge, origin, wrong);
      const length = Buffer.alloc(2);
      length.writeUInt16BE(id.length);
      const cose = Buffer.concat([
        ...[Buffer.from("a5010203262001215820", "hex"), Buffer.from(x, "base64url")],
        ...[Buffer.from("225820", "hex"), Buffer.from(y, "base64url")],
      ]);
      const flags = Buffer.from([wrong.flags ?? 0x45]);
      const auth = Buffer.concat([rp, flags, Buffer.alloc(4), Buffer.alloc(16), length, id, cose]);
      return {
        id: id.toString("base64url"),
        client_data: client.toString("base64url"),
        auth_data: auth.toString("base64url"),
      };
    },
    sign(challenge: string, origin: string, wrong: Wrong = {}): PasskeyAnswer {
      const { client, rp } = data("webauthn.get", challenge, origin, wrong);
      const auth = Buffer.concat([rp, Buffer.from([wrong.flags ?? 0x05]), Buffer.alloc(4)]);
      const signed = Buffer.concat([auth, createHash("sha256").update(client).digest()]);
      return {
        id: id.toString("base64url"),
        client_data: client.toString("base64url"),
        auth_data: auth.toString("base64url"),
        signature: sign("sha256", signed, privateKey).toString("base64url"),
      };
    },
  };
}
