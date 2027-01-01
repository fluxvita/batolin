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
import { HOME_ENV, prepareHome } from "../../home.ts";
import { processAlive, removeStaleLock } from "../../local/lock.ts";
import { BUSY_TIMEOUT_MS } from "../../sqlite.ts";
import { holderAuthorization, holderConfirmed, LOCK_FILE, recordedKey } from "../process.ts";
import { nextStep, readAcceptRecord } from "./accept-record.ts";
import { initNetwork } from "./accounts.ts";
import type { AwakeState } from "./awake.ts";
import { pemOf } from "./certificate.ts";
import { refuseGoingBack } from "./go-back.ts";
import { lockHolder } from "./holder.ts";
import {
  CERT_FILE,
  HUB_FILE,
  type HubFile,
  initHub,
  KEY_FILE,
  type Listen,
  readHub,
} from "./hub-data.ts";
import { reportedVersion } from "./hub-schema.ts";
import { readLastBackup } from "./last-backup.ts";
import { HUB_STATUS_PATH, HUB_USER_RESET_PATH, openLanStores } from "./start.ts";
import { othersSeen } from "./superseded.ts";

/** The hub's directory under the data directory (5.11: `hub/`, the owner's only). */
export const HUB_DIR = "hub";

/**
 * The mark that the hub is to run: written by the first `hub start`, removed by `hub stop`
 * (5.11). While it is there, what starts the local process starts the hub's too.
 */
export const ENABLED_FILE = "enabled";

/** The hub process's log in its directory (as the local process's local.log). */
export const HUB_LOG = "hub.log";

/** How long `hub stop` waits for the process to exit (5.11, initial value). */
export const STOP_WAIT_MS = 25_000;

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
export function lockPid(dir: string): number | null {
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
  /** batolin start --no-copy: its storage takes its new form with no copy kept (4.13). */
  noCopy = false,
): Promise<{ ok: true; pid: number } | { ok: false; reason: string; pid?: number }> {
  const child = spawn(process.execPath, [HUB_MAIN, ...(noCopy ? ["--no-copy"] : [])], {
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
  /** Asked to stop and still there. `sure`: that it is this hub's process (holder.ts). */
  | { state: "timeout"; pid: number; sure: boolean }
  /** It does not answer, and that it is this hub's process is not certain: nothing sent to it. */
  | { state: "unsure"; pid: number; is: "hub" | "unknown" };

/**
 * `batolin hub stop` (5.11): the enabled mark removed first (it is not started again alongside
 * the local process, even if what follows fails), then the process stopped.
 */
export async function stopHub(
  dir: string,
  waitMs = STOP_WAIT_MS,
  agreed?: number,
): Promise<StopResult> {
  disableHub(dir);
  return stopHubProcess(dir, waitMs, agreed);
}

/**
 * SIGTERM to the hub's process, the enabled mark left as it is, and up to `waitMs` for it to exit.
 * One that does not answer is told by the lock (holder.ts): sent it when it is certainly the hub's,
 * or the pid a person `agreed` to. A lock that names another process now is taken away, and that
 * process left alone.
 */
export async function stopHubProcess(
  dir: string,
  waitMs = STOP_WAIT_MS,
  agreed?: number,
  /** Called once it has been told to. */
  told: () => void = () => {},
): Promise<StopResult> {
  let pid = await runningHub(dir);
  let sure = pid !== null;
  if (pid === null) {
    const holder = await lockHolder(dir);
    if (holder === null) return { state: "not_running" };
    if (holder.is === "other") {
      removeStaleLock(join(dir, LOCK_FILE), holder.lock);
      return { state: "not_running" };
    }
    if (!holder.sure && !(holder.is === "hub" && holder.pid === agreed)) {
      return { state: "unsure", pid: holder.pid, is: holder.is };
    }
    ({ pid, sure } = holder);
  }
  signal(pid, "SIGTERM");
  told();
  return (await gone(pid, waitMs)) ? { state: "stopped", pid } : { state: "timeout", pid, sure };
}

/**
 * Ends the hub's process `pid` that SIGTERM did not (SIGKILL): only while it is still the one that
 * holds the lock. Its storage is written in transactions; what was on its way is sent again by the
 * devices. `asked`: a person said to; else only one that is certainly this hub's (holder.ts `sure`).
 * False when it is there still, or is not the hub's any more.
 */
export async function killHubProcess(
  dir: string,
  pid: number,
  asked: boolean,
  waitMs = 5_000,
): Promise<boolean> {
  const holder = await lockHolder(dir);
  if (holder?.pid !== pid) return !processAlive(pid);
  if (holder.is !== "hub" || !(holder.sure || asked)) return false;
  signal(pid, "SIGKILL");
  return gone(pid, waitMs);
}

function signal(pid: number, name: "SIGTERM" | "SIGKILL"): void {
  try {
    process.kill(pid, name);
  } catch (err) {
    // Gone meanwhile.
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
}

/** Waits up to `ms` for the process `pid` to exit; whether it has. */
async function gone(pid: number, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    if (!processAlive(pid)) return true;
    if (Date.now() >= end) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A hand-over from here, as `batolin hub status` shows it (5.11). */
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

/** What `batolin hub status` shows (5.11). */
export interface HubStatus {
  /** Its process answered, as the hub's. */
  running: boolean;
  /** It runs and does nothing until a person answers (0052, waiting.ts): `others` says of whom. */
  waiting: boolean;
  /**
   * The lock's process is there and did not answer in time (busy, or stuck): not "not running".
   * Null when it answered, or none is there.
   */
  not_answering: { pid: number } | null;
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
  /**
   * control.db could not be read (locked past the wait, or damaged): `admin` and `moved_away` are
   * null for not being known, not for there being none.
   */
  storage_unread: boolean;
  /** When it was last backed up here (0052), `current` while that backup is of its certificate. */
  last_backup: { at: string; current: boolean } | null;
  /**
   * Other hubs seen that were made with this one's key (0052): each by its certificate's code, where
   * it answered and since when it runs by its own word; `not_mine` once a person said so.
   */
  others: { code: string; origin: string; at: number; not_mine: boolean }[];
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
  const holder = pid === null ? await lockHolder(dir) : null;
  const stored = readStored(dir, hub.file.epoch);
  return {
    running: pid !== null,
    waiting: live?.waiting === true,
    not_answering: holder === null || holder.is === "other" ? null : { pid: holder.pid },
    pid,
    version: live?.version ?? null,
    enabled: hubEnabled(dir),
    listen: listenOf(hub.file, port),
    port,
    fingerprint: hub.file.certificate.fingerprint,
    network_id: hub.file.network_id,
    epoch: hub.file.epoch,
    admin: stored.admin,
    online_devices: live?.online_devices ?? null,
    pending_joins: live?.pending_joins ?? null,
    allow_idle_sleep: hub.file.allow_idle_sleep === true,
    idle_sleep: live?.idle_sleep ?? null,
    moved_away: stored.moved_away,
    storage_unread: stored.unread,
    last_backup: lastBackupOf(dir, hub.file.certificate.fingerprint),
    others: othersSeen(dir, hub).map(({ code, origin, at, not_mine }) => ({
      ...{ code, origin, at, not_mine },
    })),
    handover: handoverOf(dir),
    log: join(dir, HUB_LOG),
  };
}

function lastBackupOf(dir: string, fingerprint: string): HubStatus["last_backup"] {
  const b = readLastBackup(dir);
  return b === null ? null : { at: b.at, current: b.fingerprint === fingerprint };
}

/** Whether the running hub said how it stands (its count of devices is always in the answer). */
export function answered(s: HubStatus): boolean {
  return s.online_devices !== null;
}

/**
 * What hub status takes from control.db, in one look: a store that is locked is waited for once.
 * `unread` when it could not be read; not for a table of the LAN chain not made yet (none then).
 */
function readStored(
  dir: string,
  epoch: number,
): { admin: string | null; moved_away: MovedAway | null; unread: boolean } {
  const out = { admin: null as string | null, moved_away: null as MovedAway | null, unread: false };
  const path = join(dir, "control.db");
  if (!existsSync(path)) return out;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(path, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
    out.moved_away = ifMade(db, "lan_handovers", movedAwayOf, epoch);
    out.admin = ifMade(db, "lan_accounts", adminOf, epoch);
  } catch {
    out.unread = true;
  } finally {
    db?.close();
  }
  return out;
}

/** `read`, once the LAN chain has made `table`; null before. */
function ifMade<T>(
  db: DatabaseSync,
  table: string,
  read: (db: DatabaseSync, epoch: number) => T | null,
  epoch: number,
): T | null {
  const made = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .get(table);
  return made === undefined ? null : read(db, epoch);
}

/** This hub's hand-over to another device, from control.db; null when there is none. */
function movedAwayOf(db: DatabaseSync, epoch: number): MovedAway | null {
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
    if (row.content !== null) moved = JSON.parse(Buffer.from(row.content, "base64url").toString());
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
}

/** The administrator's account name, from control.db; null before one is made. */
function adminOf(db: DatabaseSync): string | null {
  const row = db
    .prepare(
      `SELECT a.name AS name FROM meta m JOIN lan_accounts a ON a.user_id = m.value
       WHERE m.key = 'lan_admin'`,
    )
    .get() as { name: string } | undefined;
  return row === undefined ? null : `lan:${row.name}`;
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
  waiting: boolean;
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
              waiting?: unknown;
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
                    waiting: o.waiting === true,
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
  // The one there was is put aside, not gone (4.13).
  refuseGoingBack(home);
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
