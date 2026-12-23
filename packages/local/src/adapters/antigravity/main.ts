// Entry point of the Antigravity adapter. The local process starts it with --builtin=<pid> when
// `adapters.antigravity.enabled` is true in config.json (4.13 "端点", 4.15); with
// `adapters.antigravity.builtin` false it can be run by hand as an external adapter:
//
//   node packages/local/src/adapters/antigravity/main.ts
//
// It finds the data directory as every client does (BATOLIN_HOME, else ~/.batolin), never starts
// the local process, and runs until SIGTERM or SIGINT. Log lines go to stderr. Started by the
// local process, it speaks on the connection it inherits on fd 3 and stops when that connection
// ends, when it is refused `taken`, and when its parent is no longer that pid (as the Claude Code
// adapter does, claude-code/main.ts).

import { Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { checkHome, resolveHome, UnsafeHomeError } from "../../home.ts";
import { VERSION } from "../../version.ts";
import { connectAdapter } from "../claude-code/wire.ts";
import { hostExeFrom } from "../host-command.ts";
import { AntigravityAdapter } from "./adapter.ts";

process.stderr.on("error", () => {});

const BUILTIN_ARG = process.argv.find((a) => a.startsWith("--builtin="));
const BUILTIN = BUILTIN_ARG !== undefined;
const STARTED_BY = BUILTIN ? Number.parseInt(BUILTIN_ARG.slice("--builtin=".length), 10) : null;
/** How often a builtin adapter checks that the local process that started it is still there. */
const PARENT_CHECK_MS = 1_000;
const log = (line: string) => process.stderr.write(`${new Date().toISOString()} ${line}\n`);

let home: string;
try {
  home = checkHome(resolveHome()).path;
} catch (error) {
  if (error instanceof UnsafeHomeError) {
    process.stderr.write(`batolin adapter: refusing to start: ${error.message}\n`);
    process.exit(1);
  }
  throw error;
}

/** The builtin adapter's one connection: inherited on fd 3 (4.13), used once. */
let inherited = BUILTIN;
const adapter = new AntigravityAdapter({
  // The agy batolin start found (hosts.json), handed by the local process (4.14).
  hostExe: hostExeFrom(process.env),
  connect: (hello) => {
    if (!BUILTIN) return connectAdapter(hello, { home });
    if (!inherited) return Promise.reject(new Error("the inherited connection was used already"));
    inherited = false;
    return connectAdapter(hello, {
      home,
      socket: new Socket({ fd: 3, readable: true, writable: true }),
    });
  },
  // Both programs keep their data under ~/.gemini (research/antigravity-probes §2).
  geminiDir: join(homedir(), ".gemini"),
  version: VERSION,
  pid: process.pid,
  builtin: BUILTIN,
  log,
});
let running: Promise<void> | null = null;
const shutdown = () => {
  adapter.stop();
  void (running ?? Promise.resolve()).then(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
running = adapter.run();
if (STARTED_BY !== null) {
  const parent = STARTED_BY;
  const watch = setInterval(() => {
    if (process.ppid === parent) return;
    clearInterval(watch);
    log(`the local process (pid ${parent}) is gone; stopping`);
    shutdown();
  }, PARENT_CHECK_MS);
}
await running;
process.exit(0);
