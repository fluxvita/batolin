import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  type Stats,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { UnsafeHomeError } from "./home.ts";

// Opening files inside the data directory (specification 4.2): never through a symbolic link,
// and only files owned by the effective user with a single hard link. That keeps out anything
// placed in the directory before it was created, or by someone else at some earlier time.
// Every file batolin opens in the data directory goes through these helpers.

/** A file in the data directory fails the open check. */
export class UnsafeFileError extends UnsafeHomeError {}

/** The open check's failure for a file with more than one hard link, or with none left. */
export class HardLinkedError extends UnsafeFileError {}

type StatFd = (fd: number) => Stats;

const { O_APPEND, O_CREAT, O_EXCL, O_NOFOLLOW, O_NONBLOCK, O_RDONLY, O_WRONLY } = constants;

/**
 * Opens `path` without following a symbolic link and checks what was opened: a regular file
 * owned by `euid`, with one hard link. Returns the descriptor; throws UnsafeFileError (after
 * closing it) otherwise. Errors from open itself (ENOENT, EEXIST, ...) pass through, except a
 * symbolic link, which is reported as UnsafeFileError.
 *
 * Opened with O_NONBLOCK: a FIFO left at `path` would otherwise block the open (and with it
 * the whole event loop) until someone opens its other end. Non-blocking, the open returns at
 * once (or fails with ENXIO for writing with no reader) and the FIFO is refused as not a
 * regular file. The flag changes nothing for regular files.
 *
 * `links`: the numbers of hard links taken, for readOwnFile. `stat` is replaceable for tests.
 */
export function openOwnFile(
  path: string,
  flags: number,
  mode = 0o600,
  euid: number = process.geteuid?.() ?? -1,
  { links = [1], stat = fstatSync }: { links?: readonly number[]; stat?: StatFd } = {},
): number {
  let fd: number;
  try {
    fd = openSync(path, flags | O_NOFOLLOW | O_NONBLOCK, mode);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ELOOP") {
      throw new UnsafeFileError(`${path} is a symbolic link; refusing to open it`);
    }
    if (code === "ENXIO") throw new UnsafeFileError(`${path} is not a regular file`);
    throw err;
  }
  try {
    const st = stat(fd);
    if (!st.isFile()) throw new UnsafeFileError(`${path} is not a regular file`);
    if (st.uid !== euid) {
      throw new UnsafeFileError(`${path} is owned by uid ${st.uid}, not by uid ${euid}`);
    }
    if (!links.includes(st.nlink)) {
      throw new HardLinkedError(`${path} has ${st.nlink} hard links; expected 1`);
    }
  } catch (err) {
    closeSync(fd);
    throw err;
  }
  return fd;
}

/** How many times, and how far apart, a read is tried again over a second hard link, or none. */
const LINKED_TRIES = 5;
const LINKED_WAIT_MS = 5;

/**
 * Contents of an existing own file; null if it does not exist. A file put in place by linking
 * a temporary one (created whole, never seen half written) has two links until the temporary
 * name goes: a read then is tried again a few times before it is refused.
 *
 * One with no link left is being removed or replaced this moment (Linux opens it by its name until
 * that is done): tried again too, for what comes after it. If it still is there, what it holds is
 * given, as a read just before would have: it has no other name somebody else could hold, and to
 * say it does not exist may be wrong, and have a key made anew.
 */
export function readOwnFile(path: string, stat: StatFd = fstatSync): string | null {
  let fd: number;
  for (let tries = 1; ; tries++) {
    try {
      const links = tries < LINKED_TRIES ? [1] : [0, 1];
      fd = openOwnFile(path, O_RDONLY, undefined, undefined, { links, stat });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      if (!(err instanceof HardLinkedError) || tries >= LINKED_TRIES) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LINKED_WAIT_MS);
    }
  }
  try {
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** Creates `path` (which must not exist) holding `data`; false if it already exists. */
export function createOwnFile(path: string, data: string): boolean {
  let fd: number;
  try {
    fd = openOwnFile(path, O_WRONLY | O_CREAT | O_EXCL);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
  try {
    writeSync(fd, data);
  } finally {
    closeSync(fd);
  }
  return true;
}

/** Appends `data` to `path`, creating it if needed. */
export function appendOwnFile(path: string, data: string): void {
  const fd = openOwnFile(path, O_WRONLY | O_CREAT | O_APPEND);
  try {
    writeSync(fd, data);
  } finally {
    closeSync(fd);
  }
}

/**
 * Checks the socket at `path` before anything connects to it: it must be a socket (not a
 * symbolic link), owned by `euid`, with one link. A directory that passes its check can still
 * hold a socket or link someone else left there while it was looser. Returns false if there is
 * nothing usable at `path` (nothing, or a socket with no link left); throws UnsafeFileError if
 * what is there is not ours. `lstat` is replaceable for tests.
 */
export function checkOwnSocket(
  path: string,
  euid: number = process.geteuid?.() ?? -1,
  lstat: (path: string) => Stats = lstatSync,
): boolean {
  let st: Stats;
  try {
    st = lstat(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
  if (st.isSymbolicLink()) {
    throw new UnsafeFileError(`${path} is a symbolic link, not a socket; refusing to connect`);
  }
  if (!st.isSocket()) throw new UnsafeFileError(`${path} is not a socket; refusing to connect`);
  if (st.uid !== euid) {
    throw new UnsafeFileError(
      `${path} is owned by uid ${st.uid}, not by uid ${euid}; refusing to connect`,
    );
  }
  // No link left: the socket is being removed or renamed into place (a local process starting
  // or stopping). Nothing can connect to it, so it is "nothing usable here yet", like ENOENT:
  // the caller retries or reports not running. More than one link is refused as before.
  if (st.nlink === 0) return false;
  if (st.nlink !== 1) {
    throw new UnsafeFileError(`${path} has ${st.nlink} hard links; refusing to connect`);
  }
  return true;
}

/**
 * Checks a directory inside the data directory before files in it are opened: not a symbolic
 * link, a directory, owned by `euid`, not writable by group or other. The data directory's own
 * check (4.2) covers the path down to it; this covers the one level below. Returns false if there
 * is nothing at `path`; throws UnsafeFileError otherwise.
 */
export function checkOwnDir(path: string, euid: number = process.geteuid?.() ?? -1): boolean {
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
  if (st.isSymbolicLink()) throw new UnsafeFileError(`${path} is a symbolic link, not a directory`);
  if (!st.isDirectory()) throw new UnsafeFileError(`${path} is not a directory`);
  if (st.uid !== euid)
    throw new UnsafeFileError(`${path} is owned by uid ${st.uid}, not by uid ${euid}`);
  if ((st.mode & 0o022) !== 0) {
    throw new UnsafeFileError(
      `${path} is writable by group or other (mode ${(st.mode & 0o777).toString(8)})`,
    );
  }
  return true;
}

/** The name of a temporary file replaceOwnFile makes for `name`. */
export function tempName(name: string): string {
  return `.${name}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
}

/** Whether `entry` is a temporary file replaceOwnFile makes for `name`. */
export function isReplaceTemp(name: string, entry: string): boolean {
  const prefix = `.${name}.`;
  if (!entry.startsWith(prefix) || !entry.endsWith(".tmp")) return false;
  return /^\d+\.[0-9a-f]{12}$/.test(entry.slice(prefix.length, -".tmp".length));
}

/** Flushes a directory's entries to disk, where the platform allows it. */
export function syncDirectory(path: string): void {
  try {
    const fd = openSync(path, O_RDONLY);
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Not supported for directories here; a rename is still atomic.
  }
}

/**
 * Replaces `dir/name` with `data` atomically. `dir` must already be checked by the caller. The
 * data goes into a new file of our own (O_EXCL, no link followed), is flushed to disk, read back
 * through the open checks and renamed over the target, so the target is never seen half-written.
 * Whatever was at the target (a link, a second hard link, a FIFO) is replaced: rename replaces
 * the directory entry and never writes through it. The result is read back once more. Throws
 * UnsafeFileError if anything does not hold.
 */
export function replaceOwnFile(dir: string, name: string, data: string): void {
  const tmp = join(dir, tempName(name));
  const target = join(dir, name);
  try {
    const fd = openOwnFile(tmp, O_WRONLY | O_CREAT | O_EXCL);
    try {
      writeSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (readOwnFile(tmp) !== data)
      throw new UnsafeFileError(`${tmp} does not hold what was written`);
    renameSync(tmp, target);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // Not there.
    }
    throw err;
  }
  syncDirectory(dir);
  if (readOwnFile(target) !== data) {
    throw new UnsafeFileError(`${target} does not hold what was written after the rename`);
  }
}

/**
 * Removes temporary files replaceOwnFile left for `name` in `dir` when it was interrupted: only
 * names it makes, only regular files owned by this user. `dir` must already be checked. Returns
 * how many were removed.
 */
export function sweepReplaceTemps(dir: string, name: string): number {
  const euid = process.geteuid?.() ?? -1;
  let removed = 0;
  for (const entry of readdirSync(dir)) {
    if (!isReplaceTemp(name, entry)) continue;
    const path = join(dir, entry);
    try {
      const st = lstatSync(path);
      if (!st.isFile() || st.uid !== euid) continue;
      unlinkSync(path);
      removed++;
    } catch {
      // Gone meanwhile.
    }
  }
  return removed;
}
