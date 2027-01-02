// When the hours without work begin and end (4.13 "接活时间", decision 0061): the spans a person
// wrote, as moments. A span is made two moments first, by the zone's own rules, and only those are
// compared: by the clock on the wall an hour that comes twice in autumn would begin and end twice.

export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Day = (typeof DAYS)[number];

/**
 * One span: on each of `days` from `from` to `to`, `HH:MM`; `to` the earlier one, into the next
 * day.
 */
export interface Span {
  days: readonly Day[];
  from: string;
  to: string;
}

/** Whether no work is taken now, and until when that is so; null: it does not change by itself. */
export interface ClosedNow {
  closed: boolean;
  until: number | null;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Looked at so many days ahead: every span comes at least once in a week. */
const AHEAD = 9;

const formats = new Map<string, Intl.DateTimeFormat>();
function format(zone: string): Intl.DateTimeFormat {
  let f = formats.get(zone);
  if (f === undefined) {
    f = new Intl.DateTimeFormat("en-US", {
      ...{ timeZone: zone, hourCycle: "h23", calendar: "gregory", numberingSystem: "latn" },
      ...{ year: "numeric", month: "2-digit", day: "2-digit" },
      ...{ hour: "2-digit", minute: "2-digit", second: "2-digit" },
    });
    formats.set(zone, f);
  }
  return f;
}

/** What the clock on the wall shows in `zone`, as if that were UTC. */
function wall(at: number, zone: string): number {
  const p: Record<string, number> = {};
  for (const { type, value } of format(zone).formatToParts(at)) p[type] = Number(value);
  const { year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0 } = p;
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

/**
 * The moment the clock in `zone` shows `shown` (as if that were UTC): the first, where it does so
 * twice; where it never does, the first there is after it, when the clock jumped.
 */
export function momentOf(shown: number, zone: string): number {
  const offset = (at: number) => wall(at, zone) - Math.floor(at / 1000) * 1000;
  const [before, after] = [offset(shown - DAY), offset(shown + DAY)];
  const found = [shown - before, shown - after].filter((at) => wall(at, zone) === shown);
  if (found.length > 0) return Math.min(...found);
  // Between the two the clock was put forward, past `shown`: when.
  let [low, high] = [shown - DAY - before, shown + DAY - after];
  while (high - low > 1000) {
    const mid = Math.floor((low + high) / 2000) * 1000;
    if (mid <= low) break;
    if (wall(mid, zone) < shown) low = mid;
    else high = mid;
  }
  return high;
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Whether `at` is in one of the spans, and when that changes: spans that touch are one. */
export function closedAt(spans: readonly Span[], at: number, zone: string): ClosedNow {
  const today = Math.floor(wall(at, zone) / DAY) * DAY;
  const all: [number, number][] = [];
  for (const { days, from, to } of spans) {
    const [start, end] = [minutes(from), minutes(to)];
    // A day back: one that began yesterday goes on into today.
    for (let n = -1; n <= AHEAD; n += 1) {
      const day = today + n * DAY;
      // 1970-01-01 was a Thursday.
      if (!days.includes(DAYS[(day / DAY + 3) % 7] as Day)) continue;
      const begins = momentOf(day + start * MINUTE, zone);
      const ends = momentOf(day + end * MINUTE + (end <= start ? DAY : 0), zone);
      if (ends > begins) all.push([begins, ends]);
    }
  }
  all.sort((a, b) => a[0] - b[0]);
  let until: number | null = null;
  for (const [begins, ends] of all) {
    if (until === null ? begins <= at && ends > at : begins <= until) {
      until = Math.max(until ?? 0, ends);
    }
  }
  if (until === null) return { closed: false, until: all.find(([b]) => b > at)?.[0] ?? null };
  // It never ends as far as was looked: a span for every hour of the week.
  return { closed: true, until: until - at > (AHEAD - 2) * DAY ? null : until };
}

export function isZone(name: string): boolean {
  if (name === "") return false;
  try {
    format(name);
    return true;
  } catch {
    return false;
  }
}
