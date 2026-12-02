import { execFile } from "node:child_process";

// The process table, to walk from a caller's pid up to its host session (4.2). One snapshot
// (`ps -A -o pid=,ppid=,uid=,lstart=`) serves every hello within SNAPSHOT_TTL_MS, so a burst of
// hooks does not run ps once each, and the walk itself happens in memory. The start time tells
// a recorded host process from a later one that reused its pid (4.14).

export const SNAPSHOT_TTL_MS = 1000;
const PS_TIMEOUT_MS = 2000;
const PS_MAX_BUFFER = 8 * 1024 * 1024;

export interface ProcessEntry {
  ppid: number;
  uid: number;
  /** When the process started, as ps prints it (whitespace normalised); compared, not parsed. */
  start: string;
}

/** pid → its parent and owner. */
export type ProcessTable = ReadonlyMap<number, ProcessEntry>;

/** Parses `ps -A -o pid=,ppid=,uid=,lstart=` output; lines it cannot read are skipped. */
export function parseProcessTable(output: string): ProcessTable {
  const table = new Map<number, ProcessEntry>();
  for (const line of output.split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 4) continue;
    const [pid, ppid, uid] = parts
      .slice(0, 3)
      .map((p) => (/^\d+$/.test(p) ? Number(p) : Number.NaN));
    if (pid === undefined || ppid === undefined || uid === undefined) continue;
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || !Number.isInteger(uid)) continue;
    table.set(pid, { ppid, uid, start: parts.slice(3).join(" ") });
  }
  return table;
}

/**
 * `pid`, then its parent, grandparent, … up to (not including) pid 0 or 1, as found in
 * `table`. Stops at a loop or a missing entry.
 */
export function ancestors(table: ProcessTable, pid: number): number[] {
  const chain: number[] = [];
  const seen = new Set<number>();
  let current = pid;
  while (current > 1 && !seen.has(current)) {
    const entry = table.get(current);
    if (entry === undefined) break;
    chain.push(current);
    seen.add(current);
    current = entry.ppid;
  }
  return chain;
}

/** Takes process snapshots, shared for SNAPSHOT_TTL_MS. */
export class ProcessSnapshots {
  private cached: { at: number; table: Promise<ProcessTable | null> } | null = null;
  private readonly now: () => number;
  private readonly read: () => Promise<string>;

  constructor(options: { now?: () => number; read?: () => Promise<string> } = {}) {
    this.now = options.now ?? Date.now;
    this.read = options.read ?? readPs;
  }

  /** The process table, or null if ps failed or timed out (the caller then fails closed). */
  current(): Promise<ProcessTable | null> {
    if (this.cached !== null && this.now() - this.cached.at < SNAPSHOT_TTL_MS) {
      return this.cached.table;
    }
    return this.fresh();
  }

  /**
   * A new snapshot, whatever the cache holds (it then replaces it): for a pid newer than the
   * shared one.
   */
  fresh(): Promise<ProcessTable | null> {
    const table = this.read().then(
      (out) => parseProcessTable(out),
      () => null,
    );
    this.cached = { at: this.now(), table };
    return table;
  }
}

/**
 * Whether two start times (as ps prints them) are the same process start. Compared as times
 * with a tolerance of one second when both parse (Linux derives lstart from the boot time and
 * can round differently between reads); otherwise as text.
 */
export function sameStart(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return a === b;
  return Math.abs(ta - tb) <= 1000;
}

function readPs(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "ps",
      ["-A", "-o", "pid=,ppid=,uid=,lstart="],
      {
        encoding: "utf8",
        timeout: PS_TIMEOUT_MS,
        maxBuffer: PS_MAX_BUFFER,
        // A fixed format for lstart ("Wed Dec  2 15:46:09 2026"), so it parses as a time.
        env: { ...process.env, LC_ALL: "C" },
      },
      // The error is not passed on with its output.
      (err, stdout) => (err === null ? resolve(stdout) : reject(new Error("ps failed"))),
    );
  });
}
