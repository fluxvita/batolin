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

const ps = (...args: string[]) =>
  execFileSync("/bin/ps", args, {
    encoding: "utf8",
    maxBuffer: 64 << 20,
    stdio: ["ignore", "pipe", "ignore"],
  });

/** The data directory a batolin process was started with; null when it is gone or not said. */
function homeOf(pid: number): string | null {
  try {
    // Its environment, as test-guard.ts lets the tests look for what they left: only this is taken.
    const said =
      process.platform === "linux"
        ? fs.readFileSync(`/proc/${pid}/environ`, "utf8").replaceAll("\0", " ")
        : ps("-E", "-ww", "-o", "command=", "-p", String(pid));
    return / BATOLIN_HOME=(\S+)/.exec(` ${said}`)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** The test's batolin processes that run now. */
function left(): { pid: number; what: string; home: string }[] {
  return ps("-A", "-ww", "-o", "pid=,command=")
    .split("\n")
    .flatMap((line) => {
      const what = ENTRY.exec(line)?.[1];
      const pid = Number.parseInt(line, 10);
      if (what === undefined || pid === process.pid) return [];
      const home = homeOf(pid);
      return home !== null && made.some((d) => home === d || home.startsWith(d + sep))
        ? [{ pid, what, home }]
        : [];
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
