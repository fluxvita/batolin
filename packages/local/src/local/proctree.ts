import { statSync } from "node:fs";
import { runPs } from "./ps.ts";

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

/** A command line as ps prints it, taken apart: what is run, and the words after it. */
interface CommandLine {
  /** An interpreter's script; null for a program run by itself, or an interpreter alone. */
  script: string | null;
  /** The words right after the program, or after the script. */
  rest: readonly string[];
}

/**
 * Takes apart the command line of a process named `name`. The script an interpreter runs is the
 * first word after the executable that is not an option.
 *
 * ps gives one line, so a path with a space (macOS: `~/Library/Application Support/fnm`) is cut
 * into words. An executable's path is followed to the word that ends in its name; an absolute script
 * path that is no file as cut goes on to the first length that is one.
 */
export function commandLine(
  name: string,
  args: string,
  interpreter: boolean,
  file: (path: string) => boolean = isFile,
): CommandLine {
  const words = args.split(" ").filter((w) => w !== "");
  // Only a path is followed. A process may show a line of its own, as npm does: `npm run x -- node
  // …/bin/dsh` is a person's.
  const exe = words[0]?.startsWith("/")
    ? words.slice(0, PATH_WORDS_MAX).findIndex((w) => w.endsWith(`/${name}`))
    : 0;
  let at = Math.max(exe, 0) + 1;
  if (!interpreter) return { script: null, rest: words.slice(at) };
  const options = () => {
    while (words[at]?.startsWith("-")) at++;
  };
  options();
  // `deno run -A <script>`, `bun run <script>`: the script comes after the subcommand.
  if (name !== "node" && words[at] === "run") {
    at++;
    options();
  }
  const first = words[at];
  if (first === undefined) return { script: null, rest: [] };
  if (first.startsWith("/") && !file(first)) {
    for (let n = 2; n <= PATH_WORDS_MAX && at + n <= words.length; n++) {
      const path = words.slice(at, at + n).join(" ");
      if (file(path)) return { script: path, rest: words.slice(at + n) };
    }
  }
  return { script: first, rest: words.slice(at + 1) };
}

/**
 * What a process is to a host (4.14 `host_process`): null when it is not the host's; else the
 * words after what it runs, by which the host's own background processes are told apart. Only
 * its place counts: batolin's own command line may name a host's path among its arguments, and
 * a session's prompt may hold any words.
 */
function hostWords(
  exe: string,
  args: string,
  h: Omit<HostProcess, "exclude_args">,
): readonly string[] | null {
  for (const name of h.exe) {
    if (!namedAsHost(exe, args, [name])) continue;
    const scripts =
      h.scripts !== undefined && Object.hasOwn(h.scripts, name) ? (h.scripts[name] ?? []) : null;
    const line = commandLine(name, args, scripts !== null);
    if (scripts !== null) {
      const { script } = line;
      if (script === null || !scripts.some((x) => script === x || script.endsWith(`/${x}`))) {
        continue;
      }
    } else if (h.scripts === undefined) {
      const include = h.include_args ?? [];
      if (include.length > 0 && !hasArgs(args, include)) continue;
    }
    return line.rest;
  }
  return null;
}

/** Whether `words` begin with one of `marks`, each one word or more. */
function beginWith(words: readonly string[], marks: readonly string[]): boolean {
  return marks.some((m) => {
    const mark = m.split(/\s+/).filter((w) => w !== "");
    return mark.length > 0 && mark.every((w, i) => words[i] === w);
  });
}

/**
 * Whether a process looks like a host session process by an adapter's declared `host_process`
 * (4.2's auxiliary recognition, 4.14 `adapter`): it is the host's (hostWords), and not one of its
 * own background processes (`exclude_args`, right after the program or the script).
 */
export function looksLikeHostProcess(exe: string, args: string, hostProcess: HostProcess): boolean {
  const words = hostWords(exe, args, hostProcess);
  return words !== null && !beginWith(words, hostProcess.exclude_args);
}

/**
 * Whether commands this process runs are a session's (4.2): it looks like a session's own
 * process, or is one of the host's others that runs sessions itself (`multi_session_args`).
 */
export function runsSessions(exe: string, args: string, hostProcess: HostProcess): boolean {
  const words = hostWords(exe, args, hostProcess);
  if (words === null) return false;
  return (
    !beginWith(words, hostProcess.exclude_args) ||
    beginWith(words, hostProcess.multi_session_args ?? [])
  );
}

/** Whether a process is one of the host's resident ones (4.11 `resident_args`). */
export function isResident(
  exe: string,
  args: string,
  hostProcess: Omit<HostProcess, "exclude_args"> & { resident_args: readonly string[] },
): boolean {
  const words = hostWords(exe, args, hostProcess);
  return words !== null && beginWith(words, hostProcess.resident_args);
}

/**
 * Whether a process is named as one of `names`: by the executable's name (`exe`, from ps `ucomm`,
 * cut by the platform: right for a native binary in a directory with a space), or by the first
 * word of its command line without the directory (right for a host run by an interpreter that
 * renames itself: on macOS a node script setting process.title keeps `node` as its ucomm, while
 * Linux takes the new name). A guardrail: what a process is named proves nothing. Shared with the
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

/** A start time as ps prints it, in Unix milliseconds (4.14 `started_at`); null if not a time. */
export function startedAt(start: string): number | null {
  const ms = Date.parse(start);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Whether two start times (as ps prints them) are the same process start. Compared as times
 * with a tolerance of one second when both parse (Linux derives lstart from the boot time and
 * can round differently between reads); otherwise as text.
 */
export function sameStart(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false;
  const ta = startedAt(a);
  const tb = startedAt(b);
  if (ta === null || tb === null) return a === b;
  return Math.abs(ta - tb) <= START_TOLERANCE_MS;
}

/** How far apart two readings of one process's start may be. */
export const START_TOLERANCE_MS = 1000;

/**
 * For a test run, which may itself be inside a host's session: the process with this pid is taken
 * to have no parent in a table read from ps. Set in-process only: nothing a command is given
 * (no option, no variable) can set it.
 */
export const processTableForTests: { root?: number } = {};

function readPs(): Promise<string> {
  return runPs(["-A", "-o", "pid=,ppid=,uid=,lstart=,ucomm=,args="], {
    timeout: PS_TIMEOUT_MS,
    maxBuffer: PS_MAX_BUFFER,
  });
}
