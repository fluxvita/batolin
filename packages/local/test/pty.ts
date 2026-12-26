// batolin on a real pseudo-terminal, for a whole command as a person goes through it: its parts
// (a list in raw mode, a line typed, a question) each leave the one standard input in some state
// for the next, which a test of one part alone never meets.
//
// Node has no pseudo-terminal of its own; Python's standard library has (macOS and Linux).

import { spawn } from "node:child_process";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { until } from "./helpers.ts";

const BRIDGE = `
import os, pty, select, sys
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
watch = [fd, 0]
while True:
    ready = select.select(watch, [], [])[0]
    if 0 in ready:
        typed = os.read(0, 4096)
        if typed: os.write(fd, typed)
        else: watch.remove(0)
    if fd in ready:
        try: shown = os.read(fd, 4096)
        except OSError: shown = b""
        if not shown: break
        os.write(1, shown)
status = os.waitpid(pid, 0)[1]
sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1)
`;

const MAIN = fileURLToPath(new URL("./pty-main.ts", import.meta.url));

/** Runs `batolin <argv>` on a pseudo-terminal of its own, with this environment only. */
export function onTerminal(
  t: TestContext,
  argv: string[],
  env: NodeJS.ProcessEnv,
  /** Another script than the command line. */
  script = MAIN,
) {
  const child = spawn("python3", ["-I", "-c", BRIDGE, process.execPath, script, ...argv], {
    env: { ...env, TERM: "xterm" },
    stdio: ["pipe", "pipe", "inherit"],
  });
  let out = "";
  let seen = 0;
  child.stdout.on("data", (d: Buffer) => {
    out += d.toString();
  });
  const exit = new Promise<number | null>((done, failed) => {
    child.on("error", failed);
    child.on("close", done);
  });
  t.after(() => child.kill("SIGKILL"));
  return {
    out: () => out,
    exit,
    /** Waits until `text` is shown past what was matched before, then types `keys`. */
    async type(text: string, keys: string) {
      await until(() => out.indexOf(text, seen) >= 0, 10_000).catch(() => {
        throw new Error(`never shown: ${text}\n---\n${out.slice(seen)}`);
      });
      seen = out.indexOf(text, seen) + text.length;
      child.stdin.write(keys);
    },
  };
}
