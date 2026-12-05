// POST /oauth/token (5.10): the token endpoint of the control plane's OAuth service. Requests
// are form-encoded, carry a DPoP proof, and are answered with JSON, never cached. A renewal
// (jwt-bearer) is here; the device code and join key grants come with the device's registration.

import type { IncomingMessage, ServerResponse } from "node:http";
import { sendJson } from "../web/http.ts";
import type { DeviceAuth } from "./auth.ts";

/** The most of a token request's body read. */
const MAX_FORM_BYTES = 16 * 1024;

export const JWT_BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";

export class TokenEndpoint {
  private readonly auth: DeviceAuth;
  private readonly now: () => number;

  constructor(auth: DeviceAuth, now: () => number = Date.now) {
    this.auth = auth;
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

async function readForm(req: IncomingMessage): Promise<URLSearchParams | null> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/x-www-form-urlencoded")) {
    req.resume();
    return null;
  }
  // Bytes, not characters, and decoded once whole (a character split across chunks stays whole).
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_FORM_BYTES) return null;
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}
