// Entry point of the Claude Code adapter. The local process starts it with --builtin=<pid> (4.13
// "端点", 4.14); with `adapters.claude-code.builtin` false in config.json it can be run by hand
// as an external adapter:
//
//   node packages/local/src/adapters/claude-code/main.ts
//
// It finds the data directory as every client does (BATOLIN_HOME, else ~/.batolin), never starts
// the local process, and runs until SIGTERM or SIGINT. Log lines go to stderr.
//
// Started by the local process (--builtin=<pid>), it speaks the protocol on the connection it
// inherits on fd 3 rather than on the endpoint (4.13), and stops when that connection ends, when
// it is refused `taken`, and when its parent is no longer that pid (the local process died
// without stopping it), so it never outlives the local process that started it. The local
// process passes its own pid instead of the adapter reading its parent's at start: a local
// process that died before the adapter got that far would leave launchd as the parent read, and
// go unnoticed.

import { Socket } from "node:net";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkHome, resolveHome, UnsafeHomeError } from "../../home.ts";
import { VERSION } from "../../version.ts";
import { hostExeFrom } from "../host-command.ts";
import { ClaudeCodeAdapter } from "./adapter.ts";
import { execHost } from "./host.ts";
import { readLaterVersions } from "./later-table.ts";
import {
  connectAdapter,
  removeSharedHooksFile,
  settingsWriter,
  sweepSettingsTemps,
} from "./wire.ts";

/**
 * The batolin CLI as the hook settings run it: node with the CLI entry point of this same
 * installation, by absolute path, so a session's PATH cannot redirect the hook to another
 * program (hook/command.ts adds `hook claude-code`).
 */
export const CLI_MAIN = fileURLToPath(
  new URL(`../../cli/main${extname(fileURLToPath(import.meta.url))}`, import.meta.url),
);

process.stderr.on("error", () => {});

/**
 * Started by the local process (4.14), `--builtin=<its pid>`: stops with it, and when refused
 * `taken`. The pid is given rather than read at start, so a local process that died before this
 * one got that far is noticed too.
 */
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

// Temporary settings files an interrupted write left behind.
try {
  const removed = sweepSettingsTemps(home);
  if (removed > 0) log(`removed ${removed} leftover temporary settings file(s)`);
  if (removeSharedHooksFile(home))
    log("removed the shared hook settings file of an earlier version");
} catch (error) {
  log(`cannot sweep leftover temporary settings files: ${(error as Error).message}`);
}

const env: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;

/** The builtin adapter's one connection: inherited on fd 3 (4.13), used once. */
let inherited = BUILTIN;
const adapter = new ClaudeCodeAdapter({
  connect: (hello) => {
    if (!BUILTIN) return connectAdapter(hello, { home });
    if (!inherited) return Promise.reject(new Error("the inherited connection was used already"));
    inherited = false;
    return connectAdapter(hello, {
      home,
      socket: new Socket({ fd: 3, readable: true, writable: true }),
    });
  },
  // The claude batolin start found (hosts.json), handed by the local process (4.14).
  host: execHost({ hostExe: hostExeFrom(process.env) }),
  writeSettings: settingsWriter(home),
  // What doctor --probe recorded (4.11), read again at each decision.
  laterVersions: () => readLaterVersions(home),
  home,
  batolinArgv: [process.execPath, CLI_MAIN],
  env,
  version: VERSION,
  pid: process.pid,
  builtin: BUILTIN,
  log,
});
// The signal handlers go in before run(): run() starts `claude --version` before its first
// await, and a SIGTERM arriving between that and the handlers would end the adapter without
// stopping (seen in a test: the host command's output came before the handlers were in).
let running: Promise<void> | null = null;
const shutdown = () => {
  adapter.stop();
  void (running ?? Promise.resolve()).then(() => process.exit(0));
  // Whatever holds the stop up, the adapter is gone within 10 s (4.13): the local process's
  // SIGKILL may never come (it may be gone itself).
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
