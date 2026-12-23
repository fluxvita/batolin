// The dsh adapter as a process (4.11 "dsh", 4.13): started by the local process with its connection
// inherited on fd 3 (`--builtin=<pid>`), or on its own, connecting to the local process's endpoint.

import { Socket } from "node:net";
import { join } from "node:path";
import { checkHome, resolveHome, UnsafeHomeError } from "../../home.ts";
import { VERSION } from "../../version.ts";
import { connectAdapter } from "../claude-code/wire.ts";
import { hostExeFrom } from "../host-command.ts";
import { DshAdapter } from "./adapter.ts";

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
const adapter = new DshAdapter({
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
  version: VERSION,
  pid: process.pid,
  // Where batolin's dsh plugin connects (4.11 "dsh").
  pluginSocket: join(home, "dsh-plugin.sock"),
  builtin: BUILTIN,
  // The dsh batolin start found (hosts.json), handed by the local process (4.14).
  hostExe: hostExeFrom(process.env),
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
