// A message's fields as a publisher gives them (4.14 msg.publish, the envelope's format): the
// checks shared by the local process (msg.publish) and the relay (the envelope a device sends,
// 5.10). Pure: no I/O.

import { ProtocolError } from "./errors.ts";
import { LIMITS } from "./limits.ts";
import { isCanonicalUlid, isName } from "./names.ts";
import { type DeliveryMode, MODES } from "./rules.ts";
import { isSubject } from "./subjects.ts";

/** At most this many refs, each at most this many UTF-8 bytes (4.14). */
export const MAX_REFS = 32;
export const MAX_REF_BYTES = 1024;
/** `author` and `dedup_key`: at most this many UTF-8 bytes (4.14). */
export const MAX_SHORT_BYTES = 256;

/** What a sender may say of its message (4.14 `mark`, 0042): its own word, checked by nobody. */
export const MARKS = ["progress", "question", "done"] as const;
export type Mark = (typeof MARKS)[number];
export const isMark = (v: unknown): v is Mark => MARKS.some((m) => m === v);

const ENCODER = new TextEncoder();
const bytes = (text: string) => ENCODER.encode(text).length;

/** The fields of a message a publisher gives, checked. */
export interface MessageFields {
  subject: string;
  body: string;
  deliver: DeliveryMode;
  /** Only when true (4.6): the sending seat asks that it not wait to go along with others. */
  urgent?: true;
  reply_to: string | null;
  refs: string[];
  /** What the sender says it is (0042); absent for none. Never a source's. */
  mark?: Mark;
  dedup_key?: string;
  author?: string;
}

/**
 * Checks a message's fields for a publisher of `kind` in 4.15's order: the subject's shape and
 * `$sys` (`bad_request`), the body, `deliver`, `reply_to`, `refs`, `dedup_key` and `author` (a
 * source's only), `urgent` (a seat's, to a seat), `mark` (not a source's), then the body's size (`body_too_large`). Throws ProtocolError.
 */
export function messageFields(
  p: Record<string, unknown>,
  kind: "seat" | "source",
  /** An envelope from another device (5.10), which may know more marks than this version. */
  sent = false,
): MessageFields {
  const subject = p["subject"];
  if (typeof subject !== "string" || !isSubject(subject)) {
    throw bad("subject must be a subject of one of the four forms of 4.3");
  }
  if (subject.startsWith("$sys.")) throw bad("only the local process publishes to $sys");
  const body = p["body"];
  if (typeof body !== "string") throw bad("body must be a string");
  const deliver = p["deliver"] ?? "now";
  if (!MODES.includes(deliver as DeliveryMode))
    throw bad("deliver must be now, turn, passive or hold");
  const replyTo = p["reply_to"] ?? null;
  if (replyTo !== null && !isCanonicalUlid(replyTo)) {
    throw bad("reply_to must be a message id (a ULID in canonical form) or null");
  }
  const refs = p["refs"] ?? [];
  if (
    !Array.isArray(refs) ||
    refs.length > MAX_REFS ||
    !refs.every((r) => typeof r === "string" && bytes(r) <= MAX_REF_BYTES)
  ) {
    throw bad(`refs must be at most ${MAX_REFS} strings of at most ${MAX_REF_BYTES} bytes`);
  }
  const dedupKey = p["dedup_key"];
  const author = p["author"];
  if (kind === "seat") {
    if (dedupKey !== undefined || author !== undefined) {
      throw bad("dedup_key and author are for sources");
    }
  } else {
    if (typeof dedupKey !== "string" || dedupKey === "" || bytes(dedupKey) > MAX_SHORT_BYTES) {
      throw bad(`a source's dedup_key is required: a string of 1 to ${MAX_SHORT_BYTES} bytes`);
    }
    if (author !== undefined && (typeof author !== "string" || bytes(author) > MAX_SHORT_BYTES)) {
      throw bad(`author must be a string of at most ${MAX_SHORT_BYTES} bytes`);
    }
  }
  const urgent = p["urgent"];
  if (urgent !== undefined) {
    if (kind !== "seat") throw bad("urgent is for seats");
    if (typeof urgent !== "boolean") throw bad("urgent must be true or false");
    if (urgent && !subject.startsWith("seat.")) {
      throw bad("urgent is for a message to a seat, not to a Thread");
    }
  }
  const mark = p["mark"] ?? null;
  if (mark !== null) {
    if (kind === "source") throw bad("mark is not for sources");
    // One of a later version: the message goes on without it, and the word goes nowhere.
    if (!isMark(mark) && !sent) throw bad(`mark must be ${MARKS.join(", ")} or null`);
  }
  const size = bytes(body);
  if (size > LIMITS.body) {
    throw new ProtocolError("body_too_large", `the body is ${size} bytes; at most ${LIMITS.body}`);
  }
  return {
    subject,
    body,
    deliver: deliver as DeliveryMode,
    reply_to: replyTo as string | null,
    refs: refs as string[],
    ...(urgent === true ? { urgent } : {}),
    ...(isMark(mark) ? { mark } : {}),
    ...(typeof dedupKey === "string" ? { dedup_key: dedupKey } : {}),
    ...(typeof author === "string" ? { author } : {}),
  };
}

function bad(message: string): ProtocolError {
  return new ProtocolError("bad_request", message);
}

// ---- the envelope between devices and the relay (5.10 msg.send, msg.deliver) ----

/** A message's envelope as it goes through the relay: only the fields 4.14 defines. */
export interface Envelope extends MessageFields {
  id: string;
  line: string;
  ts: string;
  from: { kind: "seat"; name: string; instance: string } | { kind: "source"; name: string };
  origin: "session" | "external";
  sig: string | null;
}

/** `<holder>.<local sequence>`, the holder from 1 (4.14 `from`). */
const INSTANCE = /^([1-9]\d*)\.(\d+)$/;
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/** The holder in an instance name, or null when it is not one. */
export function instanceHolder(instance: string): number | null {
  const m = INSTANCE.exec(instance);
  return m === null ? null : Number(m[1]);
}

/**
 * Checks an envelope (5.10: the relay's check of what a device sends, a boundary; a receiving
 * device's again, a guardrail): the id a canonical ULID, the line a name, ts an RFC 3339 time,
 * from a seat (with its instance) or a source, origin matching it (never system), sig a string
 * or null, and the message's fields as a publisher of that kind gives them. Throws
 * ProtocolError (bad_request, body_too_large).
 */
export function parseEnvelope(p: Record<string, unknown>): Envelope {
  const id = p["id"];
  if (!isCanonicalUlid(id)) throw bad("id must be a ULID in canonical form");
  const line = p["line"];
  if (!isName(line)) throw bad("line must be a name");
  const ts = p["ts"];
  if (typeof ts !== "string" || !isRfc3339(ts)) throw bad("ts must be an RFC 3339 time");
  const f = p["from"];
  if (typeof f !== "object" || f === null || Array.isArray(f)) throw bad("from must be an object");
  const fr = f as Record<string, unknown>;
  const kind = fr["kind"];
  if (kind !== "seat" && kind !== "source") throw bad("from.kind must be seat or source");
  const name = fr["name"];
  if (!isName(name)) throw bad("from.name must be a name");
  const origin = kind === "seat" ? "session" : "external";
  if (p["origin"] !== origin) throw bad(`origin must be ${origin} for a ${kind}`);
  let from: Envelope["from"];
  if (kind === "seat") {
    const instance = fr["instance"];
    if (typeof instance !== "string" || instanceHolder(instance) === null) {
      throw bad("from.instance must be <holder>.<sequence>");
    }
    from = { kind, name, instance };
  } else {
    from = { kind, name };
  }
  const sig = p["sig"] ?? null;
  if (sig !== null && typeof sig !== "string") throw bad("sig must be a string or null");
  return { id, line, ts, from, origin, ...messageFields(p, kind, true), sig };
}

/** An RFC 3339 date and time whose date and time exist (no February 30th, no hour 24). */
export function isRfc3339(text: string): boolean {
  const m = RFC3339.exec(text);
  if (m === null) return false;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number) as number[];
  const t = new Date(Date.UTC(y as number, (mo as number) - 1, d, h, mi, s));
  return (
    t.getUTCFullYear() === y &&
    t.getUTCMonth() === (mo as number) - 1 &&
    t.getUTCDate() === d &&
    t.getUTCHours() === h &&
    t.getUTCMinutes() === mi &&
    t.getUTCSeconds() === s
  );
}
