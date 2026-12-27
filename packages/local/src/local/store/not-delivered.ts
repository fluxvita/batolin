// What a person here wrote that ended without having been given to a session (4.13, #993): a seat
// is told of such by a notice, a person by status, for a day. Read from the run log, with the
// message itself: nothing is kept for it, and a restart changes nothing.

import type { DatabaseSync } from "node:sqlite";
import { DROPPED } from "./store.ts";

/** For how long it is said, from when it was given up. */
export const SAID_FOR_MS = 24 * 3600_000;
/** How many are given, the newest: `count` says how many there are. */
export const GIVEN_MAX = 20;

/**
 * `seat_gone`: its seat is no more. `too_long`: it waited too long. `not_allowed`: the line's rules
 * do not let it through any more. `left`: it was not sent before this computer left the line.
 * `refused`: the hub, or the seat's computer, did not take it.
 */
export type WhyNot = "seat_gone" | "too_long" | "not_allowed" | "left" | "refused";

export interface NotDelivered {
  message_id: string;
  line: string;
  /** The seat it was to: a person writes to seats only (0042). */
  seat: string;
  /** When it was written, and when given up (RFC 3339). */
  written: string;
  at: string;
  why: WhyNot;
  body: string;
}

interface Row {
  id: string;
  line: string;
  seat: string | null;
  subject: string;
  written: string;
  ts: string;
  type: string;
  reason: string | null;
  body: string;
}

/** Of an event's type and reason, as the local process writes them (messages.ts, cleanup.ts). */
export function whyNot(type: string, reason: string | null): WhyNot {
  if (type === "not_sent") return reason === "hub_unsupported" ? "refused" : "left";
  if (type === "expired") return reason === "unregistered" ? "seat_gone" : "too_long";
  // By the rules here, once they changed; or by the seat's own computer, with its code.
  if (reason?.startsWith("the rules ") === true) return "not_allowed";
  const code = /^the receiving device refused it: ([a-z_]+)$/.exec(reason ?? "")?.[1];
  if (code === "unregistered") return "seat_gone";
  if (code === "expired") return "too_long";
  return code === "not_allowed" ? "not_allowed" : "refused";
}

/**
 * `user`: whose this computer is on the hub, as messages of theirs say it; null on none, or not told
 * yet: then only those written here with no name are the person's. Another's words are never given
 * as theirs, rather is one of their own left out.
 *
 * Two reads, however many there are: local.status is asked for often, and the local process does
 * nothing else meanwhile. The run log has no index by message.
 */
export function notDelivered(
  db: DatabaseSync,
  now: number,
  user: string | null,
): { count: number; messages: NotDelivered[] } {
  // Not one the person took out themselves (queue.drop).
  const ended = db
    .prepare(
      `SELECT m.id, m.line, e.seat, m.subject, m.ts AS written, e.ts, e.type, e.reason, m.body
         FROM events e JOIN messages m ON m.id = e.message_id
        WHERE e.ts >= ? AND e.type IN ('expired', 'rejected', 'not_sent')
          AND coalesce(e.reason, '') <> ? AND m.from_kind = 'person'
          AND (m.from_name IS NULL OR m.from_name = ?)
        ORDER BY e.seq DESC`,
    )
    .all(new Date(now - SAID_FOR_MS).toISOString(), DROPPED, user) as unknown as Row[];
  if (ended.length === 0) return { count: 0, messages: [] };
  // One that was in a session once is not among them, whatever became of it since: an ack that
  // never came, say.
  const handed = new Set<string>();
  const ids = JSON.stringify([...new Set(ended.map((r) => r.id))]);
  const since = ended.reduce(
    (t, r) => (r.written < t ? r.written : t),
    ended[0]?.written as string,
  );
  for (const h of db
    .prepare(
      `SELECT message_id, seat FROM events WHERE ts >= ? AND type = 'handed'
          AND message_id IN (SELECT value FROM json_each(?))`,
    )
    .iterate(since, ids) as Iterable<{ message_id: string; seat: string }>) {
    handed.add(`${h.message_id}\0${h.seat}`);
  }
  const seen = new Set<string>();
  const messages = ended.flatMap((r): NotDelivered[] => {
    const seat = r.seat ?? /^seat\.([^.]+)$/.exec(r.subject)?.[1];
    const key = `${r.id}\0${seat}`;
    // The last word of each.
    if (seat === undefined || seen.has(key) || handed.has(key)) return [];
    seen.add(key);
    const { id, line, written, ts, body } = r;
    return [
      {
        ...{ message_id: id, line, seat, written },
        at: ts,
        why: whyNot(r.type, r.reason),
        body,
      },
    ];
  });
  return { count: messages.length, messages: messages.slice(0, GIVEN_MAX) };
}
