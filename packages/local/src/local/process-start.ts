// When a process started, as one absolute time: what tells a recorded process from a later one
// that has its pid (4.2, 4.14). `ps` prints it (lstart) by the wall clock of its time zone, so
// it is run in UTC (ps.ts) and read here only; nobody else reads or compares what ps printed.
//
// Kept in the store as RFC 3339 in UTC. An older batolin kept what ps printed, in the time zone
// of that moment, which was not kept: such a value (WallStart) is the start of a process when
// some time zone's offset explains the difference (sameStart), so sessions that run through an
// upgrade stay recognised, wherever and in whichever season it was written.

/** Unix milliseconds. */
export type ProcessStart = number;

/** An older batolin's: the wall clock's time in an unknown time zone, read as if it were UTC. */
export interface WallStart {
  wall: number;
}

/** A start as the store gives it. */
export type RecordedStart = ProcessStart | WallStart;

/** How far apart two readings of one start may be (Linux makes it from the boot time, rounded). */
export const START_TOLERANCE_MS = 1000;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LSTART = /^\w{3} (\w+) +(\w+) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/;

/**
 * ps's lstart ("Wed Dec  2 15:46:09 2026"; the day before the month in some locales, which an
 * older batolin may have recorded), read as UTC; null if it is not one.
 */
export function parseLstart(text: string): ProcessStart | null {
  const m = LSTART.exec(text);
  if (m === null) return null;
  const [, a = "", b = "", h, min, s, year] = m;
  const [name, day] = MONTHS.includes(a) ? [a, b] : [b, a];
  const month = MONTHS.indexOf(name);
  if (month < 0 || !/^\d{1,2}$/.test(day)) return null;
  return Date.UTC(Number(year), month, Number(day), Number(h), Number(min), Number(s));
}

/** As the store keeps it; an older batolin reads this as the same time (it parses it). */
export function startText(start: RecordedStart | null): string | null {
  // One read from an older record is never written again: nothing says which time it was.
  return typeof start === "number" ? new Date(start).toISOString() : null;
}

/** What the store kept: startText's, or what ps printed for an older batolin; null if neither. */
export function readStart(text: string | null): RecordedStart | null {
  if (text === null) return null;
  const wall = parseLstart(text);
  if (wall !== null) return { wall };
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : at;
}

/** Offsets from UTC in use since 1972 are quarters of an hour, from -12:00 to +14:00. */
const QUARTER_MS = 15 * 60_000;
const OFFSETS = { min: -12 * 4 * QUARTER_MS, max: 14 * 4 * QUARTER_MS };

/**
 * Whether two starts are the same process start, within START_TOLERANCE_MS. An older record
 * matches one some time zone's wall clock showed so: another process that got the pid within a
 * day would have to have started a whole number of quarters of an hour from it, to the second.
 */
export function sameStart(a: RecordedStart | null, b: RecordedStart | null): boolean {
  if (a === null || b === null) return false;
  if (typeof a === "number" && typeof b === "number") return near(a, b);
  if (typeof a !== "number" && typeof b !== "number") return near(a.wall, b.wall);
  const [wall, at] =
    typeof a === "number" ? [(b as WallStart).wall, a] : [a.wall, b as ProcessStart];
  const offset = Math.round((wall - at) / QUARTER_MS) * QUARTER_MS;
  return offset >= OFFSETS.min && offset <= OFFSETS.max && near(wall - offset, at);
}

const near = (a: number, b: number) => Math.abs(a - b) <= START_TOLERANCE_MS;
