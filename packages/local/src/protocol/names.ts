// Syntax of names and identifiers on the wire (specification 4.14, "names and message objects").

const NAME_RE = /^[a-z0-9_-]+$/;
const NAME_MAX_BYTES = 64;

/** A seat, source or line name: one 4.3 segment, `[a-z0-9_-]+`, at most 64 bytes. */
export function isName(value: unknown): value is string {
  return typeof value === "string" && value.length <= NAME_MAX_BYTES && NAME_RE.test(value);
}

/**
 * A ULID in canonical form: 26 characters of uppercase Crockford base32 (no I, L, O, U),
 * the first at most `7` so the value fits in 128 bits. Used for message ids and `reply_to`.
 */
export function isCanonicalUlid(value: unknown): value is string {
  return typeof value === "string" && /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(value);
}

/** The default line of a device (specification 4.2). */
export const DEFAULT_LINE = "default";
