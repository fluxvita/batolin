// The hub's (or cloud's) connection, for commands and batolin ui's requests that need it now. After
// it went, the device connects again only after its back-off (5.10, about a second at first): what
// is asked meanwhile has it connect at once and waits a little, instead of failing with offline.

import { type Client, RequestError } from "../client.ts";
import type { CommandContext } from "./command.ts";
import { waiting } from "./waiting.ts";
import type { Language } from "./words/catalogue.ts";
import { menuWords } from "./words/menu.ts";

/** How long the connection is waited for (initial value, 4.13). */
export const HUB_WAIT_MS = 15_000;
/** How often it is looked at: each look is a whole local.status. */
export const HUB_LOOK_MS = 500;

/** Replaced by tests. */
export const hubWaitHooks = { waitMs: HUB_WAIT_MS, lookMs: HUB_LOOK_MS };

/** A request to the local process. */
export type AskLocal = (op: string, params: Record<string, unknown>) => Promise<unknown>;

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
  ask: AskLocal,
  ms: number,
  o: { waiting?: Around; enough?: () => Promise<boolean>; stopped?: boolean } = {},
): Promise<boolean> {
  const look = async () =>
    ((await ask("local.status", {})) as { cloud?: { state?: unknown } | null }).cloud?.state;
  const first = await look();
  if (first === "connected") return true;
  if (o.stopped !== true && !PASSING.has(first)) return false;
  return (o.waiting ?? ((wait) => wait()))(() => keepLooking(ask, ms, look, o));
}

/** What a person sees goes around the wait itself; not called when there is nothing to wait for. */
export type Around = (wait: () => Promise<boolean>) => Promise<boolean>;

async function keepLooking(
  ask: AskLocal,
  ms: number,
  look: () => Promise<unknown>,
  o: { enough?: () => Promise<boolean>; stopped?: boolean },
): Promise<boolean> {
  try {
    await ask("device.connect", {});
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
    await new Promise((r) => setTimeout(r, hubWaitHooks.lookMs));
  }
  return false;
}

/**
 * `send`, a request the local process passes on to the hub or cloud. Refused with offline before
 * it went out, the connection is waited for and it is sent once more. One that may have gone out
 * is never sent again.
 */
export async function onceConnected<T>(
  ask: AskLocal,
  send: () => Promise<T>,
  waiting?: Around,
): Promise<T> {
  try {
    return await send();
  } catch (err) {
    if (!(err instanceof RequestError && err.code === "offline")) throw err;
    if (err.details["sent"] !== false) throw err;
    const o = waiting === undefined ? {} : { waiting };
    if (!(await connectedWithin(ask, hubWaitHooks.waitMs, o))) throw err;
    return send();
  }
}

/** Whether a hand-over at `stage` (5.11) still asks the old hub for something. */
const needsOldHub = (stage: string) => stage !== "committed" && stage !== "started";

/**
 * Before hub.accept goes on with the hand-over `under` way here (5.11), run again right after the
 * connection went, say: the connection waited for while the old hub is still needed. No more
 * once its hub.moved has come (it may be gone for good). Not there in time: hub.accept says so.
 */
export async function oldHubWithin(
  ask: AskLocal,
  under: { proposal_id: string; stage: string },
  waiting?: Around,
): Promise<void> {
  if (!needsOldHub(under.stage)) return;
  await connectedWithin(ask, hubWaitHooks.waitMs, {
    ...(waiting === undefined ? {} : { waiting }),
    enough: async () => {
      const now = (await ask("hub.accept", { check: true, proposal_id: under.proposal_id })) as {
        under_way: { stage: string } | null;
      };
      return now.under_way === null || !needsOldHub(now.under_way.stage);
    },
  });
}

/** How long is waited, as a person is told. */
export const waitText = () => `up to ${waitSeconds()} s`;
const waitSeconds = () => String(Math.ceil(hubWaitHooks.waitMs / 1000));

/** The wait for the hub's connection as a person sees it; `plain` where nothing is drawn. */
export const forHub =
  (ctx: CommandContext, plain: string, language: Language): Around =>
  (wait) =>
    waiting(ctx, menuWords(language)("waiting_hub", { seconds: waitSeconds() }), wait, { plain });

/** `client`'s requests, ended with the command. */
export const askWith =
  (ctx: CommandContext, client: Client): AskLocal =>
  (op, params) =>
    client.request(op, params, { signal: ctx.signal });

/** A command's request to the hub or cloud (cloud.control, cloud.propose, …), as onceConnected. */
export function viaHub(
  ctx: CommandContext,
  client: Client,
  op: string,
  params: Record<string, unknown>,
  language: Language,
): Promise<unknown> {
  const plain = menuWords(language)("waiting_link", { seconds: waitSeconds() });
  const ask = askWith(ctx, client);
  return onceConnected(ask, () => ask(op, params), forHub(ctx, `batolin: ${plain}\n`, language));
}
