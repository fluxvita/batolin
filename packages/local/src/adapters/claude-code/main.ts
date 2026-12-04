// Entry point of the Claude Code adapter. The local process is to start it (4.14); until then it
// is run directly:
//
//   node packages/local/src/adapters/claude-code/main.ts
//
// It finds the data directory as every client does (BATOLIN_HOME, else ~/.batolin), never starts
// the local process, and runs until SIGTERM or SIGINT. Log lines go to stderr.

import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkHome, resolveHome, UnsafeHomeError } from "../../home.ts";
import { VERSION } from "../../version.ts";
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

const adapter = new ClaudeCodeAdapter({
  connect: (hello) => connectAdapter(hello, { home }),
  host: execHost(),
  writeSettings: settingsWriter(home),
  // What doctor --probe recorded (4.11), read again at each decision.
  laterVersions: () => readLaterVersions(home),
  home,
  batolinArgv: [process.execPath, CLI_MAIN],
  env,
  version: VERSION,
  pid: process.pid,
  log,
});
const running = adapter.run();
const shutdown = () => {
  adapter.stop();
  void running.then(() => process.exit(0));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
await running;
