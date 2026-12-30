// Entry point of the local process. Started detached by a client on first use, or by hand.
// PLACEHOLDER: how a person starts and stops the local process from the command line is not
// specified yet; until then this file is run directly.
import { resolveHome, UnsafeHomeError } from "../home.ts";
import { GoingBackError } from "../hub/lan/go-back.ts";
import { runLocalProcess } from "./process.ts";

// A client that started this process reads stderr only until the socket answers.
process.stderr.on("error", () => {});

try {
  const local = await runLocalProcess(resolveHome());
  if (local === null) process.exit(0);
  // local.stop (4.13): the process exits once it has stopped in order.
  void local.stopped.then(() => process.exit(0));
  const shutdown = () => {
    local.stop();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
} catch (err) {
  if (err instanceof UnsafeHomeError || err instanceof GoingBackError) {
    process.stderr.write(`batolin: refusing to start: ${err.message}\n`);
    process.exit(1);
  }
  if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") process.exit(0);
  throw err;
}
