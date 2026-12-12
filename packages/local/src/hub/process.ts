// What a hub process does with its data directory and its listening address, the public
// deployment and a LAN hub alike (decision 0028): the lock's holder judged by asking it, the
// address recorded once it listens, the health check, and the routing of a request to the
// endpoints with the health check first.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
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
 * `{pid, host, port, key}`, and `tls: true` for a LAN hub. `key` is 32 random bytes (base64url),
 * new at every start, never sent anywhere: the file is the owner's only (4.2), so only a process
 * of the same operating system user can read it. A process judging the lock asks the health
 * check there with a nonce, and takes the holder for alive only if the answer is that pid and the
 * nonce's MAC under this key (holderMac): another service answering 200 does not count, and
 * nothing the health check says to anyone else (a request through a reverse proxy) helps.
 */
export const ADDR_FILE = "cloud.addr";

/** How long a health check of the lock's holder may take; no answer in time counts as alive. */
export const HOLDER_PROBE_MS = 1000;

/** What ADDR_FILE records. */
export interface ProcessAddr {
  pid: number;
  host: string;
  port: number;
  /** The holder's key: 32 random bytes, base64url (43 characters). */
  key: string;
  /** A LAN hub answers over TLS, with its own certificate. */
  tls?: true;
}

/** A new holder key: 32 random bytes as 43 base64url characters. */
export function newHolderKey(): string {
  return randomBytes(32).toString("base64url");
}

/** A nonce as the health check and the status endpoint take it: 32 bytes, 43 base64url. */
const NONCE = /^[A-Za-z0-9_-]{43}$/;

/** A MAC as written: HMAC-SHA256, 43 base64url characters. */
const MAC = /^[A-Za-z0-9_-]{43}$/;

function hmac(key: string, parts: readonly string[]): string {
  // Each part on its own, separated by 0x00 (no part holds one): one request, one preimage.
  return createHmac("sha256", Buffer.from(key, "base64url"))
    .update(parts.join("\0"))
    .digest("base64url");
}

function sameMac(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * The holder's answer to a nonce: HMAC-SHA256 under its key of
 * `"batolin-holder-v1" 0x00 nonce 0x00 pid`, the pid in decimal; base64url.
 */
export function holderMac(key: string, nonce: string, pid: number): string {
  return hmac(key, ["batolin-holder-v1", nonce, String(pid)]);
}

/**
 * The authorization of a request to the process's own endpoints (a LAN hub's status) by a
 * process of the same user: `BatolinHolder ts=<ms>, nonce=<43>, mac=<43>`, the MAC under the key
 * of `"batolin-status-v1" 0x00 METHOD 0x00 path 0x00 ts 0x00 nonce`: the method upper-case, the
 * path the URL's pathname (normalized by URL, no query), ts the Unix time in ms in decimal with
 * no leading zeros, the nonce 32 random bytes in base64url. The key itself is never sent.
 */
export function holderAuthorization(
  key: string,
  method: string,
  path: string,
  now: number = Date.now(),
): string {
  const ts = String(Math.floor(now));
  const nonce = randomBytes(32).toString("base64url");
  const mac = hmac(key, ["batolin-status-v1", method.toUpperCase(), path, ts, nonce]);
  return `BatolinHolder ts=${ts}, nonce=${nonce}, mac=${mac}`;
}

/** How far a request's ts may be from the process's clock (the same machine's). */
export const HOLDER_REQUEST_SKEW_MS = 30_000;

/** How long a nonce is remembered (past the skew allowed both ways), and how many at most. */
const NONCE_KEEP_MS = 2 * HOLDER_REQUEST_SKEW_MS;
const NONCES_KEPT = 1024;

/**
 * Checks requests' authorizations (holderAuthorization) under `key`: the form exactly, the ts
 * within HOLDER_REQUEST_SKEW_MS, the nonce not seen within NONCE_KEEP_MS, the MAC (compared in
 * constant time). Too many nonces at once: refused until some expire.
 */
export class HolderRequests {
  private readonly key: string;
  private readonly now: () => number;
  private readonly seen = new Map<string, number>();

  constructor(key: string, now: () => number = Date.now) {
    this.key = key;
    this.now = now;
  }

  /** Whether `header` authorizes `method` on the request URL `url`. */
  check(header: string | undefined, method: string, url: string): boolean {
    const m =
      /^BatolinHolder ts=(0|[1-9]\d{0,15}), nonce=([A-Za-z0-9_-]{43}), mac=([A-Za-z0-9_-]{43})$/.exec(
        header ?? "",
      );
    if (m === null) return false;
    const [, ts, nonce, mac] = m as unknown as [string, string, string, string];
    const now = this.now();
    if (Math.abs(Number(ts) - now) > HOLDER_REQUEST_SKEW_MS) return false;
    for (const [n, until] of this.seen) if (until <= now) this.seen.delete(n);
    if (this.seen.has(nonce) || this.seen.size >= NONCES_KEPT) return false;
    let path: string;
    try {
      path = new URL(url, "http://localhost").pathname;
    } catch {
      return false;
    }
    const expected = hmac(this.key, ["batolin-status-v1", method.toUpperCase(), path, ts, nonce]);
    if (!sameMac(mac, expected)) return false;
    this.seen.set(nonce, now + NONCE_KEEP_MS);
    return true;
  }
}

/** Records the address in `dir` (the owner's only). */
export function recordAddr(dir: string, addr: ProcessAddr): void {
  replaceOwnFile(dir, ADDR_FILE, `${JSON.stringify(addr)}\n`);
}

/** Removes the recorded address if it is still this process's (its key). */
export function removeOwnAddr(dir: string, key: string): void {
  const path = join(dir, ADDR_FILE);
  try {
    const text = readOwnFile(path);
    if (text !== null && (JSON.parse(text) as { key?: unknown }).key === key) unlinkSync(path);
  } catch {
    // Gone, not ours, or not JSON.
  }
}

/** The recorded address's key, or null (nothing recorded, an older process's, not JSON). */
export function recordedKey(dir: string): { port: number; key: string } | null {
  const text = readOwnFile(join(dir, ADDR_FILE));
  if (text === null) return null;
  try {
    const a = JSON.parse(text) as { port?: unknown; key?: unknown };
    return typeof a.port === "number" && typeof a.key === "string" && NONCE.test(a.key)
      ? { port: a.port, key: a.key }
      : null;
  } catch {
    return null;
  }
}

/**
 * Whether the process holding the lock, `pid`, answers: its recorded address (ADDR_FILE) names
 * that pid, and its health check there, asked with a fresh nonce, answers with that pid and the
 * nonce's MAC under the recorded key. Nothing recorded (it has not listened yet), a refused
 * connection, another answer or a mismatch count as not answering; a connection that gets no
 * answer within HOLDER_PROBE_MS counts as answering (busy, not gone): the lock is then left
 * alone. For judging the lock only: never for acting on the process (holderConfirmed).
 *
 * An address recorded by an earlier batolin (`token` and no `key`; a public deployment upgraded
 * while it runs) is asked as it was: the health check giving that pid and token. For judging the
 * lock only, so that an upgrade does not take the lock from a process still running; to be
 * removed in 0.3.0.
 */
export function holderAnswers(dir: string, pid: number): Promise<boolean> {
  return probe(dir, pid, { silence: true, pinned: null, legacy: true });
}

/**
 * Whether the process `pid` is, by a confirmed answer, the one holding `dir`: its health check at
 * the recorded address, asked with a fresh nonce, gives 200 with that pid and the nonce's MAC
 * under the recorded key. Anything else (nothing recorded, an earlier batolin's address, no answer
 * in time, an error, another answer) is no. Over TLS (a LAN hub) only `pinned`, the hub's
 * certificate (its DER), is trusted. What a signal is sent on (hub stop) and what "running" means
 * (hub status, hub start).
 *
 * Relayed answers: something else at the recorded port could pass the nonce on to the process
 * that has the key and hand its answer back. That process is then running and answering, and the
 * answer names its own pid (part of what the MAC covers), the lock's: the conclusion, "the
 * holder is this pid, alive", is still true, and a signal goes to that very process. Without the
 * holder running, nothing can answer a fresh nonce: the key is in no answer and in no request.
 */
export function holderConfirmed(dir: string, pid: number, pinned: Buffer | null): Promise<boolean> {
  return probe(dir, pid, { silence: false, pinned, legacy: false });
}

/**
 * The health check of the recorded address for `pid`. `silence`: what no answer in time, or an
 * error other than a refused connection, counts as. `pinned`: for a recorded `tls` address, the
 * only certificate trusted (its DER compared); null takes any (judging the lock only). `legacy`:
 * whether an earlier batolin's address (its token) is asked as it was.
 */
function probe(
  dir: string,
  pid: number,
  o: { silence: boolean; pinned: Buffer | null; legacy: boolean },
): Promise<boolean> {
  const text = readOwnFile(join(dir, ADDR_FILE));
  if (text === null) return Promise.resolve(false);
  let addr: {
    pid?: unknown;
    host?: unknown;
    port?: unknown;
    key?: unknown;
    token?: unknown;
    tls?: unknown;
  };
  try {
    addr = JSON.parse(text);
  } catch {
    return Promise.resolve(false);
  }
  const { host, port, key, token } = addr;
  if (addr.pid !== pid || typeof host !== "string") return Promise.resolve(false);
  if (typeof port !== "number" || !Number.isInteger(port) || port <= 0) {
    return Promise.resolve(false);
  }
  let path: string;
  let answered: (got: { pid?: unknown; mac?: unknown; token?: unknown }) => boolean;
  if (typeof key === "string" && NONCE.test(key)) {
    const nonce = randomBytes(32).toString("base64url");
    path = `${HEALTH_PATH}?nonce=${nonce}`;
    const expected = holderMac(key, nonce, pid);
    answered = (got) =>
      got.pid === pid &&
      typeof got.mac === "string" &&
      MAC.test(got.mac) &&
      sameMac(got.mac, expected);
  } else if (o.legacy && typeof token === "string") {
    path = HEALTH_PATH;
    answered = (got) => got.pid === pid && got.token === token;
  } else {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const options = { host, port, path, timeout: HOLDER_PROBE_MS };
    const onAnswer = (res: IncomingMessage) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => {
        if (body.length < 4096) body += c;
      });
      res.on("end", () => {
        let got: { pid?: unknown; mac?: unknown; token?: unknown } = {};
        try {
          got = JSON.parse(body);
        } catch {
          // Not our answer.
        }
        resolve(res.statusCode === 200 && answered(got));
      });
      res.on("error", () => resolve(false));
    };
    let req: ReturnType<typeof get>;
    if (addr.tls !== true) req = get(options, onAnswer);
    else if (o.pinned === null) {
      // Judging the lock only: whatever answers at the address with the pid and the MAC.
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
 * Answers a request: the health check, else the first route that takes it, else 404. The health
 * check is `{ok: true}` to anyone; asked with a nonce (`?nonce=<43 base64url>`) where `key` is
 * given (the holder's), `{ok: true, pid, mac}`, the nonce's MAC under the key (holderMac); `key`
 * null (a LAN hub's LAN address) or no nonce: `{ok}` alone. A route that throws fails this
 * request only (500), logged.
 */
export async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  key: string | null,
  routes: readonly Route[],
  log: (line: string) => void,
): Promise<void> {
  let path: string;
  let nonce: string | null;
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    path = url.pathname;
    nonce = url.searchParams.get("nonce");
  } catch {
    // A request line that is not an address (GET http://[ HTTP/1.1): refused, never thrown.
    sendJson(res, 400, { error: "bad_request" });
    return;
  }
  if (req.method === "GET" && path === HEALTH_PATH) {
    const answer =
      key !== null && nonce !== null && NONCE.test(nonce)
        ? { ok: true, pid: process.pid, mac: holderMac(key, nonce, process.pid) }
        : { ok: true };
    sendJson(res, 200, answer);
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
