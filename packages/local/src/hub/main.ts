// Entry point of the LAN hub's process (5.11 "中枢进程"): started detached by `batolin hub start`
// (and, later, alongside the local process when the hub is enabled), never by hand. Its files
// are in `<data directory>/hub/`; it logs to `hub/hub.log` (as the local process to local.log:
// once started, nothing reads its stderr); it runs until SIGTERM or SIGINT (`batolin hub stop`),
// then ends every device connection with `shutdown` and exits.

import { join } from "node:path";
import { resolveHome } from "../home.ts";
import { LocalLog } from "../log.ts";
import { HUB_LOG, hubDir } from "./lan/control.ts";
import { type LanHub, LanHubWaits, startLanHub } from "./lan/start.ts";
import { startWaitingHub } from "./lan/waiting.ts";

// The command that started this process reads stderr only until the hub answers.
process.stderr.on("error", () => {});

const home = resolveHome();
const dir = hubDir(home);
const log = new LocalLog(join(dir, HUB_LOG));
let stopping = false;
/** How long a hub told to stop may take in all (5.11, initial value). */
const STOP_DEADLINE_MS = 10_000;
const say = (line: string) => log.write(line);
const start = (answered = false): Promise<Pick<LanHub, "close">> =>
  startLanHub(dir, {
    log: say,
    answered,
    keepIn: home,
    // Its person does without (batolin start --no-copy).
    noCopy: process.argv.includes("--no-copy"),
    // Handed over and past hub.moved's exp: retired, nothing more to run (5.11).
    onRetired: () => process.exit(0),
    // A new certificate (hub.rekey): the same hub started anew with it, in this process.
    onRekeyed: () => void again(),
  }).catch((err: unknown) => {
    // Another hub was made with its key (0052): there for its devices, and nothing else, until a
    // person answers (batolin hub superseded).
    if (!(err instanceof LanHubWaits)) throw err;
    say(err.message);
    return startWaitingHub(dir, { log: say, onAnswered: () => void again(true) });
  });
const refuse = (err: unknown): never => {
  const reason = (err as Error).message;
  log.write(`refusing to start: ${reason}`);
  process.stderr.write(`batolin hub: refusing to start: ${reason}\n`);
  process.exit(1);
};
const again = async (answered = false) => {
  try {
    await hub.close();
    if (!stopping) hub = await start(answered);
  } catch (err) {
    refuse(err);
  }
};
let hub = await start().catch(refuse);
const stop = () => {
  stopping = true;
  log.write("stopping");
  // Whatever it still waits for: an update waits for this process, and the network with it (#1249).
  // Its storage is written in transactions, and the lock of a process that is gone is no lock.
  setTimeout(() => {
    log.write(`not all closed after ${STOP_DEADLINE_MS / 1000} s: ends as it is`);
    process.exit(0);
  }, STOP_DEADLINE_MS);
  void hub.close().then(() => process.exit(0));
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
