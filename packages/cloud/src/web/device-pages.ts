// The /device page of a public deployment (5.10 "人那一侧"): a person logged in enters the user
// code their device shows (a GET only prefills it); the device code flow itself, and what
// entering a code does, are the registration's (device/registration.ts enterUserCode).

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  readUserCode,
  showUserCode,
  sourceAddress,
  sourceKey,
} from "@fluxvita/batolin/src/hub/device/register.ts";
import type { Registration } from "@fluxvita/batolin/src/hub/device/registration.ts";
import { sessionHash } from "./accounts.ts";
import { readForm, sameOrigin, send, shown } from "./http.ts";
import { loggedIn, type Pages, page } from "./pages.ts";

export interface DevicePagesOptions {
  /** The configured origin (the Origin check of the form). */
  origin: string;
  pages: Pages;
  registration: Registration;
  /** The configured client_ip_header, or null. */
  clientIpHeader: string | null;
}

const notAdmitted = "<p>This account is not on this deployment's admission list.</p>";

export class DevicePages {
  private readonly o: DevicePagesOptions;

  constructor(options: DevicePagesOptions) {
    this.o = options;
  }

  /** Answers /device; false for any other address. */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? "/", this.o.origin);
    if (url.pathname !== "/device") return false;
    const method = req.method ?? "GET";
    if (method === "GET" || method === "HEAD") this.devicePage(req, res, url);
    else if (method === "POST") await this.enterCode(req, res);
    else send(res, 405, page("Not allowed", "<p>Method not allowed.</p>"), { allow: "GET, POST" });
    return true;
  }

  private devicePage(req: IncomingMessage, res: ServerResponse, url: URL): void {
    const v = this.o.pages.visitor(req);
    // Only prefilled: opening this address makes and confirms nothing (5.10).
    const typed = readUserCode(url.searchParams.get("user_code") ?? "");
    if (v.kind === "anonymous") {
      // Back here after the login, the code still prefilled.
      const next = typed === null ? "/device" : `/device?user_code=${showUserCode(typed)}`;
      send(res, 303, "", { location: `/login?next=${encodeURIComponent(next)}` });
      return;
    }
    if (v.kind === "not_admitted") {
      send(res, 403, page("Not admitted", notAdmitted));
      return;
    }
    send(res, 200, page("Register a device", `${loggedIn(v.account)}${codeForm(typed)}`));
  }

  private async enterCode(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!sameOrigin(req, this.o.origin)) {
      send(res, 403, page("Refused", "<p>This request did not come from this site.</p>"));
      return;
    }
    const v = this.o.pages.visitor(req);
    if (v.kind === "anonymous") {
      send(res, 401, page("Not logged in", `<p><a href="/login?next=/device">Log in</a></p>`));
      return;
    }
    if (v.kind === "not_admitted") {
      send(res, 403, page("Not admitted", notAdmitted));
      return;
    }
    const user = v.account.userId;
    const keys: [string, string][] = [
      ["user", user],
      ["session", sessionHash(v.session)],
      ["source", sourceKey(sourceAddress(req, this.o.clientIpHeader))],
    ];
    const form = await readForm(req);
    const r = this.o.registration.enterUserCode(user, form?.getAll("user_code") ?? [], keys);
    switch (r.kind) {
      case "locked":
        send(
          res,
          429,
          page(
            "Too many wrong codes",
            `${loggedIn(v.account)}<p>Too many wrong codes. Try again in a quarter of an hour.</p>`,
          ),
        );
        return;
      case "invalid":
        send(
          res,
          400,
          page(
            "Not a valid code",
            `${loggedIn(v.account)}<p>That code is not valid, or it has expired.</p>${codeForm(null)}`,
          ),
        );
        return;
      case "taken":
        send(res, 409, page("Not proposed", "<p>This code was just entered elsewhere.</p>"));
        return;
      case "proposed":
        send(res, 303, "", { location: `/confirm/${r.proposalId}` });
        return;
    }
  }
}

function codeForm(prefill: string | null): string {
  const value = prefill === null ? "" : ` value="${shown(showUserCode(prefill))}"`;
  return (
    `<h2>Register a device</h2><form method="post" action="/device">` +
    `<label>The code your device shows <input name="user_code" autocomplete="off" required${value}></label>` +
    `<button type="submit">Next</button></form>` +
    "<p>Next you see the device to confirm. Nothing is registered until you confirm it.</p>"
  );
}
