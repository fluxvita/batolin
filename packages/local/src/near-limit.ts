// What is said before a usage limit is used up, and once it is (4.10): two steps, from the
// current numbers alone. Said by status, doctor, batolin send and reply, and dsh's tool.

import { localTime } from "./cli/person-time.ts";
import type { Language } from "./cli/words/catalogue.ts";
import { sharedWords } from "./cli/words/shared.ts";
import { seen } from "./seen.ts";

/** One of the state object's `usage`, and msg.publish's `near_limit` (4.14). */
export interface LimitUse {
  limit: string;
  left: number;
  /** The limit in effect; an older local process does not say it. */
  max?: number;
  resets_at: string | null;
}

/** How much of a limit is used when it is first said (4.10). */
const NEAR = 0.8;

export function nearStep(u: Pick<LimitUse, "left" | "max">): "near" | "used_up" | null {
  // A limit of 0 is set by a person so that nothing wakes: not something running out.
  if (typeof u.max !== "number" || u.max === 0) return null;
  if (u.left <= 0) return "used_up";
  return u.max - u.left >= u.max * NEAR ? "near" : null;
}

/** When spent wake-ups come back: one by one, each as it leaves the window (4.10). */
export function comeBack(u: Pick<LimitUse, "resets_at">, language: Language): string {
  return u.resets_at === null
    ? ""
    : sharedWords(language)("comes_back", { time: localTime(u.resets_at) });
}

/** One limit of a state object's `usage`; null where none is counted (another device's seat). */
export function limitUse(o: Record<string, unknown>, limit: string): LimitUse | null {
  const usage = Array.isArray(o["usage"]) ? (o["usage"] as LimitUse[]) : [];
  return usage.find((u) => u.limit === limit) ?? null;
}

/** The line's day, once: every seat and source of the line here counts the same one (4.10). */
export function dayOf(objects: readonly object[]): LimitUse | null {
  for (const o of objects) {
    const day = limitUse(o as Record<string, unknown>, "line_day");
    if (day !== null) return day;
  }
  return null;
}

/** The line's day (`line_day`), counted on this computer only; null while there is plenty. */
export function dayText(u: LimitUse, line: string, language: Language): string | null {
  const say = sharedWords(language);
  const step = nearStep(u);
  if (step === null) return null;
  const its = { max: String(u.max), line: seen(line) };
  return step === "near"
    ? say("day_near", { ...its, left: String(u.left) })
    : `${say("day_used", its)}${comeBack(u, language)}`;
}

/** What msg.publish answers, as far as the limits go (4.14). */
export interface Sent {
  deliveries?: { seat: string; mode: string | null; limited_by?: string | null }[];
  near_limit?: LimitUse;
  /** A seat's answer to its person that only this computer keeps, the hub being old (0042). */
  kept_here?: boolean;
}

/**
 * What the sender is told of the limits (4.10): whom the message does not wake because one is
 * used up, and that the line's day nearly is.
 */
export function sentNotes(r: Sent, line: string): string[] {
  const notes: string[] = [];
  if (r.kept_here === true) {
    notes.push(
      "kept on this computer only, where your user can read it: the batolin on the hub's computer is of an earlier version and does not carry it to their others",
    );
  }
  const day = r.near_limit === undefined ? null : dayText(r.near_limit, line, "en");
  const held = (limit: string) => (r.deliveries ?? []).filter((d) => d.limited_by === limit);
  const not = (seats: { seat: string }[]) =>
    `accepted, but it does not wake ${seats.map((d) => seen(d.seat)).join(", ")}`;
  const seatHour = held("seat_hour");
  if (seatHour.length > 0) {
    notes.push(
      `${not(seatHour)}: woken as often as the limit for one hour allows (seat_hour); the next wake-up comes back within the hour`,
    );
  }
  const senderHour = held("sender_seat_hour");
  if (senderHour.length > 0) {
    notes.push(
      `${not(senderHour)}: woken by you as often as the limit for one hour allows (sender_seat_hour); the next wake-up comes back within the hour`,
    );
  }
  const personHour = held("person_seat_hour");
  if (personHour.length > 0) {
    notes.push(
      `${not(personHour)}: woken by your own messages as often as the limit for one hour allows (person_seat_hour); the next wake-up comes back within the hour`,
    );
  }
  const byDay = held("line_day");
  if (byDay.length > 0)
    notes.push(`${not(byDay)}: ${day ?? "the line has no wake-ups left (line_day)"}`);
  else if (day !== null) notes.push(day);
  return notes;
}
