// A fake device for the cloud's token tests (5.10): a P-256 key from jose, its thumbprint as the
// device id, DPoP proofs and renewal assertions signed with it, each part of which can be made
// wrong. Nothing here is a real device.

import { createHash, randomBytes } from "node:crypto";
import { calculateJwkThumbprint, exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";

/** The device's private key, as jose makes it. */
type PrivateKey = Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];

export interface ProofParts {
  htm?: string;
  htu?: string;
  accessToken?: string;
  /** Seconds; default the clock's now. */
  iat?: number;
  jti?: string | null;
  typ?: string;
  /** Another header jwk (e.g. one with its private part), instead of the device's. */
  jwk?: JWK;
  /** Signed by this device's key instead (a proof by another key than the header's). */
  signer?: FakeDevice;
  ath?: string;
}

export class FakeDevice {
  readonly id: string;
  readonly jwk: JWK;
  readonly privateJwk: JWK;
  private readonly privateKey: PrivateKey;
  now: () => number;

  private constructor(
    id: string,
    jwk: JWK,
    privateJwk: JWK,
    privateKey: PrivateKey,
    now: () => number,
  ) {
    this.id = id;
    this.jwk = jwk;
    this.privateJwk = privateJwk;
    this.privateKey = privateKey;
    this.now = now;
  }

  static async create(now: () => number = Date.now): Promise<FakeDevice> {
    const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable: true });
    const jwk = await exportJWK(publicKey);
    const privateJwk = await exportJWK(privateKey);
    return new FakeDevice(
      await calculateJwkThumbprint(jwk, "sha256"),
      jwk,
      privateJwk,
      privateKey,
      now,
    );
  }

  /** A DPoP proof for a request. */
  async proof(p: ProofParts): Promise<string> {
    const payload: Record<string, unknown> = {
      htm: p.htm ?? "GET",
      htu: p.htu ?? "",
      iat: p.iat ?? Math.floor(this.now() / 1000),
    };
    if (p.jti !== null) payload["jti"] = p.jti ?? randomBytes(16).toString("base64url");
    const ath =
      p.ath ??
      (p.accessToken === undefined
        ? undefined
        : createHash("sha256").update(p.accessToken).digest("base64url"));
    if (ath !== undefined) payload["ath"] = ath;
    const signer = p.signer ?? this;
    return new SignJWT(payload)
      .setProtectedHeader({ alg: "ES256", typ: p.typ ?? "dpop+jwt", jwk: p.jwk ?? this.jwk })
      .sign(signer.privateKey);
  }

  /**
   * A proposal submission (proposal.submit): `payload` signed by this device's key, the public key
   * in the header (or `jwk`, a key given in its place), typ batolin-proposal+jwt (or `typ`, or
   * none for null).
   */
  async submission(
    payload: Record<string, unknown>,
    o: { jwk?: JWK; typ?: string | null } = {},
  ): Promise<string> {
    const typ = o.typ === undefined ? "batolin-proposal+jwt" : o.typ;
    return new SignJWT(payload)
      .setProtectedHeader({
        alg: "ES256",
        jwk: o.jwk ?? this.jwk,
        ...(typ === null ? {} : { typ }),
      })
      .sign(this.privateKey);
  }

  /** A renewal assertion (jwt-bearer). */
  async assertion(o: {
    aud: string | string[];
    iss?: string;
    sub?: string;
    lifetime?: number;
    iat?: number;
    jti?: string;
  }): Promise<string> {
    const iat = o.iat ?? Math.floor(this.now() / 1000);
    return new SignJWT({ jti: o.jti ?? randomBytes(16).toString("base64url") })
      .setProtectedHeader({ alg: "ES256" })
      .setIssuer(o.iss ?? this.id)
      .setSubject(o.sub ?? this.id)
      .setAudience(o.aud)
      .setIssuedAt(iat)
      .setExpirationTime(iat + (o.lifetime ?? 30))
      .sign(this.privateKey);
  }
}
