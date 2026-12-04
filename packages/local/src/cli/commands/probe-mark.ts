// `batolin probe-mark …`, not listed: what the test session of `batolin doctor --probe` runs
// (4.11): its hooks for the start and end of each turn, `hold <seconds>` (the wait that keeps
// its first turn running, recorded at its start and end), and the command the probe's line asks
// for with its one-time token. It only records the event and its time in
// `<data dir>/probe/` for the probe named by BATOLIN_PROBE, and never connects to the local
// process. Quiet: whatever goes wrong, the session it runs in sees nothing.

import { isProbeKind, recordProbeEvent } from "../../adapters/claude-code/probe-files.ts";
import { resolveHome } from "../../home.ts";
import type { Command } from "../command.ts";

/** The longest hold accepted, in seconds. */
const MAX_HOLD_SECONDS = 120;

export const probeMark: Command = {
  name: "probe-mark",
  summary: "record an event of doctor --probe's test session (internal)",
  usage: "batolin probe-mark <turn_start|turn_end|command <token>|hold <seconds>>",
  quiet: true,
  hidden: true,
  async run(ctx, { positionals }) {
    const [kind, arg] = positionals;
    const id = ctx.env["BATOLIN_PROBE"];
    if (kind === undefined || id === undefined || positionals.length > 2) return 0;
    const home = resolveHome(ctx.env);
    // The wait that keeps the test session's first turn running (4.11): its start and end are
    // recorded, so the probe can tell it ran in the foreground for its whole length.
    if (kind === "hold") {
      if (arg === undefined || !/^[1-9]\d*$/.test(arg) || Number(arg) > MAX_HOLD_SECONDS) return 0;
      recordProbeEvent(home, id, "hold_start", null, Date.now());
      await new Promise((resolve) => setTimeout(resolve, Number(arg) * 1000));
      recordProbeEvent(home, id, "hold_end", null, Date.now());
      return 0;
    }
    if (!isProbeKind(kind) || kind === "hold_start" || kind === "hold_end") return 0;
    if ((kind === "command") !== (arg !== undefined)) return 0;
    recordProbeEvent(home, id, kind, arg ?? null, Date.now());
    return 0;
  },
};
