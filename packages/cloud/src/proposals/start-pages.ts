// Starting proposals on the web (5.1, 5.10): the user's devices with revoking one and choosing
// the lines it takes part in, a new line, and a join key. Each form makes a proposal, with no
// device as its initiator, and leads to its confirmation page; nothing here changes anything by
// itself. Every POST comes from the cloud's own origin, from a user who is logged in and admitted.

import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { collaboratorsOf, stableIdOf } from "@fluxvita/batolin/src/hub/control/collaborators.ts";
import { ControlError } from "@fluxvita/batolin/src/hub/control/errors.ts";
import {
  INVITE_DEFAULT_S,
  INVITE_MAX_S,
  JOIN_KEY_DEFAULT_S,
  JOIN_KEY_MAX_S,
  type ProposalRequest,
  type Proposals,
} from "@fluxvita/batolin/src/hub/proposals/proposals.ts";
import { MAX_FORM_BYTES, readForm, sameOrigin, send, shown } from "../web/http.ts";
import { loggedIn, type Pages, page } from "../web/pages.ts";

/** The lifetimes offered for a join key, in seconds. */
const JOIN_KEY_CHOICES: [number, string][] = [
  [600, "10 minutes"],
  [JOIN_KEY_DEFAULT_S, "1 hour"],
  [JOIN_KEY_MAX_S, "1 day"],
];

export interface StartPagesOptions {
  origin: string;
  db: DatabaseSync;
  proposals: Proposals;
  pages: Pages;
}

type Form = URLSearchParams;

export class StartPages {
  private readonly o: StartPagesOptions;

  constructor(options: StartPagesOptions) {
    this.o = options;
  }

  /** Answers the request; false if it is not one of these. */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const path = new URL(req.url ?? "/", this.o.origin).pathname;
    const method = req.method ?? "GET";
    const posts: Record<string, (f: Form) => ProposalRequest> = {
      "/devices/revoke": (f) => ({
        kind: "device.revoke",
        params: { device: one(f, "device") },
      }),
      "/devices/lines": (f) => ({
        kind: "device.lines",
        // base: the lines as the page showed them when it was opened (0029).
        params: { device: one(f, "device"), lines: f.getAll("lines"), base: f.getAll("base") },
      }),
      "/lines/new": (f) => ({
        kind: "line.create",
        params: { name: one(f, "name").trim(), rules: one(f, "rules") },
      }),
      "/invites/new": (f) => ({
        kind: "invite.create",
        params: {
          line: one(f, "line"),
          prefix: one(f, "prefix").trim(),
          bind: this.bindOf(one(f, "bind").trim()),
          expires_in: Number(one(f, "expires_in")),
        },
      }),
      "/collaborators/remove": (f) => ({
        kind: "collaborator.remove",
        params: { line: one(f, "line"), user: one(f, "user") },
      }),
      "/invites/revoke": (f) => ({
        kind: "invite.revoke",
        params: { line: one(f, "line"), invite_id: one(f, "invite_id") },
      }),
      "/join-keys/new": (f) => {
        const name = one(f, "device_name").trim();
        const seconds = Number(one(f, "expires_in"));
        return {
          kind: "join_key.issue",
          params: { device_name: name === "" ? null : name, expires_in: seconds },
        };
      },
    };
    if (path === "/devices") {
      if (method !== "GET" && method !== "HEAD") return notAllowed(res, "GET");
      this.devices(req, res);
      return true;
    }
    const make = posts[path];
    if (make === undefined) return false;
    if (method !== "POST") return notAllowed(res, "POST");
    if (!sameOrigin(req, this.o.origin)) {
      send(res, 403, page("Refused", "<p>This request did not come from this site.</p>"));
      return true;
    }
    const v = this.o.pages.visitor(req);
    if (v.kind === "anonymous") {
      send(res, 401, page("Not logged in", `<p><a href="/login?next=/devices">Log in</a></p>`));
      return true;
    }
    if (v.kind === "not_admitted") {
      send(res, 403, page("Not admitted", notAdmittedText));
      return true;
    }
    const form = await readForm(req);
    if (form === null) {
      send(
        res,
        400,
        page("Refused", `<p>A form of at most ${MAX_FORM_BYTES / 1024} KiB is expected.</p>`),
      );
      return true;
    }
    try {
      const made = this.o.proposals.create(make(form), {
        user: v.account.userId,
        device: null,
      });
      send(res, 303, "", { location: `/confirm/${made.proposal_id}` });
    } catch (err) {
      if (!(err instanceof ControlError)) throw err;
      send(
        res,
        err.code === "not_found" ? 404 : 400,
        page(
          "Not proposed",
          `<p>Nothing was proposed: ${shown(err.message)} (<code>${shown(err.code)}</code>).</p>` +
            `<p><a href="/devices">Back</a></p>`,
        ),
      );
    }
    return true;
  }

  /**
   * Who to bind an invitation to (5.10 invite.create): nothing, a stable identifier as it is,
   * or the verified email of exactly one user who has logged in here, made into theirs (the
   * confirmation page shows it, to be checked).
   */
  private bindOf(given: string): string | null {
    if (given === "") return null;
    if (!given.includes("@")) return given;
    const rows = this.o.db
      .prepare(
        "SELECT provider, subject FROM user_identities WHERE email = ? AND email_verified = 1",
      )
      .all(given) as { provider: string; subject: string }[];
    if (rows.length !== 1) {
      throw new ControlError(
        "bad_request",
        rows.length === 0
          ? "no one who has logged in here has this verified email: give their identifier"
          : "more than one account has this email: give their identifier",
      );
    }
    const r = rows[0] as { provider: string; subject: string };
    return `${r.provider}:${r.subject}`;
  }

  /** The lines the user collaborates on, each with leaving it (6.1, collaborator.remove). */
  private takingPart(user: string): string {
    const lines = this.o.db
      .prepare(
        `SELECT c.line, c.prefix, l.owner FROM collaborators c JOIN lines l ON l.name = c.line
         WHERE c.user_id = ? ORDER BY c.line`,
      )
      .all(user) as { line: string; prefix: string; owner: string }[];
    if (lines.length === 0) return "";
    const self = stableIdOf(this.o.db, user) ?? "";
    const items = lines
      .map(
        (l) =>
          `<li><code>${shown(l.line)}</code>, owned by <code>${shown(stableIdOf(this.o.db, l.owner) ?? "")}</code> · your prefix <code>${shown(l.prefix)}</code>` +
          `<form method="post" action="/collaborators/remove"><input type="hidden" name="line" value="${shown(l.line)}">` +
          `<input type="hidden" name="user" value="${shown(self)}"><button type="submit">Propose leaving it</button></form></li>`,
      )
      .join("");
    return `<h2>Lines you collaborate on</h2><ul>${items}</ul>`;
  }

  /** The owner's lines: their collaborators and open invitations, and inviting (6.1). */
  private collaboration(owned: readonly string[]): string {
    if (owned.length === 0) return "";
    const db = this.o.db;
    const now = Date.now();
    const sections = owned.map((line) => {
      const people = collaboratorsOf(db, line)
        .map((c) => {
          const email = db
            .prepare("SELECT email FROM user_identities WHERE user_id = ? AND email_verified = 1")
            .get(c.userId) as { email: string | null } | undefined;
          return (
            `<li>${c.name === null ? "" : `“${shown(c.name)}” `}<code>${shown(c.user)}</code>${
              email?.email ? ` ${shown(email.email)}` : ""
            } · prefix <code>${shown(c.prefix)}</code>` +
            `<form method="post" action="/collaborators/remove"><input type="hidden" name="line" value="${shown(line)}">` +
            `<input type="hidden" name="user" value="${shown(c.user)}"><button type="submit">Propose removing them</button></form></li>`
          );
        })
        .join("");
      const invites = (
        db
          .prepare(
            "SELECT id, prefix, bind, expires FROM invites WHERE line = ? AND state = 'open' AND expires > ? ORDER BY created",
          )
          .all(line, now) as { id: string; prefix: string; bind: string | null; expires: number }[]
      )
        .map(
          (i) =>
            `<li>prefix <code>${shown(i.prefix)}</code> · ${i.bind === null ? "anyone with the link" : `for <code>${shown(i.bind)}</code>`} · until ${new Date(i.expires).toISOString()}` +
            `<form method="post" action="/invites/revoke"><input type="hidden" name="line" value="${shown(line)}">` +
            `<input type="hidden" name="invite_id" value="${shown(i.id)}"><button type="submit">Propose revoking it</button></form></li>`,
        )
        .join("");
      return (
        `<h3><code>${shown(line)}</code></h3>` +
        `<p>Collaborators:</p>${people === "" ? "<p>(none)</p>" : `<ul>${people}</ul>`}` +
        `<p>Open invitations:</p>${invites === "" ? "<p>(none)</p>" : `<ul>${invites}</ul>`}`
      );
    });
    const lines = owned.map((l) => `<option value="${shown(l)}">${shown(l)}</option>`).join("");
    const choices = INVITE_CHOICES.map(
      ([s, label]) =>
        `<option value="${s}"${s === INVITE_DEFAULT_S ? " selected" : ""}>${label}</option>`,
    ).join("");
    return (
      `<h2>Your lines' collaborators</h2>${sections.join("")}` +
      `<h2>Invite a collaborator</h2><form method="post" action="/invites/new">` +
      `<label>Line <select name="line">${lines}</select></label>` +
      `<label>Name prefix for them <input name="prefix" required></label>` +
      `<label>Bound to (their identifier, or the verified email they log in with; empty: anyone with the link) <input name="bind"></label>` +
      `<label>Valid for <select name="expires_in">${choices}</select></label>` +
      `<button type="submit">Propose an invitation</button></form>`
    );
  }

  private devices(req: IncomingMessage, res: ServerResponse): void {
    const v = this.o.pages.visitor(req);
    if (v.kind === "anonymous") {
      send(res, 303, "", { location: "/login?next=/devices" });
      return;
    }
    if (v.kind === "not_admitted") {
      send(res, 403, page("Not admitted", notAdmittedText));
      return;
    }
    const user = v.account.userId;
    const db = this.o.db;
    const devices = db
      .prepare(
        "SELECT id, name, created, revoked_at FROM devices WHERE user = ? ORDER BY created, id",
      )
      .all(user) as { id: string; name: string; created: string; revoked_at: string | null }[];
    const owned = (
      db.prepare("SELECT name FROM lines WHERE owner = ? ORDER BY name").all(user) as {
        name: string;
      }[]
    ).map((l) => l.name);
    // A device takes part in its user's lines and the lines they collaborate on (6.1).
    const joinable = [
      ...owned,
      ...(
        db.prepare("SELECT line FROM collaborators WHERE user_id = ? ORDER BY line").all(user) as {
          line: string;
        }[]
      ).map((r) => r.line),
    ];
    const linesOf = db.prepare("SELECT line FROM device_lines WHERE device = ? ORDER BY line");
    const rows = devices
      .map((d) => {
        const head = `<h3>“${shown(d.name)}”</h3><p><code>${shown(d.id)}</code> · registered ${shown(d.created)}</p>`;
        if (d.revoked_at !== null) return `<li>${head}<p>Revoked ${shown(d.revoked_at)}.</p></li>`;
        const now = new Set((linesOf.all(d.id) as { line: string }[]).map((l) => l.line));
        const boxes = joinable
          .map(
            (l) =>
              `<label><input type="checkbox" name="lines" value="${shown(l)}"${now.has(l) ? " checked" : ""}> ${shown(l)}</label> `,
          )
          .join("");
        return (
          `<li>${head}` +
          `<form method="post" action="/devices/lines"><input type="hidden" name="device" value="${shown(d.id)}">` +
          // What it takes part in as this page shows it (0029 base): a change since fails it.
          [...now].map((l) => `<input type="hidden" name="base" value="${shown(l)}">`).join("") +
          `<fieldset><legend>Lines it takes part in</legend>${boxes || "(you own no line yet)"}</fieldset>` +
          `<button type="submit">Propose these lines</button></form>` +
          `<form method="post" action="/devices/revoke"><input type="hidden" name="device" value="${shown(d.id)}">` +
          `<button type="submit">Propose revoking it</button></form></li>`
        );
      })
      .join("");
    const choices = JOIN_KEY_CHOICES.map(
      ([s, label]) =>
        `<option value="${s}"${s === JOIN_KEY_DEFAULT_S ? " selected" : ""}>${label}</option>`,
    ).join("");
    send(
      res,
      200,
      page(
        "Devices",
        `${loggedIn(v.account)}<h2>Your devices</h2>` +
          (rows === "" ? "<p>No device is registered yet.</p>" : `<ul>${rows}</ul>`) +
          `<h2>A new line</h2><form method="post" action="/lines/new">` +
          `<label>Name <input name="name" required></label>` +
          `<label>First rules <textarea name="rules" rows="8" cols="60">{"version": 1}</textarea></label>` +
          `<button type="submit">Propose this line</button></form>` +
          this.collaboration(owned) +
          this.takingPart(user) +
          `<h2>A join key for an unattended device</h2><form method="post" action="/join-keys/new">` +
          `<label>Bound to the device name (optional) <input name="device_name"></label>` +
          `<label>Valid for <select name="expires_in">${choices}</select></label>` +
          `<button type="submit">Propose a join key</button></form>` +
          `<p>Each of these is a proposal: nothing changes until you confirm it with a passkey.</p>`,
      ),
    );
  }
}

const notAdmittedText = "<p>This account is not on this deployment's admission list.</p>";

/** A form's single value for `name` ("" when absent); a value given twice is refused. */
/** The invitations' lifetimes offered, in seconds. */
const INVITE_CHOICES: [number, string][] = [
  [24 * 3600, "1 day"],
  [INVITE_DEFAULT_S, "7 days"],
  [INVITE_MAX_S, "30 days"],
];

function one(f: Form, name: string): string {
  const values = f.getAll(name);
  if (values.length > 1) throw new ControlError("bad_request", `${name} is given more than once`);
  return values[0] ?? "";
}

function notAllowed(res: ServerResponse, allow: string): true {
  send(res, 405, page("Not allowed", "<p>Method not allowed.</p>"), { allow });
  return true;
}
