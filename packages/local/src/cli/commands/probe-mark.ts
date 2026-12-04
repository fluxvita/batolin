// `batolin probe-mark <kind> [<token>]`, not listed: what the test session of `batolin doctor
// --probe` runs (4.11), its hooks for the start and end of each turn, and the command the probe's
// line asks for with its one-time token. It only records the event and its time in
// `<data dir>/probe/` for the probe named by BATOLIN_PROBE, and never connects to the local
// process. Quiet: whatever goes wrong, the session it runs in sees nothing.

import { isProbeKind, recordProbeEvent } from "../../adapters/claude-code/probe-files.ts";
import { resolveHome } from "../../home.ts";
import type { Command } from "../command.ts";

export const probeMark: Command = {
  name: "probe-mark",
  summary: "record an event of doctor --probe's test session (internal)",
  usage: "batolin probe-mark <turn_start|turn_end|command> [<token>]",
  quiet: true,
  hidden: true,
  async run(ctx, { positionals }) {
    const [kind, token] = positionals;
    const id = ctx.env["BATOLIN_PROBE"];
    if (kind === undefined || !isProbeKind(kind) || id === undefined) return 0;
    if ((kind === "command") !== (token !== undefined) || positionals.length > 2) return 0;
    recordProbeEvent(resolveHome(ctx.env), id, kind, token ?? null, Date.now());
    return 0;
  },
};
