import { statSync } from "node:fs";
import { type ProcessStart, parseLstart, sameStart } from "./process-start.ts";
import { PsError, runPs } from "./ps.ts";

// The process table, to walk from a caller's pid up to its host session (4.2). One snapshot
// (`ps -A -o pid=,ppid=,uid=,lstart=,ucomm=`) serves every hello within SNAPSHOT_TTL_MS, so a
// burst of hooks does not run ps once each, and the walk itself happens in memory. The start time
// tells a recorded host process from a later one that reused its pid (4.14).
//
// Command lines are not in it: anyone's may be a megabyte long, and a few of those would take the
// whole table past what is read. They are read apart, for the few processes they matter of
// (commandsOf), each checked by its start time to be the one the table has. One that cannot be
// read costs that process alone.

export const SNAPSHOT_TTL_MS = 1000;
const PS_TIMEOUT_MS = 2000;
/** A reading not done in time is asked for again at most once in this long (initial value). */
const REREAD_GAP_MS = 5_000;
const PS_MAX_BUFFER = 8 * 1024 * 1024;

export interface ProcessEntry {
  ppid: number;
  uid: number;
  /** When the process started; null if ps did not say. */
  start: ProcessStart | null;
  /** Its executable's name (ps `ucomm`: no directory; cut to the platform's length). */
  exe: string;
}

/** A process with its command line. */
export interface CommandProcess extends ProcessEntry {
  /** Its command line as ps prints it (whitespace normalised); empty if none was printed. */
  args: string;
}

/** lstart is five words in the C locale: "Wed Dec  2 15:46:09 2026". */
const LSTART_WORDS = 5;

/** pid → its parent and owner. */
export type ProcessTable = ReadonlyMap<number, ProcessEntry>;

/** pid → the same with its command line. */
export type CommandTable = ReadonlyMap<number, CommandProcess>;

/**
 * Parses `ps -A -o pid=,ppid=,uid=,lstart=,ucomm=,args=` output; lines it cannot read are
 * skipped. `ucomm` is one word (an executable whose name has a space is misread: it is then no
 * host session process).
 */
export function parseProcessTable(output: string): CommandTable {
  const table = new Map<number, CommandProcess>();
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
      start: parseLstart(parts.slice(3, 3 + LSTART_WORDS).join(" ")),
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
  /** The ends of paths its program is at, where its name says nothing: `claude/versions/*`. */
  exe_paths?: readonly string[];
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
  return afterPath(exe, args, h.exe_paths ?? []);
}

/**
 * The words after a program at a path that ends as one of `ends` says (`exe_paths`), `*` being any
 * one name; null for another. Only the program itself counts: its path begins the line, and ends in
 * the process's own name (`exe`), so that a program given such a path is not taken for one there. A
 * path with spaces is cut into words by ps: put together up to the first that ends so.
 */
function afterPath(exe: string, args: string, ends: readonly string[]): readonly string[] | null {
  const words = args.split(" ").filter((w) => w !== "");
  if (exe === "" || ends.length === 0 || !words[0]?.startsWith("/")) return null;
  for (let n = 1; n <= Math.min(PATH_WORDS_MAX, words.length); n++) {
    const parts = words.slice(0, n).join(" ").split("/");
    const name = parts.at(-1) ?? "";
    if (name !== exe && !(exe.length >= COMM_CUT && name.startsWith(exe))) continue;
    const fits = (end: string) => {
      const want = end.split("/");
      const last = parts.slice(-want.length);
      return parts.length > want.length && want.every((w, i) => w === "*" || w === last[i]);
    };
    if (ends.some(fits)) return words.slice(n);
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

/** Whether a process is one of the host's that run several sessions (`multi_session_args`). */
export function runsManySessions(exe: string, args: string, hostProcess: HostProcess): boolean {
  const words = hostWords(exe, args, hostProcess);
  return words !== null && beginWith(words, hostProcess.multi_session_args ?? []);
}

const SHELLS = ["sh", "bash", "zsh", "dash", "ksh", "fish"];
/**
 * The scripts by which a `node` is batolin (as installed, and from a checkout) or `npx`. Told by as
 * much of the path as is batolin's alone: many programs have a `cli/main.js`.
 */
const OWN_SCRIPTS = [
  ...["bin/batolin", "bin/btl", "@fluxvita/batolin/dist/cli/main.js"],
  ...["packages/local/src/cli/main.ts", "npx-cli.js", "npx"],
];
const isOwnScript = (script: string) =>
  OWN_SCRIPTS.some((x) => script === x || script.endsWith(`/${x}`));

/**
 * Whether a process between a tool's server and its host only starts it (4.2, `client.agent`): a
 * shell, `env`, `npx`, or the node that runs batolin. Any other is a program of its own, one
 * written as a shell script too.
 */
export function startsTheTool({ exe, args }: Pick<CommandProcess, "exe" | "args">): boolean {
  // A login shell's name begins with a dash; npx names itself after what it does.
  const is = (name: string) => namedAsHost(exe.replace(/^-/, ""), args, [name]);
  if (is("env") || is("npx") || /^npm exec( |$)/.test(args)) return true;
  const shell = SHELLS.find(is);
  if (shell !== undefined) {
    for (const word of commandLine(shell, args, false).rest) {
      // Commands given to it (`-c`, `-lc`); each program among them is a process of its own.
      if (/^-[A-Za-z]*c/.test(word) || word.startsWith("--command")) return true;
      if (!word.startsWith("-")) return isOwnScript(word);
    }
    return true;
  }
  if (!is("node")) return false;
  const { script } = commandLine("node", args, true);
  return script !== null && isOwnScript(script);
}

/** Whether a process is the host's by its name or by where its program is, whatever it runs. */
export const isNamedOrAt = (
  exe: string,
  args: string,
  h: Pick<HostProcess, "exe" | "exe_paths">,
): boolean => namedAsHost(exe, args, h.exe) || afterPath(exe, args, h.exe_paths ?? []) !== null;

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

interface SnapshotOptions {
  now?: () => number;
  /** For tests: a table with every command line in it, in place of all that ps is asked. */
  read?: () => Promise<string>;
  /** For tests: what ps gives of these processes, `read` then being without command lines. */
  readCommands?: (pids: readonly number[]) => Promise<string>;
}

/** Takes process snapshots, shared for SNAPSHOT_TTL_MS. */
export class ProcessSnapshots {
  private cached: { at: number; table: Promise<ProcessTable | null> } | null = null;
  private cachedFull: { at: number; table: Promise<CommandTable | null> } | null = null;
  /** The command lines read so far of each table's processes; null for one that was not. */
  private readonly commands = new WeakMap<
    ProcessTable,
    Map<number, Promise<CommandProcess | null>>
  >();
  private readonly now: () => number;
  private readonly o: SnapshotOptions;

  constructor(options: SnapshotOptions = {}) {
    this.now = options.now ?? Date.now;
    this.o = options;
  }

  /** Why the last reading gave no table, for a person; null when it gave one. */
  problem: string | null = null;
  /** The same as one of ps.ts's reasons. */
  failure: PsError["why"] | null = null;

  /** When a reading was last asked for again (`now`). */
  private askedAgain: number | null = null;

  /**
   * `read`, and once more when `ps` did not finish in time: a computer that stalls for a moment is
   * no reason to refuse a person (4.2). Any other failure would come again. Telling who one caller
   * is takes several readings: they have one more between them, or a computer that goes on stalling
   * would keep a person waiting for each.
   */
  private async onceMore(read: () => Promise<string>): Promise<string> {
    try {
      return await read();
    } catch (error) {
      if (!(error instanceof PsError) || error.why !== "timed_out") throw error;
      const now = this.now();
      if (this.askedAgain !== null && now - this.askedAgain < REREAD_GAP_MS) throw error;
      this.askedAgain = now;
      return read();
    }
  }

  private rooted<T extends ProcessEntry>(table: ReadonlyMap<number, T>): ReadonlyMap<number, T> {
    const { root } = processTableForTests;
    if (root === undefined) return table;
    const entry = table.get(root);
    if (this.o.read === undefined) {
      return entry === undefined ? table : new Map([...table, [root, { ...entry, ppid: 1 }]]);
    }
    if (entry !== undefined) return table;
    // A table a test made up need not name the test itself: a person's process, then.
    const uid = process.geteuid?.() ?? -1;
    const own: CommandProcess = { ppid: 1, uid, start: null, exe: "node", args: "node" };
    return new Map([...table, [root, own as unknown as T]]);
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
    const table = this.onceMore(this.o.read ?? (() => readPs(TABLE_FIELDS))).then(
      (out): ProcessTable => {
        this.problem = null;
        this.failure = null;
        const parsed = parseProcessTable(out);
        return this.rooted(this.commandsApart() ? withoutCommands(parsed) : parsed);
      },
      (error: Error) => {
        this.problem = error.message;
        this.failure = error instanceof PsError ? error.why : "failed";
        return null;
      },
    );
    this.cached = { at: this.now(), table };
    return table;
  }

  /**
   * Every process with its command line, or null if they cannot be read, which any process with
   * a long one can bring about: only to look for processes nobody named (4.11 resident ones), never
   * to tell who a caller is.
   */
  full(): Promise<CommandTable | null> {
    const { cachedFull } = this;
    if (cachedFull !== null && this.now() - cachedFull.at < SNAPSHOT_TTL_MS) {
      return cachedFull.table;
    }
    // Not once more: it tells nobody who a caller is, and would use that up.
    const table = (this.o.read ?? (() => readPs(COMMAND_FIELDS)))().then(
      (out) => this.rooted(parseProcessTable(out)),
      () => null,
    );
    this.cachedFull = { at: this.now(), table };
    return table;
  }

  /**
   * These processes of `table` with their command lines. One is left out when it cannot be read:
   * gone since, its pid another's by now, or ps failed. The caller then takes the stricter side.
   */
  async commandsOf(table: ProcessTable, pids: readonly number[]): Promise<CommandTable> {
    const known = this.commands.get(table) ?? new Map<number, Promise<CommandProcess | null>>();
    this.commands.set(table, known);
    const wanted = pids.filter((p) => table.has(p));
    if (this.commandsApart()) {
      const missing = wanted.filter((p) => !known.has(p));
      if (missing.length > 0) {
        const read = this.readCommands(table, missing);
        for (const pid of missing) {
          known.set(
            pid,
            read.then((t) => t.get(pid) ?? null),
          );
        }
      }
    }
    const out = new Map<number, CommandProcess>();
    for (const pid of wanted) {
      const process = this.commandsApart()
        ? await known.get(pid)
        : (table.get(pid) as CommandProcess);
      if (process != null) out.set(pid, process);
    }
    return out;
  }

  /** Whether command lines are read apart: always, but for a table a test made up whole. */
  private commandsApart(): boolean {
    return this.o.read === undefined || this.o.readCommands !== undefined;
  }

  private async readCommands(table: ProcessTable, pids: readonly number[]): Promise<CommandTable> {
    const read =
      this.o.readCommands ??
      ((some: readonly number[]) => readPs(COMMAND_FIELDS, ["-p", some.join(",")]));
    // Once more here too: the whole table is read again for a caller only once, and that may have
    // been for its being newer than the table.
    const one = async (some: readonly number[]) => [
      ...parseProcessTable(await this.onceMore(() => read(some))),
    ];
    let rows: [number, CommandProcess][];
    try {
      rows = await one(pids);
    } catch (error) {
      if (!(error instanceof PsError) || error.why !== "too_long" || pids.length === 1) {
        return new Map();
      }
      // Too long together: each by itself, so that a long one costs none but itself.
      rows = (await Promise.all(pids.map((p) => one([p]).catch(() => [])))).flat();
    }
    return new Map(
      rows.filter(([pid, p]) => {
        const listed = table.get(pid);
        return pids.includes(pid) && listed !== undefined && sameStart(listed.start, p.start);
      }),
    );
  }
}

/** A table without command lines, as ps gives it when not asked for them. */
function withoutCommands(table: CommandTable): ProcessTable {
  return new Map([...table].map(([pid, { args: _, ...entry }]) => [pid, entry]));
}

/**
 * For a test run, which may itself be inside a host's session: the process with this pid is taken
 * to have no parent in a table read from ps, and to be in one a test made up. Set in-process
 * only: nothing a command is given (no option, no variable) can set it.
 */
export const processTableForTests: { root?: number } = {};

const TABLE_FIELDS = "pid=,ppid=,uid=,lstart=,ucomm=";
const COMMAND_FIELDS = `${TABLE_FIELDS},args=`;

function readPs(fields: string, which: readonly string[] = ["-A"]): Promise<string> {
  return runPs([...which, "-o", fields], {
    timeout: PS_TIMEOUT_MS,
    maxBuffer: PS_MAX_BUFFER,
  });
}
