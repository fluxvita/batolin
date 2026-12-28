// What status says of messages the person wrote that did not get there (4.13, local.status
// `not_delivered`, #993): their own words, so shown to them alone, never in a session.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { took } from "./commands/stats.ts";
import { firstLine } from "./first-line.ts";
import { type Language, ours } from "./words/catalogue.ts";
import { notDeliveredWords } from "./words/not-delivered.ts";
import { statsWords } from "./words/stats.ts";

/** How many are shown; the rest are counted. */
const SHOWN = 3;
const WHY = ["seat_gone", "too_long", "not_allowed", "left", "refused"] as const;

/** Of local.status, whatever batolin it is of; [] when there is nothing to say. */
export function notDeliveredLines(value: unknown, now: number, language: Language): string[] {
  const { count, messages } = (value ?? {}) as { count?: unknown; messages?: unknown };
  if (!Array.isArray(messages) || typeof count !== "number" || !Number.isSafeInteger(count))
    return [];
  const say = notDeliveredWords(language);
  const rows = messages.slice(0, SHOWN).flatMap((m: Record<string, unknown> | null) => {
    const written = Date.parse(String(m?.["written"]));
    if (m === null || !isName(m["line"]) || !isName(m["seat"]) || Number.isNaN(written)) return [];
    // A reason of a later batolin's: that it did not get there is said all the same.
    const why = WHY.find((w) => w === m["why"]);
    const its = {
      seat: `${m["line"]}:${m["seat"]}`,
      time: ours(took(Math.max(0, now - written), statsWords(language))),
      text: firstLine(typeof m["body"] === "string" ? m["body"] : ""),
    };
    return [why === undefined ? say("row_only", its) : say("row", { ...its, why: ours(say(why)) })];
  });
  if (rows.length === 0) return [];
  return [
    say("head", { n: count }),
    ...rows,
    ...(count > rows.length ? [say("more", { n: count - rows.length })] : []),
  ];
}
