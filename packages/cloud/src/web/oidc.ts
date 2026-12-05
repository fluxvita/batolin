// Any standard OIDC provider (5.1, 5.10): the authorization code flow with PKCE (S256), `state`
// and `nonce`, through oauth4webapi (decision 0011). The ID token is checked for `iss`, `aud`,
// `exp`, `nonce` and `azp` by the library, and its signature against the provider's JWKS
// explicitly (the library leaves that to the caller for a token received over TLS; 5.10 asks
// for it). Allowed signature algorithms are listed here, not left to the provider.

import * as oauth from "oauth4webapi";
import type { ProviderConfig } from "../config.ts";
import type { LoginIdentity } from "./accounts.ts";
import { type IdentityProvider, LoginError, type LoginStart } from "./providers.ts";

/** The ID token signature algorithms accepted: asymmetric only (never `none`, never HMAC). */
export const ID_TOKEN_ALGS = ["RS256", "PS256", "ES256", "EdDSA"];

/** How much clock difference with the provider is tolerated (seconds). */
export const CLOCK_TOLERANCE_S = 60;

/** How long a request to the provider may take (discovery, token, JWKS). */
export const PROVIDER_TIMEOUT_MS = 10_000;

export class OidcProvider implements IdentityProvider {
  readonly id: string;
  readonly usesNonce = true;
  private readonly config: ProviderConfig;
  private readonly client: oauth.Client;
  private readonly auth: oauth.ClientAuth;
  private readonly insecure: boolean;
  private server: Promise<oauth.AuthorizationServer> | null = null;
  private readonly timeoutMs: number;

  constructor(config: ProviderConfig, secret: string, timeoutMs = PROVIDER_TIMEOUT_MS) {
    this.timeoutMs = timeoutMs;
    this.id = config.id;
    this.config = config;
    this.client = {
      client_id: config.clientId,
      // The library takes a list here too (it checks the header's alg is in it).
      id_token_signed_response_alg: ID_TOKEN_ALGS as unknown as string,
      [oauth.clockTolerance]: CLOCK_TOLERANCE_S,
    };
    this.auth = oauth.ClientSecretBasic(secret);
    // Only a loopback issuer may be http (the configuration checks it): tests, development.
    this.insecure = new URL(config.issuer).protocol === "http:";
  }

  /** Options for each request to the provider: a timeout, and http only for a loopback issuer. */
  private requestOptions() {
    const signal = () => AbortSignal.timeout(this.timeoutMs);
    return this.insecure ? { signal, [oauth.allowInsecureRequests]: true } : { signal };
  }

  async authorizationUrl(start: LoginStart): Promise<URL> {
    const as = await this.discover();
    if (as.authorization_endpoint === undefined) {
      throw new LoginError(`${this.id}: no authorization_endpoint in the discovery document`);
    }
    const url = new URL(as.authorization_endpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", this.config.clientId);
    url.searchParams.set("redirect_uri", start.redirectUri);
    url.searchParams.set("scope", "openid profile email");
    url.searchParams.set("state", start.state);
    url.searchParams.set("nonce", start.nonce ?? "");
    url.searchParams.set("code_challenge", await oauth.calculatePKCECodeChallenge(start.verifier));
    url.searchParams.set("code_challenge_method", "S256");
    return url;
  }

  async finish(callback: URL, start: LoginStart): Promise<LoginIdentity> {
    if (start.nonce === null) throw new LoginError(`${this.id}: a login without a nonce`);
    const as = await this.discover();
    const options = this.requestOptions();
    // The provider refused (or the person cancelled): say which, by its error code only.
    const refused = callback.searchParams.get("error");
    if (refused !== null) {
      const code = /^[a-z0-9_.-]{1,64}$/i.test(refused) ? refused : "(malformed)";
      throw new LoginError(`${this.id}: the provider answered error=${code}`);
    }
    try {
      const params = oauth.validateAuthResponse(as, this.client, callback, start.state);
      const response = await oauth.authorizationCodeGrantRequest(
        as,
        this.client,
        this.auth,
        params,
        start.redirectUri,
        start.verifier,
        options,
      );
      const result = await oauth.processAuthorizationCodeResponse(as, this.client, response, {
        expectedNonce: start.nonce,
        requireIdToken: true,
      });
      await oauth.validateApplicationLevelSignature(as, response, options);
      const claims = oauth.getValidatedIdTokenClaims(result);
      if (claims === undefined) throw new LoginError(`${this.id}: no ID token`);
      return this.identity(claims);
    } catch (err) {
      if (err instanceof LoginError) throw err;
      throw new LoginError(`${this.id}: ${(err as Error).message}`, { cause: err });
    }
  }

  /**
   * The identity from the checked ID token claims: (iss, sub), as !137 set for OIDC. The
   * organisation claim is a string or an array of strings, each taken whole (a string is not
   * split on commas or spaces). An email is verified only when `email_verified` is true.
   */
  private identity(claims: oauth.IDToken): LoginIdentity {
    const text = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
    const orgClaim = this.config.orgClaim;
    const raw = orgClaim === null ? undefined : claims[orgClaim];
    const orgs = (Array.isArray(raw) ? raw : [raw]).filter(
      (o): o is string => typeof o === "string" && o !== "",
    );
    return {
      provider: this.id,
      issuer: claims.iss,
      subject: claims.sub,
      displayName: text(claims["name"]) ?? text(claims["preferred_username"]),
      email: text(claims["email"]),
      emailVerified: claims["email_verified"] === true,
      orgs,
    };
  }

  /**
   * The provider's discovery document, fetched once and kept until the process restarts (a
   * provider that moves its endpoints, its jwks_uri say, needs a restart); fetched again after a
   * failure. Its issuer must be exactly the configured one: the library compares the two as
   * parsed URLs (a trailing slash or a different case would pass) and then checks the ID token's
   * `iss` against the document's, while a user's identity is keyed by the configured string.
   */
  private discover(): Promise<oauth.AuthorizationServer> {
    this.server ??= (async () => {
      const issuer = new URL(this.config.issuer);
      try {
        const response = await oauth.discoveryRequest(issuer, {
          ...this.requestOptions(),
          algorithm: "oidc",
        });
        const as = await oauth.processDiscoveryResponse(issuer, response);
        if (as.issuer !== this.config.issuer) {
          throw new LoginError(
            `${this.id}: the discovery document's issuer ${JSON.stringify(as.issuer)} is not the configured ${JSON.stringify(this.config.issuer)}`,
          );
        }
        return as;
      } catch (err) {
        this.server = null;
        throw new LoginError(`${this.id}: discovery failed: ${(err as Error).message}`, {
          cause: err,
        });
      }
    })();
    return this.server;
  }
}
