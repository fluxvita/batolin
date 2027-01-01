// This computer's hub brought to the version of batolin that runs the command (4.13 start, 5.11):
// the command line's own doing, so apart from the hub's (decision 0028).

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDisabled } from "../home.ts";
import { LAN_CHAIN } from "../hub/lan/accounts.ts";
import {
  answered,
  type HubStatus,
  hubDir,
  hubStatus,
  killHubProcess,
  spawnHub,
  stopHubProcess,
} from "../hub/lan/control.ts";
import { hubSchema } from "../hub/lan/hub-schema.ts";
import { hubStanding } from "../local/hub-standing.ts";
import { compareVersions } from "../semver.ts";
import { BUSY_TIMEOUT_MS } from "../sqlite.ts";
import { VERSION } from "../version.ts";

/** How long an update waits for the hub's process to exit (4.13; as the local process's). */
export const RENEW_WAIT_MS = 25_000;

/** How long the wait for it goes on before what is waited for is said. */
export const SLOW_STOP_MS = 3_000;

/** Whether `version`, a hub's, is above this batolin's; one it does not say is older. */
export function newerThanThis(version: string | null): boolean {
  return version !== null && (compareVersions(version, VERSION) ?? 0) > 0;
}

const WAITS: Renewed = { state: "waits", works: false };

/** Whether the hub waits for a person's word on another made with its key (0052). */
const unansweredIn = (s: HubStatus): boolean =>
  s.moved_away === null && s.others.some((o) => !o.not_mine);

/** Whether it may be stopped to run another version: not being handed over, nor one unanswered in. */
export const mayStop = (s: HubStatus): boolean =>
  !s.storage_unread && s.moved_away?.state !== "moving" && s.handover === null && !unansweredIn(s);

/** What starts it as it runs now: the start that does not say so has it hold off idle sleep. */
export const startAgain = (s: Pick<HubStatus, "allow_idle_sleep">): string =>
  `batolin hub start${s.allow_idle_sleep ? " --allow-idle-sleep" : ""}`;

/** Whether this batolin can open the hub's databases: none at a version above its own. */
export function opensStorage(dir: string): boolean {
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
   * would refuse to open it, and the network be left without a hub): left. `opens`: this one could
   * run it all the same, should its person want that (#1145).
   */
  | { state: "newer"; version: string | null; opens: boolean; start: string }
  /** A hand-over from here, or a take-over to here, is under way: left until it is done. */
  | { state: "busy"; version: string | null; what: "moving" | "accepting" | "unread" }
  | {
      state: "restarted";
      version: string | null;
      pid: number;
      /** The pid of the old one, where it did not stop in time and was ended. */
      ended?: number;
    }
  /**
   * It has seen another made with its key, and nobody has answered: it takes nothing until then, or
   * (`works`) goes on as it is, an older version too.
   */
  | { state: "waits"; works: boolean }
  /** Not stopped in time: it runs on as it was. */
  | { state: "not_stopped"; version: string | null; pid: number; told: boolean }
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
  /** Its data takes its new form with no copy kept (start --no-copy). */
  noCopy = false,
  /** Told once it is waited for longer than a stop takes. */
  slow: () => void = () => {},
): Promise<Renewed> {
  const dir = hubDir(home);
  const s = await hubStatus(dir);
  if (s === null) return { state: "none" };
  // There, and not answering: it is neither started again nor taken for stopped.
  if (s.not_answering !== null) return { state: "unanswered", pid: s.not_answering.pid };
  if (!s.running || s.pid === null) {
    // As what starts the local process does (start-along.ts); a take-over under way is its own.
    if (!s.enabled || isDisabled(home) || s.handover !== null) return { state: "none" };
    // One left from before (5.11): doctor says so.
    if (hubStanding(home).state === "left") return { state: "none" };
    return started(home, env, dir, null, noCopy);
  }
  if (s.waiting) return WAITS;
  // Not known what it runs: neither restarted for nothing, nor a newer one put back.
  if (!answered(s)) return { state: "unanswered", pid: s.pid };
  const { version } = s;
  if (version === VERSION) return { state: "current" };
  // Whether it is being handed over is not known: left, as one that is.
  if (s.storage_unread) return { state: "busy", version: version, what: "unread" };
  const opens = opensStorage(dir);
  const newer: Renewed = { state: "newer", version, opens, start: startAgain(s) };
  if (!opens) return newer;
  if (s.moved_away?.state === "moving") return { state: "busy", version, what: "moving" };
  if (s.handover !== null) return { state: "busy", version, what: "accepting" };
  // Stopped now, it would not start again until a person answers.
  if (unansweredIn(s)) return { state: "waits", works: true };
  // Last: how to have it run this version is said, which none of the above may be stopped for.
  if (newerThanThis(version)) return newer;
  let late: NodeJS.Timeout | undefined;
  const told = () => {
    late = setTimeout(slow, SLOW_STOP_MS);
  };
  const stopped = await stopHubProcess(dir, waitMs, undefined, told).finally(() =>
    clearTimeout(late),
  );
  // Nothing was sent to it: it may work as it did.
  if (stopped.state === "unsure") {
    return { state: "not_stopped", version, pid: stopped.pid, told: false };
  }
  if (stopped.state === "timeout") {
    // It listens no more, and would leave every computer without a hub: those before 0.7.2 wait for
    // good for a device that is gone (#1249). Ended unasked, once it is certain that it is the hub's.
    const { pid } = stopped;
    if (!(await killHubProcess(dir, pid, false))) {
      return { state: "not_stopped", version, pid, told: true };
    }
    return started(home, env, dir, { version, ended: pid }, noCopy);
  }
  return started(home, env, dir, { version }, noCopy);
}

/** The hub started: "restarted" from `was`, or "started"; else why it is not, or not yet. */
async function started(
  home: string,
  env: NodeJS.ProcessEnv,
  dir: string,
  was: { version: string | null; ended?: number } | null,
  noCopy: boolean,
): Promise<Renewed> {
  const up = (pid: number): Renewed =>
    was === null ? { state: "started", pid } : { state: "restarted", ...was, pid };
  const r = await spawnHub(home, env, undefined, noCopy);
  if (r.ok) return (await hubStatus(dir))?.waiting === true ? WAITS : up(r.pid);
  // Another may have started it meanwhile (a hook, along with the local process).
  const now = await hubStatus(dir);
  if (now?.running === true && now.pid !== null && now.version === VERSION) return up(now.pid);
  if (r.pid !== undefined) return { state: "not_answering", pid: r.pid };
  // Refused for one that has the directory still and does not answer: it is not stopped.
  return now?.not_answering != null
    ? { state: "unanswered", pid: now.not_answering.pid }
    : { state: "not_started", reason: r.reason };
}
