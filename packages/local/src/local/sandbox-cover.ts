// A seat whose sandbox could write batolin's own is not started (4.8): the data directory,
// batolin's program, the Node.js that runs it, or the host's program the seat runs. The sandbox a
// person chose would then say nothing: those run outside it, and do what these files say. The same
// for a mode whose rules keep a session to its working directory (`guarded_write_modes`); one that
// keeps it to nothing promises nothing here.

import { existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ACCOUNT_ENV as CODEX_ACCOUNT_ENV } from "../adapters/codex/declaration.ts";
import { ACCOUNT_ENV, MODE_VARIABLE as DSH_MODE_VARIABLE } from "../adapters/dsh/declaration.ts";
import { HOST as OPENCODE } from "../adapters/opencode/declaration.ts";
import { currentHosts } from "./host-exe.ts";
import { isSandbox, type SandboxFacts, throughWritable, writingSandbox } from "./writable.ts";

/** The reason of such a seat's `start_failed` (4.14). */
export const SANDBOX_COVERS = "sandbox_covers_batolin";

/** What of batolin's such a seat may not reach. */
export interface Own {
  /** What it is, for the person. */
  what: string;
  path: string;
}

/** Hosts' own variables for a mode: for a hint, never for what is decided (4.8). */
const MODE_VARIABLES = [DSH_MODE_VARIABLE];

/** What a seat is started with, as far as it matters here. */
export interface SeatStart {
  argv: readonly string[];
  cwd: string;
  permission_mode: string | null;
  env?: Readonly<Record<string, string>>;
  env_pass?: readonly string[];
}

/** What is not to be written by a seat, and what tells where its host's program is. */
export interface Guarded {
  own: readonly Own[];
  /** The local process's environment (4.11: TMPDIR and PATH come from it, env_pass too). */
  env: Readonly<Record<string, string | undefined>>;
  /** The host's executable batolin start found (hosts.json). */
  hostExe: (host: string) => string | null;
  /** The account directory a seat with this environment runs in (4.11); null: none known. */
  accountDir?: (
    host: string,
    env: Readonly<Record<string, string>>,
  ) => string | readonly string[] | null;
  /** /tmp but in a test. */
  tmp?: string;
}

/**
 * The modules of the package it is made with, by the way Node finds them: in a checkout a link in
 * `node_modules`, which whoever can write there can turn elsewhere.
 */
function protocolModules(): string {
  const NAME = "@fluxvita/batolin-protocol";
  const real = dirname(fileURLToPath(import.meta.resolve(`${NAME}/names.ts`)));
  for (let at = dirname(fileURLToPath(import.meta.url)); ; at = dirname(at)) {
    const found = join(at, "node_modules", NAME, basename(real));
    if (existsSync(found)) return found;
    if (dirname(at) === at) return real;
  }
}

/**
 * batolin's own on this computer: `home`, the data directory; the directories that hold the modules
 * this process runs, its own and those of the package it is made with (`src` in a checkout, `dist`
 * as installed), not what else is beside them; the Node.js that runs it.
 */
export function ownPaths(home: string): Own[] {
  return [
    { what: "batolin's data directory", path: home },
    { what: "batolin's program", path: fileURLToPath(new URL("..", import.meta.url)) },
    { what: "batolin's program", path: protocolModules() },
    { what: "the Node.js that runs batolin", path: process.execPath },
  ];
}

/** The variable that names a host's account directory, and its own below the home directory. */
const ACCOUNT_DIRS: Readonly<Record<string, readonly [string, string]>> = {
  dsh: [ACCOUNT_ENV[0], ".dsh"],
  codex: [CODEX_ACCOUNT_ENV[0], ".codex"],
};

/** Where OpenCode has a person's settings and plugins, its login, and the packages it loads. */
const openCodeDirs = (of: (name: string) => string | undefined): string[] =>
  Object.entries({
    XDG_CONFIG_HOME: ".config",
    XDG_DATA_HOME: ".local/share",
    XDG_STATE_HOME: ".local/state",
    XDG_CACHE_HOME: ".cache",
  }).map(([name, dir]) => join(of(name) || join(of("HOME") || homedir(), dir), "opencode"));

/** What a seat's sandbox may not write (4.8), on this computer. */
export const guardedBy = (home: string, env: NodeJS.ProcessEnv = process.env): Guarded => ({
  own: ownPaths(home),
  env,
  hostExe: (host) => currentHosts(home)[host]?.exe ?? null,
  // As written, not its real path: a link the session can turn counts.
  accountDir: (host, seat) => {
    if (host === OPENCODE) return openCodeDirs((name) => seat[name] || env[name]);
    const known = ACCOUNT_DIRS[host];
    if (known === undefined) return null;
    const [variable, name] = known;
    return seat[variable] || join(seat["HOME"] || env["HOME"] || homedir(), name);
  },
});

/** The temporary directories an instance of this start has, which such a sandbox writes too. */
function tempDirs(start: SeatStart, { env, tmp = "/tmp" }: Guarded): string[] {
  const of = (k: string) =>
    start.env?.[k] ??
    (k === "TMPDIR" || (start.env_pass ?? []).includes(k) ? env[k] : undefined) ??
    "";
  return [tmp, ...["TMPDIR", "TMP", "TEMP"].map(of).filter((d) => d !== "")];
}

/** The host's program such a seat runs, as its adapter finds it; null when it is not found. */
function hostProgram(
  host: string,
  start: SeatStart,
  o: Guarded,
  writable: readonly string[],
): string | null {
  const [argv0 = host] = start.argv;
  if (argv0.includes("/")) return resolve(start.cwd, argv0);
  const recorded = argv0 === host ? o.hostExe(host) : null;
  if (recorded !== null) return recorded;
  // Its PATH holds nothing its session can write (4.11, writable.ts).
  const path = start.env?.["PATH"] ?? o.env["PATH"] ?? "";
  for (const dir of path.split(delimiter)) {
    if (!isAbsolute(dir) || throughWritable(dir, writable)) continue;
    if (existsSync(join(dir, argv0))) return join(dir, argv0);
  }
  return null;
}

/**
 * The home directory, when it can write all of that: hosts' settings and hooks are there, and what
 * a shell runs when it starts. Working somewhere in it is no matter.
 */
function homeDir(start: SeatStart, o: Guarded, writable: readonly string[]) {
  const homes = [o.env["HOME"] || homedir(), ...(start.env?.["HOME"] ? [start.env["HOME"]] : [])];
  const path = homes.find((h) => throughWritable(h, writable));
  return path === undefined ? undefined : { what: "your home directory", path };
}

/** The host's program such a seat runs, or the Node.js beside it, when it can write that. */
function ofHost(host: string, start: SeatStart, o: Guarded, writable: readonly string[]) {
  const program = hostProgram(host, start, o, writable);
  if (program === null) return undefined;
  if (throughWritable(program, writable)) return { what: `the ${host} it runs`, path: program };
  // First on its PATH, for a program that is a script (adapters/host-command.ts).
  const node = join(dirname(program), "node");
  return existsSync(node) && throughWritable(node, writable)
    ? { what: `the Node.js beside the ${host} it runs`, path: node }
    : undefined;
}

/**
 * Its account directory, or what is in it by a link, when it can write that: the host loads its
 * settings and plugins from there, outside the sandbox. Not a worktree the host keeps in there.
 */
function inAccount(host: string, start: SeatStart, o: Guarded, writable: readonly string[]) {
  const passed = (start.env_pass ?? []).flatMap((k) => (o.env[k] ? [[k, o.env[k]]] : []));
  const named = o.accountDir?.(host, { ...Object.fromEntries(passed), ...start.env }) ?? null;
  for (const dir of [named ?? []].flat()) {
    // A relative one is from where the host runs.
    const hit = inOneOf(resolve(start.cwd, dir), start, writable);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

function inOneOf(dir: string, start: SeatStart, writable: readonly string[]) {
  const what = "its account directory";
  const inIt = throughWritable(start.cwd, [dir]) && !inWorktree(start.cwd, dir);
  if (inIt || throughWritable(dir, writable)) return { what, path: dir };
  const linked = names(dir).find((name) => throughWritable(join(dir, name), writable));
  return linked === undefined
    ? undefined
    : { what: `what ${what} has by a link`, path: join(dir, linked) };
}

/**
 * Whether `cwd` is really in the account directory's own `worktrees/`: not by the way it is written
 * or a link there, which leads on to the rest of the account directory.
 */
function inWorktree(cwd: string, dir: string): boolean {
  try {
    const within = relative(join(realpathSync.native(dir), "worktrees"), realpathSync.native(cwd));
    return within !== "" && within.split(sep)[0] !== ".." && !isAbsolute(within);
  } catch {
    return false;
  }
}

function names(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * Why a seat of `host`, which has these facts, is not started as `start` says; null when it may
 * be. Not when its working directory is in one of batolin's own or in its account directory, nor
 * when it can write (its working directory or a temporary one holds it) one of batolin's, the
 * whole home directory, the host's program, the Node.js beside that, or its account directory.
 */
export function sandboxCovers(
  host: string,
  facts: SandboxFacts | undefined,
  start: SeatStart,
  o: Guarded,
): string | null {
  const runsIn = writingSandbox(facts, start.permission_mode);
  if (runsIn === null) return null;
  const sandbox = isSandbox(facts, runsIn);
  const writable = [start.cwd, ...(sandbox ? tempDirs(start, o) : [])];
  const hit =
    o.own.find(
      ({ path }) => throughWritable(path, writable) || throughWritable(start.cwd, [path]),
    ) ??
    homeDir(start, o, writable) ??
    ofHost(host, start, o, writable) ??
    inAccount(host, start, o, writable);
  if (hit === undefined) return null;
  // The remedy first: a state object keeps 256 characters of it.
  const why = `give it another working directory, or a read-only mode if it changes no files: from ${start.cwd} ${sandbox ? "its sandbox" : "its mode"} (${runsIn}) could write ${hit.what}, ${hit.path}`;
  const elsewhere =
    start.permission_mode === null &&
    MODE_VARIABLES.some((k) => start.env?.[k] || start.env_pass?.includes(k));
  return elsewhere
    ? `${why}. start.permission_mode is not set, so batolin takes this seat as ${runsIn}. If it runs in another mode, write that mode as start.permission_mode`
    : why;
}
