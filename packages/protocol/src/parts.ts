// What a person's message carries beside its body (4.14 `parts`, `also_to`; decision 0059): words
// of others it quotes, text files, and the other seats it was written to as well. The checks shared
// by the local process (msg.publish) and the relay (5.10). Pure: no I/O.

import { ProtocolError } from "./errors.ts";
import { LIMITS } from "./limits.ts";
import { isCanonicalUlid, isName } from "./names.ts";

/** The version from which an envelope may have `parts` (5.10): said in hello by who checks them. */
export const PARTS_ENVELOPE = 3;

/** Limits of 4.14, initial values; sizes in UTF-8 bytes. */
export const MAX_PARTS = 8;
export const MAX_QUOTE_BYTES = 2 * 1024;
export const MAX_FILE_BYTES = 64 * 1024;
export const MAX_PARTS_BYTES = 128 * 1024;
export const MAX_FILE_NAME_BYTES = 255;
/** The other seats one message is written to: five with its own recipient. */
export const MAX_ALSO_TO = 4;

/** Whose words a quote is. A person: the message's own sender, at an earlier time. */
export type QuoteFrom =
  | { kind: "seat"; name: string }
  /** The name as it was kept, when it was: one that is no name is not written out (4.6). */
  | { kind: "source"; name?: string }
  | { kind: "person" };

/** A quote as it is kept and sent. Without `message_id`: from a session's record. */
export interface QuotePart {
  kind: "quote";
  from: QuoteFrom;
  message_id?: string;
  text: string;
  /** Only when true: `text` is the beginning of what was quoted. */
  cut?: true;
}

export interface FilePart {
  kind: "file";
  name: string;
  text: string;
}

export type Part = QuotePart | FilePart;

/**
 * A part as msg.publish takes it (4.14): of a quoted message its id alone, as the local process
 * looks up its sender and its words itself.
 */
export type AskedPart =
  | { kind: "quote"; message_id: string }
  | { kind: "quote"; seat: string; text: string }
  | FilePart;

const ENCODER = new TextEncoder();
const bytes = (text: string) => ENCODER.encode(text).length;

/** What a file's name may not have: `/`, control characters, and those nobody sees. */
const NOT_IN_A_NAME = /[/\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

/**
 * `parts` as msg.publish gives them, checked; null when there are none. The message a quote names
 * may be a short id (4.6), so its form is not looked at here. The sizes of quotes are for
 * `checkSizes`, once their words are there.
 */
export function askedParts(value: unknown): AskedPart[] | null {
  return (
    listOf(value)?.map((p, i): AskedPart => {
      if (p["kind"] === "file") return fileOf(p, i);
      if (p["kind"] !== "quote") throw bad(`parts[${i}].kind must be quote or file`);
      const { message_id: id, seat, text } = p;
      if (id !== undefined) {
        // Its words and its sender are looked up: given as well, they would seem to count.
        if (seat !== undefined || text !== undefined || p["from"] !== undefined) {
          throw bad(`parts[${i}] quotes a message by its message_id alone`);
        }
        if (typeof id !== "string" || id === "") throw bad(`parts[${i}].message_id must be an id`);
        return { kind: "quote", message_id: id };
      }
      if (!isName(seat)) throw bad(`parts[${i}] needs a message_id, or a seat and a text`);
      return { kind: "quote", seat, text: quotedText(text, i) };
    }) ?? null
  );
}

/**
 * `parts` of an envelope (5.10), checked, their sizes too, with `body`'s; null when there are none.
 * Only the fields 4.14 defines are kept.
 */
export function sentParts(value: unknown, body: string): Part[] | null {
  const parts = listOf(value)?.map((p, i): Part => {
    if (p["kind"] === "file") return fileOf(p, i);
    if (p["kind"] !== "quote") throw bad(`parts[${i}].kind must be quote or file`);
    const { message_id: id, cut } = p;
    if (id !== undefined && !isCanonicalUlid(id)) {
      throw bad(`parts[${i}].message_id must be a ULID in canonical form`);
    }
    if (cut !== undefined && typeof cut !== "boolean") {
      throw bad(`parts[${i}].cut must be true or false`);
    }
    return {
      kind: "quote",
      from: quoteFrom(p["from"], i),
      ...(id === undefined ? {} : { message_id: id as string }),
      text: quotedText(p["text"], i),
      ...(cut === true ? { cut } : {}),
    };
  });
  if (parts === undefined) return null;
  checkSizes(parts, body);
  return parts;
}

/** Refuses parts that are too large: each, all of them, and with the body (`body_too_large`). */
export function checkSizes(parts: readonly Part[], body: string): void {
  parts.forEach((p, i) => {
    const max = p.kind === "quote" ? MAX_QUOTE_BYTES : MAX_FILE_BYTES;
    const size = bytes(p.text);
    if (size > max) throw tooLarge(`parts[${i}] is ${size} bytes; at most ${max}`);
  });
  const all = partsBytes(parts);
  if (all > MAX_PARTS_BYTES) {
    throw tooLarge(`the parts are ${all} bytes together; at most ${MAX_PARTS_BYTES}`);
  }
  const whole = all + bytes(body);
  if (whole > LIMITS.body) {
    throw tooLarge(`the body and the parts are ${whole} bytes; at most ${LIMITS.body}`);
  }
}

/** What the parts count for in a queue, beside the body (4.10): their texts. */
export function partsBytes(parts: readonly Part[]): number {
  return parts.reduce((n, p) => n + bytes(p.text), 0);
}

/** A quote's words within its limit, cut at a whole character, and whether they were cut. */
export function quoteText(text: string): { text: string; cut?: true } {
  if (bytes(text) <= MAX_QUOTE_BYTES) return { text };
  let size = 0;
  let end = 0;
  for (const ch of text) {
    size += bytes(ch);
    if (size > MAX_QUOTE_BYTES) break;
    end += ch.length;
  }
  return { text: text.slice(0, end), cut: true };
}

/**
 * `also_to` (4.14), checked: the other seats, each named once, the recipient `to` not among them;
 * null when there are none.
 */
export function alsoTo(value: unknown, to: string): string[] | null {
  if (value === undefined || value === null) return null;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MAX_ALSO_TO ||
    !value.every((n) => isName(n)) ||
    new Set([...value, to]).size !== value.length + 1
  ) {
    throw bad(`also_to must be 1 to ${MAX_ALSO_TO} names of other seats, each once`);
  }
  return value as string[];
}

function listOf(value: unknown): Record<string, unknown>[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PARTS) {
    throw bad(`parts must be a list of 1 to ${MAX_PARTS}`);
  }
  value.forEach((p: unknown, i) => {
    if (typeof p !== "object" || p === null || Array.isArray(p)) {
      throw bad(`parts[${i}] must be an object`);
    }
  });
  return value as Record<string, unknown>[];
}

function fileOf(p: Record<string, unknown>, i: number): FilePart {
  const name = p["name"];
  if (
    typeof name !== "string" ||
    name === "" ||
    bytes(name) > MAX_FILE_NAME_BYTES ||
    NOT_IN_A_NAME.test(name) ||
    !name.isWellFormed()
  ) {
    throw bad(
      `parts[${i}].name must be a file's name: at most ${MAX_FILE_NAME_BYTES} bytes, no / or unseen characters`,
    );
  }
  return { kind: "file", name, text: textOf(p["text"], i) };
}

function quoteFrom(value: unknown, i: number): QuoteFrom {
  const { kind, name } = (typeof value === "object" && value !== null ? value : {}) as {
    kind?: unknown;
    name?: unknown;
  };
  if (kind === "seat" && isName(name)) return { kind, name };
  if (kind === "person" && name === undefined) return { kind };
  if (kind === "source" && name === undefined) return { kind };
  if (kind === "source" && typeof name === "string" && bytes(name) <= MAX_FILE_NAME_BYTES) {
    return { kind, name };
  }
  throw bad(`parts[${i}].from must be a seat with its name, a source or a person`);
}

/** A quote says something. */
function quotedText(value: unknown, i: number): string {
  const text = textOf(value, i);
  if (text.trim() === "") throw bad(`parts[${i}].text is empty`);
  return text;
}

function textOf(value: unknown, i: number): string {
  if (typeof value !== "string") throw bad(`parts[${i}].text must be a string`);
  if (value.includes("\0") || !value.isWellFormed()) {
    throw bad(`parts[${i}].text must be UTF-8 text without NUL`);
  }
  return value;
}

function bad(message: string): ProtocolError {
  return new ProtocolError("bad_request", message);
}

function tooLarge(message: string): ProtocolError {
  return new ProtocolError("body_too_large", message);
}
