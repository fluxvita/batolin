// The hours without work as a person set them (4.13 "接活时间", decision 0061), read from what
// hours.set is given and from what is kept: each part by itself, so that one that is wrong, or that
// a later batolin wrote, does not take the others with it.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { DAYS, type Day, type Span } from "./hours.ts";

/** The spans without work, and whom they hold back. */
export interface Hours {
  /** The whole computer's. */
  closed: Span[];
  /** Holds back what comes from the owner's own seats as well. */
  own_seats: boolean;
  /** The same for the owner's own sources (#1195); null: not said apart, as `own_seats` is. */
  sources: boolean | null;
  /** Other users are told until when. */
  tell_others: boolean;
  /** Seats with spans of their own, besides the computer's. */
  seats: { line: string; seat: string; closed: Span[] }[];
}

/** The most spans in one list: more than anybody writes, and few enough to go through each time. */
export const MAX_SPANS = 32;

/** None set: work is taken at any time. */
export function noHours(): Hours {
  return { closed: [], own_seats: false, sources: null, tell_others: false, seats: [] };
}

const HHMM = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
/** As much of a part is shown as tells which it is. */
const SHOWN_CHARS = 120;

type Fields = Record<string, unknown>;
const isObject = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const others = (o: Fields, known: readonly string[]) =>
  Object.keys(o).filter((k) => !known.includes(k));

/** A part as written, for a person to know it by. */
function shown(v: unknown): string {
  const text = JSON.stringify(v) ?? "";
  const chars = [...text];
  return chars.length <= SHOWN_CHARS ? text : `${chars.slice(0, SHOWN_CHARS).join("")}…`;
}

/** One span, or what is wrong with it. */
export function spanOf(v: unknown): Span | string {
  if (!isObject(v)) return "a span must be an object";
  const [other] = others(v, ["days", "from", "to"]);
  if (other !== undefined) return `a span takes no ${JSON.stringify(other)}`;
  const { days, from, to } = v;
  const known = Array.isArray(days)
    ? days.filter((d): d is Day => (DAYS as readonly unknown[]).includes(d))
    : [];
  if (!Array.isArray(days) || known.length === 0 || known.length !== days.length) {
    return `days must be some of ${DAYS.join(", ")}`;
  }
  for (const time of [from, to]) {
    if (typeof time !== "string" || !HHMM.test(time)) {
      return "from and to must be times of day, HH:MM, from 00:00 to 23:59";
    }
  }
  if (from === to) return "from and to must not be the same time";
  // As written once each, in the order of the week.
  const week = DAYS.filter((d) => known.includes(d));
  return { days: week, from: from as string, to: to as string };
}

/** The hours in effect by `v`, and each part of it that is not, as written. */
export function readHours(v: unknown): { hours: Hours; ignored: string[] } {
  const hours = noHours();
  const ignored: string[] = [];
  const skip = (part: unknown) => void ignored.push(shown(part));
  const spans = (key: string, list: unknown, of: Fields = {}): Span[] => {
    if (!Array.isArray(list)) {
      skip({ ...of, [key]: list });
      return [];
    }
    return list.flatMap((s, i) => {
      const span = i < MAX_SPANS ? spanOf(s) : "too many";
      if (typeof span !== "string") return [span];
      skip({ ...of, [key]: [s] });
      return [];
    });
  };
  if (!isObject(v)) {
    skip(v);
    return { hours, ignored };
  }
  for (const [k, part] of Object.entries(v)) {
    if (k === "closed") hours.closed = spans(k, part);
    else if (
      (k === "own_seats" || k === "sources" || k === "tell_others") &&
      typeof part === "boolean"
    ) {
      hours[k] = part;
    } else if (k === "seats" && Array.isArray(part)) {
      for (const s of part) {
        const { line, seat } = isObject(s) ? s : {};
        const twice = hours.seats.some((h) => h.line === line && h.seat === seat);
        if (!isObject(s) || !isName(line) || !isName(seat) || twice) {
          skip({ seats: [s] });
          continue;
        }
        const of = { line: line as string, seat: seat as string };
        for (const other of others(s, ["line", "seat", "closed"])) {
          skip({ ...of, [other]: s[other] });
        }
        hours.seats.push({ ...of, closed: spans("closed", s["closed"], of) });
      }
    } else skip({ [k]: part });
  }
  return { hours, ignored };
}
