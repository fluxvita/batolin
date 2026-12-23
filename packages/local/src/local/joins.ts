// What becomes of the sessions that joined a seat (4.2 "加入记录", 0045), judged on each session
// list: which come back to their seat, in which order those that wait for one take it, whose record
// is of no more use. Judged alone here; adapters.ts does what comes of it.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import type { DepartureRecord, JoinRecord, SessionKey } from "./store/joins.ts";

/** How long a session not seen is remembered (4.2, an initial value). */
export const JOIN_KEPT_MS = 90 * 24 * 60 * 60 * 1000;

/** A session that is open: in its adapter's list, with a process of its own if the host has them. */
export interface OpenSession extends SessionKey {
  name: string | null;
}

/** What is so now, beside the records. */
export interface JoinView {
  now: number;
  /** The sessions of the host that are open. */
  open: readonly OpenSession[];
  /**
   * Whether the host's adapter, since it last connected, has listed all of that account: only
   * then is a session not in `open` closed.
   */
  complete: (account: string) => boolean;
  /** The seat this session is the live instance of, if any. */
  seatOf: (session: SessionKey) => { line: string; seat: string } | null;
  /** The session that is the seat's live instance: `other` when it is none of a session list. */
  holder: (line: string, seat: string) => string | "other" | null;
  /** Whether another device holds the name (a line on the cloud, 5.0). */
  elsewhere: (line: string, seat: string) => boolean;
}

export interface JoinVerdict {
  /** Records whose seat went to another session while they were closed ("" when not known). */
  superseded: { record: JoinRecord; by: string }[];
  /** Records of no more use: long not seen, or superseded and since told so. */
  drop: { record: JoinRecord; why: "told" | "old" }[];
  /** Named as another seat since (also while closed): the record goes with the name (4.2). */
  renamed: { record: JoinRecord; line: string; seat: string }[];
  /** For each seat, the sessions to be it, in the order they take it. */
  waiting: { line: string; seat: string; records: JoinRecord[] }[];
}

const same = (a: SessionKey, b: SessionKey) =>
  a.host === b.host && a.account === b.account && a.sessionId === b.sessionId;

/** The seat a session's name says, `<line>:<seat>`, or null. */
export function seatNamed(name: string | null): { line: string; seat: string } | null {
  const colon = name?.indexOf(":") ?? -1;
  if (name === null || colon < 0) return null;
  const [line, seat] = [name.slice(0, colon), name.slice(colon + 1)];
  return isName(line) && isName(seat) ? { line, seat } : null;
}

export function judgeJoins(records: readonly JoinRecord[], v: JoinView): JoinVerdict {
  const verdict: JoinVerdict = { superseded: [], drop: [], renamed: [], waiting: [] };
  const seats = new Map<string, JoinVerdict["waiting"][number]>();
  // In the order they were first seen open; those seen at once, in the order of the list.
  const place = (r: JoinRecord) => v.open.findIndex((o) => same(o, r));
  const ordered = [...records].sort(
    (a, b) => (a.since ?? v.now) - (b.since ?? v.now) || place(a) - place(b),
  );
  for (const record of ordered) {
    const { line, seat } = record;
    const open = v.open.find((o) => same(o, record));
    if (open === undefined) {
      if (!v.complete(record.account)) continue;
      const holder = v.holder(line, seat);
      if (record.supersededBy !== null && record.since !== null) {
        verdict.drop.push({ record, why: "told" });
      } else if (v.now - record.seen > JOIN_KEPT_MS) {
        verdict.drop.push({ record, why: "old" });
      } else if (record.supersededBy !== null) {
        continue;
      } else if (holder !== null && holder !== record.sessionId) {
        verdict.superseded.push({ record, by: holder === "other" ? "" : holder });
      } else if (v.elsewhere(line, seat)) {
        verdict.superseded.push({ record, by: "" });
      }
      continue;
    }
    if (record.supersededBy !== null) continue;
    // A seat already: this one, or the one its environment says for this run (BATOLIN_SEAT).
    if (v.seatOf(record) !== null) continue;
    const named = open.name === record.name ? null : seatNamed(open.name);
    if (named !== null && (named.line !== line || named.seat !== seat)) {
      verdict.renamed.push({ record, ...named });
      continue;
    }
    const k = `${line}\u0000${seat}`;
    const at = seats.get(k) ?? { line, seat, records: [] };
    at.records.push(record);
    seats.set(k, at);
  }
  verdict.waiting = [...seats.values()];
  return verdict;
}

/** Whether a session that left is still not to be taken by its name: until that is another. */
export const stillLeft = (d: DepartureRecord, name: string | null): boolean => d.name === name;

/** The departures of no more use: long not seen, and their account's list says they are closed. */
export function oldDepartures(
  records: readonly DepartureRecord[],
  v: Pick<JoinView, "now" | "open" | "complete">,
): DepartureRecord[] {
  return records.filter(
    (d) =>
      v.now - d.seen > JOIN_KEPT_MS && v.complete(d.account) && !v.open.some((o) => same(o, d)),
  );
}
