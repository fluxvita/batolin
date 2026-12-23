// `batolin local status` and `batolin local stop` (4.13; 4.14 local.status, local.stop).

import { AbortedError, type Client, LocalUnavailable, RequestError } from "../../client.ts";
import type { LocalStatus } from "../../local/admin.ts";
import { exited, LOCAL_STOP_WAIT_MS } from "../../local/stop.ts";
import { type Command, EXIT, UsageError } from "../command.ts";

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

/** Replaced by tests. */
export const localStopHooks = { waitMs: LOCAL_STOP_WAIT_MS };

/**
 * Whether the local process `pid` has exited within `ms`; one running in this very process (an
 * embedding one) has stopped once it closed the connection.
 */
async function stopped(
  pid: number,
  closed: Promise<void>,
  ms: number,
  signal: AbortSignal,
): Promise<boolean> {
  if (pid !== process.pid) return exited(pid, ms, signal);
  const late = new Promise<false>((r) => setTimeout(() => r(false), ms).unref());
  return Promise.race([closed.then(() => true), late]);
}

/**
 * Asks the local process to stop, and which process it is. On a reserved connection (4.14) both
 * at once: with its status only, it would give way to the next one that comes.
 */
export async function stopBy(
  client: Pick<Client, "request" | "reserved">,
  params: Record<string, unknown> = {},
  signal?: AbortSignal,
  /** Told the pid as soon as it is known, whatever becomes of the stop. */
  known: (pid: number) => void = () => {},
): Promise<{ pid: number; result: unknown }> {
  const o = signal === undefined ? {} : { signal };
  const asked = (client.request("local.status", {}, o) as Promise<LocalStatus>).then((s) => {
    known(s.pid);
    return s;
  });
  if (!client.reserved) await asked;
  const [status, result] = await Promise.all([asked, client.request("local.stop", params, o)]);
  return { pid: status.pid, result };
}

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
    const closed = new Promise<void>((resolve) => client.onClose(() => resolve()));
    const { pid, result } = await stopBy(client);
    // The reply comes first; the local process then answers what is in flight, closes, and has
    // its files to finish with: only once it has exited is it stopped (4.13).
    if (!(await stopped(pid, closed, localStopHooks.waitMs, ctx.signal))) {
      if (ctx.signal.aborted) throw new AbortedError("local stop", ctx.signal.reason);
      throw new RequestError({
        code: "internal",
        message: `the local process (pid ${pid}) was asked to stop and has not exited after ${Math.round(localStopHooks.waitMs / 1000)} s: it is still finishing`,
      });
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
