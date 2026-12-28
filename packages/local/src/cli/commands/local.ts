// `batolin local status` and `batolin local stop` (4.13; 4.14 local.status, local.stop).

import { AbortedError, type Client, LocalUnavailable, RequestError } from "../../client.ts";
import type { LocalStatus } from "../../local/admin.ts";
import { exited, LOCAL_STOP_WAIT_MS } from "../../local/stop.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { localTime } from "../person-time.ts";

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
    const s = await askAgain(
      () => ctx.connect({ autospawn: false }),
      async (client) => (await client.request("local.status")) as LocalStatus,
    );
    ctx.emit(s, () =>
      [
        `pid: ${s.pid}`,
        `version: ${s.version}`,
        `protocols: ${s.protocols.join(", ")}`,
        `data directory: ${s.data_dir}`,
        `started: ${localTime(s.started_at)}`,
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

/** How often a command cut on a reserved connection tries, the first time included. */
const RESERVED_TRIES = 5;

/**
 * `ask` on a connection of `connect`'s; again on a new one when that was a reserved one cut before
 * it was answered (4.14: it gave way to one that came after it).
 */
export async function askAgain<T>(
  connect: () => Promise<Client>,
  ask: (client: Client) => Promise<T>,
): Promise<T> {
  for (let tries = 1; ; tries++) {
    const client = await connect();
    try {
      return await ask(client);
    } catch (err) {
      const cut = client.reserved && err instanceof LocalUnavailable;
      if (!cut || tries >= RESERVED_TRIES) throw err;
    }
  }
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
    let connected = true;
    const asked = await askAgain(
      async () => {
        connected = false;
        const client = await ctx.connect({ autospawn: false });
        connected = true;
        return client;
      },
      async (client) => {
        const closed = new Promise<void>((resolve) => client.onClose(() => resolve()));
        return { closed, ...(await stopBy(client)) };
      },
    ).catch((error: unknown) => {
      // Not running is what stop wants: exit 0, so a script may stop twice (4.13). A data
      // directory failing the 4.2 checks is still exit 4.
      if (connected || !(error instanceof LocalUnavailable)) throw error;
      return null;
    });
    if (asked === null) {
      ctx.emit({}, () => "the local process is not running");
      return EXIT.ok;
    }
    const { pid, result, closed } = asked;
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
