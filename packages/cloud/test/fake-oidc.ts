// A fake OIDC provider for the cloud's login tests: started on 127.0.0.1, it serves discovery,
// its JWKS, an authorization endpoint that approves at once (redirecting with a code), a token
// endpoint that checks the client and PKCE (S256) and issues an ID token, and userinfo. ID tokens
// are ES256, signed with node:crypto. A test can make it issue a bad token, rotate its key, or
// look at what it was asked. Nothing here talks to a real provider.

import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeUser {
  sub: string;
  name?: string;
  email?: string;
  email_verified?: boolean;
  /** Extra ID token claims (e.g. an organisation claim). */
  claims?: Record<string, unknown>;
}

/** What the next ID token gets wrong, if anything. */
export type Fault =
  | "none"
  | "bad_signature"
  | "alg_none"
  | "wrong_iss"
  | "wrong_aud"
  | "expired"
  | "wrong_nonce"
  | "unknown_kid";

interface Key {
  kid: string;
  privateKey: KeyObject;
  jwk: Record<string, unknown>;
}

interface PendingCode {
  clientId: string;
  redirectUri: string;
  challenge: string | null;
  method: string | null;
  nonce: string | null;
  user: FakeUser;
}

const b64url = (data: Buffer | string) => Buffer.from(data).toString("base64url");

function newKey(): Key {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const kid = randomBytes(6).toString("hex");
  return {
    kid,
    privateKey,
    jwk: { ...publicKey.export({ format: "jwk" }), kid, alg: "ES256", use: "sig" },
  };
}

export class FakeOidc {
  readonly clientId: string;
  readonly clientSecret: string;
  /** Who logs in at the authorization endpoint next. */
  user: FakeUser = {
    sub: "u-1",
    name: "Alice Example",
    email: "alice@example.com",
    email_verified: true,
  };
  fault: Fault = "none";
  /** An issuer to give in discovery and ID tokens other than the real one (a trailing slash). */
  issuerOverride: string | null = null;
  /** The discovery endpoint takes the connection and never answers. */
  hangDiscovery = false;
  /** Seconds from now the next ID tokens expire at, when set (e.g. -30). */
  expOffsetS: number | null = null;
  /** The authorization requests received (their query), newest last. */
  readonly authorizeRequests: URLSearchParams[] = [];
  /** The token requests received (their form), newest last. */
  readonly tokenRequests: URLSearchParams[] = [];
  private keys: Key[] = [newKey()];
  private readonly codes = new Map<string, PendingCode>();
  private readonly tokens = new Map<string, FakeUser>();
  private server: Server | null = null;
  issuer = "";

  constructor(clientId = "batolin-test", clientSecret = "fake-secret") {
    this.clientId = clientId;
    this.clientSecret = clientSecret;
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err: unknown) => {
        res.writeHead(500);
        res.end(String(err));
      });
    });
    await new Promise<void>((resolve) => this.server?.listen(0, "127.0.0.1", resolve));
    this.issuer = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (server === null) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** A new signing key, published beside the old one; tokens are signed with the new one. */
  rotate(): void {
    this.keys = [newKey(), ...this.keys];
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.issuer);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    switch (url.pathname) {
      case "/.well-known/openid-configuration":
        if (this.hangDiscovery) return;
        return json(200, {
          issuer: this.issuerOverride ?? this.issuer,
          authorization_endpoint: `${this.issuer}/authorize`,
          token_endpoint: `${this.issuer}/token`,
          userinfo_endpoint: `${this.issuer}/userinfo`,
          jwks_uri: `${this.issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["ES256"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
        });
      case "/jwks":
        return json(200, { keys: this.keys.map((k) => k.jwk) });
      case "/authorize":
        return this.authorize(url, res);
      case "/token":
        return this.token(req, json);
      case "/userinfo": {
        const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
        const user = token === undefined ? undefined : this.tokens.get(token);
        if (user === undefined) return json(401, { error: "invalid_token" });
        return json(200, this.claimsOf(user));
      }
      default:
        return json(404, { error: "not_found" });
    }
  }

  private authorize(url: URL, res: ServerResponse): void {
    const q = url.searchParams;
    this.authorizeRequests.push(q);
    const redirectUri = q.get("redirect_uri");
    if (
      q.get("client_id") !== this.clientId ||
      redirectUri === null ||
      q.get("response_type") !== "code"
    ) {
      res.writeHead(400);
      res.end("bad authorization request");
      return;
    }
    const code = randomBytes(16).toString("base64url");
    this.codes.set(code, {
      clientId: this.clientId,
      redirectUri,
      challenge: q.get("code_challenge"),
      method: q.get("code_challenge_method"),
      nonce: q.get("nonce"),
      user: this.user,
    });
    const back = new URL(redirectUri);
    back.searchParams.set("code", code);
    const state = q.get("state");
    if (state !== null) back.searchParams.set("state", state);
    back.searchParams.set("iss", this.issuer);
    res.writeHead(302, { location: back.toString() });
    res.end();
  }

  private async token(
    req: IncomingMessage,
    json: (status: number, body: unknown) => void,
  ): Promise<void> {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const form = new URLSearchParams(raw);
    this.tokenRequests.push(form);
    const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const [id, secret] = basic
      ? Buffer.from(basic, "base64").toString().split(":").map(decodeURIComponent)
      : [form.get("client_id"), form.get("client_secret")];
    if (id !== this.clientId || secret !== this.clientSecret)
      return json(401, { error: "invalid_client" });
    if (form.get("grant_type") !== "authorization_code")
      return json(400, { error: "unsupported_grant_type" });
    const code = form.get("code") ?? "";
    const pending = this.codes.get(code);
    this.codes.delete(code); // single use
    if (pending === undefined || pending.redirectUri !== form.get("redirect_uri")) {
      return json(400, { error: "invalid_grant" });
    }
    const verifier = form.get("code_verifier");
    if (pending.challenge !== null) {
      const expected =
        verifier === null ? null : b64url(createHash("sha256").update(verifier).digest());
      if (pending.method !== "S256" || expected !== pending.challenge) {
        return json(400, { error: "invalid_grant", error_description: "PKCE" });
      }
    }
    const accessToken = randomBytes(16).toString("base64url");
    this.tokens.set(accessToken, pending.user);
    return json(200, {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: 300,
      id_token: this.idToken(pending),
    });
  }

  private claimsOf(user: FakeUser): Record<string, unknown> {
    const out: Record<string, unknown> = { sub: user.sub, ...(user.claims ?? {}) };
    if (user.name !== undefined) out["name"] = user.name;
    if (user.email !== undefined) out["email"] = user.email;
    if (user.email_verified !== undefined) out["email_verified"] = user.email_verified;
    return out;
  }

  private idToken(p: PendingCode): string {
    const now = Math.floor(Date.now() / 1000);
    const f = this.fault;
    const payload: Record<string, unknown> = {
      ...this.claimsOf(p.user),
      iss: f === "wrong_iss" ? "https://other.example" : (this.issuerOverride ?? this.issuer),
      aud: f === "wrong_aud" ? "someone-else" : p.clientId,
      iat: now - (f === "expired" ? 7200 : 0),
      exp:
        this.expOffsetS !== null ? now + this.expOffsetS : f === "expired" ? now - 3600 : now + 300,
    };
    if (p.nonce !== null) payload["nonce"] = f === "wrong_nonce" ? "not-the-nonce" : p.nonce;
    const key = this.keys[0] as Key;
    const header =
      f === "alg_none"
        ? { alg: "none", typ: "JWT" }
        : { alg: "ES256", typ: "JWT", kid: f === "unknown_kid" ? "no-such-kid" : key.kid };
    const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
    if (f === "alg_none") return `${input}.`;
    const signer = f === "bad_signature" ? newKey().privateKey : key.privateKey;
    const signature = sign("sha256", Buffer.from(input), {
      key: signer,
      dsaEncoding: "ieee-p1363",
    });
    return `${input}.${b64url(signature)}`;
  }
}
