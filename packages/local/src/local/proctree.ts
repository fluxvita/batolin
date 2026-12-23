import { execFile } from "node:child_process";
import { statSync } from "node:fs";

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
  /** Its executable's name (ps `ucomm`: no directory; cut to the platform's length). */
  exe: string;
  /** Its command line as ps prints it (whitespace normalised); empty if none was printed. */
  args: string;
}

/** lstart is five words in the C locale: "Wed Dec  2 15:46:09 2026". */
const LSTART_WORDS = 5;

/** pid → its parent and owner. */
export type ProcessTable = ReadonlyMap<number, ProcessEntry>;

/**
 * Parses `ps -A -o pid=,ppid=,uid=,lstart=,ucomm=,args=` output; lines it cannot read are
 * skipped. `ucomm` is one word (an executable whose name has a space is misread: it is then no
 * host session process).
 */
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
    table.set(pid, {
      ppid,
      uid,
      start: parts.slice(3, 3 + LSTART_WORDS).join(" "),
      exe: parts[3 + LSTART_WORDS] ?? "",
      args: parts.slice(4 + LSTART_WORDS).join(" "),
    });
  }
  return table;
}

/** ps cuts an executable's name to this many characters (macOS 16, Linux 15). */
const COMM_CUT = 15;

/** An adapter's `host_process` (4.14), as recognition reads it. */
export interface HostProcess {
  exe: readonly string[];
  exclude_args: readonly string[];
  /** For an adapter that declares no `scripts`: one of these is in the command line. */
  include_args?: readonly string[];
  /** Interpreter (one of `exe`) → the scripts it runs that make it this host. */
  scripts?: Readonly<Record<string, readonly string[]>>;
  /** Which of `exclude_args` mark a process that runs sessions itself. */
  multi_session_args?: readonly string[];
}

/** The most words a path with spaces in it is put together from. */
const PATH_WORDS_MAX = 16;

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * The script an interpreter runs, from its command line as ps prints it: the first word after
 * the executable that is not an option. Nothing after it is looked at: batolin's own command
 * line runs under `node` too, and may name a host's path among its arguments.
 *
 * ps gives one line, so a path with a space (macOS: `~/Library/Application Support/fnm`) is cut
 * into words. The executable is followed to the word that ends in its name; an absolute script
 * path that is no file as cut goes on to the first length that is one.
 */
export function scriptOf(
  interpreter: string,
  args: string,
  file: (path: string) => boolean = isFile,
): string | null {
  const words = args.split(" ").filter((w) => w !== "");
  const ends = (w: string) => w === interpreter || w.endsWith(`/${interpreter}`);
  const exe = words.slice(0, PATH_WORDS_MAX).findIndex(ends);
  let at = exe < 0 ? 1 : exe + 1;
  const options = () => {
    while (words[at]?.startsWith("-")) at++;
  };
  options();
  // `deno run -A <script>`, `bun run <script>`: the script comes after the subcommand.
  if (interpreter !== "node" && words[at] === "run") {
    at++;
    options();
  }
  const first = words[at];
  if (first === undefined) return null;
  if (!first.startsWith("/") || file(first)) return first;
  for (let n = 2; n <= PATH_WORDS_MAX && at + n <= words.length; n++) {
    const path = words.slice(at, at + n).join(" ");
    if (file(path)) return path;
  }
  return first;
}

/**
 * Whether a process looks like a host session process by an adapter's declared `host_process`
 * (4.2's auxiliary recognition, 4.14 `adapter`): its name is one of `exe`, and its command line
 * contains none of `exclude_args` (the host's own resident processes), whitespace compared
 * normalised; an interpreter (`node`) only by the script it runs. Its name is either the executable's (`exe`, from ps `ucomm`: right for a native
 * binary in a directory with a space) or the first word of its command line without the
 * directory (right for a host run by an interpreter that renames itself: on macOS a node script
 * setting process.title keeps `node` as its ucomm, while Linux takes the new name). A guardrail:
 * what a process is named proves nothing.
 */
export function looksLikeHostProcess(exe: string, args: string, hostProcess: HostProcess): boolean {
  return !hasArgs(args, hostProcess.exclude_args) && runsHost(exe, args, hostProcess);
}

/**
 * Whether commands this process runs are a session's (4.2): it looks like a session's own
 * process, or is one of the host's others that runs sessions itself (`multi_session_args`).
 */
export function runsSessions(exe: string, args: string, hostProcess: HostProcess): boolean {
  if (!runsHost(exe, args, hostProcess)) return false;
  return (
    !hasArgs(args, hostProcess.exclude_args) || hasArgs(args, hostProcess.multi_session_args ?? [])
  );
}

/** By its name and, for an interpreter, by the script it runs (4.14 `scripts`). */
function runsHost(exe: string, args: string, h: HostProcess): boolean {
  if (h.scripts === undefined) {
    const include = h.include_args ?? [];
    return namedAsHost(exe, args, h.exe) && (include.length === 0 || hasArgs(args, include));
  }
  const scripts = h.scripts;
  return h.exe.some((name) => {
    if (!namedAsHost(exe, args, [name])) return false;
    if (!Object.hasOwn(scripts, name)) return true;
    const script = scriptOf(name, args);
    return (
      script !== null && (scripts[name] ?? []).some((x) => script === x || script.endsWith(`/${x}`))
    );
  });
}

/**
 * Whether a process is named as one of `names` (see looksLikeHostProcess: ps `ucomm`, cut by
 * the platform, or the first word of its command line without the directory). Shared with the
 * resident processes (4.11: the same process table as 4.2).
 */
export function namedAsHost(exe: string, args: string, names: readonly string[]): boolean {
  const first = normalise(args).split(" ")[0] ?? "";
  const argv0 = first.slice(first.lastIndexOf("/") + 1);
  return names.some(
    (e) =>
      (exe !== "" && (e === exe || (exe.length >= COMM_CUT && e.startsWith(exe)))) ||
      (argv0 !== "" && e === argv0),
  );
}

/** Whether a command line contains one of `marks`, whitespace compared normalised. */
export function hasArgs(args: string, marks: readonly string[]): boolean {
  const line = ` ${normalise(args)} `;
  return marks.some((x) => {
    const n = normalise(x);
    return n !== "" && line.includes(n);
  });
}

function normalise(s: string): string {
  return s.trim().split(/\s+/).join(" ");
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

  private rooted(table: ProcessTable): ProcessTable {
    const { root } = processTableForTests;
    const entry = root === undefined || this.read !== readPs ? undefined : table.get(root);
    if (entry === undefined) return table;
    return new Map([...table, [root as number, { ...entry, ppid: 1 }]]);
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
      (out) => this.rooted(parseProcessTable(out)),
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

/**
 * For a test run, which may itself be inside a host's session: the process with this pid is taken
 * to have no parent in a table read from ps. Set in-process only: nothing a command is given
 * (no option, no variable) can set it.
 */
export const processTableForTests: { root?: number } = {};

function readPs(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "ps",
      ["-A", "-o", "pid=,ppid=,uid=,lstart=,ucomm=,args="],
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
