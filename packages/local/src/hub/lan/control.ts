// The command line's side of the LAN hub's process (5.11 "中枢进程"): where its files are, the
// `enabled` mark, starting the process detached, stopping it, and what `batolin hub status`
// shows. The process itself is hub/main.ts.

import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, rmSync, unlinkSync } from "node:fs";
import { request } from "node:https";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { withoutSessionVariables } from "../../env.ts";
import { readOwnFile, replaceOwnFile } from "../../files.ts";
import { HOME_ENV, isDisabled, prepareHome } from "../../home.ts";
import { processAlive } from "../../local/lock.ts";
import { compareVersions } from "../../semver.ts";
import { BUSY_TIMEOUT_MS } from "../../sqlite.ts";
import { VERSION } from "../../version.ts";
import { holderAuthorization, holderConfirmed, LOCK_FILE, recordedKey } from "../process.ts";
import { nextStep, readAcceptRecord } from "./accept-record.ts";
import { initNetwork, LAN_CHAIN } from "./accounts.ts";
import type { AwakeState } from "./awake.ts";
import { pemOf } from "./certificate.ts";
import {
  CERT_FILE,
  HUB_FILE,
  type HubFile,
  initHub,
  KEY_FILE,
  type Listen,
  readHub,
} from "./hub-data.ts";
import { hubSchema, reportedVersion } from "./hub-schema.ts";
import { HUB_STATUS_PATH, HUB_USER_RESET_PATH, openLanStores } from "./start.ts";

/** The hub's directory under the data directory (5.11: `hub/`, the owner's only). */
export const HUB_DIR = "hub";

/**
 * The mark that the hub is to run: written by the first `hub start`, removed by `hub stop`
 * (5.11). While it is there, what starts the local process starts the hub's too.
 */
export const ENABLED_FILE = "enabled";

/** The hub process's log in its directory (as the local process's local.log). */
export const HUB_LOG = "hub.log";

/** How long `hub stop` waits for the process to exit (5.11, with orch's 10 s). */
export const STOP_WAIT_MS = 10_000;

/** The hub's directory in the data directory `home`. */
export function hubDir(home: string): string {
  return join(home, HUB_DIR);
}

/** The entry point of the hub's process: main.ts when run from source, main.js when built. */
export const HUB_MAIN = fileURLToPath(
  new URL(`../main${import.meta.url.endsWith(".ts") ? ".ts" : ".js"}`, import.meta.url),
);

/** Whether the hub is enabled (its mark there). */
export function hubEnabled(dir: string): boolean {
  return existsSync(join(dir, ENABLED_FILE));
}

/** Writes the enabled mark (the owner's only). */
export function enableHub(dir: string): void {
  replaceOwnFile(dir, ENABLED_FILE, "");
}

/** Removes the enabled mark, if it is there. */
export function disableHub(dir: string): void {
  try {
    unlinkSync(join(dir, ENABLED_FILE));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

/** The pid the hub's lock names, or null. */
function lockPid(dir: string): number | null {
  const text = readOwnFile(join(dir, LOCK_FILE));
  const pid = text === null ? Number.NaN : Number.parseInt(text.trim(), 10);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

/**
 * The pid of the hub's process running for `dir`, or null: the lock's pid, taken only on a
 * confirmed answer (holderConfirmed: its health check at the recorded address gives 200 with
 * that pid and its MAC of a fresh nonce under the recorded key, over TLS trusting only the hub's
 * certificate). No answer in
 * time, an error or another answer is null: a signal is sent on this, so a pid that may be
 * another process's is never taken (the lock's own judging, holderAnswers, leans the other way).
 */
export async function runningHub(dir: string): Promise<number | null> {
  const pid = lockPid(dir);
  if (pid === null || !processAlive(pid)) return null;
  let der: Buffer;
  try {
    const hub = readHub(dir);
    if (hub === null) return null;
    der = hub.der;
  } catch {
    // The hub's files do not agree: nothing is confirmed.
    return null;
  }
  return (await holderConfirmed(dir, pid, der)) ? pid : null;
}

/**
 * Starts the hub's process for the data directory `home`, detached from the caller's process
 * tree (setsid) and without the calling session's variables (4.14), and waits until it answers
 * (its pid) or refuses (its reason). Up to `waitMs`.
 */
export async function spawnHub(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
  waitMs = 10_000,
): Promise<{ ok: true; pid: number } | { ok: false; reason: string; pid?: number }> {
  const child = spawn(process.execPath, [HUB_MAIN], {
    detached: true,
    stdio: ["ignore", "ignore", "pipe"],
    env: withoutSessionVariables({ ...env, [HOME_ENV]: home }),
  });
  let stderr = "";
  let exited: number | null = null;
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (d: string) => {
    if (stderr.length < 4096) stderr += d;
  });
  child.on("exit", (code) => {
    exited = code ?? -1;
  });
  child.on("error", (err) => {
    exited = -1;
    stderr ||= err.message;
  });
  const release = () => {
    child.stderr?.destroy();
    child.unref();
  };
  const dir = hubDir(home);
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    if (exited !== null) {
      release();
      const text = stderr.trim().replace(/^batolin hub: (refusing to start: )?/, "");
      return { ok: false, reason: text !== "" ? text : `exited with code ${exited}` };
    }
    const pid = await runningHub(dir);
    if (pid === child.pid) {
      release();
      return { ok: true, pid };
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  release();
  // It runs, and may answer yet: its pid with the refusal.
  const late = exited === null && child.pid !== undefined ? { pid: child.pid } : {};
  return { ok: false, reason: `it did not answer within ${waitMs / 1000} s`, ...late };
}

export type StopResult =
  | { state: "not_running" }
  | { state: "stopped"; pid: number }
  | { state: "timeout"; pid: number };

/**
 * `batolin hub stop` (5.11): the enabled mark removed first (it is not started again alongside
 * the local process, even if what follows fails), then SIGTERM to the process holding the lock,
 * once it answers as the holder; waits up to `waitMs` for it to exit.
 */
export async function stopHub(dir: string, waitMs = STOP_WAIT_MS): Promise<StopResult> {
  disableHub(dir);
  return stopHubProcess(dir, waitMs);
}

/**
 * The hub's process stopped, its enabled mark left as it is (uninstall, 5.11: the data directory's
 * disabled mark keeps it from being started alongside): SIGTERM to the process holding the lock,
 * once it answers as the holder; waits up to `waitMs` for it to exit.
 */
export async function stopHubProcess(dir: string, waitMs = STOP_WAIT_MS): Promise<StopResult> {
  const pid = await runningHub(dir);
  if (pid === null) return { state: "not_running" };
  process.kill(pid, "SIGTERM");
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    if (!processAlive(pid)) return { state: "stopped", pid };
    await new Promise((r) => setTimeout(r, 50));
  }
  return { state: "timeout", pid };
}

/** What `batolin hub status` shows (5.11). */
export interface MovedAway {
  state: "moving" | "moved";
  proposal_id: string;
  /** The device it went to, its id and name (null when not known here). */
  device: string;
  device_name: string | null;
  /** Where the new hub listens (`<address>:<port>`), null until known. */
  address: string | null;
  /** The new hub's epoch (this one's plus one). */
  epoch: number;
  /** Until when this hub points the devices still to come there, Unix seconds; null if moving. */
  exp: number | null;
}

export interface HubStatus {
  running: boolean;
  pid: number | null;
  /** The batolin version its process runs; null when it is not running, or does not say (older). */
  version: string | null;
  enabled: boolean;
  /** `<address>:<port>` listened on: 127.0.0.1, then the LAN address (none while it is gone). */
  listen: string[];
  port: number;
  fingerprint: string;
  network_id: string;
  epoch: number;
  /** The administrator's account name, `lan:<name>`; null before one is made. */
  admin: string | null;
  /** Devices connected now; null when it is not running. */
  online_devices: number | null;
  /** The joins waiting for approval (5.11); null when the hub is not running or does not say. */
  pending_joins: number | null;
  /** The hub process's log. */
  log: string;
  /** hub.json's allow_idle_sleep (the latest hub start's --allow-idle-sleep). */
  allow_idle_sleep: boolean;
  /** The running process's request not to sleep while idle; null when it is not running. */
  idle_sleep: AwakeState | null;
  /**
   * This hub handed over to another device (5.11), as its control.db records it: `moving` (frozen,
   * the target taking it over) or `moved` (done: until `exp` it only tells the devices still to
   * come where the network went, hub.moved); null when it has not been.
   */
  moved_away: MovedAway | null;
  /** A hand-over to this machine not finished yet (hub accept), or null. */
  handover: { proposal_id: string; stage: string; next: string | null } | null;
}

/**
 * The hub's status from its files and database, and, while it runs, from the process itself
 * (asked on 127.0.0.1 with its certificate pinned, authorized with the recorded key). Null when
 * the hub is not initialized.
 */
/**
 * The hub process running in `dir` (runningHub) and the epoch it runs at, as it says on its
 * status endpoint (not hub.json, which may have been rewritten since it started); null when none
 * runs. The epoch is null when it cannot be asked.
 */
export async function runningHubAt(
  dir: string,
): Promise<{ pid: number; epoch: number | null } | null> {
  const pid = await runningHub(dir);
  if (pid === null) return null;
  const hub = readHub(dir);
  const addr = recordedKey(dir);
  const live = hub === null || addr === null ? null : await askStatus(addr, hub.der);
  return { pid, epoch: live?.epoch ?? null };
}

export async function hubStatus(dir: string): Promise<HubStatus | null> {
  const hub = readHub(dir);
  if (hub === null) return null;
  const pid = await runningHub(dir);
  const addr = pid === null ? null : recordedKey(dir);
  const port = addr?.port ?? hub.file.port;
  const live = addr === null ? null : await askStatus(addr, hub.der);
  return {
    running: pid !== null,
    pid,
    version: live?.version ?? null,
    enabled: hubEnabled(dir),
    listen: listenOf(hub.file, port),
    port,
    fingerprint: hub.file.certificate.fingerprint,
    network_id: hub.file.network_id,
    epoch: hub.file.epoch,
    admin: adminOf(dir),
    online_devices: live?.online_devices ?? null,
    pending_joins: live?.pending_joins ?? null,
    allow_idle_sleep: hub.file.allow_idle_sleep === true,
    idle_sleep: live?.idle_sleep ?? null,
    moved_away: movedAwayOf(dir, hub.file.epoch),
    handover: handoverOf(dir),
    log: join(dir, HUB_LOG),
  };
}

/** How long an update waits for the hub's process to exit (4.13; as the local process's). */
export const RENEW_WAIT_MS = 25_000;

/** Whether `version`, a hub's, is above this batolin's; one it does not say is older. */
export function newerThanThis(version: string | null): boolean {
  return version !== null && (compareVersions(version, VERSION) ?? 0) > 0;
}

/** Whether this batolin can open the hub's databases: none at a version above its own. */
function opensStorage(dir: string): boolean {
  const ours = hubSchema();
  const of = (file: string, read: (db: DatabaseSync) => boolean): boolean => {
    const db = new DatabaseSync(join(dir, file), { readOnly: true, timeout: BUSY_TIMEOUT_MS });
    try {
      return read(db);
    } finally {
      db.close();
    }
  };
  const core = (db: DatabaseSync) =>
    Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  try {
    return (
      of("control.db", (db) => {
        const lan = db.prepare("SELECT value FROM meta WHERE key = ?").get(LAN_CHAIN.key) as
          | { value: string }
          | undefined;
        return core(db) <= ours.core && Number(lan?.value ?? 0) <= ours.lan;
      }) && of("relay.db", (db) => core(db) <= ours.relay)
    );
  } catch {
    // Not to be read: not known to open.
    return false;
  }
}

/** What became of a hub looked at for its version (renewHub). */
export type Renewed =
  /** None here that is to run, or it is current. */
  | { state: "none" | "current" }
  /** It was to run (enabled) and did not: started. */
  | { state: "started"; pid: number }
  /** It runs, and did not say how it stands: left, for its version is not known. */
  | { state: "unanswered"; pid: number }
  /**
   * Of a newer version than this one, or its data at a storage version this one does not know (it
   * would refuse to open it, and the network be left without a hub): left.
   */
  | { state: "newer"; version: string | null }
  /** A hand-over from here, or a take-over to here, is under way: left until it is done. */
  | { state: "busy"; version: string | null; what: "moving" | "accepting" }
  | { state: "restarted"; version: string | null; pid: number }
  /** Not stopped in time: it runs on as it was. */
  | { state: "not_stopped"; version: string | null; pid: number }
  /** Stopped before or now, and it did not start. */
  | { state: "not_started"; reason: string }
  /** Started, and no answer from it yet. */
  | { state: "not_answering"; pid: number };

/**
 * Has this computer's hub run this version of batolin (5.11): one that runs an older one, or that
 * answers and does not say which (older), is stopped, its process waited for, and started again
 * as it was: the same address, certificate and epoch, so the devices come back to it by
 * themselves. One that is enabled and does not run is started: stopped by an update that went no
 * further, say. The enabled mark is not touched. `env`: the environment it is started with.
 */
export async function renewHub(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
  waitMs = RENEW_WAIT_MS,
): Promise<Renewed> {
  const dir = hubDir(home);
  const s = await hubStatus(dir);
  if (s === null) return { state: "none" };
  if (!s.running || s.pid === null) {
    // As what starts the local process does (start-along.ts); a take-over under way is its own.
    if (!s.enabled || isDisabled(home) || s.handover !== null) return { state: "none" };
    return started(home, env, dir, null);
  }
  // Not known what it runs: neither restarted for nothing, nor a newer one put back.
  if (!answered(s)) return { state: "unanswered", pid: s.pid };
  const { version } = s;
  if (version === VERSION) return { state: "current" };
  if (newerThanThis(version) || !opensStorage(dir)) return { state: "newer", version };
  if (s.moved_away?.state === "moving") return { state: "busy", version, what: "moving" };
  if (s.handover !== null) return { state: "busy", version, what: "accepting" };
  const stopped = await stopHubProcess(dir, waitMs);
  if (stopped.state === "timeout") return { state: "not_stopped", version, pid: stopped.pid };
  return started(home, env, dir, { version });
}

/** Whether the running hub said how it stands (its count of devices is always in the answer). */
export function answered(s: HubStatus): boolean {
  return s.online_devices !== null;
}

/** The hub started: "restarted" from `was`, or "started"; else why it is not, or not yet. */
async function started(
  home: string,
  env: NodeJS.ProcessEnv,
  dir: string,
  was: { version: string | null } | null,
): Promise<Renewed> {
  const up = (pid: number): Renewed =>
    was === null ? { state: "started", pid } : { state: "restarted", version: was.version, pid };
  const r = await spawnHub(home, env);
  if (r.ok) return up(r.pid);
  // Another may have started it meanwhile (a hook, along with the local process).
  const now = await hubStatus(dir);
  if (now?.running === true && now.pid !== null && now.version === VERSION) return up(now.pid);
  if (r.pid !== undefined) return { state: "not_answering", pid: r.pid };
  // Refused for one that has the directory still and does not answer: it is not stopped.
  const holder = lockPid(dir);
  return holder !== null && processAlive(holder)
    ? { state: "unanswered", pid: holder }
    : { state: "not_started", reason: r.reason };
}

/** This hub's hand-over to another device, from control.db (read-only), or null. */
function movedAwayOf(dir: string, epoch: number): MovedAway | null {
  const path = join(dir, "control.db");
  if (!existsSync(path)) return null;
  const db = new DatabaseSync(path, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
  try {
    const row = db
      .prepare(
        `SELECT h.state AS state, h.proposal_id AS proposal_id, h.target_device AS device,
                d.name AS device_name, h.address AS address, h.moved_content AS content, h.exp AS exp
         FROM lan_handovers h LEFT JOIN devices d ON d.id = h.target_device
         WHERE h.state IN ('moving', 'moved') ORDER BY h.started_at DESC LIMIT 1`,
      )
      .get() as
      | {
          state: "moving" | "moved";
          proposal_id: string;
          device: string;
          device_name: string | null;
          address: string | null;
          content: string | null;
          exp: number | null;
        }
      | undefined;
    if (row === undefined) return null;
    let moved: { epoch?: unknown } = {};
    try {
      if (row.content !== null)
        moved = JSON.parse(Buffer.from(row.content, "base64url").toString());
    } catch {}
    return {
      state: row.state,
      proposal_id: row.proposal_id,
      device: row.device,
      device_name: row.device_name,
      address: row.address,
      epoch: typeof moved.epoch === "number" ? moved.epoch : epoch + 1,
      exp: row.exp,
    };
  } catch {
    // Before the LAN chain made its table: never handed over.
    return null;
  } finally {
    db.close();
  }
}

/** A hand-over to this machine not finished yet (hub accept, handover.json), or null. */
export function handoverOf(
  dir: string,
): { proposal_id: string; stage: string; next: string | null } | null {
  const r = readAcceptRecord(dir);
  return r === null || r.stage === "started"
    ? null
    : { proposal_id: r.proposal_id, stage: r.stage, next: nextStep(r.stage) };
}

function listenOf(file: HubFile, port: number): string[] {
  const hosts = ["127.0.0.1", ...(file.listen.address === null ? [] : [file.listen.address])];
  return hosts.map((h) => `${h.includes(":") ? `[${h}]` : h}:${port}`);
}

/** The administrator's account, read from control.db (read-only), or null. */
function adminOf(dir: string): string | null {
  const path = join(dir, "control.db");
  if (!existsSync(path)) return null;
  const db = new DatabaseSync(path, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
  try {
    const row = db
      .prepare(
        `SELECT a.name AS name FROM meta m JOIN lan_accounts a ON a.user_id = m.value
         WHERE m.key = 'lan_admin'`,
      )
      .get() as { name: string } | undefined;
    return row === undefined ? null : `lan:${row.name}`;
  } catch {
    // Before the LAN chain made its table: no administrator yet.
    return null;
  } finally {
    db.close();
  }
}

/** GET HUB_STATUS_PATH on 127.0.0.1, its certificate pinned; null if it does not answer so. */
function askStatus(
  addr: { port: number; key: string },
  der: Buffer,
): Promise<{
  online_devices: number;
  pending_joins: number | null;
  idle_sleep: AwakeState | null;
  epoch: number | null;
  version: string | null;
} | null> {
  return new Promise((resolve) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: addr.port,
        path: HUB_STATUS_PATH,
        // Authorized with the holder's key, which is never sent (process.ts).
        headers: { authorization: holderAuthorization(addr.key, "GET", HUB_STATUS_PATH) },
        ca: [pemOf(der)],
        // The pinned certificate names no host; the presented one must be it (its DER).
        checkServerIdentity: (_h, cert) =>
          cert.raw !== undefined && cert.raw.length === der.length && timingSafeEqual(cert.raw, der)
            ? undefined
            : new Error("not the hub's certificate"),
        agent: false,
        timeout: 2000,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          body += c;
        });
        res.on("end", () => {
          try {
            const o = JSON.parse(body) as {
              online_devices?: unknown;
              pending_joins?: unknown;
              idle_sleep?: unknown;
              epoch?: unknown;
              version?: unknown;
            };
            resolve(
              res.statusCode === 200 && typeof o.online_devices === "number"
                ? {
                    online_devices: o.online_devices,
                    pending_joins:
                      typeof o.pending_joins === "number" && Number.isSafeInteger(o.pending_joins)
                        ? o.pending_joins
                        : null,
                    idle_sleep: awakeStateOf(o.idle_sleep),
                    epoch: typeof o.epoch === "number" ? o.epoch : null,
                    version: reportedVersion(o.version),
                  }
                : null,
            );
          } catch {
            resolve(null);
          }
        });
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
    req.end();
  });
}

/**
 * `hub user reset --local` (5.11 "忘了口令"): asks the running hub on 127.0.0.1, its certificate
 * pinned and the request authorized with the holder's key, to reset `name`'s confirm key to the
 * reset file's. The hub's answer (its status and body); null when no hub runs here.
 */
export async function userResetViaHub(
  dir: string,
  o: { name: string; device_id: string; public_jwk: unknown },
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  const hub = readHub(dir);
  if (hub === null) return null;
  const pid = await runningHub(dir);
  const addr = pid === null ? null : recordedKey(dir);
  if (addr === null) return null;
  const der = hub.der;
  const payload = JSON.stringify(o);
  return new Promise((resolve) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: addr.port,
        path: HUB_USER_RESET_PATH,
        method: "POST",
        headers: {
          authorization: holderAuthorization(addr.key, "POST", HUB_USER_RESET_PATH),
          "content-type": "application/json",
          "content-length": Buffer.byteLength(payload),
        },
        ca: [pemOf(der)],
        checkServerIdentity: (_h, cert) =>
          cert.raw !== undefined && cert.raw.length === der.length && timingSafeEqual(cert.raw, der)
            ? undefined
            : new Error("not the hub's certificate"),
        agent: false,
        timeout: 10_000,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          body += c;
        });
        res.on("end", () => {
          try {
            resolve({
              status: res.statusCode ?? 0,
              body: JSON.parse(body) as Record<string, unknown>,
            });
          } catch {
            resolve({ status: res.statusCode ?? 0, body: {} });
          }
        });
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
    req.end(payload);
  });
}

/** A new network identifier: 128 random bits as 22 base64url characters (5.11). */
export function newNetworkId(): string {
  return randomBytes(16).toString("base64url");
}

/** What the first `hub start` makes (5.11 "中枢进程"). */
export interface FirstStart {
  port: number;
  listen: Listen;
  /** The administrator's account name (accounts.ts LAN_NAME). */
  admin: string;
  /**
   * The hub machine's own device: its id (its key's thumbprint), name, and its confirmation key's
   * public JWK (confirm-key.json's, made just before).
   */
  device: { id: string; name: string; confirmKey: unknown };
}

/**
 * The hub's first start in the data directory `home` (5.11): its directory (the owner's only),
 * the certificate, `network_id` and epoch 1 (hub.json), then the administrator, the hub
 * machine's own device and its confirm key in one transaction, then the enabled mark. Refused
 * when the hub is initialized already. Should any step fail, the hub's directory is brought back
 * to what it was before (its files and databases removed): the next `hub start` begins anew,
 * rather than finding a network half made ("already initialized") with no hub.json.
 */
export function initializeHub(home: string, o: FirstStart): { dir: string; networkId: string } {
  const dir = prepareHome(hubDir(home), undefined, { socket: false }).path;
  if (readHub(dir) !== null) throw new Error(`${dir} has a hub already`);
  const networkId = newNetworkId();
  try {
    initHub(dir, { networkId, port: o.port, listen: o.listen });
    const stores = openLanStores(dir);
    try {
      initNetwork(stores.control, { admin: o.admin, device: o.device });
    } finally {
      stores.relay.close();
      stores.control.close();
    }
    enableHub(dir);
  } catch (err) {
    undoFirstStart(dir);
    throw err;
  }
  return { dir, networkId };
}

/** What a first start makes in the hub's directory, removed (whatever of it is there). */
function undoFirstStart(dir: string): void {
  const made = [HUB_FILE, CERT_FILE, KEY_FILE, ENABLED_FILE];
  for (const db of ["control.db", "relay.db"]) made.push(db, `${db}-wal`, `${db}-shm`);
  for (const name of made) {
    try {
      rmSync(join(dir, name), { force: true });
    } catch {
      // Not a file (a directory in its place): left for the person to see.
    }
  }
}

/** The process's idle_sleep, as it says it; null when it is not one. */
function awakeStateOf(v: unknown): AwakeState | null {
  const o = v as { state?: unknown; reason?: unknown } | null;
  if (o?.state === "requested" || o?.state === "allowed") return { state: o.state };
  if (o?.state === "unavailable" && typeof o.reason === "string") {
    return { state: "unavailable", reason: o.reason };
  }
  return null;
}
