// Fake GitHub and Feishu for the cloud's login tests, started on 127.0.0.1: an authorization
// endpoint that approves at once, a token endpoint that checks the client (secret in the body)
// and PKCE (S256), and the few user API endpoints the adapters call, each shaped as the
// providers' documentation gives them. Nothing here talks to a real provider.

import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface GitHubUser {
  id: number;
  login: string;
  name: string | null;
  emails: { email: string; primary: boolean; verified: boolean }[];
  orgs: number[];
}

export interface FeishuUser {
  open_id: string;
  tenant_key?: string;
  name: string;
  email?: string;
  enterprise_email?: string;
}

interface Pending {
  redirectUri: string;
  challenge: string | null;
  method: string | null;
}

abstract class FakeOAuth {
  readonly clientId: string;
  readonly clientSecret = "fake-secret";
  readonly authorizeRequests: URLSearchParams[] = [];
  readonly tokenRequests: { form: URLSearchParams; accept: string | undefined }[] = [];
  /** The token endpoint takes the request and never answers. */
  hangToken = false;
  base = "";
  protected readonly tokens = new Map<string, true>();
  private readonly codes = new Map<string, Pending>();
  private server: Server | null = null;

  constructor(clientId: string) {
    this.clientId = clientId;
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err: unknown) => {
        res.writeHead(500);
        res.end(String(err));
      });
    });
    await new Promise<void>((resolve) => this.server?.listen(0, "127.0.0.1", resolve));
    this.base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (server === null) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  abstract endpoints(): { authorize: string; token: string; api: string };
  protected abstract paths(): { authorize: string; token: string };
  /** The token endpoint's answer for a good request. */
  protected abstract tokenBody(
    token: string,
    accept: string | undefined,
  ): { type: string; body: string };
  protected abstract api(req: IncomingMessage, url: URL, res: ServerResponse): unknown;

  protected json(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  }

  protected bearer(req: IncomingMessage): boolean {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    return token !== undefined && this.tokens.has(token);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.base);
    const p = this.paths();
    if (url.pathname === p.authorize) {
      const q = url.searchParams;
      this.authorizeRequests.push(q);
      const redirectUri = q.get("redirect_uri");
      if (q.get("client_id") !== this.clientId || redirectUri === null) {
        res.writeHead(400);
        res.end("bad authorization request");
        return;
      }
      const code = randomBytes(16).toString("base64url");
      this.codes.set(code, {
        redirectUri,
        challenge: q.get("code_challenge"),
        method: q.get("code_challenge_method"),
      });
      const back = new URL(redirectUri);
      back.searchParams.set("code", code);
      const state = q.get("state");
      if (state !== null) back.searchParams.set("state", state);
      res.writeHead(302, { location: back.toString() });
      res.end();
      return;
    }
    if (url.pathname === p.token && req.method === "POST") {
      if (this.hangToken) return;
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const form = new URLSearchParams(raw);
      const accept = req.headers.accept;
      this.tokenRequests.push({ form, accept });
      if (
        form.get("client_id") !== this.clientId ||
        form.get("client_secret") !== this.clientSecret
      ) {
        return this.json(res, 401, { error: "invalid_client" });
      }
      const code = form.get("code") ?? "";
      const pending = this.codes.get(code);
      this.codes.delete(code);
      const verifier = form.get("code_verifier");
      const expected =
        verifier === null ? null : createHash("sha256").update(verifier).digest("base64url");
      if (
        pending === undefined ||
        pending.redirectUri !== form.get("redirect_uri") ||
        pending.method !== "S256" ||
        expected !== pending.challenge
      ) {
        return this.json(res, 400, { error: "invalid_grant" });
      }
      const token = randomBytes(16).toString("base64url");
      this.tokens.set(token, true);
      const answer = this.tokenBody(token, accept);
      res.writeHead(200, { "content-type": answer.type });
      res.end(answer.body);
      return;
    }
    this.api(req, url, res);
  }
}

/** GitHub, as its documentation gives it. */
export class FakeGitHub extends FakeOAuth {
  user: GitHubUser = {
    id: 1001,
    login: "alice",
    name: "Alice Example",
    emails: [{ email: "alice@example.com", primary: true, verified: true }],
    orgs: [67890],
  };
  /** The headers the user API was called with, newest last. */
  readonly apiHeaders: IncomingMessage["headers"][] = [];
  /** GET /user answers this body instead of the user's, when set (a string id, say). */
  userBody: Record<string, unknown> | null = null;
  /** GET /user: answer this status, never answer, or redirect elsewhere. */
  userStatus = 200;
  userHang = false;
  userRedirect = false;
  /** GET /user/emails answers this status (403: the token may not read emails). */
  emailsStatus = 200;
  /** GET /user/orgs lists these instead of the user's organisations, when set. */
  orgsBody: unknown[] | null = null;
  /** Organisations a page (GitHub's per_page; the adapter asks for 100). */
  readonly perPage = 100;

  constructor() {
    // An OAuth App's client id (a GitHub App's starts with Iv1.): the adapter is for OAuth Apps.
    super("Ov23liFakeOAuthApp0001");
  }

  endpoints() {
    return {
      authorize: `${this.base}/login/oauth/authorize`,
      token: `${this.base}/login/oauth/access_token`,
      api: `${this.base}/api`,
    };
  }

  protected paths() {
    return { authorize: "/login/oauth/authorize", token: "/login/oauth/access_token" };
  }

  // Form-encoded unless JSON is asked for (Accept: application/json), as GitHub answers.
  protected tokenBody(token: string, accept: string | undefined) {
    const fields = {
      access_token: token,
      token_type: "bearer",
      scope: "read:user,user:email,read:org",
    };
    return (accept ?? "").includes("application/json")
      ? { type: "application/json", body: JSON.stringify(fields) }
      : { type: "application/x-www-form-urlencoded", body: new URLSearchParams(fields).toString() };
  }

  protected api(req: IncomingMessage, url: URL, res: ServerResponse): unknown {
    this.apiHeaders.push(req.headers);
    if (!this.bearer(req)) return this.json(res, 401, { message: "Bad credentials" });
    if (req.headers["user-agent"] === undefined)
      return this.json(res, 403, { message: "no User-Agent" });
    switch (url.pathname) {
      case "/api/user":
        if (this.userHang) return;
        if (this.userRedirect) {
          // To a valid user: a client that followed it would log in as someone else.
          res.writeHead(302, { location: `${this.base}/api/redirected-user` });
          res.end();
          return;
        }
        if (this.userStatus !== 200) return this.json(res, this.userStatus, { message: "error" });
        return this.json(
          res,
          200,
          this.userBody ?? {
            id: this.user.id,
            login: this.user.login,
            name: this.user.name,
            email: null,
          },
        );
      case "/api/redirected-user":
        return this.json(res, 200, { id: 9999, login: "someone-else", name: null, email: null });
      case "/api/user/emails":
        if (this.emailsStatus !== 200)
          return this.json(res, this.emailsStatus, { message: "error" });
        return this.json(
          res,
          200,
          this.user.emails.map((e) => ({ ...e, visibility: null })),
        );
      case "/api/user/orgs": {
        const all = this.orgsBody ?? this.user.orgs.map((id) => ({ id, login: `org-${id}` }));
        const page = Number(url.searchParams.get("page") ?? "1");
        const slice = all.slice((page - 1) * this.perPage, page * this.perPage);
        if (page * this.perPage < all.length) {
          const next = new URL(url);
          next.searchParams.set("page", String(page + 1));
          res.setHeader(
            "link",
            `<${next.toString()}>; rel="next", <${this.base}/api/user/orgs?page=99>; rel="last"`,
          );
        }
        return this.json(res, 200, slice);
      }
      default:
        return this.json(res, 404, { message: "Not Found" });
    }
  }
}

/** Feishu, as its documentation gives it: user info wrapped in {code, msg, data}. */
export class FakeFeishu extends FakeOAuth {
  user: FeishuUser = {
    open_id: "ou_abc",
    tenant_key: "t-1",
    name: "Bob Example",
    email: "bob@example.com",
  };
  /** A non-zero code to answer user_info with (a failure even with HTTP 200), or 0. */
  userInfoCode = 0;

  constructor() {
    super("cli_fake");
  }

  endpoints() {
    return {
      authorize: `${this.base}/open-apis/authen/v1/authorize`,
      token: `${this.base}/oauth/v3/token`,
      api: this.base,
    };
  }

  protected paths() {
    return { authorize: "/open-apis/authen/v1/authorize", token: "/oauth/v3/token" };
  }

  protected tokenBody(token: string) {
    return {
      type: "application/json",
      body: JSON.stringify({
        code: 0,
        access_token: token,
        expires_in: 7200,
        token_type: "Bearer",
        scope: "",
      }),
    };
  }

  protected api(req: IncomingMessage, url: URL, res: ServerResponse): unknown {
    if (url.pathname !== "/open-apis/authen/v1/user_info")
      return this.json(res, 404, { code: 404 });
    if (!this.bearer(req)) return this.json(res, 200, { code: 20005, msg: "invalid user token" });
    if (this.userInfoCode !== 0)
      return this.json(res, 200, { code: this.userInfoCode, msg: "failed" });
    return this.json(res, 200, { code: 0, msg: "success", data: this.user });
  }
}
