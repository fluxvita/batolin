// The LAN hub started along with the local process (5.11 "中枢进程"): with the enabled mark in
// hub/ and the hub not running, whatever starts this user's local process (a command, a hook)
// starts the hub too, so that the hub is back the first time batolin is used after the machine
// starts. The data directory's disabled mark keeps it from starting, as it keeps the local
// process. Nothing is asked or confirmed: the hub runs as hub start set it up. A failure is only
// logged; the local process runs on.

import { isDisabled } from "../../home.ts";
import { hubDir, hubEnabled, runningHub, spawnHub } from "./control.ts";
import { lockHolder } from "./holder.ts";

export type Along = "started" | "running" | "not_enabled" | "disabled" | "left" | "failed";

export interface AlongOptions {
  log: (line: string) => void;
  /** Why the hub here is not to be run (local/hub-standing.ts), or null. */
  left?: () => string | null;
  /** Tests only: in place of control.ts's. */
  running?: (dir: string) => Promise<number | null>;
  spawn?: typeof spawnHub;
  env?: NodeJS.ProcessEnv;
}

/** The pid of the hub's process: one that answers, or is there and does not (busy, stuck). */
async function hubThere(dir: string): Promise<number | null> {
  const pid = await runningHub(dir);
  if (pid !== null) return pid;
  const holder = await lockHolder(dir);
  return holder?.is === "hub" ? holder.pid : null;
}

/** Starts the hub of the data directory `home` if it is enabled and not running: what was done. */
export async function startHubAlong(home: string, o: AlongOptions): Promise<Along> {
  if (isDisabled(home)) return "disabled";
  const dir = hubDir(home);
  if (!hubEnabled(dir)) return "not_enabled";
  try {
    if ((await (o.running ?? hubThere)(dir)) !== null) return "running";
    const left = o.left?.() ?? null;
    if (left !== null) {
      o.log(`hub: enabled but not started: ${left}`);
      return "left";
    }
    const r = await (o.spawn ?? spawnHub)(home, o.env ?? process.env);
    if (r.ok) {
      o.log(`hub: started along with the local process (pid ${r.pid})`);
      return "started";
    }
    o.log(`hub: enabled but it did not start: ${r.reason}`);
    return "failed";
  } catch (err) {
    o.log(`hub: enabled but it did not start: ${String(err)}`);
    return "failed";
  }
}
