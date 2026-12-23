// Which process holds the LAN hub's lock (5.11 `hub status`, `hub stop`), told without asking it:
// one that is busy or stuck does not answer, and is there all the same. The lock names a pid, and
// a pid is given to another process once its own is gone; so it is this hub's only when it is this
// user's, runs the hub's entry point, and started when the lock says it did. An older batolin's
// lock does not say: then the command line alone speaks for it, and it is not `sure`.

import { execFile } from "node:child_process";
import { join } from "node:path";
import { readOwnFile } from "../../files.ts";
import { processAlive } from "../../local/lock.ts";
import { LOCK_FILE } from "../process.ts";

export interface Holder {
  pid: number;
  /** This hub's process; `other`: the pid is another's now; `unknown`: it could not be read. */
  is: "hub" | "other" | "unknown";
  /** Whether the lock says when its process started, and this one did start then. */
  sure: boolean;
  /** The lock as read, for taking away one that is stale. */
  lock: string;
}

/** What `ps` says of one process. */
export interface ProcessSeen {
  uid: number;
  /** When it started (Unix seconds). */
  started: number;
  command: string;
}

/** How far apart two readings of one process's start may be: some systems work it out anew. */
const START_SLACK_S = 2;
const PS_TIMEOUT_MS = 5_000;
/** The hub's entry point in a command line, wherever batolin is installed (control.ts HUB_MAIN). */
const ENTRY = /(?:^|[\s/])hub\/main\.(?:ts|js)(?=\s|$)/;

/** The process `pid` now; null when it is gone or cannot be read. */
export function seeProcess(pid: number): Promise<ProcessSeen | null> {
  return new Promise((resolve) => {
    execFile(
      "ps",
      ["-ww", "-o", "uid=,lstart=,command=", "-p", String(pid)],
      // The start as text, in one language and time zone.
      { timeout: PS_TIMEOUT_MS, env: { PATH: process.env["PATH"], LC_ALL: "C", TZ: "UTC" } },
      (err, stdout) => {
        const m = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/s.exec(
          stdout.trimEnd(),
        );
        const at = m === null ? Number.NaN : Date.parse(`${m[2]} UTC`);
        if (err !== null || m === null || Number.isNaN(at)) return resolve(null);
        resolve({ uid: Number(m[1]), started: at / 1000, command: m[3] as string });
      },
    );
  });
}

/** What this process writes in its lock after its pid: when it started; undefined if not known. */
export async function ownStart(): Promise<string | undefined> {
  const me = await seeProcess(process.pid);
  return me === null ? undefined : String(me.started);
}

/** The live process the lock in `dir` names, and whether it is the hub; null when none. */
export async function lockHolder(dir: string): Promise<Holder | null> {
  const lock = readOwnFile(join(dir, LOCK_FILE));
  if (lock === null) return null;
  const [first = "", second = ""] = lock.split("\n");
  const pid = Number.parseInt(first, 10);
  if (!Number.isSafeInteger(pid) || pid <= 0 || !processAlive(pid)) return null;
  const seen = await seeProcess(pid);
  if (seen === null) {
    return processAlive(pid) ? { pid, is: "unknown", sure: false, lock } : null;
  }
  const said = /^\d+$/.test(second.trim()) ? Number(second) : null;
  const then = said !== null && Math.abs(said - seen.started) <= START_SLACK_S;
  const hub =
    seen.uid === process.geteuid?.() && ENTRY.test(seen.command) && (said === null || then);
  return { pid, is: hub ? "hub" : "other", sure: hub && then, lock };
}
