import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { readOwnFile } from "../files.ts";
import { checkHome, pathsFor } from "../home.ts";
import { liveLockHolder, processAlive } from "./lock.ts";
import { ProcessSnapshots } from "./proctree.ts";

const STOP_WAIT_MS = 3000;

/**
 * How long a command waits for the local process to exit once asked to stop (local stop, start
 * replacing a version, a command reaching one on its way out; 4.13): its own steps take up to
 * about 20 s (the requests in flight, the builtin adapters, the connections).
 */
export const LOCAL_STOP_WAIT_MS = 25_000;

export type StopResult =
  | { stopped: true; pid: number }
  | { stopped: false; pid: number | null; reason: "not_running" | "timeout" };

/**
 * Waits up to `ms` for the process `pid` to exit; whether it has. Its socket closing is not
 * enough: it still has files of the data directory to finish with then.
 */
export async function exited(pid: number, ms: number, signal?: AbortSignal): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (processAlive(pid)) {
    if (signal?.aborted || Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 30));
  }
  return true;
}

/** The local process's entry point in a command line, run from source or built. */
const ENTRY = /\/local\/main\.[cm]?[jt]s(\s|$)/;

/**
 * The local process the lock (local.pid) names, while it lives, answering or not: one on its way
 * out no longer answers and still has the data directory open. Unlike liveLockHolder, which a
 * starting process takes a lock over by, an old lock that does not answer is not taken for
 * stale; a process that is not a local process (a leftover lock, its pid used again) is null.
 */
export async function lockingProcess(
  home: string,
  snapshots: ProcessSnapshots = new ProcessSnapshots(),
): Promise<number | null> {
  const pid = Number.parseInt(readOwnFile(pathsFor(home).pid) ?? "", 10);
  if (!Number.isInteger(pid) || pid <= 0 || !processAlive(pid)) return null;
  const table = await snapshots.fresh();
  const entry = table === null ? undefined : (await snapshots.commandsOf(table, [pid])).get(pid);
  // Its command line not read, or the process not there: not known to be another.
  return entry === undefined || ENTRY.test(entry.args) ? pid : null;
}

/**
 * Stops the local process of `home` with SIGTERM and waits for it to exit. The process is
 * found through the lock (local.pid), and only while the lock is live by the rule a starting
 * process applies: a stale pid file may name an unrelated process that reused the pid.
 *
 * The local protocol has no request that reports or stops the local process, so a process
 * whose lock file was deleted (by the same user: within the guardrail of specification 8.1)
 * is not found. The data directory is checked first, as a client checks it, so the lock file
 * read is one only this user could have written. Throws UnsafeHomeError if the check fails.
 */
export async function stopLocalProcess(home: string): Promise<StopResult> {
  if (!existsSync(resolve(home))) return { stopped: false, pid: null, reason: "not_running" };
  const paths = pathsFor(checkHome(home).path);
  const pid = await liveLockHolder(paths);
  try {
    if (pid === null) throw new Error("no local process");
    process.kill(pid, "SIGTERM");
  } catch {
    return { stopped: false, pid, reason: "not_running" };
  }
  if (await exited(pid, STOP_WAIT_MS)) return { stopped: true, pid };
  return { stopped: false, pid, reason: "timeout" };
}
