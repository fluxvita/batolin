// What a connection on a seat's own endpoint may ask (4.14 "席位专用的端点", decision 0044): the
// seat's own messages and the little it needs to know of others. A session in a host's sandbox is
// on the other end, so this is an allowlist, of requests and of their parameters: a request or a
// parameter added to the protocol later is refused here until it is put in this table.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";

/** The seat an endpoint belongs to. */
export interface GateSeat {
  line: string;
  name: string;
}

/** Each request taken, with the parameters taken with it. */
export const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  // Not `urgent`: interrupting others is not for a session in a sandbox (4.6).
  "msg.publish": ["subject", "body", "deliver", "reply_to", "refs", "mark", "notify"],
  "msg.get": ["message_id", "as", "mark_read", "offset", "max_bytes"],
  "msg.recent": ["subject", "limit", "before"],
  "inbox.take": ["at", "max_bytes", "wait_ms"],
  "inbox.ack": ["ids", "stage", "reason"],
  "sub.add": ["subject", "fallback"],
  "sub.remove": ["subject"],
  "sub.list": ["seat"],
  "queue.list": ["seat"],
  "rules.explain": ["seat"],
  "cap.set": ["subject", "deliver"],
  // Not session_id, observed: which session it is, and what its host says, is the adapter's.
  "seat.report": ["seq", "state", "waiting_for", "capabilities"],
  "status.get": ["seat"],
  "status.follow": ["seats"],
  "seat.wait": ["seat", "until", "timeout_ms", "after"],
  "rules.show": ["line"],
  // Its own line's, and read only: a change comes with title or about, and nothing is taken (0058).
  "line.describe": [],
  "stream.close": ["stream"],
};

/** Of its own seat only. */
const OWN_SEAT: ReadonlySet<string> = new Set(["sub.list", "queue.list", "rules.explain"]);

/** Requests that answer with state objects (4.14); status.follow sends them as events. */
const STATES: ReadonlySet<string> = new Set(["status.get", "seat.wait"]);

/** What such a session sees of another seat, or of a source: who is there, and whether it hears. */
const SEEN_OF_OTHERS = [
  ...["line", "seat", "state", "since", "device_name", "reply_blocked"],
  // What tells a seat from a source: a source has none (4.14).
  "instance",
  // To see whom to give work to (0057).
  ...["title", "about"],
] as const;

function refused(why: string): ProtocolError {
  return new ProtocolError("not_allowed", `${why}: this is a sandboxed seat's own endpoint`);
}

/**
 * Checks a request, and gives the frame its handler gets. Throws not_allowed for one that is not
 * taken. A seat left out where it would mean all of them is the endpoint's own.
 */
export function gate(
  op: string,
  frame: Readonly<Record<string, unknown>>,
  seat: GateSeat,
): Record<string, unknown> {
  const params = Object.hasOwn(ALLOWED, op) ? ALLOWED[op] : undefined;
  if (params === undefined) throw refused(`${op} is not taken here`);
  for (const key of Object.keys(frame)) {
    if (key === "id" || key === "op" || params.includes(key)) continue;
    throw refused(`${op} does not take ${JSON.stringify(key)} here`);
  }
  if (OWN_SEAT.has(op)) {
    if (frame["seat"] !== undefined && frame["seat"] !== seat.name) {
      throw refused(`${op} is for ${seat.name} only`);
    }
    return { ...frame, seat: seat.name };
  }
  if (op === "rules.show") {
    if (frame["line"] !== undefined && frame["line"] !== seat.line) {
      throw refused(`${op} is for the line ${seat.line} only`);
    }
    return { ...frame, line: seat.line };
  }
  // batolin's own: only what it has said to this seat (4.6). Others' states, with status.*.
  const { subject } = frame;
  if (op === "msg.recent" && typeof subject === "string") mayRead(subject, seat.name);
  // Others' states are asked for with status.*, which shows less. A wildcard matches no word that
  // begins with $ (4.4), so what is written out is all there is to see to.
  if (op === "sub.add" && typeof subject === "string" && subject.startsWith("$")) {
    throw refused("sub.add does not take a subject of batolin's own ($sys)");
  }
  return { ...frame };
}

/**
 * Throws not_allowed for a message on one of batolin's own subjects that is not a notice to this
 * seat: others' states are among them. For msg.recent, and for msg.get, once the id is a message.
 */
export function mayRead(subject: string, name: string): void {
  if (!subject.startsWith("$") || subject === `$sys.notice.${name}`) return;
  throw refused("of batolin's own subjects ($sys) only the notices to this seat are read");
}

/** A state object as this endpoint shows it: the seat's own whole, another's a few keys. */
function shownState(state: unknown, seat: GateSeat): unknown {
  if (typeof state !== "object" || state === null || Array.isArray(state)) return null;
  const o = state as Record<string, unknown>;
  if (o["line"] === seat.line && o["seat"] === seat.name) return o;
  return Object.fromEntries(
    SEEN_OF_OTHERS.filter((k) => Object.hasOwn(o, k)).map((k) => [k, o[k]]),
  );
}

/** A request's result as this endpoint gives it. */
export function shownResult(op: string, result: unknown, seat: GateSeat): unknown {
  if (!STATES.has(op)) return result;
  return Array.isArray(result) ? result.map((o) => shownState(o, seat)) : shownState(result, seat);
}

/** The events of status.follow besides `state`, which say no more than a name and a reason. */
const PLAIN_EVENTS: ReadonlySet<string> = new Set(["synced", "gone", "lost", "end"]);

/**
 * An event of status.follow, the one stream there is here, as this endpoint gives it; null for one
 * that is not known here, which is not sent.
 */
export function shownEvent(
  event: Readonly<Record<string, unknown>>,
  seat: GateSeat,
): Record<string, unknown> | null {
  if (event["event"] === "state") {
    return {
      event: "state",
      stream: event["stream"],
      status: shownState(event["status"], seat),
    };
  }
  return PLAIN_EVENTS.has(String(event["event"])) ? { ...event } : null;
}
