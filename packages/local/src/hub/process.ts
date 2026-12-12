// What a hub process does with its data directory and its listening address, the public
// deployment and a LAN hub alike (decision 0028): the lock's holder judged by asking it, the
// address recorded once it listens, the health check, and the routing of a request to the
// endpoints with the health check first.

import { unlinkSync } from "node:fs";
import { get, type IncomingMessage, type ServerResponse } from "node:http";
import { get as httpsGet } from "node:https";
import { join } from "node:path";
import type { PeerCertificate } from "node:tls";
import { readOwnFile, replaceOwnFile } from "../files.ts";
import { sendJson } from "./http.ts";
import { pemOf } from "./lan/certificate.ts";

/** The lock of the data directory: the pid of the process that holds it. */
export const LOCK_FILE = "cloud.pid";

/** The health check's path. */
export const HEALTH_PATH = "/healthz";

/**
 * The address the running process listens on, recorded in the data directory once it listens:
 * `{pid, host, port, token}`, and `tls: true` for a LAN hub. A process judging the lock asks the
 * health check there, not at the address in its own configuration, and takes the holder for alive
 * only if the answer names the lock's pid and this token: another service answering 200 does not
 * count.
 */
export const ADDR_FILE = "cloud.addr";

/** How long a health check of the lock's holder may take; no answer in time counts as alive. */
export const HOLDER_PROBE_MS = 1000;

/** What ADDR_FILE records. */
export interface ProcessAddr {
  pid: number;
  host: string;
  port: number;
  token: string;
  /** A LAN hub answers over TLS, with its own certificate. */
  tls?: true;
}

/** Records the address in `dir` (the owner's only). */
export function recordAddr(dir: string, addr: ProcessAddr): void {
  replaceOwnFile(dir, ADDR_FILE, `${JSON.stringify(addr)}\n`);
}

/** Removes the recorded address if it is still this process's (its token). */
export function removeOwnAddr(dir: string, token: string): void {
  const path = join(dir, ADDR_FILE);
  try {
    if (readOwnFile(path)?.includes(`"token":"${token}"`)) unlinkSync(path);
  } catch {
    // Gone, or not ours.
  }
}

/**
 * Whether the process holding the lock, `pid`, answers: its recorded address (ADDR_FILE) names
 * that pid and its health check there gives that pid and the recorded token. Nothing recorded (it
 * has not listened yet, or an older process's), a refused connection, another answer or a
 * mismatch count as not answering; a connection that gets no answer within HOLDER_PROBE_MS counts
 * as answering (busy, not gone): the lock is then left alone. For judging the lock only: never for
 * acting on the process (holderConfirmed).
 */
export function holderAnswers(dir: string, pid: number): Promise<boolean> {
  return probe(dir, pid, { silence: true, pinned: null });
}

/**
 * Whether the process `pid` is, by a confirmed answer, the one holding `dir`: its health check at
 * the recorded address gives 200 with that pid and the recorded token. Anything else (nothing
 * recorded, no answer in time, an error, another answer) is no. Over TLS (a LAN hub) only
 * `pinned`, the hub's certificate (its DER), is trusted. What a signal is sent on (hub stop) and
 * what "running" means (hub status, hub start).
 */
export function holderConfirmed(dir: string, pid: number, pinned: Buffer | null): Promise<boolean> {
  return probe(dir, pid, { silence: false, pinned });
}

/**
 * The health check of the recorded address for `pid`. `silence`: what no answer in time, or an
 * error other than a refused connection, counts as. `pinned`: for a recorded `tls` address, the
 * only certificate trusted (its DER compared); null takes any (judging the lock only).
 */
function probe(
  dir: string,
  pid: number,
  o: { silence: boolean; pinned: Buffer | null },
): Promise<boolean> {
  const text = readOwnFile(join(dir, ADDR_FILE));
  if (text === null) return Promise.resolve(false);
  let addr: { pid?: unknown; host?: unknown; port?: unknown; token?: unknown; tls?: unknown };
  try {
    addr = JSON.parse(text);
  } catch {
    return Promise.resolve(false);
  }
  const { host, port, token } = addr;
  if (addr.pid !== pid || typeof host !== "string" || typeof token !== "string") {
    return Promise.resolve(false);
  }
  if (typeof port !== "number" || !Number.isInteger(port) || port <= 0) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const options = { host, port, path: HEALTH_PATH, timeout: HOLDER_PROBE_MS };
    const onAnswer = (res: IncomingMessage) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => {
        body += c;
      });
      res.on("end", () => {
        let got: { pid?: unknown; token?: unknown } = {};
        try {
          got = JSON.parse(body);
        } catch {
          // Not our answer.
        }
        resolve(res.statusCode === 200 && got.pid === pid && got.token === token);
      });
      res.on("error", () => resolve(false));
    };
    let req: ReturnType<typeof get>;
    if (addr.tls !== true) req = get(options, onAnswer);
    else if (o.pinned === null) {
      // Judging the lock only: whatever answers at the address with the pid and token.
      req = httpsGet({ ...options, rejectUnauthorized: false }, onAnswer);
    } else {
      const pinned = o.pinned;
      req = httpsGet(
        {
          ...options,
          ca: [pemOf(pinned)],
          checkServerIdentity: (_h: string, cert: PeerCertificate) =>
            cert.raw?.equals(pinned) ? undefined : new Error("not the hub's certificate"),
        },
        onAnswer,
      );
    }
    req.once("timeout", () => {
      resolve(o.silence);
      req.destroy();
    });
    req.once("error", (err) => {
      resolve(o.silence && (err as NodeJS.ErrnoException).code !== "ECONNREFUSED");
    });
  });
}

/** An endpoint: true when it answered the request. */
export type Route = (
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
) => boolean | Promise<boolean>;

/**
 * Answers a request: the health check (with this process's pid and `token`; `token` null, as on
 * a LAN hub's LAN address, `{ok}` alone), else the first route that takes it, else 404. A route
 * that throws fails this request only (500), logged.
 */
export async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  token: string | null,
  routes: readonly Route[],
  log: (line: string) => void,
): Promise<void> {
  let path: string;
  try {
    path = new URL(req.url ?? "/", "http://localhost").pathname;
  } catch {
    // A request line that is not an address (GET http://[ HTTP/1.1): refused, never thrown.
    sendJson(res, 400, { error: "bad_request" });
    return;
  }
  if (req.method === "GET" && path === HEALTH_PATH) {
    sendJson(res, 200, token === null ? { ok: true } : { ok: true, pid: process.pid, token });
    return;
  }
  try {
    for (const route of routes) if (await route(req, res, path)) return;
  } catch (err) {
    // A database that failed, say: this request fails, the process goes on.
    if (!res.headersSent) sendJson(res, 500, { error: "internal" });
    else res.destroy();
    log(`${req.method} ${path}: ${String(err)}`);
    return;
  }
  sendJson(res, 404, { error: "not_found" });
}

/** A host as it is written in a URL: an IPv6 address in brackets. */
export function hostForUrl(host: string): string {
  return host.includes(":") ? `[${host}]` : host;
}
