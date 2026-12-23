// The directories a session with a sandbox can write (its working directory and the temporary
// ones), and which paths lead through them. What starts such a session looks its programs up by
// PATH, so a seat's PATH does not name one of these (4.11).

import { lstatSync, readlinkSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, parse, resolve, sep } from "node:path";
import { onPath } from "../path-lookup.ts";

/** Links followed at most, as the system does. */
const LINKS_MAX = 40;

/** What a directory or file is, whatever path leads to it; null when nothing is there. */
function identity(path: string): string | null {
  try {
    const { dev, ino } = statSync(path, { bigint: true });
    return `${dev}:${ino}`;
  } catch {
    return null;
  }
}

/**
 * Every place the system passes on the way to `path`: each directory it names, and, where one is a
 * link, each on the way to where that leads.
 */
function passed(path: string): string[] {
  const out: string[] = [];
  // As written: what .. leads to depends on the links before it.
  const words = (p: string) => p.split(sep).filter((w) => w !== "" && w !== ".");
  const from = isAbsolute(path) ? path : resolve(path);
  const todo = words(from);
  let at = parse(from).root;
  for (let links = 0; todo.length > 0; ) {
    const word = todo.shift() as string;
    if (word === "..") {
      at = dirname(at);
      continue;
    }
    const next = join(at, word);
    out.push(next);
    let target: string | null = null;
    try {
      if (lstatSync(next).isSymbolicLink()) target = readlinkSync(next);
    } catch {
      // Not there (yet): the rest is as it is written.
    }
    if (target === null || ++links > LINKS_MAX) {
      at = next;
      continue;
    }
    if (isAbsolute(target)) at = parse(target).root;
    todo.unshift(...words(target));
  }
  return out;
}

/**
 * Whether what `path` leads to can be changed by who can write in `roots`: it is in one of them, or
 * the way to it leads through one. The directories themselves are compared, so that another
 * spelling of one (capitals on macOS, a link) is the same.
 */
export function throughWritable(path: string, roots: readonly string[]): boolean {
  // One not made yet (a temporary directory the session may make) by its path.
  const which = (p: string) => identity(p) ?? p;
  const writable = new Set(roots.map((r) => which(passed(r).at(-1) ?? r)));
  return passed(path).some((p) => writable.has(which(p)));
}

/** What a seat is started with, as far as it matters here. */
export interface SeatStart {
  argv: readonly string[];
  cwd: string;
  permission_mode: string | null;
}

/**
 * Whether a host's permission mode is a sandbox that writes: dsh's `workspace-write`, which is
 * also its own when none is named. Not a mode without a sandbox, which keeps nothing from a
 * session anyway, nor one that writes nothing.
 */
export function sandboxWrites(host: string, mode: string | null): boolean {
  return host === "dsh" && (mode === null || mode === "workspace-write");
}

/** Used when no entry is left: an empty PATH is the working directory to some. */
const SYSTEM_PATH = ["/usr/bin", "/bin"].join(delimiter);

/** PATH without the entries `keep` refuses; `dropped`: those, as written. */
function filtered(path: string, keep: (entry: string) => boolean) {
  const kept: string[] = [];
  const dropped: string[] = [];
  for (const entry of path.split(delimiter)) (keep(entry) ? kept : dropped).push(entry);
  return { path: kept.length === 0 ? SYSTEM_PATH : kept.join(delimiter), dropped };
}

/** PATH without the entries that depend on where it is looked up from: empty and relative ones. */
export function absolutePath(path: string): string {
  return filtered(path, isAbsolute).path;
}

/** Said after the entries left out when the seat no longer finds batolin: it cannot answer. */
export const NO_BATOLIN = "batolin itself is not found on what is left";

/**
 * The environment a seat is started with. When its sandbox writes, without the PATH entries that
 * lead to where it does (its working directory, the temporary directories) and without empty and
 * relative ones; any other's is as it was. When batolin is not found on what is left, the
 * directory of its fixed entry (`entryDir`) comes last, unless the session can write there too.
 *
 * The host's own program is run where it is, also when the session can write there: that is not
 * for PATH to settle.
 *
 * `left`: the entries left out, as recorded; empty for none. `hostExe`: the host's executable
 * batolin start found, whose directory comes first when the seat runs the host by its bare name
 * (adapters/host-command.ts).
 */
export function seatEnv(
  host: string,
  start: SeatStart,
  env: Record<string, string>,
  o: { entryDir: string; hostExe: string | null /** /tmp but in a test. */; tmp?: string },
): { env: Record<string, string>; left: string } {
  const written = env["PATH"];
  if (written === undefined || !sandboxWrites(host, start.permission_mode)) {
    return { env, left: "" };
  }
  const temp = ["TMPDIR", "TMP", "TEMP"].flatMap((k) => (env[k] ? [env[k]] : []));
  const roots = [start.cwd, o.tmp ?? "/tmp", ...temp];
  const kept = filtered(written, (e) => isAbsolute(e) && !throughWritable(e, roots));
  if (kept.dropped.length === 0) return { env, left: "" };
  const beside = o.hostExe !== null && start.argv[0] === host ? [dirname(o.hostExe)] : [];
  const finds = (path: string) => onPath("batolin", [...beside, path].join(delimiter));
  let { path } = kept;
  // One with a colon in it would be two entries, the second a relative one.
  const usable = !o.entryDir.includes(delimiter) && !throughWritable(o.entryDir, roots);
  if (!finds(path) && usable) path += `${delimiter}${o.entryDir}`;
  const entries = kept.dropped.map((e) => (e === "" ? "(an empty entry)" : e)).join(", ");
  return {
    env: { ...env, PATH: path },
    left: finds(path) ? entries : `${entries}; ${NO_BATOLIN}`,
  };
}
