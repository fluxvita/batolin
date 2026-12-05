// Starting proposals on the web (5.1, 5.10): the user's devices with revoking one and choosing
// the lines it takes part in, a new line, and a join key. Each form makes a proposal, with no
// device as its initiator, and leads to its confirmation page; nothing here changes anything by
// itself. Every POST comes from the cloud's own origin, from a user who is logged in and admitted.

import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { ControlError } from "../control/errors.ts";
import { MAX_FORM_BYTES, readForm, sameOrigin, send, shown } from "../web/http.ts";
import { loggedIn, type Pages, page } from "../web/pages.ts";
import {
  JOIN_KEY_DEFAULT_S,
  JOIN_KEY_MAX_S,
  type ProposalRequest,
  type Proposals,
} from "./proposals.ts";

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
        params: { device: one(f, "device"), lines: f.getAll("lines") },
      }),
      "/lines/new": (f) => ({
        kind: "line.create",
        params: { name: one(f, "name").trim(), rules: one(f, "rules") },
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
    const linesOf = db.prepare("SELECT line FROM device_lines WHERE device = ? ORDER BY line");
    const rows = devices
      .map((d) => {
        const head = `<h3>“${shown(d.name)}”</h3><p><code>${shown(d.id)}</code> · registered ${shown(d.created)}</p>`;
        if (d.revoked_at !== null) return `<li>${head}<p>Revoked ${shown(d.revoked_at)}.</p></li>`;
        const now = new Set((linesOf.all(d.id) as { line: string }[]).map((l) => l.line));
        const boxes = owned
          .map(
            (l) =>
              `<label><input type="checkbox" name="lines" value="${shown(l)}"${now.has(l) ? " checked" : ""}> ${shown(l)}</label> `,
          )
          .join("");
        return (
          `<li>${head}` +
          `<form method="post" action="/devices/lines"><input type="hidden" name="device" value="${shown(d.id)}">` +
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
function one(f: Form, name: string): string {
  const values = f.getAll(name);
  if (values.length > 1) throw new ControlError("bad_request", `${name} is given more than once`);
  return values[0] ?? "";
}

function notAllowed(res: ServerResponse, allow: string): true {
  send(res, 405, page("Not allowed", "<p>Method not allowed.</p>"), { allow });
  return true;
}
