import { lstatSync, mkdirSync, readdirSync, realpathSync, type Stats } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import {
  type AclEntry,
  clearAcl,
  describeEntry,
  grantsOthers,
  grantsOthersModify,
  readAcls,
  SEPARATE_ACLS,
} from "./acl.ts";
import { fileSystemProblem } from "./fstype.ts";

// The data directory. Its default location and the variable that overrides it are kept here
// only; the specification may still rename them.

/** Environment variable that overrides the data directory. */
export const HOME_ENV = "BATOLIN_HOME";
/** Environment variable with the full path of the endpoint (integration convention, 4.14). */
export const SOCKET_ENV = "BATOLIN_SOCKET";
/** Default data directory, relative to the user's home directory. */
export const DEFAULT_HOME_DIR = ".batolin";

/** File name of the socket inside the data directory. */
export const SOCKET_NAME = "batolin.sock";

export interface Paths {
  home: string;
  /** The local protocol endpoint. Always inside `home`, never in a shared directory. */
  socket: string;
  /** Single-instance lock: holds the pid of the local process. */
  pid: string;
  /** Held by a client while it starts the local process. */
  spawnLock: string;
  log: string;
  /** The local store (SQLite). */
  store: string;
}

export function resolveHome(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env[HOME_ENV];
  return resolve(
    fromEnv !== undefined && fromEnv !== "" ? fromEnv : join(homedir(), DEFAULT_HOME_DIR),
  );
}

/**
 * Where a client finds the endpoint (specification 4.14): `BATOLIN_SOCKET`, else
 * `batolin.sock` under `BATOLIN_HOME`, else under the default data directory. `home` is the
 * data directory the endpoint belongs to, or null when BATOLIN_SOCKET names a file other than
 * `batolin.sock`: there is then no data directory to start a local process in.
 */
export function resolveEndpoint(env: NodeJS.ProcessEnv = process.env): {
  socket: string;
  home: string | null;
} {
  const fromEnv = env[SOCKET_ENV];
  if (fromEnv !== undefined && fromEnv !== "") {
    const socket = resolve(fromEnv);
    return { socket, home: basename(socket) === SOCKET_NAME ? dirname(socket) : null };
  }
  const home = resolveHome(env);
  return { socket: pathsFor(home).socket, home };
}

/**
 * Checks the directory holding an endpoint given by its full path, as checkHome checks a data
 * directory, and returns the endpoint's resolved path. Throws UnsafeHomeError.
 */
export function checkEndpoint(socket: string, euid: number = effectiveUid()): string {
  const checked = checkHome(dirname(resolve(socket)), euid);
  const real = join(checked.path, basename(socket));
  const bytes = Buffer.byteLength(real);
  if (bytes > MAX_SOCKET_PATH_BYTES) {
    throw new UnsafeHomeError(
      `the socket path ${real} is ${bytes} bytes, over this platform's limit of ` +
        `${MAX_SOCKET_PATH_BYTES}`,
    );
  }
  return real;
}

export function pathsFor(home: string): Paths {
  return {
    home,
    socket: join(home, SOCKET_NAME),
    pid: join(home, "local.pid"),
    spawnLock: join(home, "local.spawn.lock"),
    log: join(home, "local.log"),
    store: join(home, "local.db"),
  };
}

/** The data directory fails the startup check; `message` says why and how to fix it. */
export class UnsafeHomeError extends Error {
  /** The system's error code, when it was the system that refused (a sandbox: `EPERM`). */
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

/** A data directory that passed the check: its resolved path and its identity. */
export interface CheckedHome {
  /** Real path, without symbolic links; used for everything after the check. */
  path: string;
  /** Device and inode as bigint: inode numbers can exceed 2^53 (e.g. overlayfs on Linux). */
  dev: bigint;
  ino: bigint;
}

/**
 * Longest socket path the platform accepts, in bytes: `sun_path` is 104 bytes on macOS and the
 * BSDs (all usable), 108 on Linux (one kept for the terminating NUL).
 */
export const MAX_SOCKET_PATH_BYTES = process.platform === "linux" ? 107 : 104;

/**
 * Checks the data directory as specification 4.2 requires, so that nobody but its owner and
 * root can enter it or change any directory on the way to it. The local process runs this
 * before it starts; every client runs it before it connects, and does not connect if it fails.
 *
 * The path is resolved to its real path first; the result is what is checked and then used.
 * Throws UnsafeHomeError, saying why, if:
 * - the filesystem holding it does not decide permissions by owner;
 * - the path cannot be resolved, or the socket path would exceed the platform's limit;
 * - an ancestor, from `/` down, is not owned by `euid` or root, is writable by group or other
 *   without the sticky bit, or has an ACL allowing someone else to modify it;
 * - the directory is not a directory, is not owned by `euid`, grants group or other any
 *   permission, or has an ACL allowing anyone else anything.
 */
export function checkHome(
  home: string,
  euid: number = effectiveUid(),
  options: HomeCheckOptions = {},
): CheckedHome {
  return checkResolved(realHome(home), euid, options);
}

export interface HomeCheckOptions {
  /**
   * Whether the directory must leave room for the local process's socket (default true). The
   * cloud's data directory holds no socket.
   */
  socket?: boolean;
}

/**
 * Creates the data directory if it does not exist, then checks it. It is created as one
 * level, mode 0700, inside the already checked parent, and stripped of ACL entries inherited
 * from the parent. A missing parent is refused, not created. An existing directory is never
 * modified, only checked.
 */
export function prepareHome(
  home: string,
  euid: number = effectiveUid(),
  options: HomeCheckOptions = {},
): CheckedHome {
  const path = realPathOf(home);
  if (path.exists) return checkResolved(path.real, euid, options);
  if (options.socket !== false) checkSocketPath(path.real);
  checkFileSystem(dirname(path.real));
  checkAncestors(path.real, euid);
  try {
    mkdirSync(path.real, { mode: 0o700 });
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    throw new UnsafeHomeError(
      `cannot create the data directory ${path.real}: ${code ?? err}`,
      code,
    );
  }
  // Linux needs nothing here: created 0700, a directory's ACL mask is zero.
  if (SEPARATE_ACLS) clearAcl(path.real);
  testHooks.afterCreate?.(path.real);
  const checked = checkResolved(path.real, euid, options);
  const entries = readdirSync(path.real);
  if (entries.length !== 0) {
    throw new UnsafeHomeError(
      `the data directory ${path.real} was not empty right after it was created ` +
        `(${entries.slice(0, 3).join(", ")}); someone else may have put files there`,
    );
  }
  return checked;
}

/**
 * Test-only. `afterCreate` runs right after the data directory is created, before it is
 * checked; `afterBind` runs between bind and the check after it; `fileSystemProblem` stands in
 * for the real filesystem lookup (a volume that ignores ownership cannot be mounted in a test).
 */
export const testHooks: {
  afterCreate: ((path: string) => void) | null;
  fileSystemProblem: ((path: string) => string | null) | null;
  /** Runs right after the local process binds its socket, before the second check. */
  afterBind: ((home: string) => void) | null;
} = { afterCreate: null, fileSystemProblem: null, afterBind: null };

function checkFileSystem(path: string): void {
  let problem: string | null;
  try {
    problem = (testHooks.fileSystemProblem ?? fileSystemProblem)(path);
  } catch (err) {
    throw new UnsafeHomeError(`cannot tell which filesystem holds ${path}: ${err}`);
  }
  if (problem !== null) {
    throw new UnsafeHomeError(
      `the data directory ${path} is on ${problem}; choose another location`,
    );
  }
}

function checkResolved(real: string, euid: number, options: HomeCheckOptions): CheckedHome {
  if (options.socket !== false) checkSocketPath(real);
  checkFileSystem(real);
  const acls = checkAncestors(real, euid);
  const st = inspect(real, "the data directory");
  checkHomeEntry(real, st, euid, acls);
  // Identity as bigint (a number can round two inodes to the same value), read again and
  // matched against the stat the checks above used, so both describe the same directory.
  const id = lstatSync(real, { bigint: true });
  if (Number(id.dev) !== st.dev || Number(id.ino) !== st.ino || !id.isDirectory()) {
    throw new UnsafeHomeError(`the data directory ${real} changed while it was being checked`);
  }
  return { path: real, dev: id.dev, ino: id.ino };
}

/**
 * The real path of `home`. A missing directory resolves through its parent, which must
 * exist: the data directory is created as a single level.
 */
function realPathOf(home: string): { real: string; exists: boolean } {
  const abs = resolve(home);
  try {
    return { real: realpathSync(abs), exists: true };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw cannotResolve(abs, code ?? String(err));
  }
  if (lstatOrNull(abs) !== null) throw cannotResolve(abs, "a dangling symbolic link");
  const parent = dirname(abs);
  let realParent: string;
  try {
    realParent = realpathSync(parent);
  } catch (err) {
    throw new UnsafeHomeError(
      `the parent of the data directory, ${parent}, does not exist or cannot be resolved ` +
        `(${(err as NodeJS.ErrnoException).code ?? err}); create it first`,
    );
  }
  return { real: join(realParent, basename(abs)), exists: false };
}

function realHome(home: string): string {
  const path = realPathOf(home);
  if (!path.exists) {
    throw new UnsafeHomeError(`the data directory ${path.real} does not exist`);
  }
  return path.real;
}

function cannotResolve(path: string, why: string): UnsafeHomeError {
  return new UnsafeHomeError(`cannot resolve the data directory ${path}: ${why}`, why);
}

/** Refuses a data directory whose socket path the platform cannot bind or connect to. */
function checkSocketPath(real: string): void {
  const socket = pathsFor(real).socket;
  const bytes = Buffer.byteLength(socket);
  if (bytes > MAX_SOCKET_PATH_BYTES) {
    throw new UnsafeHomeError(
      `the socket path ${socket} is ${bytes} bytes, over this platform's limit of ` +
        `${MAX_SOCKET_PATH_BYTES}; choose a shorter data directory (${HOME_ENV})`,
    );
  }
}

/**
 * Checks every ancestor of the real path `real`, from `/` down. Returns the ACLs read for
 * `real` itself (macOS; read in the same `ls` call), or null if it does not exist yet.
 */
function checkAncestors(real: string, euid: number): AclEntry[] | null {
  const ancestors = ["/"];
  for (const part of dirname(real)
    .split(sep)
    .filter((p) => p !== "")) {
    ancestors.push(join(ancestors[ancestors.length - 1] as string, part));
  }
  for (const path of ancestors) checkAncestorEntry(path, inspect(path, "the ancestor"), euid);
  if (!SEPARATE_ACLS) return null;
  const exists = lstatOrNull(real) !== null;
  const acls = readAclsOrRefuse(exists ? [...ancestors, real] : ancestors);
  const self = userInfo().username;
  ancestors.forEach((path, i) => {
    const entry = grantsOthersModify(acls[i] ?? [], self);
    if (entry !== null) {
      throw new UnsafeHomeError(
        `${path}, above the data directory, has an ACL entry letting someone else change it ` +
          `(${describeEntry(entry)})`,
      );
    }
  });
  return exists ? (acls[ancestors.length] ?? []) : null;
}

/** Checks one ancestor directory (exported for tests). */
export function checkAncestorEntry(path: string, st: Stats, euid: number): void {
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new UnsafeHomeError(`${path}, above the data directory, is not a directory`);
  }
  if (st.uid !== euid && st.uid !== 0) {
    throw new UnsafeHomeError(
      `${path}, above the data directory, is owned by uid ${st.uid}, ` +
        `neither the effective user (uid ${euid}) nor root`,
    );
  }
  if ((st.mode & 0o022) !== 0 && (st.mode & 0o1000) === 0) {
    const mode = (st.mode & 0o7777).toString(8).padStart(4, "0");
    throw new UnsafeHomeError(
      `${path}, above the data directory, has mode ${mode}: group or other can write to it ` +
        `and it has no sticky bit, so the data directory could be replaced`,
    );
  }
}

/** Checks the data directory itself (exported for tests). */
export function checkHomeEntry(
  path: string,
  st: Stats,
  euid: number,
  acls: AclEntry[] | null,
): void {
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new UnsafeHomeError(`the data directory ${path} is not a directory`);
  }
  if (st.uid !== euid) {
    throw new UnsafeHomeError(
      `the data directory ${path} is owned by uid ${st.uid}, not by the effective user (uid ${euid})`,
    );
  }
  const mode = st.mode & 0o777;
  if ((mode & 0o077) !== 0) {
    throw new UnsafeHomeError(
      `the data directory ${path} has mode ${mode.toString(8).padStart(4, "0")}; ` +
        `group and other must have no permissions (chmod 700 ${path})`,
    );
  }
  const entry = acls === null ? null : grantsOthers(acls, userInfo().username);
  if (entry !== null) {
    throw new UnsafeHomeError(
      `the data directory ${path} has an ACL entry allowing someone else in ` +
        `(${describeEntry(entry)}); remove it (chmod -N ${path})`,
    );
  }
}

function readAclsOrRefuse(paths: string[]): AclEntry[][] {
  try {
    return readAcls(paths);
  } catch (err) {
    throw new UnsafeHomeError(`cannot read the ACLs on the way to the data directory: ${err}`);
  }
}

function inspect(path: string, what: string): Stats {
  try {
    return lstatSync(path);
  } catch (err) {
    throw new UnsafeHomeError(
      `cannot inspect ${what} ${path}: ${(err as NodeJS.ErrnoException).code ?? err}`,
    );
  }
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

function effectiveUid(): number {
  if (process.geteuid === undefined) {
    throw new UnsafeHomeError("this platform has no user ids; batolin needs a POSIX system");
  }
  return process.geteuid();
}

/**
 * The mark `batolin uninstall` leaves in the data directory (4.13): while it is there nothing
 * starts the local process by itself (start, uninstall and doctor may), and hooks keep quiet.
 */
export const DISABLED_FILE = "disabled";

/** Whether the data directory `home` has the disabled mark. */
export function isDisabled(home: string): boolean {
  try {
    lstatSync(join(home, DISABLED_FILE));
    return true;
  } catch {
    return false;
  }
}
