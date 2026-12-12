// The invitation link's pages (5.10 "邀请链接", 6.1): `GET /invite/<code>` shows the invitation to
// a logged-in user (who invites, the line, the prefix, until when) and changes nothing, since a
// chat program's preview fetches it too; `POST /invite/<code>/accept` makes the invite.accept
// proposal and leads to its confirmation page. A code that is wrong, used, revoked or expired
// gets one and the same answer, so the pages tell nothing about invitations (a guardrail: the
// code's 128 random bits are what keeps it from being guessed). The code is in the path, so
// these pages send no referrer; logging in first, it stays with the cloud (the login flow's
// return address is kept here, never sent to the identity provider).

import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import {
  collaboratorOn,
  stableIdOf,
  userOfStableId,
} from "@fluxvita/batolin/src/hub/control/collaborators.ts";
import { ControlError } from "@fluxvita/batolin/src/hub/control/errors.ts";
import { inviteCodeHash } from "@fluxvita/batolin/src/hub/control/plane.ts";
import type { Proposals } from "@fluxvita/batolin/src/hub/proposals/proposals.ts";
import { cookieOf, sameOrigin, send, setCookie, shown } from "../web/http.ts";
import { loggedIn, type Pages, page } from "../web/pages.ts";

export interface InvitePagesOptions {
  origin: string;
  db: DatabaseSync;
  proposals: Proposals;
  pages: Pages;
  now?: () => number;
}

/** What these pages send with every answer: the code in the path goes nowhere else. */
const NO_REFERRER = { "referrer-policy": "no-referrer", "cache-control": "no-store" };

const INVALID = "<p>This invitation is not valid.</p>";

/** Where an invitation's code waits while its visitor logs in (as long as a login may take). */
const INVITE_COOKIE = "__Host-batolin-invite";
const INVITE_COOKIE_S = 10 * 60;

interface Invite {
  id: string;
  line: string;
  inviter: string;
  prefix: string;
  expires: number;
}

export class InvitePages {
  private readonly o: InvitePagesOptions;

  constructor(options: InvitePagesOptions) {
    this.o = options;
  }

  /** Answers the request; false if it is not one of these. */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const path = new URL(req.url ?? "/", this.o.origin).pathname;
    if (path === "/invite") {
      this.back(req, res);
      return true;
    }
    const m = /^\/invite\/([A-Za-z0-9_-]{1,64})(\/accept)?$/.exec(path);
    if (m === null) return false;
    const code = m[1] as string;
    const accept = m[2] !== undefined;
    const method = req.method ?? "GET";
    if (accept ? method !== "POST" : method !== "GET" && method !== "HEAD") {
      send(res, 405, page("Not allowed", "<p>Method not allowed.</p>"), {
        ...NO_REFERRER,
        allow: accept ? "POST" : "GET",
      });
      return true;
    }
    if (accept && !sameOrigin(req, this.o.origin)) {
      send(
        res,
        403,
        page("Refused", "<p>This request did not come from this site.</p>"),
        NO_REFERRER,
      );
      return true;
    }
    const v = this.o.pages.visitor(req);
    if (v.kind === "anonymous") {
      // Through the login, the code stays in a cookie of the browser's, never in the login's
      // stored return address nor in the provider's (5.10): back at /invite, it is taken out.
      send(res, 303, "", {
        ...NO_REFERRER,
        location: "/login?next=/invite",
        "set-cookie": setCookie(INVITE_COOKIE, code, { maxAge: INVITE_COOKIE_S }),
      });
      return true;
    }
    if (v.kind === "not_admitted") {
      send(
        res,
        403,
        page("Not admitted", "<p>This account is not on this deployment's admission list.</p>"),
        NO_REFERRER,
      );
      return true;
    }
    const inv = this.find(code);
    if (inv === null) {
      send(res, 200, page("Invitation", INVALID), NO_REFERRER);
      return true;
    }
    const user = v.account.userId;
    const owner = (
      this.o.db.prepare("SELECT owner FROM lines WHERE name = ?").get(inv.line) as {
        owner: string;
      }
    ).owner;
    const member = owner === user || collaboratorOn(this.o.db, inv.line, user) !== null;
    if (!accept) {
      const inviter = stableIdOf(this.o.db, inv.inviter) ?? "";
      const name = userOfStableId(this.o.db, inviter)?.name ?? null;
      send(
        res,
        200,
        page(
          "Invitation",
          `${loggedIn(v.account)}<h2>An invitation to a line</h2><dl>` +
            `<dt>Invited by</dt><dd>${name === null ? "" : `“${shown(name)}” `}<code>${shown(inviter)}</code></dd>` +
            `<dt>Line</dt><dd><code>${shown(inv.line)}</code></dd>` +
            `<dt>Your name prefix</dt><dd><code>${shown(inv.prefix)}</code></dd>` +
            `<dt>Valid until</dt><dd>${new Date(inv.expires).toISOString()}</dd></dl>` +
            (member
              ? "<p>You take part in this line already.</p>"
              : `<form method="post" action="/invite/${code}/accept"><button type="submit">Accept…</button></form>` +
                "<p>Accepting leads to a page where you confirm it with your passkey.</p>"),
        ),
        NO_REFERRER,
      );
      return true;
    }
    if (member) {
      send(res, 200, page("Invitation", "<p>You take part in this line already.</p>"), NO_REFERRER);
      return true;
    }
    try {
      const made = this.o.proposals.create(
        { kind: "invite.accept", params: { invite_id: inv.id } },
        { user, device: null },
      );
      send(res, 303, "", { ...NO_REFERRER, location: `/confirm/${made.proposal_id}` });
    } catch (err) {
      if (!(err instanceof ControlError)) throw err;
      send(res, 200, page("Invitation", INVALID), NO_REFERRER);
    }
    return true;
  }

  /** Back from logging in: to the invitation the cookie holds, the cookie cleared. */
  private back(req: IncomingMessage, res: ServerResponse): void {
    const code = cookieOf(req, INVITE_COOKIE);
    if (code === null) {
      send(res, 200, page("Invitation", INVALID), NO_REFERRER);
      return;
    }
    if (this.o.pages.visitor(req).kind === "anonymous") {
      send(res, 303, "", { ...NO_REFERRER, location: "/login?next=/invite" });
      return;
    }
    send(res, 303, "", {
      ...NO_REFERRER,
      location: `/invite/${code}`,
      "set-cookie": setCookie(INVITE_COOKIE, "", { maxAge: 0 }),
    });
  }

  /** The open, unexpired invitation with this code, or null for anything else. */
  private find(code: string): Invite | null {
    const now = (this.o.now ?? Date.now)();
    const r = this.o.db
      .prepare("SELECT id, line, inviter, prefix, expires, state FROM invites WHERE code_hash = ?")
      .get(inviteCodeHash(code)) as (Invite & { state: string }) | undefined;
    if (r === undefined || r.state !== "open" || r.expires <= now) return null;
    return { id: r.id, line: r.line, inviter: r.inviter, prefix: r.prefix, expires: r.expires };
  }
}
