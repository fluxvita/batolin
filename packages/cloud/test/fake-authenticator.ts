// A software WebAuthn authenticator for the cloud's passkey tests (5.10): it makes what a
// browser hands the page after navigator.credentials.create() and .get() (attestation format
// "none"; ES256 or RS256 keys from node:crypto), and can be told to get any part of it wrong.
// Nothing here touches a real authenticator.

import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";

// ---- a minimal CBOR encoder (RFC 8949): what attestation objects and COSE keys use ----

type Cbor = number | string | Uint8Array | Cbor[] | Map<number | string, Cbor>;

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
  if (n < 0x10000) {
    const b = Buffer.alloc(3);
    b[0] = (major << 5) | 25;
    b.writeUInt16BE(n, 1);
    return b;
  }
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(n, 1);
  return b;
}

export function cbor(value: Cbor): Buffer {
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") {
    const bytes = Buffer.from(value, "utf8");
    return Buffer.concat([head(3, bytes.length), bytes]);
  }
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value]);
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(cbor)]);
  const parts: Buffer[] = [head(5, value.size)];
  for (const [k, v] of value) parts.push(cbor(k), cbor(v));
  return Buffer.concat(parts);
}

type Alg = -7 | -257 | -8;

const b64url = (data: Uint8Array | string) => Buffer.from(data).toString("base64url");
const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest();

/**
 * COSE key (RFC 9053) of a public key: EC2 P-256 for ES256 (-7), RSA for RS256 (-257), OKP
 * Ed25519 for EdDSA (-8, which passkeys here do not accept: for tests that it is refused).
 */
function coseKey(publicKey: KeyObject, alg: Alg): Buffer {
  const jwk = publicKey.export({ format: "jwk" });
  if (alg === -8) {
    return cbor(
      new Map<number, Cbor>([
        [1, 1],
        [3, -8],
        [-1, 6],
        [-2, Buffer.from(jwk.x as string, "base64url")],
      ]),
    );
  }
  if (alg === -7) {
    return cbor(
      new Map<number, Cbor>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x as string, "base64url")],
        [-3, Buffer.from(jwk.y as string, "base64url")],
      ]),
    );
  }
  return cbor(
    new Map<number, Cbor>([
      [1, 3],
      [3, -257],
      [-1, Buffer.from(jwk.n as string, "base64url")],
      [-2, Buffer.from(jwk.e as string, "base64url")],
    ]),
  );
}

/** What a ceremony gets wrong, if anything. */
export interface Faults {
  type?: string;
  origin?: string;
  challenge?: string;
  rpId?: string;
  up?: boolean;
  uv?: boolean;
  /** Backup eligible and backup state (a synced passkey has both). */
  be?: boolean;
  bs?: boolean;
  /** The signature is made over other bytes (assertion). */
  badSignature?: boolean;
  /** The sign count to report (assertion), instead of the next one. */
  signCount?: number;
  /** Client data as from a frame of another site. */
  crossOrigin?: boolean;
  topOrigin?: string;
  /** An attestation format other than "none" (its statement left empty). */
  fmt?: string;
  /** The user handle to report (assertion), instead of the credential's. */
  userHandle?: string;
  /** The transports to report (registration), instead of ["internal"]. */
  transports?: unknown;
}

export interface Credential {
  id: Buffer;
  alg: Alg;
  privateKey: KeyObject;
  publicKey: KeyObject;
  aaguid: Buffer;
  signCount: number;
  userHandle: Buffer | null;
}

export class FakeAuthenticator {
  readonly credentials: Credential[] = [];
  /** The sign count is kept (and counted up) only when true: some authenticators always say 0. */
  counts = true;

  /** The response to navigator.credentials.create() for these options, as the page sends it. */
  create(
    o: {
      challenge: string;
      rpId: string;
      origin: string;
      userId: string;
      alg?: Alg;
      /** Registers this credential again (its id and key) instead of making a new one. */
      reuse?: Credential;
    },
    f: Faults = {},
  ) {
    const alg = o.reuse?.alg ?? o.alg ?? -7;
    const keys =
      o.reuse !== undefined
        ? { privateKey: o.reuse.privateKey, publicKey: o.reuse.publicKey }
        : alg === -7
          ? generateKeyPairSync("ec", { namedCurve: "P-256" })
          : alg === -8
            ? generateKeyPairSync("ed25519")
            : generateKeyPairSync("rsa", { modulusLength: 2048 });
    const credential: Credential = o.reuse ?? {
      id: randomBytes(16),
      alg,
      privateKey: keys.privateKey,
      publicKey: keys.publicKey,
      aaguid: Buffer.from("0123456789abcdef0123456789abcdef", "hex"),
      signCount: 0,
      userHandle: Buffer.from(o.userId, "base64url"),
    };
    if (o.reuse === undefined) this.credentials.push(credential);
    const clientData = this.clientData("webauthn.create", o, f);
    const idLen = Buffer.alloc(2);
    idLen.writeUInt16BE(credential.id.length);
    const authData = Buffer.concat([
      this.authHead(f.rpId ?? o.rpId, f, true, 0),
      credential.aaguid,
      idLen,
      credential.id,
      coseKey(credential.publicKey, alg),
    ]);
    const attestationObject = cbor(
      new Map<string, Cbor>([
        ["fmt", f.fmt ?? "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]),
    );
    return {
      id: b64url(credential.id),
      rawId: b64url(credential.id),
      type: "public-key" as const,
      response: {
        clientDataJSON: b64url(clientData),
        attestationObject: b64url(attestationObject),
        transports: (f.transports ?? ["internal"]) as string[],
      },
      clientExtensionResults: {},
      authenticatorAttachment: "platform" as const,
    };
  }

  /** The response to navigator.credentials.get() with the credential `id` (default the last). */
  get(o: { challenge: string; rpId: string; origin: string; id?: string }, f: Faults = {}) {
    const credential =
      o.id === undefined
        ? this.credentials.at(-1)
        : this.credentials.find((c) => b64url(c.id) === o.id);
    if (credential === undefined) throw new Error("no such credential");
    if (this.counts) credential.signCount += 1;
    const count = f.signCount ?? (this.counts ? credential.signCount : 0);
    const clientData = this.clientData("webauthn.get", o, f);
    const authData = this.authHead(f.rpId ?? o.rpId, f, false, count);
    const signed = Buffer.concat([authData, sha256(f.badSignature ? "other bytes" : clientData)]);
    // ECDSA signatures in WebAuthn are DER (node's default); RSA is PKCS#1 v1.5.
    const signature = sign(credential.alg === -8 ? null : "sha256", signed, credential.privateKey);
    return {
      id: b64url(credential.id),
      rawId: b64url(credential.id),
      type: "public-key" as const,
      response: {
        clientDataJSON: b64url(clientData),
        authenticatorData: b64url(authData),
        signature: b64url(signature),
        ...(f.userHandle !== undefined
          ? { userHandle: f.userHandle }
          : credential.userHandle === null
            ? {}
            : { userHandle: b64url(credential.userHandle) }),
      },
      clientExtensionResults: {},
      authenticatorAttachment: "platform" as const,
    };
  }

  private clientData(type: string, o: { challenge: string; origin: string }, f: Faults): Buffer {
    return Buffer.from(
      JSON.stringify({
        type: f.type ?? type,
        challenge: f.challenge ?? o.challenge,
        origin: f.origin ?? o.origin,
        crossOrigin: f.crossOrigin ?? false,
        ...(f.topOrigin === undefined ? {} : { topOrigin: f.topOrigin }),
      }),
    );
  }

  /** rpIdHash, flags, sign count; the AT flag when credential data follows. */
  private authHead(rpId: string, f: Faults, attested: boolean, count: number): Buffer {
    let flags = 0;
    if (f.up ?? true) flags |= 0x01;
    if (f.uv ?? true) flags |= 0x04;
    if (f.be ?? false) flags |= 0x08;
    if (f.bs ?? false) flags |= 0x10;
    if (attested) flags |= 0x40;
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(count);
    return Buffer.concat([sha256(rpId), Buffer.from([flags]), counter]);
  }
}
