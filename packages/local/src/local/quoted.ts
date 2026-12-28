// The parts of a person's message (4.14 `parts`, decision 0059) as they are kept and sent, from
// what was asked for: a quoted message's words and sender are looked up here, never the asker's to
// say. Pure but for what it is given.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import {
  type AskedPart,
  type Part,
  type QuoteFrom,
  type QuotePart,
  quoteText,
  sentParts,
} from "@fluxvita/batolin-protocol/parts.ts";
import type { StoredMessage } from "./store/store.ts";

export interface QuotedOptions {
  /** The message `given` (an id, whole or short) on the line of the one sent; throws not_found. */
  message(given: string): StoredMessage;
  /** Who writes: their stable identifier, null on a line only here. */
  user: string | null;
  /** Whether a seat is on this device: its session's record is read here only. */
  here(seat: string): boolean;
}

/** The parts asked for, whole and checked as the relay will check them, with `body`'s size. */
export function wholeParts(
  asked: readonly AskedPart[],
  body: string,
  o: QuotedOptions,
): Part[] | null {
  const parts = asked.map((p): Part => {
    if (p.kind === "file") return p;
    if ("seat" in p) {
      if (!o.here(p.seat)) {
        throw new ProtocolError("unknown_name", `there is no seat ${p.seat} on this computer`);
      }
      return { kind: "quote", from: { kind: "seat", name: p.seat }, ...words(p.text) };
    }
    const m = o.message(p.message_id);
    return { kind: "quote", from: writer(m, o.user), message_id: m.id, ...words(m.body) };
  });
  return sentParts(parts, body);
}

/**
 * Whose words a message is. A person's only when it is the one who writes: "an earlier message of
 * your user" is batolin's word for it (4.6). Without a user on either side, the line was only here
 * then or is now: a person's message goes to their own seats alone, so what is kept here is this
 * computer's user's.
 */
function writer(m: StoredMessage, user: string | null): QuoteFrom {
  if (m.from.kind === "system") throw bad("a notice of batolin's cannot be quoted");
  if (m.from.kind === "person") {
    if (m.from.user !== null && user !== null && m.from.user !== user) {
      throw bad("a message written under another account cannot be quoted");
    }
    return { kind: "person" };
  }
  return { kind: m.from.kind, name: m.from.name };
}

/**
 * What is quoted of a text: from its first word on, at most a quote's length. A kept body may hold
 * what a part may not (NUL, half a character), which the relay would refuse the message for.
 */
function words(text: string): Pick<QuotePart, "text" | "cut"> {
  const clean = text.replaceAll("\0", "").toWellFormed().trimStart();
  if (clean === "") throw bad("there are no words to quote in that message");
  return quoteText(clean);
}

function bad(message: string): ProtocolError {
  return new ProtocolError("bad_request", message);
}
