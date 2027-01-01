// What a person reads of seats opened between two people (5.11 "放开"): which, and whose computer to
// ask about first. Names come from another computer: quoted, or shown with what is unseen made seen.

import type { WaitingOpening } from "../cloud/waiting-invites.ts";
import { quoted } from "../names.ts";
import { nameLines } from "./names.ts";
import { personTime } from "./person-time.ts";
import { visible } from "./picker.ts";
import { inARow, type Language, ours } from "./words/catalogue.ts";
import type { PageWords } from "./words/confirm-page.ts";
import { openedWords } from "./words/opened.ts";

/** The owner's names, as a person writes them: a prefix with `*` after it. */
export function namesOpened(match: unknown, language: Language = "en"): string {
  const one = (m: unknown) => {
    const prefix = (m as { prefix?: unknown } | null)?.prefix;
    return visible(typeof prefix === "string" ? `${prefix}*` : String(m));
  };
  return inARow((Array.isArray(match) ? match : []).map(one), language);
}

/** `--open`'s names as the rules write them; null for what is no name, nor a prefix and `*`. */
export function namesToOpen(given: readonly string[]): (string | { prefix: string })[] | null {
  const out = given.map((g) => {
    const name = g.endsWith("*") ? g.slice(0, -1) : g;
    if (!/^[a-z0-9_-]{1,64}$/.test(name)) return null;
    return g.endsWith("*") ? { prefix: name } : name;
  });
  return out.some((x) => x === null) ? null : (out as (string | { prefix: string })[]);
}

/** The computers of a page: each by the name it gave itself, its check code, and when it came in. */
export function computersToAskOf(
  devices: readonly { name?: unknown; check_code: string; joined?: unknown }[],
  say: PageWords,
): string[] {
  return [
    ...devices.flatMap((d) => [
      ...nameLines(say("device_name"), d.name),
      `  ${say("code_joined", { code: visible(d.check_code), time: personTime(d.joined) })}`,
    ]),
    `  ${say("ask_wrong")}`,
  ];
}

export const waitingOpenings = (s: { openings?: unknown }): WaitingOpening[] =>
  Array.isArray(s.openings) ? (s.openings as WaitingOpening[]) : [];

/** What status, doctor and the notice say of one that waits. */
export function waitingOpeningLine(o: WaitingOpening, language: Language): string {
  if (o.role === "invited") {
    return openedWords(language)("theirs_to_confirm", { line: o.line, user: o.user });
  }
  return acceptedWaits(o.line, o.user, o.devices ?? [], o.until, language);
}

export function acceptedWaits(
  line: string,
  user: string,
  devices: readonly { device_name: string; check_code: string }[],
  until: number | undefined,
  language: Language,
): string {
  const say = openedWords(language);
  const on = devices.map((d) =>
    say("with_code", { device: quoted(d.device_name), code: visible(d.check_code) }),
  );
  const given = { user, line, name: user.replace(/^lan:/, "") };
  const end = ours(until === undefined ? "" : say("not_after", { time: personTime(until / 1000) }));
  if (on.length === 0) return say("accepted", { ...given, end });
  const all = { ...given, end, devices: inARow(on, language) };
  return on.length === 1 ? say("accepted_on", all) : say("accepted_on_several", all);
}

/** What the notice says once nothing waits for the owner any more, whichever computer it is read on. */
export function openingOver(
  now: "opened" | "lapsed" | "gone",
  o: { line: string; user: string; devices: readonly { device_name: string }[] },
  language: Language,
): string {
  const say = openedWords(language);
  const { line, user } = o;
  if (now !== "opened") return say(now, { line, user });
  if (o.devices.length === 0) return say("opened", { line, user });
  const devices = inARow(
    o.devices.map((d) => quoted(d.device_name)),
    language,
  );
  return say(o.devices.length === 1 ? "opened_on" : "opened_on_several", { line, user, devices });
}

/** A seat's object (an operator's, 4.14): open to somebody, and run without asking (0065). */
export function opensUnasked(o: object): boolean {
  const { asks, opened_to: to } = o as { asks?: unknown; opened_to?: unknown };
  return asks === "never" && Array.isArray(to) && to.length > 0;
}
