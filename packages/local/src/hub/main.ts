// Entry point of the LAN hub's process (5.11 "中枢进程"): started detached by `batolin hub start`
// (and, later, alongside the local process when the hub is enabled), never by hand. Its files
// are in `<data directory>/hub/`; it logs to `hub/hub.log` (as the local process to local.log:
// once started, nothing reads its stderr); it runs until SIGTERM or SIGINT (`batolin hub stop`),
// then ends every device connection with `shutdown` and exits.

import { join } from "node:path";
import { resolveHome } from "../home.ts";
import { LocalLog } from "../log.ts";
import { HUB_LOG, hubDir } from "./lan/control.ts";
import { startLanHub } from "./lan/start.ts";

// The command that started this process reads stderr only until the hub answers.
process.stderr.on("error", () => {});

const dir = hubDir(resolveHome());
const log = new LocalLog(join(dir, HUB_LOG));
try {
  const hub = await startLanHub(dir, {
    log: (line) => log.write(line),
    // Handed over and past hub.moved's exp: retired, nothing more to run (5.11).
    onRetired: () => process.exit(0),
  });
  const stop = () => {
    log.write("stopping");
    void hub.close().then(() => process.exit(0));
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
} catch (err) {
  const reason = (err as Error).message;
  log.write(`refusing to start: ${reason}`);
  process.stderr.write(`batolin hub: refusing to start: ${reason}\n`);
  process.exit(1);
}
