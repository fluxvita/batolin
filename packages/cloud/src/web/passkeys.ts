// People's passkey pages (5.1, 5.10): the list of a user's passkeys, and registering the first
// one. The first passkey is first trust: a user who never had one registers it with their login
// alone; a user whose passkeys were reset needs the code the administrator's command printed.
// Either way it is recorded only while the user has none (two concurrent first registrations:
// one succeeds). Adding a further passkey, or removing one, is confirmed with an existing passkey
// (passkey.add, passkey.remove) and comes with the confirmation page.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { AdmissionList } from "../admission.ts";
import { type Account, sessionHash } from "./accounts.ts";
import { register } from "./ceremony.ts";
import { readJson, sameOrigin, send, sendJson, shown } from "./http.ts";
import { type Pages, page } from "./pages.ts";
import { checkResetCode, hasReset } from "./passkey-reset.ts";
import type { PasskeyStore, StoredPasskey } from "./passkey-store.ts";
import { registrationOptions, relyingParty } from "./webauthn.ts";

/** The browser side of registering a passkey: a file of the cloud, never inline (CSP). */
const WEBAUTHN_JS = readFileSync(new URL("./static/webauthn.js", import.meta.url), "utf8");

/** The most a registration's JSON body may be (an RSA key's attestation object fits easily). */
const MAX_BODY_BYTES = 64 * 1024;

export interface PasskeyPagesOptions {
  origin: string;
  db: DatabaseSync;
  store: PasskeyStore;
  pages: Pages;
  admission: AdmissionList;
  log: (line: string) => void;
  now?: () => number;
}

export class PasskeyPages {
  private readonly o: PasskeyPagesOptions;

  constructor(options: PasskeyPagesOptions) {
    this.o = options;
  }

  /** Answers the request; false if it is not one of these. */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const path = new URL(req.url ?? "/", this.o.origin).pathname;
    const method = req.method ?? "GET";
    if (path === "/static/webauthn.js") {
      if (method !== "GET" && method !== "HEAD") return notAllowed(res, "GET");
      send(res, 200, WEBAUTHN_JS, { "content-type": "text/javascript; charset=utf-8" });
      return true;
    }
    if (path === "/passkeys") {
      if (method !== "GET" && method !== "HEAD") return notAllowed(res, "GET");
      this.list(req, res);
      return true;
    }
    if (path === "/passkeys/register/options" || path === "/passkeys/register") {
      if (method !== "POST") return notAllowed(res, "POST");
      if (!sameOrigin(req, this.o.origin)) {
        sendJson(res, 403, { error: "this request did not come from this site" });
        return true;
      }
      const v = this.o.pages.visitor(req);
      if (v.kind !== "user") {
        sendJson(res, v.kind === "not_admitted" ? 403 : 401, {
          error: v.kind === "not_admitted" ? "not_admitted" : "not logged in",
        });
        return true;
      }
      const body = await readJson(req, MAX_BODY_BYTES);
      if (body === null) {
        sendJson(res, 400, { error: "a JSON object is expected" });
        return true;
      }
      if (path === "/passkeys/register/options")
        this.options(v.account, sessionHash(v.session), body, res);
      else await this.register(v.account, sessionHash(v.session), body, res);
      return true;
    }
    return false;
  }

  private list(req: IncomingMessage, res: ServerResponse): void {
    const v = this.o.pages.visitor(req);
    if (v.kind === "anonymous") {
      send(res, 303, "", { location: "/login?next=/passkeys" });
      return;
    }
    if (v.kind === "not_admitted") {
      send(
        res,
        403,
        page("Not admitted", "<p>This account is not on this deployment's admission list.</p>"),
      );
      return;
    }
    const passkeys = this.o.store.list(v.account.userId);
    const who = `<h1>Passkeys of ${shown(v.account.displayName ?? v.account.subject)}</h1>`;
    const rows = passkeys.map(describe).join("");
    const body =
      passkeys.length > 0
        ? `${who}<ul>${rows}</ul>`
        : `${who}<p>You have no passkey yet.</p>${registerForm(hasReset(this.o.db, v.account.userId))}`;
    send(res, 200, page("Passkeys", `${body}<script src="/static/webauthn.js" defer></script>`));
  }

  /** Registration options for the first passkey, with a challenge bound to a reserved proposal. */
  private options(
    account: Account,
    session: string,
    body: Record<string, unknown>,
    res: ServerResponse,
  ) {
    const userId = account.userId;
    if (this.o.store.count(userId) > 0) {
      sendJson(res, 409, {
        error: "you have a passkey already; another is added with one of them",
      });
      return;
    }
    if (hasReset(this.o.db, userId)) {
      const code = typeof body["reset_code"] === "string" ? body["reset_code"] : "";
      if (!checkResetCode(this.o.db, userId, code, { consume: false, ...this.clock() })) {
        sendJson(res, 403, { error: "the reset code is not valid" });
        return;
      }
    }
    const challenge = this.o.store.issueChallenge({
      purpose: "register",
      userId,
      sessionHash: session,
      // Reserved for this passkey (5.10): the challenge is bound to it.
      proposalId: randomBytes(16).toString("base64url"),
    });
    const name = account.displayName ?? `${account.provider}:${account.subject}`;
    sendJson(res, 200, registrationOptions(this.rp(), { id: userId, name }, challenge, []));
  }

  /** The first passkey: the challenge taken back, the registration checked, recorded if first. */
  private async register(
    account: Account,
    session: string,
    body: Record<string, unknown>,
    res: ServerResponse,
  ) {
    const userId = account.userId;
    // The challenge from the client data, taken back once for this session, and that same string
    // checked (ceremony.ts); a first passkey's is bound to the proposal reserved for it.
    const checked = await register(this.o.store, this.rp(), body["response"], {
      userId,
      sessionHash: session,
    });
    if (!checked.ok || checked.proposalId === null) {
      this.o.log(
        `passkey registration for ${userId} refused: ${checked.ok ? "no reserved proposal" : checked.reason}`,
      );
      sendJson(res, 400, { error: "the registration did not check out; start again" });
      return;
    }
    const db = this.o.db;
    db.exec("BEGIN IMMEDIATE");
    let recorded = false;
    let wrongCode = false;
    try {
      const code = typeof body["reset_code"] === "string" ? body["reset_code"] : "";
      const reset = hasReset(db, userId);
      if (reset && !checkResetCode(db, userId, code, { consume: true, ...this.clock() })) {
        // A wrong code is counted (5 void the reset): kept, not rolled back.
        wrongCode = true;
        db.exec("COMMIT");
      } else {
        recorded = this.o.store.add({ ...checked.passkey, userId }, { onlyIfFirst: true });
        if (recorded) this.o.store.notify(userId, { event: "passkey.added" });
        db.exec(recorded ? "COMMIT" : "ROLLBACK");
      }
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    if (wrongCode) {
      sendJson(res, 403, { error: "the reset code is not valid" });
      return;
    }
    if (!recorded) {
      // Neither why (a passkey already there, or this credential registered before) is said.
      sendJson(res, 409, { error: "this passkey was not recorded; reload the page and try again" });
      return;
    }
    sendJson(res, 200, { ok: true });
  }

  private rp() {
    return relyingParty(this.o.origin);
  }

  private clock(): { now?: () => number } {
    return this.o.now === undefined ? {} : { now: this.o.now };
  }
}

/** One passkey in the list: when, and whether it syncs (BE, BS) and what it says it is. */
function describe(p: StoredPasskey): string {
  const synced = p.backupEligible
    ? p.backupState
      ? "synced to other devices"
      : "can be synced"
    : "only on its device";
  const used =
    p.lastUsed === null ? "never used" : `last used ${new Date(p.lastUsed).toISOString()}`;
  return `<li>Added ${new Date(p.created).toISOString()} · ${used} · ${synced} · model (as it says) ${shown(p.aaguid)}</li>`;
}

function registerForm(reset: boolean): string {
  const code = reset
    ? `<p>Your passkeys were reset. Enter the reset code you were given.</p><input name="reset_code" autocomplete="off" required>`
    : "";
  return `<form id="register-passkey">${code}<button type="submit">Register a passkey</button></form><p id="passkey-status"></p>`;
}

function notAllowed(res: ServerResponse, allow: string): true {
  send(res, 405, page("Not allowed", "<p>Method not allowed.</p>"), { allow });
  return true;
}
