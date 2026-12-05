// Logging in with an identity provider (5.10 "人那一侧"): the authorization code flow with PKCE
// and `state`. Starting a login is a POST from the cloud's own pages; it stores the login (its
// `state` hashed, the PKCE verifier, the nonce) and sets a cookie the login is bound to. The
// callback is the one GET that changes state (the specification names it): it takes the login
// back by its `state` only together with that cookie, once, before it expires, for the same
// provider; then the provider's adapter checks what came back; then the admission list. A login
// the list refuses creates no user: the page names the account, and the log records it.

import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { generateRandomCodeVerifier } from "oauth4webapi";
import type { AdmissionList } from "../admission.ts";
import type { Accounts } from "./accounts.ts";
import {
  cookieOf,
  LOGIN_COOKIE,
  localPath,
  SESSION_COOKIE,
  sameOrigin,
  send,
  setCookie,
  shown,
  stripUnsafe,
} from "./http.ts";
import { page } from "./pages.ts";
import { type IdentityProvider, LoginError, type LoginStart } from "./providers.ts";

/** How long a login may take from its start to its callback. */
export const LOGIN_FLOW_MS = 10 * 60 * 1000;

/** The most of a login form's body read. */
const MAX_FORM_BYTES = 4096;

const hash = (value: string) => createHash("sha256").update(value).digest("base64url");
const random = () => randomBytes(32).toString("base64url");

export interface LoginOptions {
  origin: string;
  db: DatabaseSync;
  providers: readonly IdentityProvider[];
  accounts: Accounts;
  admission: AdmissionList;
  /** The Set-Cookie value of a new web session for a user. */
  sessionCookie: (userId: string) => string;
  log: (line: string) => void;
  now?: () => number;
}

export class Login {
  private readonly o: LoginOptions;
  private readonly now: () => number;

  constructor(options: LoginOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
  }

  /** Answers the request; false if it is not one of the login's. */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? "/", this.o.origin);
    const method = req.method ?? "GET";
    if (url.pathname === "/login") {
      if (method !== "GET" && method !== "HEAD") return notAllowed(res, "GET");
      this.choose(url, res);
      return true;
    }
    const m = /^\/login\/([a-z0-9_-]{1,32})(\/callback)?$/.exec(url.pathname);
    if (m === null) return false;
    const provider = this.o.providers.find((p) => p.id === m[1]);
    if (provider === undefined) {
      send(res, 404, page("Not found", "<p>No such identity provider.</p>"));
      return true;
    }
    if (m[2] === undefined) {
      if (method !== "POST") return notAllowed(res, "POST");
      await this.start(provider, req, res);
    } else {
      if (method !== "GET") return notAllowed(res, "GET");
      await this.callback(provider, url, req, res);
    }
    return true;
  }

  /** The providers to log in with: one form each (starting a login is a POST). */
  private choose(url: URL, res: ServerResponse): void {
    const next = localPath(url.searchParams.get("next"));
    const forms = this.o.providers
      .map(
        (p) =>
          `<form method="post" action="/login/${p.id}"><input type="hidden" name="next" value="${shown(next)}">` +
          `<button type="submit">Log in with ${shown(p.id)}</button></form>`,
      )
      .join("");
    send(
      res,
      200,
      page("Log in", `<h1>Log in</h1>${forms || "<p>No identity provider is configured.</p>"}`),
    );
  }

  private async start(provider: IdentityProvider, req: IncomingMessage, res: ServerResponse) {
    if (!sameOrigin(req, this.o.origin)) {
      send(res, 403, page("Refused", "<p>This request did not come from this site.</p>"));
      return;
    }
    const form = await readForm(req);
    const binding = random();
    const start: LoginStart = {
      redirectUri: `${this.o.origin}/login/${provider.id}/callback`,
      state: random(),
      verifier: generateRandomCodeVerifier(),
      nonce: provider.usesNonce ? random() : null,
    };
    let target: URL;
    try {
      target = await provider.authorizationUrl(start);
    } catch (err) {
      this.o.log(`login ${provider.id}: ${(err as Error).message}`);
      send(res, 502, page("Login failed", "<p>The identity provider could not be reached.</p>"));
      return;
    }
    const now = this.now();
    this.o.db.prepare("DELETE FROM login_flows WHERE expires <= ?").run(now);
    this.o.db
      .prepare(
        `INSERT INTO login_flows
           (state_hash, binding_hash, provider, pkce_verifier, nonce, return_to, created, expires)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        hash(start.state),
        hash(binding),
        provider.id,
        start.verifier,
        start.nonce,
        localPath(form?.get("next") ?? null),
        now,
        now + LOGIN_FLOW_MS,
      );
    send(res, 303, "", {
      location: target.toString(),
      "set-cookie": setCookie(LOGIN_COOKIE, binding, { maxAge: LOGIN_FLOW_MS / 1000 }),
    });
  }

  private async callback(
    provider: IdentityProvider,
    url: URL,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const clearLogin = setCookie(LOGIN_COOKIE, "", { maxAge: 0 });
    const state = url.searchParams.get("state");
    const binding = cookieOf(req, LOGIN_COOKIE);
    // Taken back once: the same cookie, the same provider, not expired, not used.
    const flow =
      state === null || binding === null
        ? undefined
        : (this.o.db
            .prepare(
              `UPDATE login_flows SET used = 1
               WHERE state_hash = ? AND binding_hash = ? AND provider = ? AND used = 0 AND expires > ?
               RETURNING pkce_verifier, nonce, return_to`,
            )
            .get(hash(state), hash(binding), provider.id, this.now()) as
            | { pkce_verifier: string; nonce: string | null; return_to: string }
            | undefined);
    if (flow === undefined || state === null) {
      send(
        res,
        400,
        page(
          "Login expired",
          '<p>This login is no longer valid. <a href="/login">Log in again</a>.</p>',
        ),
        { "set-cookie": clearLogin },
      );
      return;
    }
    let identity: Awaited<ReturnType<IdentityProvider["finish"]>>;
    try {
      identity = await provider.finish(url, {
        redirectUri: `${this.o.origin}/login/${provider.id}/callback`,
        state,
        verifier: flow.pkce_verifier,
        nonce: flow.nonce,
      });
    } catch (err) {
      // Messages may quote what a provider sent: no line breaks into the log.
      const message = err instanceof LoginError ? err.message : String(err);
      this.o.log(`login ${provider.id}: ${stripUnsafe(message)}`);
      send(
        res,
        400,
        page("Login failed", '<p>The login did not succeed. <a href="/login">Try again</a>.</p>'),
        {
          "set-cookie": clearLogin,
        },
      );
      return;
    }
    if (!this.o.admission.admits(identity)) {
      // From the provider: no line breaks or other control characters into the log.
      this.o.log(
        `login ${provider.id}: ${stripUnsafe(identity.subject)} (${stripUnsafe(identity.issuer)}) is not admitted`,
      );
      send(
        res,
        403,
        page(
          "Not admitted",
          `<h1>Not admitted</h1><p>The ${shown(provider.id)} account ${shown(identity.subject)} is not on this deployment's admission list.</p>`,
        ),
        { "set-cookie": clearLogin },
      );
      return;
    }
    const userId = this.o.accounts.login(identity);
    // A web session the browser still carries (another account's, say) ends with this login.
    const previous = cookieOf(req, SESSION_COOKIE);
    if (previous !== null) this.o.accounts.endSession(previous);
    send(res, 303, "", {
      location: localPath(flow.return_to),
      "set-cookie": [clearLogin, this.o.sessionCookie(userId)],
    });
  }
}

function notAllowed(res: ServerResponse, allow: string): true {
  send(res, 405, page("Not allowed", "<p>Method not allowed.</p>"), { allow });
  return true;
}

/** A small urlencoded form body, or null when it is not one or too large. */
async function readForm(req: IncomingMessage): Promise<URLSearchParams | null> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/x-www-form-urlencoded")) {
    req.resume();
    return null;
  }
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > MAX_FORM_BYTES) return null;
  }
  return new URLSearchParams(body);
}
