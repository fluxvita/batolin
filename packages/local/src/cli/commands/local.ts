// `batolin local status` and `batolin local stop` (4.13; 4.14 local.status, local.stop).

import { LocalUnavailable } from "../../client.ts";
import type { LocalStatus } from "../../local/admin.ts";
import { type Command, EXIT, UsageError } from "../command.ts";

/** How long `local stop` waits for the local process to close the connection. */
const STOP_WAIT_MS = 15_000;

function noArguments(positionals: string[], usage: string): void {
  if (positionals.length > 0)
    throw new UsageError(`unexpected argument ${positionals[0]}; ${usage}`);
}

export const localStatus: Command = {
  name: "local status",
  summary: "show the local process: pid, version, protocols, data directory, start time",
  usage: "batolin local status",
  async run(ctx, { positionals }) {
    noArguments(positionals, "it takes none");
    // Asking does not start it: a local process started just to answer would say nothing.
    const client = await ctx.connect({ autospawn: false });
    const s = (await client.request("local.status")) as LocalStatus;
    ctx.emit(s, () =>
      [
        `pid: ${s.pid}`,
        `version: ${s.version}`,
        `protocols: ${s.protocols.join(", ")}`,
        `data directory: ${s.data_dir}`,
        `started: ${s.started_at}`,
        // An older local process gives no `cloud`.
        s.cloud === undefined || s.cloud.state === "none"
          ? "cloud: not joined"
          : `${(s.cloud as { mode?: string | null }).mode === "lan" ? "hub" : "cloud"}: ${s.cloud.state} (${s.cloud.origin}, device ${s.cloud.device_id})`,
      ].join("\n"),
    );
    return EXIT.ok;
  },
};

export const localStop: Command = {
  name: "local stop",
  summary: "stop the local process (the instances batolin started keep running)",
  usage: "batolin local stop",
  async run(ctx, { positionals }) {
    noArguments(positionals, "it takes none");
    let client: Awaited<ReturnType<typeof ctx.connect>>;
    try {
      client = await ctx.connect({ autospawn: false });
    } catch (error) {
      // Not running is what stop wants: exit 0, so a script may stop twice (4.13). A data
      // directory failing the 4.2 checks is still exit 4.
      if (!(error instanceof LocalUnavailable)) throw error;
      ctx.emit({}, () => "the local process is not running");
      return EXIT.ok;
    }
    const { pid } = (await client.request("local.status")) as LocalStatus;
    const closed = new Promise<boolean>((resolve) => client.onClose(() => resolve(true)));
    const result = await client.request("local.stop");
    // The reply comes first; the local process then answers what is in flight and closes.
    const gone = await Promise.race([
      closed,
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), STOP_WAIT_MS).unref()),
    ]);
    if (!gone) {
      ctx.stderr.write(
        `batolin: the local process (pid ${pid}) has not closed the connection yet\n`,
      );
    }
    ctx.emit(result, () =>
      [
        `stopped the local process (pid ${pid})`,
        "the instances batolin started keep running; the next command starts it again",
      ].join("\n"),
    );
    return EXIT.ok;
  },
};
