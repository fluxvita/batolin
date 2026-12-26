// Subjects (specification 4.3): their syntax and kinds, subscription patterns with wildcards,
// transliterating an external name into a segment, and the hard-coded parts of who may publish
// to or subscribe to which kind of subject. The rules (4.5) are applied on top of these.
//
// Pure: no node:net, no node:fs.

import { isName } from "./names.ts";

/** At most this many segments in a subject or pattern (4.3). */
export const MAX_SEGMENTS = 16;
/** At most this many UTF-8 bytes in a subject or pattern (4.3). */
export const MAX_SUBJECT_BYTES = 256;

const SEGMENT = /^[a-z0-9_-]+$/;
const ENCODER = new TextEncoder();
/** The first segment of a system subject starts with `$`. */
const SYSTEM_SEGMENT = /^\$[a-z0-9_-]+$/;

/** A plain segment: `[a-z0-9_-]+`. */
export function isSegment(value: string): boolean {
  return SEGMENT.test(value);
}

/** The kinds of subject (4.3). */
export type SubjectKind = "seat" | "thread" | "person" | "sys_seat" | "sys_notice";

export type Subject =
  /** `seat.<seat>`: the seat's inbox. */
  | { kind: "seat"; seat: string }
  /** `t.<system>.<object…>`: a Thread; at least one object segment. */
  | { kind: "thread"; system: string; object: string[] }
  /**
   * `person.<id>`: to a person (0042): `local` on a line only here, else the user's stable identifier
   * as encodeSegment writes it. No seat subscribes to it, and it wakes none.
   */
  | { kind: "person"; id: string }
  /** `$sys.seat.<seat>`: the seat's state. */
  | { kind: "sys_seat"; seat: string }
  /** `$sys.notice.<seat>`: system notices for the seat. */
  | { kind: "sys_notice"; seat: string };

export type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };

const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

/** Splits and checks what subjects and patterns share: segment count and byte length. */
function splitChecked(text: string, what: string): Parsed<string[]> {
  if (typeof text !== "string" || text === "") return fail(`${what} is empty`);
  if (ENCODER.encode(text).length > MAX_SUBJECT_BYTES) {
    return fail(`${what} is longer than ${MAX_SUBJECT_BYTES} bytes`);
  }
  const segments = text.split(".");
  if (segments.length > MAX_SEGMENTS) {
    return fail(`${what} has more than ${MAX_SEGMENTS} segments`);
  }
  return { ok: true, value: segments };
}

/**
 * Parses a subject (no wildcards) into its kind. A subject is valid only in one of the five
 * shapes of 4.3; seat names are names (4.14: at most 64 bytes).
 */
export function parseSubject(text: string): Parsed<Subject> {
  const split = splitChecked(text, "a subject");
  if (!split.ok) return split;
  const segs = split.value;
  for (const [i, s] of segs.entries()) {
    const ok = i === 0 ? SEGMENT.test(s) || SYSTEM_SEGMENT.test(s) : SEGMENT.test(s);
    if (!ok) return fail(`segment ${i + 1} of the subject (${JSON.stringify(s)}) is not valid`);
  }
  const [first, second, third] = segs;
  if (first === "seat") {
    if (segs.length !== 2 || second === undefined || !isName(second)) {
      return fail("a seat subject is seat.<seat>");
    }
    return { ok: true, value: { kind: "seat", seat: second } };
  }
  if (first === "t") {
    if (segs.length < 3 || second === undefined) {
      return fail("a Thread subject is t.<system>.<object…>, with at least one object segment");
    }
    return { ok: true, value: { kind: "thread", system: second, object: segs.slice(2) } };
  }
  if (first === "person") {
    if (segs.length !== 2 || second === undefined) return fail("a person's subject is person.<id>");
    return { ok: true, value: { kind: "person", id: second } };
  }
  if (first === "$sys") {
    if (segs.length === 3 && third !== undefined && isName(third)) {
      if (second === "seat") return { ok: true, value: { kind: "sys_seat", seat: third } };
      if (second === "notice") return { ok: true, value: { kind: "sys_notice", seat: third } };
    }
    return fail("a system subject is $sys.seat.<seat> or $sys.notice.<seat>");
  }
  return fail("a subject starts with seat, t, person or $sys");
}

export function isSubject(text: string): boolean {
  return parseSubject(text).ok;
}

/**
 * A subscription pattern: segments, each a plain segment, a `$` segment written out (first only),
 * `*` (exactly one segment) or `>` (one or more; last only).
 */
export function parsePattern(text: string): Parsed<string[]> {
  const split = splitChecked(text, "a pattern");
  if (!split.ok) return split;
  const segs = split.value;
  for (const [i, s] of segs.entries()) {
    if (s === ">") {
      if (i !== segs.length - 1) return fail("> may only be the last segment of a pattern");
      continue;
    }
    if (s === "*") continue;
    const ok = i === 0 ? SEGMENT.test(s) || SYSTEM_SEGMENT.test(s) : SEGMENT.test(s);
    if (!ok) return fail(`segment ${i + 1} of the pattern (${JSON.stringify(s)}) is not valid`);
  }
  return { ok: true, value: segs };
}

export function isPattern(text: string): boolean {
  return parsePattern(text).ok;
}

/**
 * Whether `pattern` matches `subject`. `*` matches exactly one segment and `>` one or more, but
 * neither matches a segment that starts with `$`: a system segment is matched only by itself
 * written out. An invalid pattern or subject matches nothing.
 */
export function matches(pattern: string, subject: string): boolean {
  const p = parsePattern(pattern);
  if (!p.ok || !isSubject(subject)) return false;
  return matchSegments(p.value, subject.split("."));
}

function matchSegments(pattern: string[], subject: string[]): boolean {
  for (let i = 0; i < pattern.length; i++) {
    const p = pattern[i] as string;
    if (p === ">") {
      const rest = subject.slice(i);
      return rest.length >= 1 && rest.every((s) => !s.startsWith("$"));
    }
    const s = subject[i];
    if (s === undefined) return false;
    if (p === "*") {
      if (s.startsWith("$")) return false;
    } else if (p !== s) {
      return false;
    }
  }
  return pattern.length === subject.length;
}

/** The subject of the person on a line only here (4.3). */
export const LOCAL_PERSON = "person.local";
/**
 * What a seat may write for its own user's subject (4.14, 0055): the local process puts the real one
 * in its place before anything is kept, sent or judged. No address: nobody is reached by it.
 */
export const OWN_PERSON = "person.me";

// ---- transliterating an external name into a segment ----

const KEEP = /^[a-z0-9-]$/;

/**
 * Transliterates an external name into one segment, one-to-one: the UTF-8 bytes one at a time;
 * `[a-z0-9-]` kept; every other byte (uppercase letters and `_` included) written as `_` plus two
 * lowercase hex digits; the empty name is a single `_`. `Acme` → `_41cme`, `a_b` → `a_5fb`.
 * Throws for a string that is not well-formed UTF-16 (a lone surrogate would not round-trip).
 */
export function encodeSegment(name: string): string {
  if (!name.isWellFormed()) throw new Error("the name has a lone surrogate");
  if (name === "") return "_";
  let out = "";
  for (const byte of ENCODER.encode(name)) {
    const ch = String.fromCharCode(byte);
    out += KEEP.test(ch) ? ch : `_${byte.toString(16).padStart(2, "0")}`;
  }
  return out;
}

const DECODER = new TextDecoder("utf-8", { fatal: true });

/**
 * The name a segment was transliterated from, or null when the segment is not one encodeSegment
 * makes: a `_` not followed by two lowercase hex digits (except the lone `_` of the empty name),
 * an escape for a byte that is kept as it is, other characters, or bytes that are not UTF-8.
 */
export function decodeSegment(segment: string): string | null {
  if (segment === "_") return "";
  if (segment === "") return null;
  const bytes: number[] = [];
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i] as string;
    if (KEEP.test(ch)) {
      bytes.push(ch.charCodeAt(0));
      continue;
    }
    if (ch !== "_") return null;
    const hex = segment.slice(i + 1, i + 3);
    if (!/^[0-9a-f]{2}$/.test(hex)) return null;
    const byte = Number.parseInt(hex, 16);
    // A kept byte written as an escape would give a second spelling of the same name.
    if (KEEP.test(String.fromCharCode(byte))) return null;
    bytes.push(byte);
    i += 2;
  }
  try {
    return DECODER.decode(Uint8Array.from(bytes));
  } catch {
    return null;
  }
}

// ---- who may publish and subscribe (the hard-coded parts of 4.3) ----

/** Who is publishing or subscribing: the 4.14 caller kinds, plus the local process itself. */
export type Actor =
  | { kind: "seat"; name: string }
  | { kind: "source"; name: string }
  | { kind: "unclaimed" }
  | { kind: "operator" }
  | { kind: "adapter" }
  | { kind: "local" };

export type Verdict = { ok: true } | { ok: false; reason: string };
const allowed: Verdict = { ok: true };

/**
 * Whether `actor` may publish to `subject` as far as 4.3 hard-codes it; the rules (4.5) may
 * still refuse. Only seats and operators (as a person, 0042) publish to `seat.*`, and an operator
 * nowhere else; seats and sources publish to `t.…`, and sources nowhere else; only seats publish to
 * `person.*` (to their own user's: the caller's to check); only the local process publishes to
 * `$sys.*`, and no client does. Unclaimed sessions and adapters do not publish (4.2, 4.14).
 */
export function mayPublish(actor: Actor, subject: string): Verdict {
  const parsed = parseSubject(subject);
  if (!parsed.ok) return fail(parsed.reason);
  const kind = parsed.value.kind;
  if (kind === "sys_seat" || kind === "sys_notice") {
    return actor.kind === "local" ? allowed : fail("only the local process publishes to $sys");
  }
  switch (actor.kind) {
    case "seat":
      return allowed;
    case "source":
      return kind === "thread" ? allowed : fail("a source publishes only to t.…");
    case "operator":
      return kind === "seat" ? allowed : fail("a person writes to seats only: seat.<seat>");
    case "local":
      return fail("the local process publishes only to $sys");
    default:
      return fail(`a caller of kind ${actor.kind} cannot publish`);
  }
}

/** Whether the pattern can match `<first>.<y>` for some seat name `y` other than `self`. */
function reachesOtherSeat(p: string[], first: string, self: string): boolean {
  const [p0, p1] = p;
  if (p0 === ">") return !first.startsWith("$");
  if (p0 !== first && !(p0 === "*" && !first.startsWith("$"))) return false;
  if (p.length !== 2 || p1 === undefined) return false;
  return p1 === "*" || p1 === ">" || p1 !== self;
}

/** Whether the pattern can match `$sys.notice.<y>` for some seat name `y` other than `self`. */
function reachesOtherNotice(p: string[], self: string): boolean {
  const [p0, p1, p2] = p;
  if (p0 !== "$sys" || p1 === undefined) return false;
  if (p1 === ">") return true; // matches notice.<y> for every y
  if (p1 !== "notice" && p1 !== "*") return false;
  if (p.length !== 3 || p2 === undefined) return false;
  return p2 === "*" || p2 === ">" || p2 !== self;
}

/**
 * Whether `actor` may subscribe to `pattern` as far as 4.3 hard-codes it; the rules (4.5) may
 * still refuse. Subscriptions belong to seats (4.4, 4.14). Only seat x may subscribe to
 * `seat.<x>` and `$sys.notice.<x>`: a pattern that could match those subjects of another seat
 * (a wildcard in that place included) is refused.
 */
export function maySubscribe(actor: Actor, pattern: string): Verdict {
  const parsed = parsePattern(pattern);
  if (!parsed.ok) return fail(parsed.reason);
  if (actor.kind !== "seat") return fail("only seats subscribe");
  const p = parsed.value;
  if (p[0] === "person") return fail("no seat subscribes to person.…");
  if (reachesOtherSeat(p, "seat", actor.name)) {
    return fail("only seat x may subscribe to seat.<x>");
  }
  if (reachesOtherNotice(p, actor.name)) {
    return fail("only seat x may subscribe to $sys.notice.<x>");
  }
  return allowed;
}

// ---- containment and intersection of patterns (4.15, "订阅的判断") ----
/**
 * Whether pattern `outer` contains pattern `inner`: every subject `inner` can match, `outer`
 * matches too. Segment by segment (4.15): `outer`'s `>` contains one or more remaining segments of
 * `inner` (its `>` included); `outer`'s `*` contains one literal segment or `*`; a literal contains
 * only the same literal; `inner`'s `>` is contained only by `>`. A `$` segment of `inner` is
 * contained only by the same literal (wildcards never match `$`). False if either is invalid.
 */
export function contains(outer: string, inner: string): boolean {
  const a = parsePattern(outer);
  const s = parsePattern(inner);
  if (!a.ok || !s.ok) return false;
  const A = a.value;
  const S = s.value;
  for (let i = 0; i < A.length; i++) {
    const p = A[i] as string;
    const q = S[i];
    if (q === undefined) return false;
    if (p === ">") return S.slice(i).every((x) => !x.startsWith("$"));
    if (q === ">") return false;
    if (p === "*") {
      if (q.startsWith("$")) return false;
      continue;
    }
    if (p !== q) return false;
  }
  return A.length === S.length;
}

/**
 * Whether some subject (a valid one, of the five forms of 4.3) matches both patterns. False if
 * either is invalid.
 */
export function intersects(left: string, right: string): boolean {
  const p = parsePattern(left);
  const q = parsePattern(right);
  if (!p.ok || !q.ok) return false;
  const merged = merge(p.value, q.value);
  if (merged === null) return false;
  for (const candidate of instances(merged)) {
    if (isSubject(candidate) && matches(left, candidate) && matches(right, candidate)) return true;
  }
  return false;
}

/**
 * The segments both patterns require, or null if they conflict. A literal wins over a wildcard;
 * where one pattern has `>`, the other's remaining segments are kept (at least one); `>` with `>`
 * stays `>`.
 */
function merge(a: string[], b: string[]): string[] | null {
  const out: string[] = [];
  for (let i = 0; ; i++) {
    const x = a[i];
    const y = b[i];
    if (x === undefined && y === undefined) return out;
    if (x === ">" && y === ">") return [...out, ">"];
    if (x === ">") return y === undefined ? null : [...out, ...b.slice(i)];
    if (y === ">") return x === undefined ? null : [...out, ...a.slice(i)];
    if (x === undefined || y === undefined) return null;
    if (x === "*") out.push(y);
    else if (y === "*" || x === y) out.push(x);
    else return null;
  }
}

/**
 * A few concrete subjects that cover every way `segments` can match a valid subject: wildcards in
 * the first two positions take the literals that decide the form (seat, t, person, notice), other
 * wildcards a plain name, and a trailing `>` one to three plain segments.
 */
function instances(segments: string[]): string[] {
  const choices = segments.map((s, i) => {
    if (s === "*" || s === ">") {
      if (i === 0) return ["seat", "t", "person"];
      if (i === 1) return ["seat", "notice", "x"];
      return ["x"];
    }
    return [s];
  });
  const tail = segments.at(-1) === ">";
  const base = tail ? choices.slice(0, -1) : choices;
  const tailChoices = tail ? (choices.at(-1) as string[]) : [];
  const out: string[] = [];
  const walk = (i: number, acc: string[]): void => {
    if (i === base.length) {
      if (!tail) {
        out.push(acc.join("."));
        return;
      }
      for (const first of tailChoices) {
        for (let extra = 0; extra < 3; extra++) {
          out.push([...acc, first, ...Array.from({ length: extra }, () => "x")].join("."));
        }
      }
      return;
    }
    for (const c of base[i] as string[]) walk(i + 1, [...acc, c]);
  };
  walk(0, []);
  return out;
}
