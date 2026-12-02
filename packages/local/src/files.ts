import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  writeSync,
} from "node:fs";
import { UnsafeHomeError } from "./home.ts";

// Opening files inside the data directory (specification 4.2): never through a symbolic link,
// and only files owned by the effective user with a single hard link. That keeps out anything
// placed in the directory before it was created, or by someone else at some earlier time.
// Every file batolin opens in the data directory goes through these helpers.

/** A file in the data directory fails the open check. */
export class UnsafeFileError extends UnsafeHomeError {}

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
 */
export function openOwnFile(
  path: string,
  flags: number,
  mode = 0o600,
  euid: number = process.geteuid?.() ?? -1,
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
    const st = fstatSync(fd);
    if (!st.isFile()) throw new UnsafeFileError(`${path} is not a regular file`);
    if (st.uid !== euid) {
      throw new UnsafeFileError(`${path} is owned by uid ${st.uid}, not by uid ${euid}`);
    }
    if (st.nlink !== 1) {
      throw new UnsafeFileError(`${path} has ${st.nlink} hard links; expected 1`);
    }
  } catch (err) {
    closeSync(fd);
    throw err;
  }
  return fd;
}

/** Contents of an existing own file; null if it does not exist. */
export function readOwnFile(path: string): string | null {
  let fd: number;
  try {
    fd = openOwnFile(path, O_RDONLY);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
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
 * nothing at `path`; throws UnsafeFileError if what is there is not ours.
 */
export function checkOwnSocket(path: string, euid: number = process.geteuid?.() ?? -1): boolean {
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(path);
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
  if (st.nlink !== 1) {
    throw new UnsafeFileError(`${path} has ${st.nlink} hard links; refusing to connect`);
  }
  return true;
}
