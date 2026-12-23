// A seat whose sandbox could write batolin's own is not started (4.8): the data directory,
// batolin's program, the Node.js that runs it, or the host's program the seat runs. The sandbox a
// person chose would then say nothing: those run outside it, and do what these files say. For every host with a sandbox; a mode without one promises nothing here.

import { existsSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MODE_VARIABLE as DSH_MODE_VARIABLE } from "../adapters/dsh/declaration.ts";
import { currentHosts } from "./host-exe.ts";
import { type SandboxFacts, throughWritable, writingSandbox } from "./writable.ts";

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
  /** /tmp but in a test. */
  tmp?: string;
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

/** What a seat's sandbox may not write (4.8), on this computer. */
export const guardedBy = (home: string, env: NodeJS.ProcessEnv = process.env): Guarded => ({
  own: ownPaths(home),
  env,
  hostExe: (host) => currentHosts(home)[host]?.exe ?? null,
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
 * Why a seat of `host`, which has these facts, is not started as `start` says; null when it may
 * be. Its working directory holds one of batolin's or is in it, or a temporary directory holds
 * one; or the host's program, with the Node.js beside it, is where it can write.
 */
export function sandboxCovers(
  host: string,
  facts: SandboxFacts | undefined,
  start: SeatStart,
  o: Guarded,
): string | null {
  const runsIn = writingSandbox(facts, start.permission_mode);
  if (runsIn === null) return null;
  const writable = [start.cwd, ...tempDirs(start, o)];
  const program = hostProgram(host, start, o, writable);
  const hit =
    o.own.find(
      ({ path }) => throughWritable(path, writable) || throughWritable(start.cwd, [path]),
    ) ??
    (program !== null && throughWritable(program, writable)
      ? { what: `the ${host} it runs`, path: program }
      : undefined);
  if (hit === undefined) return null;
  // The remedy first: a state object keeps 256 characters of it.
  const why = `give it another working directory, or a mode without a sandbox: from ${start.cwd} its sandbox (${runsIn}) could write ${hit.what}, ${hit.path}`;
  const elsewhere = start.permission_mode === null && MODE_VARIABLES.some((k) => start.env?.[k]);
  return elsewhere
    ? `${why}. start.permission_mode is not set, so batolin takes this seat as ${runsIn}. If it runs in another mode, write that mode as start.permission_mode`
    : why;
}
