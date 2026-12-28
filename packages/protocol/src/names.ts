// Syntax of names and identifiers on the wire (specification 4.14, "names and message objects").

const NAME_RE = /^[a-z0-9_-]+$/;
const NAME_MAX_BYTES = 64;

/** A seat, source or line name: one 4.3 segment, `[a-z0-9_-]+`, at most 64 bytes. */
export function isName(value: unknown): value is string {
  return typeof value === "string" && value.length <= NAME_MAX_BYTES && NAME_RE.test(value);
}

/** Seat and source names that may not be used (4.3): `system` is batolin's own notices'. */
const RESERVED_NAMES: ReadonlySet<string> = new Set(["system"]);

/**
 * Whether `name` is reserved as a seat or source name (4.3, 4.6: in the text delivered into a
 * session, `from system` is batolin's own notices). Line names are not affected; nor is isName.
 */
export function isReservedName(name: unknown): boolean {
  return typeof name === "string" && RESERVED_NAMES.has(name);
}

/** Why a reserved name is refused, for the messages that refuse it. */
export const RESERVED_REASON = "system is reserved: batolin's own notices come from system";

/**
 * Whether `name` is reserved as a seat name (4.3, 4.6 as of decision records 0037 and 0042):
 * `system`, and `source` and `person`, as `From source <name>` and `From person <user>` in the text
 * delivered into a session name a source and a person.
 */
export function isReservedSeatName(name: unknown): boolean {
  return isReservedName(name) || name === "source" || name === "person";
}

/** Why a reserved seat name is refused. */
export const RESERVED_SEAT_REASON =
  "system, source and person are reserved: batolin's own notices come from system, sources from source <name>, a person's messages from person <user>";

/**
 * A ULID in canonical form: 26 characters of uppercase Crockford base32 (no I, L, O, U),
 * the first at most `7` so the value fits in 128 bits. Used for message ids and `reply_to`.
 */
export function isCanonicalUlid(value: unknown): value is string {
  return typeof value === "string" && /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(value);
}

/** The default line of a device (specification 4.2). */
export const DEFAULT_LINE = "default";
