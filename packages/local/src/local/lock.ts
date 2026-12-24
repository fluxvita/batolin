import { lstatSync, unlinkSync } from "node:fs";
import { createConnection } from "node:net";
import { checkOwnSocket, createOwnFile, readOwnFile } from "../files.ts";
import type { Paths } from "../home.ts";

// One local process per data directory. `local.pid` is the lock: it is created exclusively
// (O_CREAT | O_EXCL, never through a symbolic link) before the log is written, the socket is
// unlinked or any state is opened, so a second process never touches either while another one
// starts or runs. A stale lock is removed only by the holder of `local.pid.takeover`, after
// judging it stale again, so a live lock is never moved. The same lock, with another way to
// tell whether its holder answers, keeps one cloud process per cloud data directory.

/** A pid file this old whose process lives but whose socket is silent names a reused pid. */
const LOCK_STALE_MS = 30_000;
/**
 * The takeover mutex is held for microseconds. It is cleared when its holder (the pid it
 * holds) is gone; a holder still alive after this long is taken to be wedged. An unreadable
 * mutex is cleared after TAKEOVER_UNREADABLE_MS.
 */
const TAKEOVER_STALE_MS = 60_000;
const TAKEOVER_UNREADABLE_MS = 5_000;

export function tryUnlink(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone.
  }
}

/**
 * Resolves true if something answers on the socket. Throws UnsafeFileError, without
 * connecting, if what is at `path` is not a socket of ours: a foreign socket is never taken
 * for another local process.
 */
export function socketAlive(path: string): Promise<boolean> {
  if (!checkOwnSocket(path)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const s = createConnection(path);
    s.once("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.once("error", () => resolve(false));
  });
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * The lock's contents; null if it does not exist. Throws UnsafeFileError if it is not a plain
 * file of ours with one link. A lock just created may still be empty: it then counts as
 * unreadable, which is stale only after a while (LOCK_STALE_MS, TAKEOVER_UNREADABLE_MS).
 */
function readPid(path: string): string | null {
  return readOwnFile(path);
}

function ageOf(path: string): number | null {
  try {
    return Date.now() - lstatSync(path).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * A pid lock: the file, and whether the process holding it, whose pid the lock names, answers
 * (the local process: its socket; the cloud process: its health check at the address it
 * recorded). A lock whose process lives but does not answer long after the lock was written
 * names a reused pid.
 */
export interface PidLock {
  path: string;
  answers: (pid: number) => Promise<boolean>;
  /** A second line for the lock, after the pid: when this process started (hub/lan/holder.ts). */
  start?: string;
}

function localLock(paths: Paths): PidLock {
  return { path: paths.pid, answers: () => socketAlive(paths.socket) };
}

async function lockIsStale(lock: PidLock, content: string): Promise<boolean> {
  const age = ageOf(lock.path);
  if (age === null) return false; // gone meanwhile: just try again
  const pid = Number.parseInt(content, 10);
  if (!Number.isInteger(pid) || pid <= 0) return age > LOCK_STALE_MS;
  if (!processAlive(pid)) return true;
  // Alive: a process that is running (it answers) or still starting (recent file).
  return age > LOCK_STALE_MS && !(await lock.answers(pid));
}

function takeoverIsStale(path: string): boolean {
  const age = ageOf(path);
  if (age === null) return false;
  const pid = Number.parseInt(readPid(path) ?? "", 10);
  if (!Number.isInteger(pid) || pid <= 0) return age > TAKEOVER_UNREADABLE_MS;
  return !processAlive(pid) || age > TAKEOVER_STALE_MS;
}

/**
 * Creates `target` exclusively, holding our pid; false if it exists. (agentline linked a
 * private file into place so the pid appeared atomically; that leaves the lock with two hard
 * links for a moment, which the open check refuses. An empty lock is handled as unreadable.)
 */
function createOurs(target: string, start?: string): boolean {
  return createOwnFile(target, `${process.pid}\n${start === undefined ? "" : `${start}\n`}`);
}

/** Takes the single-instance lock; false if another local process holds it. */
export function acquireLock(paths: Paths): Promise<boolean> {
  return acquirePidLock(localLock(paths));
}

/** Takes a pid lock; false if another live process holds it. */
export async function acquirePidLock(lock: PidLock): Promise<boolean> {
  const takeover = `${lock.path}.takeover`;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (createOurs(lock.path, lock.start)) return true;
    const judged = readPid(lock.path);
    if (judged === null) continue;
    if (!(await lockIsStale(lock, judged))) return false;
    if (!createOurs(takeover)) {
      // Another process is taking over right now; clear the mutex only if a crash left it.
      // (Two processes clearing the same crashed mutex at once, one suspended between the
      // check and the unlink, could still remove the other's fresh mutex: accepted, as it
      // needs both a crash and an untimely suspension.)
      if (takeoverIsStale(takeover)) tryUnlink(takeover);
      await new Promise((resolve) => setTimeout(resolve, 20));
      continue;
    }
    try {
      const current = readPid(lock.path);
      if (current !== null) {
        if (!(await lockIsStale(lock, current))) return false;
        tryUnlink(lock.path);
      }
      return createOurs(lock.path, lock.start);
    } finally {
      tryUnlink(takeover);
    }
  }
  return false;
}

/**
 * The pid in the lock while the lock is live by the same rule a starting process applies; null
 * if there is no lock or it is stale (its process is gone, or it is old and nothing answers).
 */
export async function liveLockHolder(paths: Paths): Promise<number | null> {
  const lock = localLock(paths);
  const content = readPid(lock.path);
  if (content === null) return null;
  const pid = Number.parseInt(content, 10);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  return (await lockIsStale(lock, content)) ? null : pid;
}

/** Removes the lock if it is still ours. */
export function releaseLock(paths: Paths): void {
  releasePidLock(paths.pid);
}

/** Removes the pid lock at `path` if it is still ours. */
export function releasePidLock(path: string): void {
  try {
    if (readPid(path)?.split("\n")[0]?.trim() === String(process.pid)) unlinkSync(path);
  } catch {
    // Already gone.
  }
}

/**
 * Removes the pid lock at `path`, judged stale, while it still reads `judged`; under the takeover
 * mutex, so that one a starting process has just taken is never removed.
 */
export function removeStaleLock(path: string, judged: string): void {
  const takeover = `${path}.takeover`;
  // Held: a process is taking the lock over, and settles it itself.
  if (!createOurs(takeover)) return;
  try {
    if (readPid(path) === judged) tryUnlink(path);
  } finally {
    tryUnlink(takeover);
  }
}
