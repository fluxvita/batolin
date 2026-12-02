import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { checkHome, pathsFor } from "../home.ts";
import { liveLockHolder } from "./lock.ts";

const STOP_WAIT_MS = 3000;

export type StopResult =
  | { stopped: true; pid: number }
  | { stopped: false; pid: number | null; reason: "not_running" | "timeout" };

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
  const deadline = Date.now() + STOP_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return { stopped: true, pid };
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  return { stopped: false, pid, reason: "timeout" };
}
