// The hub's (or cloud's) connection, for commands that need it now. After it went, the device
// connects again only after its back-off (5.10, about a second at first): a command run meanwhile
// has it connect at once and waits a little, instead of failing with offline.

import { type Client, RequestError } from "../client.ts";
import type { CommandContext } from "./command.ts";

/** How long a command waits for the connection (initial value, 4.13). */
export const HUB_WAIT_MS = 15_000;
const LOOK_MS = 100;

/** Replaced by tests. */
export const hubWaitHooks = { waitMs: HUB_WAIT_MS };

/** The connection's states that end by themselves (5.10); the others need a person, or a join. */
const PASSING: ReadonlySet<unknown> = new Set(["offline", "connecting"]);

/**
 * Has this computer's local process connect now (device.connect), instead of after its back-off,
 * and waits up to `ms` for it, or until `enough` says there is no more need to. `waiting` is
 * called once when it is not connected yet. Whether it is connected at the end. One that will not
 * connect by itself (not joined, revoked, replaced by another connection) is not waited for, nor
 * made to connect, unless `stopped`.
 */
export async function connectedWithin(
  ctx: CommandContext,
  client: Client,
  ms: number,
  o: { waiting?: () => void; enough?: () => Promise<boolean>; stopped?: boolean } = {},
): Promise<boolean> {
  const look = async () => {
    const status = (await client.request("local.status", {}, { signal: ctx.signal })) as {
      cloud?: { state?: unknown } | null;
    };
    return status.cloud?.state;
  };
  const first = await look();
  if (first === "connected") return true;
  if (o.stopped !== true && !PASSING.has(first)) return false;
  o.waiting?.();
  try {
    await client.request("device.connect", {}, { signal: ctx.signal });
  } catch (err) {
    // An operator's only (4.14): a session waits for the device's own next try.
    if (!(err instanceof RequestError && err.code === "not_allowed")) throw err;
  }
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const state = await look();
    if (state === "connected") return true;
    if (o.stopped !== true && !PASSING.has(state)) return false;
    if ((await o.enough?.()) === true) return false;
    await new Promise((r) => setTimeout(r, LOOK_MS));
  }
  return false;
}

/**
 * A request the local process passes on to the hub or cloud (cloud.control, cloud.propose, …).
 * Refused with offline before it went out, the connection is waited for (said on standard error)
 * and it is sent once more. One that may have gone out is never sent again.
 */
export async function viaHub(
  ctx: CommandContext,
  client: Client,
  op: string,
  params: Record<string, unknown> = {},
): Promise<unknown> {
  const send = () => client.request(op, params, { signal: ctx.signal });
  try {
    return await send();
  } catch (err) {
    if (!(err instanceof RequestError && err.code === "offline")) throw err;
    if (err.details["sent"] !== false) throw err;
    const waiting = () =>
      ctx.stderr.write(
        `batolin: not connected now: waiting for the connection, up to ${Math.ceil(hubWaitHooks.waitMs / 1000)} s\n`,
      );
    if (!(await connectedWithin(ctx, client, hubWaitHooks.waitMs, { waiting }))) throw err;
    return send();
  }
}
