// The confirmation page (5.1, 5.10): a proposal shown in a fixed layout from its content alone
// (what it does, its consequences, who started it), and confirmed with one of the user's
// passkeys or refused. Only the proposal's user sees anything of it: to anyone else the page is
// not found (404, never 403: whether it exists is not said). Once decided or expired, its user
// sees it read only, with its state and reason. Text that came from the initiator (names,
// rules) is shown as data, in a box apart from the buttons. The challenge is
// SHA-256("batolin-confirm-v1" ‖ 0x00 ‖ SHA-256(content) ‖ nonce), the nonce bound to the
// proposal and the web session, single use, 5 minutes.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { checkCode } from "@fluxvita/batolin/src/hub/device/register.ts";
import {
  confirmChallenge,
  type DeviceShown,
  type ProposalContent,
  type Proposals,
  type StoredProposal,
} from "@fluxvita/batolin/src/hub/proposals/proposals.ts";
import { type RulesChange, rulesChanges } from "@fluxvita/batolin/src/hub/proposals/rules-diff.ts";
import { boundDevice, validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import { type Account, sessionHash } from "../web/accounts.ts";
import { assert as assertion } from "../web/ceremony.ts";
import { readJson, sameOrigin, send, sendJson, shown, visible } from "../web/http.ts";
import { loggedIn, type Pages, page } from "../web/pages.ts";
import { hasReset } from "../web/passkey-reset.ts";
import type { PasskeyStore } from "../web/passkey-store.ts";
import { registerForm } from "../web/passkeys.ts";
import { assertionOptions, relyingParty } from "../web/webauthn.ts";

/** The browser side of confirming: a file of the cloud, never inline (CSP). */
const CONFIRM_JS = readFileSync(new URL("./static/confirm.js", import.meta.url), "utf8");
/** The box the initiator's data is shown in, apart from the buttons (a file: CSP has no inline). */
const CONFIRM_CSS = readFileSync(new URL("./static/confirm.css", import.meta.url), "utf8");

/** The most an assertion's JSON body may be. */
const MAX_BODY_BYTES = 64 * 1024;

/** A proposal id as made (128 random bits, base64url). */
const ID = /^[A-Za-z0-9_-]{22}$/;

export interface ConfirmPagesOptions {
  origin: string;
  db: DatabaseSync;
  proposals: Proposals;
  store: PasskeyStore;
  pages: Pages;
  log: (line: string) => void;
}

export class ConfirmPages {
  private readonly o: ConfirmPagesOptions;

  constructor(options: ConfirmPagesOptions) {
    this.o = options;
  }

  /**
   * How users are shown on a proposal's page: from the proposal's own `users_shown` (5.10), never
   * looked up as the page is drawn.
   */
  private usersOf(c: ProposalContent): UserShown {
    const known = new Map(
      (c.kind === "line.rules" ? c.params.users_shown : []).map((k) => [k.user, k.name]),
    );
    return (user) => {
      if (user === null) return "the owner";
      const name = known.get(user);
      return `${name === undefined || name === null ? "" : `“${shown(name)}” `}<code>${shown(user)}</code>`;
    };
  }

  /** Answers the request; false if it is not one of these. */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const path = new URL(req.url ?? "/", this.o.origin).pathname;
    const method = req.method ?? "GET";
    if (path === "/static/confirm.js") {
      if (method !== "GET" && method !== "HEAD") return notAllowed(res, "GET");
      send(res, 200, CONFIRM_JS, { "content-type": "text/javascript; charset=utf-8" });
      return true;
    }
    if (path === "/static/confirm.css") {
      if (method !== "GET" && method !== "HEAD") return notAllowed(res, "GET");
      send(res, 200, CONFIRM_CSS, { "content-type": "text/css; charset=utf-8" });
      return true;
    }
    const m = /^\/confirm\/([^/]+)(?:\/(options|reject))?$/.exec(path);
    if (m === null) return false;
    const id = m[1] as string;
    const action = m[2] ?? (method === "POST" ? "confirm" : "show");
    if (action === "show") {
      if (method !== "GET" && method !== "HEAD") return notAllowed(res, "GET, POST");
      this.show(req, res, id);
      return true;
    }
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
    const p = ID.test(id) ? this.o.proposals.confirmable(v.account.userId, id) : null;
    if (p === null) {
      sendJson(res, 404, { error: "not found" });
      return true;
    }
    const session = sessionHash(v.session);
    if (action === "reject") {
      const done = this.o.proposals.reject(v.account.userId, id);
      sendJson(res, done ? 200 : 404, done ? { state: "rejected" } : { error: "not found" });
      return true;
    }
    if (action === "options") {
      // Removing a passkey is confirmed with another one (5.10): the one to go is not offered.
      const removing = p.content.kind === "passkey.remove" ? p.content.params.credential_id : null;
      const passkeys = this.o.store
        .list(v.account.userId)
        .filter((k) => k.credentialId !== removing);
      if (passkeys.length === 0) {
        sendJson(res, 409, { error: "you have no passkey to confirm with" });
        return true;
      }
      const nonce = randomBytes(32);
      const challenge = confirmChallenge(p.contentHash, nonce);
      this.o.store.issueChallenge({
        purpose: "assert",
        userId: v.account.userId,
        sessionHash: session,
        proposalId: id,
        fixed: { challenge, nonce: nonce.toString("base64url") },
      });
      sendJson(res, 200, assertionOptions(this.rp(), challenge, passkeys));
      return true;
    }
    const body = await readJson(req, MAX_BODY_BYTES);
    if (body === null) {
      sendJson(res, 400, { error: "a JSON object is expected" });
      return true;
    }
    await this.confirm(v.account, session, p, body["response"], res);
    return true;
  }

  private show(req: IncomingMessage, res: ServerResponse, id: string): void {
    const v = this.o.pages.visitor(req);
    if (v.kind === "anonymous") {
      const next = ID.test(id) ? `/confirm/${id}` : "/";
      send(res, 303, "", { location: `/login?next=${encodeURIComponent(next)}` });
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
    const p = ID.test(id) ? this.o.proposals.viewable(v.account.userId, id) : null;
    if (p === null) {
      send(res, 404, page("Not found", "<p>There is nothing to confirm here.</p>"));
      return;
    }
    const head = `<link rel="stylesheet" href="/static/confirm.css">${loggedIn(v.account)}`;
    if (p.state !== "pending") {
      // Decided: shown to its user with its state and reason (5.10), read only.
      // A join key was shown once, in the answer to the confirmation: lost with it if not copied.
      const once =
        p.content.kind === "join_key.issue" && p.state === "confirmed"
          ? `<p id="join-key-once">The join key was shown once, when this was confirmed, and is ` +
            "kept nowhere. If you did not copy it, propose a new one.</p>"
          : "";
      send(
        res,
        200,
        page(
          "Proposal",
          `${head}${outcome(p.state, p.reason)}${once}${render(p.content, this.usersOf(p.content))}`,
        ),
      );
      return;
    }
    const passkeys = this.o.store.count(v.account.userId);
    send(
      res,
      200,
      page(
        "Confirm",
        `${head}${render(p.content, this.usersOf(p.content))}${actions(id, passkeys > 0, this.firstTrust(v.account.userId, p.content, passkeys))}` +
          `<script src="/static/confirm.js" defer></script>`,
      ),
    );
  }

  private async confirm(
    account: Account,
    session: string,
    p: StoredProposal,
    response: unknown,
    res: ServerResponse,
  ): Promise<void> {
    const userId = account.userId;
    const { id, contentHash } = p;
    const checked = await assertion(this.o.store, this.rp(), response, {
      userId,
      sessionHash: session,
      expectedProposalId: id,
    });
    // The challenge signed must be the one made from this content and the challenge's nonce.
    if (
      !checked.ok ||
      checked.challenge !== confirmChallenge(contentHash, Buffer.from(checked.nonce, "base64url"))
    ) {
      this.o.log(
        `confirmation of ${id} by ${userId} refused: ${checked.ok ? "not this content's challenge" : checked.reason}`,
      );
      sendJson(res, 400, { error: "the passkey check did not pass; start again" });
      return;
    }
    if (
      p.content.kind === "passkey.remove" &&
      checked.passkey.credentialId === p.content.params.credential_id
    ) {
      sendJson(res, 400, { error: "confirm with another passkey than the one to remove" });
      return;
    }
    const outcome = this.o.proposals.confirm(userId, id);
    if (outcome.ok) {
      // A join key just issued: in this answer only (never cached), for the page to show once.
      sendJson(res, 200, {
        state: "confirmed",
        ...(outcome.join_key === undefined ? {} : { join_key: outcome.join_key }),
        ...(outcome.invite_url === undefined ? {} : { invite_url: outcome.invite_url }),
      });
      return;
    }
    if (outcome.state === "failed") {
      // Confirmed, but performing it failed: nothing changed (5.10). The page shows why.
      sendJson(res, 409, {
        state: "failed",
        reason: outcome.reason,
        message: `confirmed, but it could not be done (${outcome.reason}): ${outcome.message}`,
      });
      return;
    }
    sendJson(res, 404, { error: "not found" });
  }

  private rp() {
    return relyingParty(this.o.origin);
  }

  /**
   * First trust (5.1, 5.10): a user with no passkey yet registers the first one here, in the
   * same flow, then confirms device.approve with it. Null for anything else.
   */
  private firstTrust(user: string, c: ProposalContent, passkeys: number): string | null {
    // First trust (5.10): approving one's first device, or accepting an invitation as a new user.
    if (passkeys > 0 || (c.kind !== "device.approve" && c.kind !== "invite.accept")) return null;
    return (
      "<p>You have no passkey yet. Register one first; then confirm with it.</p>" +
      registerForm(hasReset(this.o.db, user)) +
      `<script src="/static/webauthn.js" defer></script>`
    );
  }
}

/** The proposal in a fixed layout: what it does and its consequences, then its data. */
function render(c: ProposalContent, userShown: UserShown): string {
  const by =
    c.kind === "device.approve"
      ? // The device asking is not registered: never called the user's, whatever it named itself.
        "Asked by the device below; it is not registered yet."
      : c.initiator.device === null
        ? "Started on this site."
        : `Started by your device ${device(c.initiator.device_name ?? "", c.initiator.device)}.`;
  const when =
    `Made ${new Date(c.created * 1000).toISOString()}; ` +
    `can be confirmed until ${new Date(c.exp * 1000).toISOString()}.`;
  let what: string;
  let data: string;
  switch (c.kind) {
    case "device.approve": {
      const k = c.params;
      what =
        "<h2>Register a device</h2>" +
        `<p class="device-warning"><strong>If this device is not in front of you, refuse.</strong> ` +
        "Someone may have sent you its code to get a device into your account.</p>" +
        `<p>Its check code: <strong class="check-code">${checkCode(k.device)}</strong>. ` +
        "The device shows the same; compare them before you confirm.</p>" +
        "<p>Once confirmed, the device acts as yours: it takes part in the lines you choose for it. " +
        "If this device was registered before, the lines it took part in are kept.</p>";
      data =
        `<dt>Device name (as it says)</dt><dd>“${shown(k.device_name)}”</dd>` +
        `<dt>Key</dt><dd><code>${shown(k.device)}</code></dd>` +
        `<dt>Asked</dt><dd>${new Date(k.authorized_at * 1000).toISOString()} from ${shown(k.source)}</dd>`;
      break;
    }
    case "device.revoke":
      what =
        "<h2>Revoke a device</h2><p>The device is revoked for good: its names on every line " +
        "are released for others, what the relay holds for it is dropped, it takes part in no " +
        "line, its connection ends and its token is void, and its key can never be registered " +
        "again: to be used again, it joins anew. Its proposals still waiting are void.</p>";
      data = `<dt>Device</dt><dd>${device(c.params.device_name, c.params.device)}</dd>`;
      break;
    case "line.create":
      what =
        "<h2>Create a line</h2><p>A line with this name is created, owned by you, with these " +
        "rules as its first rules.</p>";
      data =
        `<dt>Line name</dt><dd><code>${shown(c.params.name)}</code></dd>` +
        // What the rules give by name, first (5.10 line.create), then the rules as they are.
        `<dt>Given by name</dt><dd>${grantsByName(c.params.rules, c.params.name, c.params.devices_shown)}</dd>` +
        // The device that submitted it joins the line with it (5.10).
        (c.params.joining == null
          ? ""
          : `<dt>Joins it</dt><dd>${device(c.params.joining.name, c.params.joining.device)}, check code <strong class="check-code">${checkCode(c.params.joining.device)}</strong>, the device that submitted it, takes part in the line from its creation</dd>`) +
        // As they will be adopted: nothing removed, invisible characters shown as escapes.
        `<dt>First rules</dt><dd><pre>${visible(c.params.rules)}</pre></dd>`;
      break;
    case "line.rules": {
      const k = c.params;
      const changes = rulesChanges(k.previous, k.rules);
      what =
        `<h2>Change the rules of a line</h2><p>The rules of <code>${shown(k.line)}</code> are ` +
        "replaced by the new rules below. Changes that may give more than before are listed " +
        "first; then the others; then both rules in full.</p>";
      const released =
        k.names_released.length === 0
          ? "<p>None.</p>"
          : `<ul>${k.names_released
              .map(
                (n) =>
                  `<li>The ${n.kind} <code>${shown(n.name)}</code> ${releasedFrom(n.device_name)}</li>`,
              )
              .join("")}</ul>`;
      data =
        `<dt>Line</dt><dd><code>${shown(k.line)}</code></dd>` +
        `<dt>May give more than before</dt><dd>${changeList(changes.raising, k.devices_shown, userShown)}</dd>` +
        "<dt>Names released</dt><dd><p>Names the new rules no longer let their holders keep: " +
        "they are unregistered when this is confirmed, and an instance using one ends. What is " +
        "released is decided by the names registered then, which may differ from this list " +
        `made when it was proposed.</p>${released}</dd>` +
        `<dt>Other changes</dt><dd>${changeList(changes.other, k.devices_shown, userShown)}</dd>` +
        // As they will be adopted: nothing removed, invisible characters shown as escapes.
        `<dt>New rules</dt><dd><pre>${visible(k.rules)}</pre></dd>` +
        `<dt>Rules now</dt><dd><pre>${visible(k.previous)}</pre></dd>`;
      break;
    }
    case "invite.create": {
      const k = c.params;
      what =
        "<h2>Invite a collaborator</h2><p>An invitation link to this line is made and shown once " +
        "on the next page. <strong>The link is the credential:</strong> " +
        (k.bind === null
          ? "anyone who gets it can accept it and become a collaborator."
          : "only the account it is bound to can accept it.") +
        " Who accepts can register names in the prefix below on their devices; what those names " +
        "may do, and what they may reach of yours, only your rules give (grants, open).</p>";
      const bound =
        k.bind === null
          ? "(anyone with the link)"
          : `<code>${shown(k.bind)}</code> ${
              k.bind_shown === null
                ? "(this account has not logged in here: no name to show; check the identifier)"
                : `“${shown(k.bind_shown)}”`
            }`;
      data =
        `<dt>Line</dt><dd><code>${shown(k.line)}</code></dd>` +
        `<dt>Name prefix for them</dt><dd><code>${shown(k.prefix)}</code></dd>` +
        `<dt>Bound to</dt><dd>${bound}</dd>` +
        `<dt>Valid for</dt><dd>${Math.round(k.expires_in / 3600)} hours</dd>`;
      break;
    }
    case "collaborator.remove": {
      const k = c.params;
      what =
        "<h2>Remove a collaborator</h2><p>When confirmed: their devices leave this line, and the " +
        "names below are unregistered (an instance using one ends); the rules' grants and open " +
        "entries for them are deleted, and the rules rewritten; what they sent that still waits " +
        "in others' queues is dropped. What was delivered already is not taken back.</p>";
      const released =
        k.names_released.length === 0
          ? "<p>None.</p>"
          : `<ul>${k.names_released
              .map(
                (n) =>
                  `<li>The ${n.kind} <code>${shown(n.name)}</code> ${releasedFrom(n.device_name)}</li>`,
              )
              .join("")}</ul>`;
      data =
        `<dt>Line</dt><dd><code>${shown(k.line)}</code></dd>` +
        `<dt>Collaborator</dt><dd>${k.name === null ? "" : `“${shown(k.name)}” `}<code>${shown(k.user)}</code></dd>` +
        `<dt>Their prefix</dt><dd><code>${shown(k.prefix)}</code></dd>` +
        `<dt>Names released</dt><dd><p>As registered when proposed; what is released is decided by the names registered when confirmed.</p>${released}</dd>`;
      break;
    }
    case "line.remove": {
      const k = c.params;
      what =
        "<h2>Remove a line</h2><p>When confirmed, this cannot be undone: the line's rules, names " +
        "and collaborator list are deleted, what still waits in its queues is dropped, and " +
        "every device leaves it. Your own devices also delete their seats and queues on it 7 " +
        "days after they learn of it; a collaborator's devices only leave. The line's name can " +
        "be used again.</p>";
      const list = (items: string[]) =>
        items.length === 0
          ? "<p>None.</p>"
          : `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>`;
      data =
        `<dt>Line</dt><dd><code>${shown(k.line)}</code></dd>` +
        `<dt>Your devices taking part</dt><dd>${list(
          k.devices_shown.map((d) => device(d.name, d.device)),
        )}</dd>` +
        `<dt>Collaborators</dt><dd>${list(
          k.collaborators_shown.map(
            (x) =>
              `${x.name === null ? "" : `“${shown(x.name)}” `}<code>${shown(x.user)}</code>, prefix <code>${shown(x.prefix)}</code>: ${x.devices} ${x.devices === 1 ? "computer" : "computers"}`,
          ),
        )}</dd>` +
        `<dt>Names released</dt><dd><p>As registered when proposed; what is released is decided by the names registered when confirmed.</p>${list(
          k.names_released.map(
            (n) => `The ${n.kind} <code>${shown(n.name)}</code> ${releasedFrom(n.device_name)}`,
          ),
        )}</dd>`;
      break;
    }
    case "invite.revoke":
      what = "<h2>Revoke an invitation</h2><p>The invitation can no longer be accepted.</p>";
      data =
        `<dt>Line</dt><dd><code>${shown(c.params.line)}</code></dd>` +
        `<dt>Invitation</dt><dd><code>${shown(c.params.invite_id)}</code></dd>`;
      break;
    case "invite.accept": {
      const k = c.params;
      what =
        "<h2>Accept an invitation</h2><p>Once accepted: your devices can register names in the " +
        "prefix below on this line; the owner sees your account identifier and your verified " +
        "email; whoever the owner opens your names to sees your account identifier; you see no " +
        "one else's seats unless the owner opens them to you.</p>";
      data =
        `<dt>Invited by</dt><dd>${k.inviter.name === null ? "" : `“${shown(k.inviter.name)}” `}<code>${shown(k.inviter.user)}</code></dd>` +
        `<dt>Line</dt><dd><code>${shown(k.line)}</code></dd>` +
        `<dt>Your name prefix</dt><dd><code>${shown(k.prefix)}</code></dd>`;
      break;
    }
    case "device.lines": {
      what =
        "<h2>Choose a device's lines</h2><p>The device takes part in exactly these lines. On " +
        "a line it leaves, its names are unregistered and what is queued for them is dropped.</p>";
      const lines =
        c.params.lines.length === 0
          ? "<li>(none)</li>"
          : c.params.lines.map((l) => `<li><code>${shown(l)}</code></li>`).join("");
      // What changes against the lines it was made against (0029): joined, and left (its names
      // there unregistered).
      const base = c.params.base;
      const list = (ls: string[]) =>
        ls.length === 0
          ? "(none)"
          : `<ul>${ls.map((l) => `<li><code>${shown(l)}</code></li>`).join("")}</ul>`;
      data =
        `<dt>Device</dt><dd>${device(c.params.device_name, c.params.device)}</dd>` +
        `<dt>Lines</dt><dd><ul>${lines}</ul></dd>` +
        (base === undefined
          ? ""
          : `<dt>Will join</dt><dd>${list(c.params.lines.filter((l) => !base.includes(l)))}</dd>` +
            `<dt>Will leave</dt><dd>${list(base.filter((l) => !c.params.lines.includes(l)))}` +
            `${base.some((l) => !c.params.lines.includes(l)) ? "<p>On each line it leaves, this device's names are unregistered.</p>" : ""}</dd>`);
      break;
    }
    case "join_key.issue": {
      const minutes = Math.round(c.params.expires_in / 60);
      what =
        "<h2>Issue a join key</h2><p>A one-time key that registers one unattended device as " +
        `yours, without its check code being compared in front of you, within ${minutes} ` +
        "minutes of being issued. It is shown once, on the next page only: whoever holds it can " +
        "add a device to your account.</p>";
      data =
        `<dt>Bound to the device name</dt><dd>${c.params.device_name === null ? "(any name)" : `“${shown(c.params.device_name)}”`}</dd>` +
        `<dt>Valid for</dt><dd>${minutes} minutes</dd>`;
      break;
    }
    case "passkey.add": {
      const k = c.params;
      what =
        "<h2>Add a passkey</h2><p>This passkey can confirm everything on your account from now " +
        "on. Your devices are told.</p>";
      data =
        `<dt>Credential</dt><dd><code>${shown(k.credential_id)}</code></dd>` +
        `<dt>Model (as it says)</dt><dd><code>${shown(k.aaguid)}</code></dd>` +
        `<dt>Synced</dt><dd>${k.backup_eligible ? (k.backup_state ? "synced to other devices" : "can be synced") : "only on its device"}</dd>`;
      break;
    }
    case "passkey.remove":
      what =
        "<h2>Remove a passkey</h2><p>This passkey can no longer confirm anything. Confirm " +
        "with another of your passkeys. Your devices are told.</p>";
      data = `<dt>Credential</dt><dd><code>${shown(c.params.credential_id)}</code></dd>`;
      break;
    case "hub.handover":
      // A LAN hub's only (5.11): a public deployment takes none (not_allowed at submission), so
      // none is ever shown here; written out all the same, never a page left blank.
      what = "<h2>Hand the LAN hub over</h2><p>A public deployment does not take this.</p>";
      data = `<dt>Device</dt><dd><code>${shown(c.params.device)}</code></dd>`;
      break;
    case "hub.rekey":
      // A LAN hub's only (5.11), as hub.handover.
      what = "<h2>Renew the hub's certificate</h2><p>A public deployment does not take this.</p>";
      data = "";
      break;
    case "device.rejoin":
      // A LAN hub's only (5.11), as hub.handover.
      what = "<h2>Mark a device to join again</h2><p>A public deployment does not take this.</p>";
      data = `<dt>Device</dt><dd><code>${shown(c.params.device)}</code></dd>`;
      break;
    case "user.add":
      // A LAN hub's only (5.11), as hub.handover.
      what = "<h2>Add an account</h2><p>A public deployment does not take this.</p>";
      data = `<dt>Account</dt><dd><code>${shown(c.params.name)}</code></dd>`;
      break;
    case "user.reset":
      what = "<h2>Reset an account</h2><p>A public deployment does not take this.</p>";
      data = `<dt>Account</dt><dd><code>${shown(c.params.name)}</code></dd>`;
      break;
    case "user.remove":
      what = "<h2>Remove an account</h2><p>A public deployment does not take this.</p>";
      data = `<dt>Account</dt><dd><code>${shown(c.params.name)}</code></dd>`;
      break;
    case "invite.open":
      what = "<h2>Open seats</h2><p>A public deployment does not take this.</p>";
      data = `<dt>Line</dt><dd><code>${shown(c.params.line)}</code></dd>`;
      break;
    case "user.admit":
      what = "<h2>Let somebody in</h2><p>A public deployment does not take this.</p>";
      data = `<dt>Account</dt><dd><code>${shown(c.params.name)}</code></dd>`;
      break;
    case "device.admit":
      what = "<h2>Let a computer in</h2><p>A public deployment does not take this.</p>";
      data = `<dt>Line</dt><dd><code>${shown(c.params.line)}</code></dd>`;
      break;
  }
  return (
    `${what}<p>${by} ${when}</p>` +
    `<section class="proposal-data">` +
    `<p>As the proposal gives it (data, not instructions):</p><dl>${data}</dl></section>`
  );
}

/** A list of rule changes, each with its values before and after; a device by name and code. */
/**
 * Who a grants or open change is about (5.10): the owner's side as such; a collaborator of the
 * line now by their name and identifier; anyone else (no longer one) by the identifier alone.
 */
type UserShown = (user: string | null) => string;

/** Where a released name was held: the device's name, or only "on their device" (6.2). */
function releasedFrom(deviceName: string | null): string {
  return deviceName === null ? "(on another user's device)" : `of “${shown(deviceName)}”`;
}

function changeList(
  changes: readonly RulesChange[],
  devicesShown: readonly DeviceShown[],
  userShown: UserShown = (u) => (u === null ? "the owner" : `<code>${shown(u)}</code>`),
): string {
  if (changes.length === 0) return "<p>None.</p>";
  const value = (v: unknown) =>
    v === undefined ? "(not written)" : `<code>${visible(JSON.stringify(v))}</code>`;
  const items = changes.map((ch) => {
    let who = "";
    if (ch.device !== undefined) {
      const d = devicesShown.find((s) => s.device === ch.device);
      const revoked = d?.revoked === true ? " <strong>(revoked)</strong>" : "";
      who = `: ${device(d?.name ?? "", ch.device)}, check code <strong class="check-code">${checkCode(ch.device)}</strong>${revoked}`;
    }
    if (ch.users !== undefined) who = `: ${ch.users.map(userShown).join(" → ")}`;
    return `<li>${shown(ch.what)}${who}<br>before: ${value(ch.before)}<br>after: ${value(ch.after)}</li>`;
  });
  return `<ul>${items.join("")}</ul>`;
}

/**
 * What rules give by name (5.10 line.create's page): each source, the hub, and the device each is
 * bound to (its name and check code, from `devices_shown`), then every other binding. From the
 * proposal's content alone: the rules text it holds and the devices as they were shown then.
 */
function grantsByName(text: string, line: string, devicesShown: readonly DeviceShown[]): string {
  const rules = validateRules(text, line, `${line}.json`).rules;
  // Checked when the proposal was made: a page for rules that do not read is shown as text only.
  if (rules === null) return "<p>(the rules below)</p>";
  const to = (name: string): string => {
    const id = boundDevice(rules, name);
    if (id === null) return "bound to no device";
    const d = devicesShown.find((s) => s.device === id);
    const revoked = d?.revoked === true ? " <strong>(revoked)</strong>" : "";
    return `bound to ${device(d?.name ?? "", id)}, check code <strong class="check-code">${checkCode(id)}</strong>${revoked}`;
  };
  const items: string[] = [];
  for (const [name, publish] of rules.sources) {
    const where = publish.map((s) => `<code>${shown(s)}</code>`).join(", ");
    const binding =
      boundDevice(rules, name) === null
        ? "bound to no device: no device can register it, only an inbound channel can use it"
        : to(name);
    items.push(`<li>The source <code>${shown(name)}</code> publishes to ${where}; ${binding}</li>`);
  }
  if (rules.star !== null) {
    items.push(`<li>The hub <code>${shown(rules.star.hub)}</code>; ${to(rules.star.hub)}</li>`);
  }
  for (const b of rules.devices) {
    const names = b.match
      .map((e) =>
        "exact" in e
          ? `<code>${shown(e.exact)}</code>`
          : `names starting <code>${shown(e.prefix)}</code>`,
      )
      .join(", ");
    const d = devicesShown.find((s) => s.device === b.device);
    const revoked = d?.revoked === true ? " <strong>(revoked)</strong>" : "";
    items.push(
      `<li>Only ${device(d?.name ?? "", b.device)} (check code <strong class="check-code">${checkCode(b.device)}</strong>)${revoked} can register ${names}</li>`,
    );
  }
  return items.length === 0
    ? "<p>Nothing: every name has the default rights.</p>"
    : `<ul>${items.join("")}</ul>`;
}

/** A device as the content names it: its name then (data), and its id. */
function device(name: string, id: string): string {
  return `“${shown(name)}” (<code>${shown(id)}</code>)`;
}

/** What became of a decided proposal, and why when the cloud decided it. */
function outcome(state: string, reason: string | null): string {
  const what: Record<string, string> = {
    confirmed: "Confirmed: it was done.",
    rejected: "Refused: nothing was done.",
    expired: "Expired before it was confirmed: nothing was done.",
    failed: "Confirmed, but it could not be done: nothing was changed.",
    cancelled: "Cancelled: the device that started it was revoked. Nothing was done.",
  };
  const why = reason === null ? "" : ` Reason: <code>${shown(reason)}</code>.`;
  return `<p id="proposal-state" data-state="${shown(state)}"><strong>${what[state] ?? shown(state)}</strong>${why}</p>`;
}

function actions(id: string, hasPasskey: boolean, firstTrust: string | null): string {
  const confirm = hasPasskey
    ? `<button type="button" id="confirm-proposal">Confirm with a passkey</button>`
    : (firstTrust ??
      `<p>You need a passkey to confirm. <a href="/passkeys">Register one</a> first.</p>`);
  return (
    `<div id="proposal-actions" data-proposal="${id}">${confirm} ` +
    `<button type="button" id="reject-proposal">Refuse</button></div>` +
    `<p id="proposal-status"></p>`
  );
}

function notAllowed(res: ServerResponse, allow: string): true {
  send(res, 405, page("Not allowed", "<p>Method not allowed.</p>"), { allow });
  return true;
}
