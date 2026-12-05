// Identity providers that are plain OAuth, not OIDC (5.1, 5.10): GitHub and Feishu. The code is
// exchanged with PKCE (S256) through oauth4webapi (decision 0011); who the user is comes from the
// provider's user API with the access token, by the identifiers !137 set: GitHub's numeric id,
// Feishu's tenant_key:open_id. The access token is used for that and dropped.
//
// The endpoints are the providers' documented ones (checked against their documentation, not
// yet against the real services: open-questions). Tests give fake ones through the constructor.

import * as oauth from "oauth4webapi";
import { isLoopback, type ProviderConfig } from "../config.ts";
import type { LoginIdentity } from "./accounts.ts";
import { PROVIDER_TIMEOUT_MS } from "./oidc.ts";
import { type IdentityProvider, LoginError, type LoginStart } from "./providers.ts";

/** A plain OAuth provider's endpoints. */
export interface Endpoints {
  authorize: string;
  token: string;
  /** The base address of the provider's user API. */
  api: string;
}

abstract class PlainOAuthProvider implements IdentityProvider {
  readonly id: string;
  readonly usesNonce = false;
  protected readonly endpoints: Endpoints;
  private readonly config: ProviderConfig;
  private readonly as: oauth.AuthorizationServer;
  private readonly client: oauth.Client;
  private readonly auth: oauth.ClientAuth;
  private readonly insecure: boolean;
  private readonly timeoutMs: number;
  protected readonly log: (line: string) => void;
  protected abstract readonly scope: string | null;

  constructor(
    config: ProviderConfig,
    secret: string,
    endpoints: Endpoints,
    timeoutMs = PROVIDER_TIMEOUT_MS,
    log: (line: string) => void = () => {},
  ) {
    this.timeoutMs = timeoutMs;
    this.log = log;
    this.id = config.id;
    this.config = config;
    this.endpoints = endpoints;
    this.as = {
      issuer: new URL(endpoints.authorize).origin,
      authorization_endpoint: endpoints.authorize,
      token_endpoint: endpoints.token,
    };
    this.client = { client_id: config.clientId };
    // Both take the secret in the request body.
    this.auth = oauth.ClientSecretPost(secret);
    // Only the tests' fakes are http, on a loopback address; anything else must be https.
    const token = new URL(endpoints.token);
    const host = token.hostname.startsWith("[") ? token.hostname.slice(1, -1) : token.hostname;
    this.insecure = token.protocol === "http:" && isLoopback(host);
  }

  async authorizationUrl(start: LoginStart): Promise<URL> {
    const url = new URL(this.endpoints.authorize);
    url.searchParams.set("client_id", this.config.clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", start.redirectUri);
    if (this.scope !== null) url.searchParams.set("scope", this.scope);
    url.searchParams.set("state", start.state);
    url.searchParams.set("code_challenge", await oauth.calculatePKCECodeChallenge(start.verifier));
    // Feishu's default is plain: always say S256.
    url.searchParams.set("code_challenge_method", "S256");
    return url;
  }

  async finish(callback: URL, start: LoginStart): Promise<LoginIdentity> {
    // Every request to the provider times out, as the OIDC adapter's do.
    const signal = () => AbortSignal.timeout(this.timeoutMs);
    const options = this.insecure ? { signal, [oauth.allowInsecureRequests]: true } : { signal };
    // The provider refused (or the person cancelled): say which, by its error code only.
    const refused = callback.searchParams.get("error");
    if (refused !== null) {
      const code = /^[a-z0-9_.-]{1,64}$/i.test(refused) ? refused : "(malformed)";
      throw new LoginError(`${this.id}: the provider answered error=${code}`);
    }
    let token: string;
    try {
      const params = oauth.validateAuthResponse(this.as, this.client, callback, start.state);
      const response = await oauth.authorizationCodeGrantRequest(
        this.as,
        this.client,
        this.auth,
        params,
        start.redirectUri,
        start.verifier,
        options,
      );
      const result = await oauth.processAuthorizationCodeResponse(this.as, this.client, response);
      token = result.access_token;
    } catch (err) {
      throw new LoginError(`${this.id}: ${(err as Error).message}`, { cause: err });
    }
    return this.identity(token);
  }

  /** The identity from the provider's user API. */
  protected abstract identity(token: string): Promise<LoginIdentity>;

  /** GETs `path` from the provider's API as JSON; throws LoginError on any failure. */
  protected async getJson(path: string, headers: Record<string, string>): Promise<unknown> {
    return (await this.fetchJson(`${this.endpoints.api}${path}`, path, headers)).body;
  }

  /**
   * The items of a list the API pages (GitHub's `Link: <…>; rel="next"`), at most `maxPages`
   * pages; a next page on another origin than the API's is not followed.
   */
  protected async getPages(
    path: string,
    headers: Record<string, string>,
    maxPages: number,
  ): Promise<unknown[]> {
    const origin = new URL(this.endpoints.api).origin;
    const items: unknown[] = [];
    let url: string | null = `${this.endpoints.api}${path}`;
    for (let page = 0; url !== null && page < maxPages; page++) {
      const { body, link } = await this.fetchJson(url, path, headers);
      if (!Array.isArray(body)) {
        this.log(`${this.id}: ${path}: not a list; taken as empty`);
        return items;
      }
      items.push(...body);
      const next = nextLink(link);
      url = next !== null && new URL(next).origin === origin ? next : null;
      if (url !== null && page + 1 === maxPages) {
        this.log(`${this.id}: ${path}: more than ${maxPages} pages; the rest not read`);
      }
    }
    return items;
  }

  private async fetchJson(
    url: string,
    path: string,
    headers: Record<string, string>,
  ): Promise<{ body: unknown; link: string | null }> {
    let res: Response;
    try {
      res = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "error",
      });
    } catch (err) {
      throw new LoginError(`${this.id}: ${path}: ${(err as Error).message}`, { cause: err });
    }
    if (!res.ok) throw new LoginError(`${this.id}: ${path}: HTTP ${res.status}`);
    try {
      return { body: await res.json(), link: res.headers.get("link") };
    } catch {
      throw new LoginError(`${this.id}: ${path}: not JSON`);
    }
  }

  protected base(subject: string): Pick<LoginIdentity, "provider" | "issuer" | "subject"> {
    // The fixed issuer of this kind (config.ts FIXED_ISSUERS).
    return { provider: this.id, issuer: this.config.issuer, subject };
  }
}

/** GitHub's documented endpoints. */
export const GITHUB: Endpoints = {
  authorize: "https://github.com/login/oauth/authorize",
  token: "https://github.com/login/oauth/access_token",
  api: "https://api.github.com",
};

/** How many pages of GitHub organisations are read (100 a page). */
export const GITHUB_ORG_PAGES = 10;

/**
 * GitHub, as an OAuth App only (a GitHub App ignores the scopes asked for, and its
 * GET /user/orgs lists only the organisations that installed it): the account is the numeric
 * `id` of GET /user (never the login, which can change); organisations by numeric id from
 * GET /user/orgs, all its pages (`read:org`, else private memberships may be missing); the email
 * is the primary one of GET /user/emails, verified only if GitHub says so, and none when that API
 * fails (the account and organisations still count).
 */
export class GitHubProvider extends PlainOAuthProvider {
  protected readonly scope = "read:user user:email read:org";

  constructor(
    config: ProviderConfig,
    secret: string,
    endpoints: Endpoints = GITHUB,
    timeoutMs?: number,
    log?: (line: string) => void,
  ) {
    super(config, secret, endpoints, timeoutMs, log);
  }

  protected async identity(token: string): Promise<LoginIdentity> {
    const headers = {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "batolin",
    };
    const user = (await this.getJson("/user", headers)) as Record<string, unknown>;
    const id = user["id"];
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) {
      throw new LoginError(`${this.id}: /user has no numeric id`);
    }
    let emails: unknown = [];
    try {
      emails = await this.getJson("/user/emails?per_page=100", headers);
    } catch (err) {
      this.log(`${(err as Error).message}; no email taken`);
    }
    const primary = Array.isArray(emails)
      ? (emails as Record<string, unknown>[]).find((e) => e["primary"] === true)
      : undefined;
    const orgs = await this.getPages("/user/orgs?per_page=100", headers, GITHUB_ORG_PAGES);
    const text = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
    return {
      ...this.base(String(id)),
      displayName: text(user["name"]) ?? text(user["login"]),
      email: text(primary?.["email"]),
      emailVerified: primary?.["verified"] === true && text(primary?.["email"]) !== null,
      orgs: (orgs as Record<string, unknown>[])
        .map((o) => o?.["id"])
        .filter((v): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0)
        .map(String),
    };
  }
}

/** Feishu's documented endpoints. */
export const FEISHU: Endpoints = {
  authorize: "https://accounts.feishu.cn/open-apis/authen/v1/authorize",
  token: "https://accounts.feishu.cn/oauth/v3/token",
  api: "https://open.feishu.cn",
};

/**
 * Feishu: the account is `tenant_key:open_id` of the user info API (open_id is unique within the
 * app, tenant_key is the enterprise); the enterprise, matched by `org`, is the tenant_key. Feishu
 * does not verify emails (its documentation says they are imported by administrators, not
 * checked with the user), so a Feishu user's email is never taken as verified.
 */
export class FeishuProvider extends PlainOAuthProvider {
  protected readonly scope = null;

  constructor(
    config: ProviderConfig,
    secret: string,
    endpoints: Endpoints = FEISHU,
    timeoutMs?: number,
    log?: (line: string) => void,
  ) {
    super(config, secret, endpoints, timeoutMs, log);
  }

  protected async identity(token: string): Promise<LoginIdentity> {
    const body = (await this.getJson("/open-apis/authen/v1/user_info", {
      authorization: `Bearer ${token}`,
    })) as Record<string, unknown>;
    // Wrapped as {code, msg, data}; a non-zero code is a failure even with HTTP 200.
    if (body["code"] !== 0) {
      // Only a number goes into the log: the provider's text could carry a line break.
      const code = typeof body["code"] === "number" ? String(body["code"]) : "(not a number)";
      throw new LoginError(`${this.id}: user_info code ${code}`);
    }
    const data = (body["data"] ?? {}) as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
    const openId = text(data["open_id"]);
    const tenant = text(data["tenant_key"]);
    // Both, without ":": the account is tenant_key:open_id, and two pairs must never join the same.
    if (openId === null || tenant === null || openId.includes(":") || tenant.includes(":")) {
      throw new LoginError(`${this.id}: user_info has no usable open_id and tenant_key`);
    }
    return {
      ...this.base(`${tenant}:${openId}`),
      displayName: text(data["name"]),
      email: text(data["enterprise_email"]) ?? text(data["email"]),
      emailVerified: false,
      orgs: [tenant],
    };
  }
}

/** The address of `rel="next"` in a Link header, or null. */
function nextLink(header: string | null): string | null {
  if (header === null) return null;
  for (const m of header.matchAll(/<([^>]+)>\s*;\s*rel="([^"]+)"/g)) {
    if ((m[2] ?? "").split(/\s+/).includes("next")) return m[1] ?? null;
  }
  return null;
}
