// A message's fields as a publisher gives them (4.14 msg.publish, the envelope's format): the
// checks shared by the local process (msg.publish) and the relay (the envelope a device sends,
// 5.10). Pure: no I/O.

import { ProtocolError } from "./errors.ts";
import { LIMITS } from "./limits.ts";
import { isCanonicalUlid } from "./names.ts";
import { type DeliveryMode, MODES } from "./rules.ts";
import { isSubject } from "./subjects.ts";

/** At most this many refs, each at most this many UTF-8 bytes (4.14). */
export const MAX_REFS = 32;
export const MAX_REF_BYTES = 1024;
/** `author` and `dedup_key`: at most this many UTF-8 bytes (4.14). */
export const MAX_SHORT_BYTES = 256;

const ENCODER = new TextEncoder();
const bytes = (text: string) => ENCODER.encode(text).length;

/** The fields of a message a publisher gives, checked. */
export interface MessageFields {
  subject: string;
  body: string;
  deliver: DeliveryMode;
  reply_to: string | null;
  refs: string[];
  dedup_key?: string;
  author?: string;
}

/**
 * Checks a message's fields for a publisher of `kind` in 4.15's order: the subject's shape and
 * `$sys` (`bad_request`), the body, `deliver`, `reply_to`, `refs`, `dedup_key` and `author` (a
 * source's only), then the body's size (`body_too_large`). Throws ProtocolError.
 */
export function messageFields(p: Record<string, unknown>, kind: "seat" | "source"): MessageFields {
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
    ...(typeof dedupKey === "string" ? { dedup_key: dedupKey } : {}),
    ...(typeof author === "string" ? { author } : {}),
  };
}

function bad(message: string): ProtocolError {
  return new ProtocolError("bad_request", message);
}
