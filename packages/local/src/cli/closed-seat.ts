// What is said of a seat, or of this computer, that takes no work now (4.13 "接活时间", 0061).

import type { Client } from "../client.ts";
import type { SeatClosed } from "../protocol/closed.ts";
import type { CommandContext } from "./command.ts";
import { personTime } from "./person-time.ts";
import { type Language, ours } from "./words/catalogue.ts";
import { type HoursWords, hoursWords } from "./words/hours.ts";

/** The time of `until`, with its day where that is not today's. */
export const timeOf = (until: string): string => personTime(Date.parse(until) / 1000);

/** `, until 08:00`; nothing where it does not change by itself, or is not told. */
export const untilText = (until: string | null, say: HoursWords) =>
  ours(until === null ? "" : say("until", { time: timeOf(until) }));

/** A seat's state object's `closed`, in the note of its row. */
export function closedNote(
  o: Record<string, unknown>,
  language: Language,
): ReturnType<HoursWords> | null {
  const closed = o["closed"] as SeatClosed | null | undefined;
  if (closed == null) return null;
  const say = hoursWords(language);
  return say("note", { until: untilText(closed.until, say) });
}

/** How long the answer of the other computer's hub is waited for: the message is sent anyway. */
const ASK_MS = 2_000;

/**
 * Tells a session that sent to a seat on another computer that the message waits there: without it,
 * it may send again and again. By the seat's state as it is known; nothing when it is not.
 */
export async function sayWaits(
  ctx: Pick<CommandContext, "stderr" | "signal">,
  client: Pick<Client, "caller" | "request">,
  result: { relayed?: boolean },
  seat: string,
): Promise<void> {
  // What a person writes goes in.
  if (result.relayed !== true || client.caller.kind === "operator") return;
  let o: Record<string, unknown> | undefined;
  try {
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(ASK_MS)]);
    [o] = (await client.request("status.get", { seat }, { signal })) as Record<string, unknown>[];
  } catch {
    ctx.signal.throwIfAborted();
    return;
  }
  const closed = o?.["closed"] as SeatClosed | null | undefined;
  if (closed == null) return;
  // A device's name is given for one's own only (5.10).
  const own = typeof o?.["device_name"] === "string";
  if (own && closed.others_only) return;
  ctx.stderr.write(`batolin: ${waitsText(seat, closed.until, own)}\n`);
}

export function waitsText(seat: string, until: string | null, own: boolean): string {
  const say = hoursWords("en");
  if (until === null) return say("sent_untold", { seat });
  return say(own ? "sent_own" : "sent_told", { seat, time: timeOf(until) });
}
