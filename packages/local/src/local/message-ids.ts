// Message ids as callers give them (4.6 "短 id", 4.14 `ambiguous`; decision record 0037): the
// whole id, or a prefix or suffix of it (at least 4 characters, any case) unique among the
// messages the caller can see. The text delivered into a session gives short ids (suffixes), so
// `batolin reply`, `batolin msg get`, `seat.wait`'s `after` and `send --reply-to` take them; a
// person copying from elsewhere may give either end.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isCanonicalUlid } from "@fluxvita/batolin-protocol/names.ts";
import { SHORT_ID_MIN } from "./store/store.ts";

/** The most candidates an `ambiguous` refusal lists (4.14). */
export const AMBIGUOUS_MAX = 10;

/** How many matches are looked at before the caller's sight narrows them (a guardrail). */
const MATCHES_LOOKED_AT = 200;

/**
 * A part of an id as given: Crockford base32, any case, at least SHORT_ID_MIN characters and
 * shorter than an id (26 that are not a valid id are not one: the caller refuses them).
 */
const PART = new RegExp(`^[0-9A-HJKMNP-TV-Z]{${SHORT_ID_MIN},25}$`);

/**
 * The whole message id `given` stands for. A whole id (any case) is that id, whether or not it
 * is there: the caller's own lookup says not_found. A prefix or suffix is looked for among the
 * messages `find` gives, those `sees` keeps: one is it; none is not_found; more is ambiguous,
 * with up to AMBIGUOUS_MAX whole ids as `candidates`. Anything else is returned as given (the
 * caller's own lookup refuses it).
 */
export function resolveMessageId(
  given: string,
  find: (part: string, limit: number) => string[],
  sees: (id: string) => boolean,
): string {
  const part = given.toUpperCase();
  if (isCanonicalUlid(part)) return part;
  if (!PART.test(part)) return given;
  const found = find(part, MATCHES_LOOKED_AT).filter(sees);
  if (found.length === 0) throw new ProtocolError("not_found", `no message ${given}`);
  if (found.length > 1) {
    const candidates = found.slice(0, AMBIGUOUS_MAX);
    throw new ProtocolError(
      "ambiguous",
      `${given} is more than one message: give more of its id (${candidates.join(", ")})`,
      { candidates },
    );
  }
  return found[0] as string;
}

/**
 * `resolve`, but where it finds no message for what `seat` gave and that is the marker of one it was
 * given (4.6), not_found names the message by its short id, `id` in the details too. Another
 * seat's marker is as anything else that is no id: nothing is said of it.
 */
export function notTheMarker(
  store: { shortId(line: string, id: string): string; getMessage(id: string): unknown },
  markers: { messageOf(line: string, seat: string, given: string): string | null },
  o: { line: string; seat: string | null; given: string },
  resolve: () => string,
): string {
  try {
    return resolve();
  } catch (err) {
    if (!(err instanceof ProtocolError) || err.code !== "not_found" || o.seat === null) throw err;
    const its = markers.messageOf(o.line, o.seat, o.given);
    if (its === null || store.getMessage(its) === null) throw err;
    const id = store.shortId(o.line, its);
    throw new ProtocolError(
      "not_found",
      `${o.given} is the marker of a message, not its id: ${id}`,
      { id },
    );
  }
}
