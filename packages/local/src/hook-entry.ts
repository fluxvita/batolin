// The fixed hook entry `<data directory>/bin/batolin` (4.13): a short shell script batolin writes
// that sets BATOLIN_HOME to its data directory and runs one particular Node.js and batolin's
// entry file by their absolute paths. The hooks in a person's settings run it, so they need no
// reinstalling when Node.js changes or batolin is upgraded: the local process points it at the
// Node.js and entry file running itself every time it starts (and `batolin start` before it
// restarts an older local process).
//
// Before pointing it somewhere, the two files and every directory above them are checked: owned
// by this user or root, not writable by group or other, but for macOS's group admin, whose members
// can change any file with sudo (Homebrew's directories are so). When that does not hold, an entry
// that is there is left as it is, unless what it runs is gone, and a first one is written anyway (or
// the hooks could not run at all);
// either way it is recorded (degraded hook_entry_unsafe). The check is a guardrail: within one
// operating-system user whoever can write those paths can change other things too (8.1 premise
// 1); it keeps out paths other users can write.

import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { type Language, ours } from "./cli/words/catalogue.ts";
import { doctorWords } from "./cli/words/doctor.ts";
import { sharedWords } from "./cli/words/shared.ts";
import { checkOwnDir, openOwnFile, readOwnFile } from "./files.ts";
import { VERSION } from "./version.ts";

/** The command line's entry file next to this module: main.ts from source, main.js when built. */
export const CLI_ENTRY = fileURLToPath(
  new URL(`./cli/main${import.meta.url.endsWith(".ts") ? ".ts" : ".js"}`, import.meta.url),
);

/** Where the fixed entry of data directory `home` is. */
export function hookEntryPath(home: string): string {
  return join(home, "bin", "batolin");
}

/** One argument for a POSIX shell, always in single quotes (a quote as `'\''`). */
export function singleQuote(arg: string): string {
  return `'${arg.replaceAll("'", `'\\''`)}'`;
}

const MARKER = "# batolin hook entry: written by batolin's local process (4.13); do not edit";

/** The entry's text: BATOLIN_HOME set to `home`, then `node main "$@"`. */
export function hookEntryScript(home: string, target: { node: string; main: string }): string {
  return [
    "#!/bin/sh",
    MARKER,
    `BATOLIN_HOME=${singleQuote(home)}`,
    "export BATOLIN_HOME",
    `exec ${singleQuote(target.node)} ${singleQuote(target.main)} "$@"`,
    "",
  ].join("\n");
}

/** A path with its directory resolved to its real path and its file name kept (4.13). */
export function realDirPath(path: string): string {
  return join(realpathSync(dirname(path)), basename(path));
}

/** A path that others may change what the entry runs through, or that is not there: which, and how. */
export type Unsafe = { path: string } & (
  | { how: "gone" }
  | { how: "owned"; uid: string }
  | { how: "writable"; mode: string }
);

/** Why, in words. */
export function unsafeText(u: Unsafe, language: Language): string {
  const say = sharedWords(language);
  switch (u.how) {
    case "gone":
      return say("path_gone", { path: u.path });
    case "owned":
      return say("path_owned", { path: u.path, uid: u.uid });
    case "writable":
      return say("path_writable", { path: u.path, mode: u.mode });
  }
}

/** The group admin of macOS, by its number: a name could be given to another. */
const MACOS_ADMIN = 80;

/**
 * Whether someone else than the owner and root may write what has this mode and group. macOS's
 * group admin alone does not count: its members can write anywhere with sudo as it is.
 */
export function othersMayWrite(
  { mode, gid }: { mode: number; gid: number },
  platform: NodeJS.Platform = process.platform,
): boolean {
  if ((mode & 0o002) !== 0) return true;
  return (mode & 0o020) !== 0 && !(platform === "darwin" && gid === MACOS_ADMIN);
}

/**
 * The first path, of `file` and every directory above it, not owned by `euid` or root or
 * that others may write (othersMayWrite), with why; null when all hold. A file that is not there fails.
 * When `file` is a symbolic link, the directories of what it points at are checked as well: the
 * entry runs that file.
 */
export function unsafePath(file: string, euid: number = process.geteuid?.() ?? -1): Unsafe | null {
  const walked = unsafeWalk(file, euid);
  if (walked !== null) return walked;
  let real: string;
  try {
    real = realpathSync(file);
  } catch {
    return { path: file, how: "gone" };
  }
  return real === file ? null : unsafeWalk(real, euid);
}

/** unsafePath along `file`'s own path, as it is written. */
function unsafeWalk(file: string, euid: number): Unsafe | null {
  let path = file;
  for (;;) {
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(path);
    } catch {
      return { path, how: "gone" };
    }
    if (st.uid !== euid && st.uid !== 0) return { path, how: "owned", uid: String(st.uid) };
    if (othersMayWrite(st)) {
      return { path, how: "writable", mode: (st.mode & 0o777).toString(8) };
    }
    const up = dirname(path);
    if (up === path) return null;
    path = up;
  }
}

/** Whether `path` is a fixed hook entry (of any data directory): batolin's marker is in it. */
export function isHookEntryFile(path: string): boolean {
  try {
    return readFileSync(path, "utf8").split("\n").includes(MARKER);
  } catch {
    return false;
  }
}

/** What the entry runs, read back from it; null when it is not there or not batolin's. */
export function readHookEntry(home: string): { node: string; main: string } | null {
  let text: string | null;
  try {
    text = readOwnFile(hookEntryPath(home));
  } catch {
    return null;
  }
  if (text === null || !text.includes(MARKER)) return null;
  // The last line, read from the whole text: a path may hold a line break.
  const m = /\nexec '((?:[^']|'\\'')*)' '((?:[^']|'\\'')*)' "\$@"\n$/.exec(text);
  if (m === null) return null;
  const un = (s: string) => s.replaceAll(`'\\''`, "'");
  return { node: un(m[1] as string), main: un(m[2] as string) };
}

/** Whether nothing is at `path`; one that cannot be looked at is taken to be there. */
function isGone(path: string): boolean {
  try {
    statSync(path);
    return false;
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}

export interface EntryWritten {
  /** The entry was written now (it was not there, or pointed elsewhere). */
  written: boolean;
  /** Why the target's paths did not pass the check (degraded hook_entry_unsafe), or null. */
  unsafe: Unsafe | null;
}

/**
 * Points the entry of data directory `home` at `target` (real paths are taken here): written only
 * when its text changes, through a temporary file renamed over; `bin/` made and checked as the
 * data directory's own (4.2). A target that fails the check keeps an existing entry as it is,
 * and is written only when there is none yet, or when what that one runs is gone: its hooks cannot
 * run at all, as with none.
 */
export function writeHookEntry(
  home: string,
  target: { node: string; main: string },
  euid: number = process.geteuid?.() ?? -1,
  check: (path: string) => Unsafe | null = (path) => unsafePath(path, euid),
): EntryWritten {
  const real = { node: realDirPath(target.node), main: realDirPath(target.main) };
  const unsafe = check(real.node) ?? check(real.main);
  const bin = join(home, "bin");
  if (!checkOwnDir(bin, euid)) {
    mkdirSync(bin, { mode: 0o700 });
    chmodSync(bin, 0o700);
    checkOwnDir(bin, euid);
  }
  const path = hookEntryPath(home);
  const now = readOwnFile(path);
  if (unsafe !== null && now !== null) {
    const old = readHookEntry(home);
    const broken = old !== null && (isGone(old.node) || isGone(old.main));
    if (!broken || !existsSync(real.node) || !existsSync(real.main)) {
      return { written: false, unsafe };
    }
  }
  const text = hookEntryScript(home, real);
  if (now === text) return { written: false, unsafe };
  const tmp = join(bin, `.batolin.${process.pid}.tmp`);
  try {
    unlinkSync(tmp);
  } catch {
    // Not there.
  }
  const fd = openOwnFile(
    tmp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    0o700,
    euid,
  );
  try {
    writeSync(fd, text);
    fchmodSync(fd, 0o700);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
  return { written: true, unsafe };
}

/** Whether `path` is in a temporary directory or a package runner's cache (npx, pnpm dlx). */
export function inTemporaryPlace(path: string): boolean {
  const temps = new Set<string>(["/tmp", "/private/tmp", "/var/tmp", "/private/var/tmp"]);
  for (const t of [tmpdir()]) {
    temps.add(t);
    try {
      temps.add(realpathSync(t));
    } catch {
      // Not there.
    }
  }
  if ([...temps].some((t) => path === t || path.startsWith(`${t}${sep}`))) return true;
  const parts = path.split(sep);
  return parts.includes("_npx") || /[\\/]dlx[\\/-]/.test(path) || parts.includes(".npx");
}

/** The version of the batolin package `main` belongs to (its package.json), or null. */
export function packageVersion(main: string): string | null {
  let dir = dirname(main);
  for (;;) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
        name?: unknown;
        version?: unknown;
      };
      if (pkg.name === "@fluxvita/batolin" && typeof pkg.version === "string") return pkg.version;
    } catch {
      // No package.json here, or not one that reads.
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/**
 * What is wrong with the entry of `home` (4.13 doctor), each with what to do: not there; its
 * Node.js or entry file gone; in a temporary place; another version than this command line's;
 * paths that fail the ownership check. Empty when all is well.
 */
export function hookEntryProblems(
  language: Language,
  home: string,
  euid: number = process.geteuid?.() ?? -1,
): string[] {
  const say = doctorWords(language);
  const path = hookEntryPath(home);
  // What is at the entry's path: a link, not a regular file, or more than one name cannot be
  // replaced by batolin start either, while the hooks still run it through sh.
  let st: ReturnType<typeof lstatSync> | null = null;
  try {
    st = lstatSync(path);
  } catch {
    // Not there.
  }
  if (st !== null) {
    const wrong = st.isSymbolicLink()
      ? say("entry_link", { path })
      : !st.isFile()
        ? say("entry_not_file", { path })
        : st.nlink !== 1
          ? say("entry_links", { path, n: st.nlink })
          : st.uid !== euid
            ? say("entry_owner", { path, uid: String(st.uid) })
            : null;
    if (wrong !== null) return [wrong];
  }
  const target = readHookEntry(home);
  if (target === null) {
    return [say(st !== null ? "entry_not_ours" : "entry_none", { path })];
  }
  const found: string[] = [];
  for (const [what, file] of [
    ["Node.js", target.node],
    [ours(say("entry_file")), target.main],
  ] as const) {
    try {
      statSync(file);
    } catch {
      found.push(say("entry_gone", { what, file }));
      continue;
    }
    if (inTemporaryPlace(file)) {
      found.push(say("entry_temporary", { what, file }));
    }
  }
  const version = packageVersion(target.main);
  if (version !== null && version !== VERSION) {
    found.push(say("entry_version", { was: version, version: VERSION }));
  }
  const unsafe = unsafePath(target.node, euid) ?? unsafePath(target.main, euid);
  if (unsafe !== null) {
    found.push(say("entry_unsafe", { why: ours(unsafeText(unsafe, language)) }));
  }
  return found;
}
