// A seat whose sandbox could write batolin's own is not started (4.8): its working directory holds
// the data directory, batolin's program or the Node.js that runs it, or is in one of them. The
// sandbox a person chose would then say nothing: the local process runs outside it, and does what
// those files say. For every host with a sandbox; a mode without one promises nothing here.

import { realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The reason of such a seat's `start_failed` (4.14). */
export const SANDBOX_COVERS = "sandbox_covers_batolin";

/** What of a host's declaration says how its seats are sandboxed (4.14 `hello`). */
export interface SandboxFacts {
  /** The permission modes that are a sandbox which can write the working directory. */
  sandbox_write_modes?: readonly string[];
  /** The mode a seat that writes none runs in. */
  default_permission_mode?: string;
}

/** What of batolin's such a seat may not reach. */
export interface Own {
  /** What it is, for the person. */
  what: string;
  path: string;
}

/** What a directory or file is, whatever path leads to it; null when nothing is there. */
function identity(path: string): string | null {
  try {
    const { dev, ino } = statSync(path, { bigint: true });
    return `${dev}:${ino}`;
  } catch {
    return null;
  }
}

/** `path` with its links followed, as far as it is there. */
function realPath(path: string): string {
  const p = resolve(path);
  try {
    return realpathSync.native(p);
  } catch {
    return dirname(p) === p ? p : join(realPath(dirname(p)), basename(p));
  }
}

/**
 * Whether `path` is `dir` or below it. The directories themselves are compared, going up: two
 * spellings of one path (macOS takes `/users/Alice` for `/Users/alice`), a link or a mount are
 * the same one.
 */
function within(path: string, dir: string): boolean {
  const wanted = identity(dir);
  if (wanted === null) return false;
  for (let at = realPath(path); ; at = dirname(at)) {
    if (identity(at) === wanted) return true;
    if (dirname(at) === at) return false;
  }
}

/** Where the package at `url` (a file of it) is: the nearest directory above named for it. */
const packageDir = (url: string, up: string) => fileURLToPath(new URL(up, url));

/**
 * batolin's own on this computer: `home`, the data directory; the program this process runs, with
 * the package it is made with; the Node.js that runs it.
 */
export function ownPaths(home: string): Own[] {
  return [
    { what: "batolin's data directory", path: home },
    { what: "batolin's program", path: packageDir(import.meta.url, "../..") },
    {
      what: "batolin's program",
      path: packageDir(import.meta.resolve("@fluxvita/batolin-protocol/names.ts"), ".."),
    },
    { what: "the Node.js that runs batolin", path: process.execPath },
  ];
}

/**
 * Why a seat of a host with these facts, started in `cwd` with `mode`, is not started; null when it
 * may be. Both ways: the working directory holds one of batolin's, or is in it.
 */
export function sandboxCovers(
  facts: SandboxFacts | undefined,
  mode: string | null,
  cwd: string,
  own: readonly Own[],
): string | null {
  const runsIn = mode ?? facts?.default_permission_mode ?? null;
  if (runsIn === null || !(facts?.sandbox_write_modes ?? []).includes(runsIn)) return null;
  const hit = own.find(({ path }) => within(path, cwd) || within(cwd, path));
  return hit === undefined
    ? null
    : // The remedy first: a state object keeps 256 characters of it.
      `give it another working directory, or a mode without a sandbox: from ${cwd} its sandbox (${runsIn}) could write ${hit.what}, ${hit.path}`;
}
