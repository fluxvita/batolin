// The command line as a process of its own, for the tests of several devices (devices.ts): what
// `batolin` runs (main()), with two things of a test's. In test/ only, never in the package.
//
// - It refuses to run unless the data directory and HOME are inside the temporary directory the
//   test made (E2E_ROOT): an environment variable forgotten must not reach the user's ~/.batolin.
//   Without loopback.ts loaded it refuses too: the real network must not be within reach.
//   Checked before any of batolin is loaded.
// - The process tree check says operator (processTreeForTests, the hook the other tests use): the
//   tests may themselves run inside a host session, where hub start and the like are refused.
//
// With E2E_TERMINAL=1 its standard streams, pipes, pass for a terminal, so that a command asks its
// questions as it asks a person, and the test types the answers. This is no real terminal: raw
// mode is a function that does nothing, and there is no size, no echo and no line discipline.
// What depends on those (Ctrl-C in raw mode, the terminal put back) is NOT covered here.

import { lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import {
  E2E_COLUMNS_ENV,
  E2E_CONFINED,
  E2E_MARKER,
  E2E_PREFIX,
  E2E_ROOT_ENV,
  E2E_SRC_ENV,
  E2E_TERMINAL_ENV,
} from "./root.ts";

function refuse(why: string): never {
  process.stderr.write(`e2e entry: refusing to run: ${why}\n`);
  process.exit(97);
}

/** Refuses unless `name`'s directory is there, inside `root` by its real path. */
function insideRoot(root: string, name: string): void {
  const value = process.env[name];
  if (value === undefined || value === "") refuse(`${name} is not set`);
  let real: string;
  try {
    real = realpathSync(value);
  } catch {
    refuse(`${name} (${value}) is not there`);
  }
  if (!real.startsWith(`${root}${sep}`)) refuse(`${name} (${real}) is outside ${root}`);
}

const given = process.env[E2E_ROOT_ENV];
if (given === undefined || given === "") refuse(`${E2E_ROOT_ENV} is not set`);
let root = "";
try {
  root = realpathSync(given);
  if (!lstatSync(join(root, E2E_MARKER)).isFile()) refuse(`${root} has no ${E2E_MARKER}`);
} catch {
  refuse(`${given} is not a directory these tests made`);
}
if (dirname(root) !== realpathSync(tmpdir()) || !basename(root).startsWith(E2E_PREFIX)) {
  refuse(`${root} is not a temporary directory of these tests`);
}
insideRoot(root, "BATOLIN_HOME");
insideRoot(root, "HOME");
// Only one of the test's own (a sandboxed seat's endpoint, fake-codex.ts).
if ((process.env["BATOLIN_SOCKET"] ?? "") !== "") insideRoot(root, "BATOLIN_SOCKET");
if ((globalThis as Record<symbol, unknown>)[E2E_CONFINED] !== true) {
  refuse("loopback.ts is not loaded: the real network would be within reach");
}

// This checkout's batolin, or a release's (release.ts): the modules used here are in both.
const src = process.env[E2E_SRC_ENV] || new URL("../../src/", import.meta.url).href;
const { processTreeForTests } = (await import(
  new URL("cli/session-env.ts", src).href
)) as typeof import("../../src/cli/session-env.ts");
const { main } = (await import(
  new URL("cli/main.ts", src).href
)) as typeof import("../../src/cli/main.ts");
processTreeForTests.inHostSession = async () => false;
processTreeForTests.hostOfSession = async () => null;
// Whatever language this computer is set to (0054).
process.env["BATOLIN_LANG"] ??= "en";

if (process.env[E2E_TERMINAL_ENV] === "1") {
  for (const stream of [process.stdin, process.stdout, process.stderr]) {
    Object.defineProperty(stream, "isTTY", { value: true });
  }
  // As wide as the test says: else none, and nothing is broken into lines.
  const columns = Number(process.env[E2E_COLUMNS_ENV] ?? "");
  if (columns > 0) Object.defineProperty(process.stdout, "columns", { value: columns });
  Object.defineProperty(process.stdin, "setRawMode", { value: () => process.stdin });
}

process.exitCode = await main(process.argv.slice(2), {
  env: process.env,
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
});
