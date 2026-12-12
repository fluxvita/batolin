// Entry point of the LAN hub's process (5.11 "中枢进程"): started detached by `batolin hub start`
// (and, later, alongside the local process when the hub is enabled), never by hand. Its files
// are in `<data directory>/hub/`; it runs until SIGTERM or SIGINT (`batolin hub stop`), then ends
// every device connection with `shutdown` and exits.

import { resolveHome } from "../home.ts";
import { hubDir } from "./lan/control.ts";
import { startLanHub } from "./lan/start.ts";

// The command that started this process reads stderr only until the hub answers.
process.stderr.on("error", () => {});

try {
  const hub = await startLanHub(hubDir(resolveHome()));
  const stop = () => {
    void hub.close().then(() => process.exit(0));
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
} catch (err) {
  process.stderr.write(`batolin hub: refusing to start: ${(err as Error).message}\n`);
  process.exit(1);
}
