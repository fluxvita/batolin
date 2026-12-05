// The cloud's pages for people (5.1, 5.10 "人那一侧"). This part: who is logged in (shown
// prominently on every page), and logging out. A web session only shows pages and starts
// confirmations; it never completes one. Every request that changes state is a POST from the
// cloud's own origin; a GET changes nothing (the login callback, next, is the one exception the
// specification names).

import type { IncomingMessage, ServerResponse } from "node:http";
import type { AdmissionList } from "../admission.ts";
import { type Account, type Accounts, WEB_SESSION_MS } from "./accounts.ts";
import { cookieOf, SESSION_COOKIE, sameOrigin, send, setCookie, shown } from "./http.ts";

export interface PagesOptions {
  /** The configured origin (`https://host[:port]`). */
  origin: string;
  accounts: Accounts;
  admission: AdmissionList;
  log: (line: string) => void;
}

/** Who a request comes from: nobody, a user, or a user not admitted now (5.10 not_admitted). */
export type Visitor =
  | { kind: "anonymous" }
  | { kind: "user"; account: Account; session: string }
  | { kind: "not_admitted"; account: Account };

export class Pages {
  private readonly o: PagesOptions;

  constructor(options: PagesOptions) {
    this.o = options;
  }

  /** Answers the request; false if it is not one of these pages. */
  handle(req: IncomingMessage, res: ServerResponse): boolean {
    const path = new URL(req.url ?? "/", this.o.origin).pathname;
    const method = req.method ?? "GET";
    if (path === "/") {
      if (method !== "GET" && method !== "HEAD") return this.notAllowed(res, "GET");
      this.home(req, res);
      return true;
    }
    if (path === "/logout") {
      if (method !== "POST") return this.notAllowed(res, "POST");
      this.logout(req, res);
      return true;
    }
    return false;
  }

  /**
   * The visitor: the session in the cookie, if it is valid, and whether its user is admitted by
   * the list as it is now (checked on every use of a web session, 5.10).
   */
  visitor(req: IncomingMessage): Visitor {
    const session = cookieOf(req, SESSION_COOKIE);
    if (session === null) return { kind: "anonymous" };
    const userId = this.o.accounts.sessionUser(session);
    const account = userId === null ? null : this.o.accounts.account(userId);
    if (account === null) return { kind: "anonymous" };
    if (!this.o.admission.admits(account)) return { kind: "not_admitted", account };
    return { kind: "user", account, session };
  }

  private home(req: IncomingMessage, res: ServerResponse): void {
    const v = this.visitor(req);
    if (v.kind === "not_admitted") {
      send(res, 403, page("Not admitted", notAdmitted(v.account)));
      return;
    }
    if (v.kind === "anonymous") {
      send(res, 200, page("batolin", `<p><a href="/login">Log in</a></p>`));
      return;
    }
    send(res, 200, page("batolin", `${loggedIn(v.account)}${logoutForm()}`));
  }

  private logout(req: IncomingMessage, res: ServerResponse): void {
    if (!sameOrigin(req, this.o.origin)) {
      send(res, 403, page("Refused", "<p>This request did not come from this site.</p>"));
      return;
    }
    const session = cookieOf(req, SESSION_COOKIE);
    if (session !== null) this.o.accounts.endSession(session);
    send(res, 303, "", {
      location: "/",
      "set-cookie": setCookie(SESSION_COOKIE, "", { maxAge: 0 }),
    });
  }

  private notAllowed(res: ServerResponse, allow: string): true {
    send(res, 405, page("Not allowed", "<p>Method not allowed.</p>"), { allow });
    return true;
  }

  /** The Set-Cookie value of a new session for the user (used by the login, next). */
  sessionCookie(userId: string): string {
    return setCookie(SESSION_COOKIE, this.o.accounts.createSession(userId), {
      maxAge: WEB_SESSION_MS / 1000,
    });
  }
}

/** Which account is logged in, shown prominently (5.10), as data. */
export function loggedIn(a: Account): string {
  const email =
    a.email === null ? "" : ` · ${shown(a.email)}${a.emailVerified ? "" : " (unverified)"}`;
  return (
    `<h1>Logged in as ${shown(a.displayName ?? a.subject)}</h1>` +
    `<p>${shown(a.provider)} account ${shown(a.subject)}${email}</p>`
  );
}

function notAdmitted(a: Account): string {
  return (
    `<h1>Not admitted</h1><p>The ${shown(a.provider)} account ${shown(a.subject)} is not ` +
    "on this deployment's admission list.</p>"
  );
}

function logoutForm(): string {
  return `<form method="post" action="/logout"><button type="submit">Log out</button></form>`;
}

/** A page: the title and body given (already escaped). */
export function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head><body>${body}</body></html>`;
}
