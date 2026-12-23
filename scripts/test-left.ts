// Loaded into every test process with test-stdout.ts: a test file that ends with a batolin it
// started still running fails, and that process is stopped. A hub is detached from what starts it
// and answers nobody once its test is over: 73 were found running, from tests that had passed.
//
// A process is the test's when its data directory (BATOLIN_HOME, which every one is started with)
// is in a directory this process made with mkdtemp: also one started by another process (a command
// line run by the test), and one whose directory is deleted by now. Nobody else's is touched.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { sep } from "node:path";

/** How long one told to stop may take to go, once the tests are over. */
const GRACE_MS = 5_000;
const LOOK_MS = 100;
/** The entry points of batolin's processes, from source or built. */
const ENTRY = /\/((?:hub|local|adapters\/[a-z-]+)\/main\.(?:ts|js))(?=\s|$)/;

const made: string[] = [];

/** Under both its names: the temporary directory is reached through a symbolic link on macOS. */
function note(dir: string): void {
  made.push(dir);
  try {
    const real = fs.realpathSync(dir);
    if (real !== dir) made.push(real);
  } catch {
    // Gone already.
  }
}

const { mkdtempSync, mkdtemp } = fs;
const { mkdtemp: mkdtempLater } = fs.promises;
fs.mkdtempSync = ((...args: Parameters<typeof mkdtempSync>) => {
  const dir = mkdtempSync(...args) as unknown as string;
  note(String(dir));
  return dir;
}) as typeof mkdtempSync;
fs.mkdtemp = ((...args: unknown[]) => {
  const done = args.pop() as (err: Error | null, dir: string) => void;
  (mkdtemp as (...a: unknown[]) => void)(...args, (err: Error | null, dir: string) => {
    if (err === null) note(String(dir));
    done(err, dir);
  });
}) as typeof mkdtemp;
fs.promises.mkdtemp = (async (...args: Parameters<typeof mkdtempLater>) => {
  const dir = await mkdtempLater(...args);
  note(String(dir));
  return dir;
}) as typeof mkdtempLater;
syncBuiltinESMExports();

/** The test's batolin processes that run now. */
function left(): { pid: number; what: string; home: string }[] {
  // `e`: each process's environment after its command (this user's own only).
  const out = execFileSync("ps", ["axeww", "-o", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: 256 << 20,
    env: { PATH: "/bin:/usr/bin" },
  });
  return out.split("\n").flatMap((line) => {
    const what = ENTRY.exec(line)?.[1];
    const home = / BATOLIN_HOME=(\S+)/.exec(line)?.[1];
    const pid = Number.parseInt(line, 10);
    if (what === undefined || home === undefined || pid === process.pid) return [];
    return made.some((d) => home === d || home.startsWith(d + sep)) ? [{ pid, what, home }] : [];
  });
}

process.on("exit", () => {
  if (made.length === 0) return;
  const end = Date.now() + GRACE_MS;
  let still = left();
  while (still.length > 0 && Date.now() < end) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOOK_MS);
    still = left();
  }
  for (const { pid, what, home } of still) {
    process.stderr.write(
      `test-left: ${what} (pid ${pid}, ${home}) still ran when the tests ended: stopped\n`,
    );
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Gone meanwhile.
    }
    process.exitCode = 1;
  }
});
