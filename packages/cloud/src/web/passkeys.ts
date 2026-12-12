// People's passkey pages (5.1, 5.10): the list of a user's passkeys, and registering the first
// one. The first passkey is first trust: a user who never had one registers it with their login
// alone; a user whose passkeys were reset needs the code the administrator's command printed.
// Either way it is recorded only while the user has none (two concurrent first registrations:
// one succeeds). Adding a further passkey, or removing one, is a proposal confirmed with an
// existing passkey (passkey.add, passkey.remove): a further one is registered with a challenge
// bound to the proposal id reserved for it, and recorded only when that proposal is confirmed.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { ControlError } from "@fluxvita/batolin/src/hub/control/errors.ts";
import type { Proposals } from "@fluxvita/batolin/src/hub/proposals/proposals.ts";
import type { AdmissionList } from "../admission.ts";
import { type Account, sessionHash } from "./accounts.ts";
import { register } from "./ceremony.ts";
import { readForm, readJson, sameOrigin, send, sendJson, shown } from "./http.ts";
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
  proposals: Proposals;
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
    if (path === "/passkeys/remove") {
      if (method !== "POST") return notAllowed(res, "POST");
      await this.remove(req, res);
      return true;
    }
    const json = [
      "/passkeys/register/options",
      "/passkeys/register",
      "/passkeys/add/options",
      "/passkeys/add",
    ];
    if (json.includes(path)) {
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
      const session = sessionHash(v.session);
      if (path === "/passkeys/register/options") this.options(v.account, session, body, res);
      else if (path === "/passkeys/register") await this.register(v.account, session, body, res);
      else if (path === "/passkeys/add/options") this.addOptions(v.account, session, res);
      else await this.add(v.account, session, body, res);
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
    const removable = passkeys.length > 1;
    const rows = passkeys.map((p) => describe(p, removable)).join("");
    const body =
      passkeys.length > 0
        ? `${who}<ul>${rows}</ul>${addForm()}`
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

  /**
   * Registration options for a further passkey (passkey.add, 5.10): a proposal id reserved, the
   * challenge bound to it, the user's passkeys excluded.
   */
  private addOptions(account: Account, session: string, res: ServerResponse) {
    const userId = account.userId;
    const existing = this.o.store.list(userId);
    if (existing.length === 0) {
      sendJson(res, 409, { error: "your first passkey is registered without a proposal" });
      return;
    }
    const challenge = this.o.store.issueChallenge({
      purpose: "register",
      userId,
      sessionHash: session,
      proposalId: randomBytes(16).toString("base64url"),
    });
    const name = account.displayName ?? `${account.provider}:${account.subject}`;
    sendJson(res, 200, registrationOptions(this.rp(), { id: userId, name }, challenge, existing));
  }

  /**
   * A further passkey registered: the challenge taken back once (its reserved proposal id with
   * it), the registration checked, and the passkey.add proposal made with that id. Recorded only
   * when that proposal is confirmed with an existing passkey.
   */
  private async add(
    account: Account,
    session: string,
    body: Record<string, unknown>,
    res: ServerResponse,
  ) {
    const userId = account.userId;
    const checked = await register(this.o.store, this.rp(), body["response"], {
      userId,
      sessionHash: session,
    });
    if (!checked.ok || checked.proposalId === null) {
      this.o.log(
        `passkey add for ${userId} refused: ${checked.ok ? "no reserved proposal" : checked.reason}`,
      );
      sendJson(res, 400, { error: "the registration did not check out; start again" });
      return;
    }
    const k = checked.passkey;
    try {
      const made = this.o.proposals.create(
        {
          kind: "passkey.add",
          params: {
            credential_id: k.credentialId,
            public_key: Buffer.from(k.publicKey).toString("base64url"),
            alg: k.alg,
            aaguid: k.aaguid,
            backup_eligible: k.backupEligible,
            backup_state: k.backupState,
            transports: k.transports,
          },
        },
        { user: userId, device: null },
        Number.POSITIVE_INFINITY,
        checked.proposalId,
      );
      sendJson(res, 200, { confirm_url: `/confirm/${made.proposal_id}` });
    } catch (err) {
      if (!(err instanceof ControlError)) throw err;
      // Neither why (with attestation "none" a client names any credential id it likes, and
      // "recorded already" would tell whether one exists in the deployment), as first trust.
      this.o.log(`passkey add for ${userId} refused: ${err.code}: ${err.message}`);
      sendJson(res, 409, { error: "this passkey was not proposed; reload the page and try again" });
    }
  }

  /** passkey.remove proposed from the list (a form): on to its confirmation page. */
  private async remove(req: IncomingMessage, res: ServerResponse) {
    if (!sameOrigin(req, this.o.origin)) {
      send(res, 403, page("Refused", "<p>This request did not come from this site.</p>"));
      return;
    }
    const v = this.o.pages.visitor(req);
    if (v.kind !== "user") {
      send(
        res,
        v.kind === "not_admitted" ? 403 : 401,
        page(v.kind === "not_admitted" ? "Not admitted" : "Not logged in", "<p>Not allowed.</p>"),
      );
      return;
    }
    const form = await readForm(req);
    const ids = form?.getAll("credential_id") ?? [];
    if (ids.length !== 1) {
      send(res, 400, page("Refused", "<p>One passkey to remove is expected.</p>"));
      return;
    }
    try {
      const made = this.o.proposals.create(
        { kind: "passkey.remove", params: { credential_id: ids[0] as string } },
        { user: v.account.userId, device: null },
      );
      send(res, 303, "", { location: `/confirm/${made.proposal_id}` });
    } catch (err) {
      if (!(err instanceof ControlError)) throw err;
      send(
        res,
        err.code === "not_found" ? 404 : 400,
        page("Not proposed", `<p>Nothing was proposed: ${shown(err.message)}.</p>`),
      );
    }
  }

  private rp() {
    return relyingParty(this.o.origin);
  }

  private clock(): { now?: () => number } {
    return this.o.now === undefined ? {} : { now: this.o.now };
  }
}

/** One passkey in the list: when, whether it syncs (BE, BS), what it says it is; removing it. */
function describe(p: StoredPasskey, removable: boolean): string {
  const synced = p.backupEligible
    ? p.backupState
      ? "synced to other devices"
      : "can be synced"
    : "only on its device";
  const used =
    p.lastUsed === null ? "never used" : `last used ${new Date(p.lastUsed).toISOString()}`;
  const remove = removable
    ? `<form method="post" action="/passkeys/remove"><input type="hidden" name="credential_id" value="${shown(p.credentialId)}"><button type="submit">Propose removing it</button></form>`
    : "";
  return `<li>Added ${new Date(p.created).toISOString()} · ${used} · ${synced} · model (as it says) ${shown(p.aaguid)}${remove}</li>`;
}

/** The form registering a first passkey (with the reset code's field after a reset). */
export function registerForm(reset: boolean): string {
  const code = reset
    ? `<p>Your passkeys were reset. Enter the reset code you were given.</p><input name="reset_code" autocomplete="off" required>`
    : "";
  return `<form id="register-passkey">${code}<button type="submit">Register a passkey</button></form><p id="passkey-status"></p>`;
}

function addForm(): string {
  return `<form id="add-passkey"><button type="submit">Add another passkey</button></form><p id="passkey-status"></p>`;
}

function notAllowed(res: ServerResponse, allow: string): true {
  send(res, 405, page("Not allowed", "<p>Method not allowed.</p>"), { allow });
  return true;
}
