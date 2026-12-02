import { lstatSync, unlinkSync } from "node:fs";
import { createConnection } from "node:net";
import { checkOwnSocket, createOwnFile, readOwnFile } from "../files.ts";
import type { Paths } from "../home.ts";

// One local process per data directory. `local.pid` is the lock: it is created exclusively
// (O_CREAT | O_EXCL, never through a symbolic link) before the log is written, the socket is unlinked or any state is opened, so a second process never
// touches either while another one starts or runs. A stale lock is removed only by the holder
// of `local.pid.takeover`, after judging it stale again, so a live lock is never moved.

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

async function lockIsStale(paths: Paths, content: string): Promise<boolean> {
  const age = ageOf(paths.pid);
  if (age === null) return false; // gone meanwhile: just try again
  const pid = Number.parseInt(content, 10);
  if (!Number.isInteger(pid) || pid <= 0) return age > LOCK_STALE_MS;
  if (!processAlive(pid)) return true;
  // Alive: a local process that is running (socket answers) or still starting (recent file).
  return age > LOCK_STALE_MS && !(await socketAlive(paths.socket));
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
function createOurs(target: string): boolean {
  return createOwnFile(target, `${process.pid}\n`);
}

/** Takes the single-instance lock; false if another local process holds it. */
export async function acquireLock(paths: Paths): Promise<boolean> {
  const takeover = `${paths.pid}.takeover`;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (createOurs(paths.pid)) return true;
    const judged = readPid(paths.pid);
    if (judged === null) continue;
    if (!(await lockIsStale(paths, judged))) return false;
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
      const current = readPid(paths.pid);
      if (current !== null) {
        if (!(await lockIsStale(paths, current))) return false;
        tryUnlink(paths.pid);
      }
      return createOurs(paths.pid);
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
  const content = readPid(paths.pid);
  if (content === null) return null;
  const pid = Number.parseInt(content, 10);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  return (await lockIsStale(paths, content)) ? null : pid;
}

/** Removes the lock if it is still ours. */
export function releaseLock(paths: Paths): void {
  try {
    if (readPid(paths.pid)?.trim() === String(process.pid)) unlinkSync(paths.pid);
  } catch {
    // Already gone.
  }
}
