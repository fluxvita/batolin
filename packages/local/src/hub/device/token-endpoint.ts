// POST /oauth/token (5.10): the token endpoint of the control plane's OAuth service. Requests
// are form-encoded, carry a DPoP proof, and are answered with JSON, never cached. A renewal
// (jwt-bearer) is DeviceAuth's; the device code and join key grants are Registration's (a LAN
// hub's, the device code grant only).

import type { IncomingMessage, ServerResponse } from "node:http";
import { readForm, sendJson } from "../http.ts";
import type { DeviceAuth } from "./auth.ts";
import { DEVICE_CODE_GRANT, JOIN_KEY_GRANT, type Registration } from "./registration.ts";

export const JWT_BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";

export class TokenEndpoint {
  private readonly auth: DeviceAuth;
  private readonly registration: Registration | null;
  private readonly now: () => number;

  constructor(
    auth: DeviceAuth,
    now: () => number = Date.now,
    registration: Registration | null = null,
  ) {
    this.auth = auth;
    this.registration = registration;
    this.now = now;
  }

  /** Answers the request; false if it is not the token endpoint's. */
  async handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    if (path !== "/oauth/token") return false;
    if (req.method !== "POST") {
      res.setHeader("allow", "POST");
      sendJson(res, 405, this.error("invalid_request", "POST only"));
      return true;
    }
    const form = await readForm(req);
    if (form === null) {
      sendJson(res, 400, this.error("invalid_request", "a form-encoded body is expected"));
      return true;
    }
    const repeated = [...new Set(form.keys())].find((k) => form.getAll(k).length > 1);
    if (repeated !== undefined) {
      // RFC 6749 3.2: parameters must not be included more than once.
      sendJson(res, 400, this.error("invalid_request", `${repeated} is given more than once`));
      return true;
    }
    const grant = form.get("grant_type");
    if (grant === JWT_BEARER) {
      const answer = await this.auth.renewal(form, req.headersDistinct["dpop"]);
      sendJson(res, answer.status, answer.body);
      return true;
    }
    // A LAN hub takes no join key (5.11): it has no grant for one.
    if (
      this.registration !== null &&
      (grant === DEVICE_CODE_GRANT || (grant === JOIN_KEY_GRANT && this.registration.takesJoinKeys))
    ) {
      const answer =
        grant === DEVICE_CODE_GRANT
          ? await this.registration.deviceCodeGrant(req, form)
          : await this.registration.joinKeyGrant(req, form);
      sendJson(res, answer.status, answer.body);
      return true;
    }
    const own = await this.registration?.lanGrant(grant, req, form);
    if (own != null) {
      for (const [name, value] of Object.entries(own.headers ?? {})) res.setHeader(name, value);
      sendJson(res, own.status, own.body);
      return true;
    }
    sendJson(
      res,
      400,
      this.error("unsupported_grant_type", `grant_type ${grant ?? "(none)"} is not supported`),
    );
    return true;
  }

  private error(error: string, description: string) {
    return { error, error_description: description, server_time: this.now() };
  }
}
