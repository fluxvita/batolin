// A conversation of agy that waits in its window for its messages (4.11, 4.13 `batolin listen`,
// decision 0050): the wait itself, for `listen` and for `--listen` of join, reply and send. It says
// that there are messages, never what they are: those come with the turn that starts when it ends.
// Whatever ends it wakes the window and costs a turn, so each ending says whether there is anything
// to do about it.

import { type Client, LocalUnavailable, RequestError } from "../client.ts";
import { type CommandContext, EXIT, UsageError } from "./command.ts";
import { visible } from "./picker.ts";
import { sessionHint } from "./session-env.ts";

/** How long a connection lost is tried again (4.13, initial value), and how often. */
export const listenHooks = { reconnectMs: 10 * 60_000, everyMs: 1_000 };

const NOTHING = "there is nothing to do about it";

/** What the first wait of a conversation says: what it costs, and what can hold a reply up. */
export function firstLines(allowed: boolean): string[] {
  return [
    "this conversation waits in this window for its messages from now on: each wakes it here. Turn it off with: batolin listen --off",
    "after a message that needs no answer, run batolin listen again, in the background; that is one more model call for each. An answer takes none: batolin reply <id> --listen, in the background, sends it and waits again",
    ...(allowed
      ? []
      : [
          "agy may ask before each batolin command, and with nobody there an answer waits for that",
        ]),
  ];
}

/** Refused before anything is done: only a conversation of agy has anything to wait for so. */
export function onlyAgy(ctx: CommandContext, what: string): void {
  const host = sessionHint(ctx.env)?.host ?? null;
  if (host === "antigravity") return;
  throw new UsageError(
    host === null
      ? `${what} is run by a conversation of agy, for itself`
      : `${what} is for conversations of agy: messages reach this session in its window already`,
  );
}

type End = "messages" | "off";

/** One wait on one connection: what ended it; null when the connection went. */
async function waitOn(
  client: Client,
  opened: (result: { allowed?: unknown; first?: unknown }) => void,
  signal: AbortSignal,
): Promise<End | null> {
  let end: End | null = null;
  let gone: () => void = () => {};
  const closed = new Promise<void>((r) => {
    gone = r;
  });
  client.onClose(() => gone());
  const s = await client.stream(
    "seat.listen",
    {},
    (e) => {
      if (e.event === "listen" && (e["reason"] === "messages" || e["reason"] === "off")) {
        end = e["reason"];
      }
    },
    { signal },
  );
  opened(s.result as { allowed?: unknown; first?: unknown });
  const aborted = new Promise<void>((r) =>
    signal.addEventListener("abort", () => r(), { once: true }),
  );
  await Promise.race([s.ended, closed, aborted]);
  return end;
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((r) => {
    const t = setTimeout(r, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        r();
      },
      { once: true },
    );
  });

/**
 * Waits until there are messages for this conversation's seat, or it is turned off. `sent`: after a
 * message this command sent, which stands whatever becomes of the wait: then a wait that is refused
 * is only said, so that nobody sends it again. The exit code.
 */
export async function listenHere(ctx: CommandContext, sent = false): Promise<number> {
  const say = (reason: string, text: string) =>
    ctx.emit({ listen: reason }, () => `batolin: ${text}`);
  let client: Client | null = null;
  /** When the connection went; null while there is one. */
  let lost: number | null = null;
  for (;;) {
    try {
      client ??= await ctx.connect(sent ? { autospawn: false } : undefined);
      const end = await waitOn(
        client,
        (r) => {
          lost = null;
          // On standard error, apart from the one line a wait ends with.
          if (r.first !== true) return;
          ctx.stderr.write(`${firstLines(r.allowed === true).join("\n")}\n`);
        },
        ctx.signal,
      );
      if (end === "messages") {
        say(end, "there are messages for this seat; they come with the turn that starts now");
        return EXIT.ok;
      }
      if (end === "off") {
        say(end, `this conversation waits in its window no more; ${NOTHING}`);
        return EXIT.ok;
      }
    } catch (err) {
      if (err instanceof RequestError && err.code !== "internal") {
        const why =
          err.code === "taken"
            ? "another command of this conversation waits already"
            : visible(err.message);
        if (sent) {
          const none = err.details["reason"] === "no_window";
          say(
            err.code,
            `sent, and not waited: ${none ? "there is no window here to wake" : why}; ${NOTHING}`,
          );
          return EXIT.ok;
        }
        if (err.code !== "taken") throw err;
        say("taken", `${why}; ${NOTHING}`);
        return EXIT.error;
      }
      // Lost before it was answered, or its process stopping: as a connection that went.
      if (!(err instanceof LocalUnavailable || err instanceof RequestError)) throw err;
      // Not there from the start: said as for any command.
      if (client === null && !sent) throw err;
    }
    if (ctx.signal.aborted) return 130;
    lost ??= Date.now();
    for (;;) {
      if (Date.now() - lost >= listenHooks.reconnectMs) {
        say(
          "unreachable",
          `${sent ? "sent; " : ""}batolin is not running, for ${Math.round(listenHooks.reconnectMs / 60_000)} minutes now, and this no longer waits for messages; ${NOTHING} here`,
        );
        // What was sent has been: any other code, and it would be sent again.
        return sent ? EXIT.ok : EXIT.unreachable;
      }
      await pause(listenHooks.everyMs, ctx.signal);
      if (ctx.signal.aborted) return 130;
      try {
        // Never started from here: a person may have stopped it.
        client = await ctx.connect({ autospawn: false });
        break;
      } catch (err) {
        if (!(err instanceof LocalUnavailable)) throw err;
      }
    }
  }
}
