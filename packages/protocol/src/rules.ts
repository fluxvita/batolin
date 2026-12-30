// The rules file of a line (specification 4.5, 4.15): strict validation into a model, and the
// decisions made from it, on top of the hard-coded parts of 4.3 (subjects.ts).
//
// Pure: no node:net, no node:fs. Reading the file, caching and the "adopted" record are in
// src/local/rules-store.ts.

import { type JsonValue, parseJson, pointerOf } from "./json-strict.ts";
import {
  isName,
  isReservedName,
  isReservedSeatName,
  RESERVED_REASON,
  RESERVED_SEAT_REASON,
} from "./names.ts";
import {
  type Actor,
  contains,
  intersects,
  isPattern,
  isSubject,
  matches,
  mayPublish,
  maySubscribe,
  OWN_PERSON,
  parsePattern,
  parseSubject,
  type Verdict,
} from "./subjects.ts";

// ---- the model ----

/** An entry of a name list: an exact name, or a prefix (4.15 "名字的写法"). */
export type NameEntry = { exact: string } | { prefix: string };

export type DeliveryMode = "now" | "turn" | "passive" | "hold";
/** From most to least intrusive (4.6). */
/**
 * The longest rules text the control plane takes and a device submits (5.10 "交给控制面的规则",
 * initial value): one limit for both sides.
 */
export const RULES_TEXT_MAX_BYTES = 256 * 1024;

export const MODES: readonly DeliveryMode[] = ["now", "turn", "passive", "hold"];

export interface Lists {
  /**
   * Null when this entry has no `allow` (the default then applies, if no matched entry has one).
   */
  allow: string[] | null;
  deny: string[];
}

export interface SeatRule {
  match: NameEntry[];
  publish: Lists;
  subscribe: Lists;
  caps: { pattern: string; mode: DeliveryMode }[];
  limits: { seat_hour?: number; sender_seat_hour?: number; person_seat_hour?: number };
}

export interface StaticSubscription {
  seat: string;
  subject: string;
  fallback: boolean;
}

export type LimitName =
  | "seat_hour"
  | "sender_seat_hour"
  | "person_seat_hour"
  | "line_external_day"
  | "line_day"
  | "queue_messages"
  | "queue_bytes";

/**
 * One entry of `devices` (4.15, version 2): the names its `match` matches are registered by this
 * device alone on a line on the cloud (5.0, 5.10). `device` is a device identifier (the JWK
 * thumbprint of its key, 5.10).
 */
export interface DeviceBinding {
  device: string;
  match: NameEntry[];
}

/**
 * The rules file versions this implementation reads (4.15): 2 adds `devices`, 3 adds `grants`
 * and `open` (decision 0019), 4 `person_seat_hour` and `person.*` in publish lists (0042).
 */
export const RULES_VERSIONS: readonly number[] = [1, 2, 3, 4];
/** The version from which the rules may name people (0042). */
export const PERSON_VERSION = 4;

/** Whether a pattern written in a publish list names people, `person.…` (4.15, version 4). */
export function namesPeople(pattern: string): boolean {
  return pattern.split(".")[0] === "person";
}

/**
 * A collaborator's entry of `grants` (4.15, version 3): what the names in that user's prefix
 * (6.1) may do, written as a `seats[]` entry is, plus their sources. `user` is a stable user
 * identifier, `<provider id>:<account>`.
 */
export interface Grant {
  user: string;
  publish: Lists;
  subscribe: Lists;
  caps: { pattern: string; mode: DeliveryMode }[];
  limits: { seat_hour?: number; sender_seat_hour?: number; person_seat_hour?: number };
  sources: Map<string, string[]>;
}

/** One side of an `open` entry: a user (null: the line's owner) and the names it matches. */
export interface OpenSide {
  user: string | null;
  match: NameEntry[];
}

/**
 * An entry of `open` (4.15, version 3, 6.2): what `from`'s matched seats and sources send may
 * reach `to`'s matched seats, at most `deliver`. One direction only.
 */
export interface Opening {
  from: OpenSide;
  to: OpenSide;
  deliver: DeliveryMode;
}

export interface Rules {
  /** The file's `version` (4.15). */
  version: number;
  /** Null: the key is absent, any name may be used. */
  names: NameEntry[] | null;
  sources: Map<string, string[]>;
  star: { hub: string } | null;
  seats: SeatRule[];
  subscriptions: StaticSubscription[];
  limits: Partial<Record<LimitName, number>>;
  /** 4.15 `devices`: empty when not written. Only the control plane acts on it (5.0). */
  devices: DeviceBinding[];
  /** 4.15 `grants` (version 3): empty when not written. */
  grants: Grant[];
  /** 4.15 `open` (version 3): empty when not written. */
  open: Opening[];
  /**
   * `collaborator`: a collaborator's view of the rules (6.2), where an absent key is not seen
   * rather than defaulted; `full` otherwise.
   */
  view: "full" | "collaborator";
}

/** The rules of a line with no rules file that was never adopted: every "不写时" default. */
export const DEFAULT_RULES: Rules = {
  version: 1,
  names: null,
  sources: new Map(),
  star: null,
  seats: [],
  subscriptions: [],
  limits: {},
  devices: [],
  grants: [],
  open: [],
  view: "full",
};

export const DEFAULT_PUBLISH_ALLOW: readonly string[] = ["seat.*", "t.>", "person.*"];
export const DEFAULT_SUBSCRIBE_ALLOW: readonly string[] = ["t.>", "$sys.seat.*"];

/** One problem found in a file (4.14 `rules.check`). */
export interface Problem {
  file: string;
  severity: "error" | "warning";
  /** JSON Pointer; "" for the whole document. */
  path: string;
  line?: number;
  column?: number;
  message: string;
}

/**
 * What the rules need to know about seats outside the rules file (4.15 cross-file checks, names
 * sessions cannot take, retiring a line). The local configuration (config.json) provides the
 * declared seats; the local process the registered ones.
 */
export interface SeatDirectory {
  /** "invalid": the local configuration is invalid; nothing it declares can be relied on. */
  state: "ok" | "invalid";
  /**
   * Changes whenever the declared or registered seats change, so shelved rules are judged again.
   */
  revision: number;
  isDeclared(line: string, name: string): boolean;
  /** A seat that registered (4.1) and still exists. */
  isRegistered(line: string, name: string): boolean;
  /** Whether the line has any declared or registered seat (4.15 "撤掉一个 line"). */
  lineHasSeats(line: string): boolean;
}

/** No local configuration and no registered seats. */
export const EMPTY_DIRECTORY: SeatDirectory = {
  state: "ok",
  revision: 0,
  isDeclared: () => false,
  isRegistered: () => false,
  lineHasSeats: () => false,
};

// ---- names ----

export function nameMatches(entries: readonly NameEntry[], name: string): boolean {
  return entries.some((e) => ("exact" in e ? e.exact === name : name.startsWith(e.prefix)));
}

/** Whether the name list could ever allow some name starting with `prefix`. */
function prefixReachable(entries: readonly NameEntry[], prefix: string): boolean {
  return entries.some((e) =>
    "exact" in e
      ? e.exact.startsWith(prefix)
      : e.prefix.startsWith(prefix) || prefix.startsWith(e.prefix),
  );
}

/**
 * The device bound to `name` by `devices` (4.15), or null when no entry matches it. At most one
 * device can match a name: rules where two could are not valid.
 */
export function boundDevice(rules: Rules, name: string): string | null {
  return rules.devices.find((d) => nameMatches(d.match, name))?.device ?? null;
}

/**
 * Whether some name could be matched by both `a` and `b` (4.15 `devices`): two equal exact
 * names, an exact name the other's prefix matches, or one prefix starting with the other.
 */
export function entriesOverlap(a: NameEntry, b: NameEntry): boolean {
  if ("exact" in a && "exact" in b) return a.exact === b.exact;
  if ("exact" in a && "prefix" in b) return a.exact.startsWith(b.prefix);
  if ("prefix" in a && "exact" in b) return b.exact.startsWith(a.prefix);
  const pa = (a as { prefix: string }).prefix;
  const pb = (b as { prefix: string }).prefix;
  return pa.startsWith(pb) || pb.startsWith(pa);
}

const showEntry = (e: NameEntry): string =>
  "exact" in e ? e.exact : `the prefix ${JSON.stringify(e.prefix)}`;

// ---- validation ----

const PREFIX_RE = /^[a-z0-9_-]{1,64}$/;
/** A device identifier: an RFC 7638 SHA-256 thumbprint in base64url, 43 characters (5.10). */
const DEVICE_RE = /^[A-Za-z0-9_-]{43}$/;

type Path = (string | number)[];

class Checker {
  readonly problems: Problem[] = [];
  private readonly file: string;
  constructor(file: string) {
    this.file = file;
  }

  error(path: Path, message: string): void {
    this.problems.push({ file: this.file, severity: "error", path: pointerOf(path), message });
  }

  warn(path: Path, message: string): void {
    this.problems.push({ file: this.file, severity: "warning", path: pointerOf(path), message });
  }

  get failed(): boolean {
    return this.problems.some((p) => p.severity === "error");
  }

  /** Errors that are cross-file conflicts (4.15), counted apart for the `files` run log reason. */
  conflicts = 0;

  conflict(path: Path, message: string): void {
    this.conflicts++;
    this.error(path, message);
  }

  /**
   * The object's members, minus `$comment…` keys (strings, ignored). Unknown keys, a non-string
   * comment and missing required keys are errors. Returns null if `value` is not an object.
   */
  object(
    value: JsonValue | undefined,
    path: Path,
    known: readonly string[],
    required: readonly string[] = [],
  ): Record<string, JsonValue> | null {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      this.error(path, "must be an object");
      return null;
    }
    const out: Record<string, JsonValue> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k.startsWith("$comment")) {
        if (typeof v !== "string") this.error([...path, k], "a $comment must be a string");
        continue;
      }
      if (!known.includes(k)) {
        this.error([...path, k], `unknown key ${JSON.stringify(k)}`);
        continue;
      }
      Object.defineProperty(out, k, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    for (const k of required) {
      if (!Object.hasOwn(out, k) && !Object.hasOwn(value, k))
        this.error(path, `missing the key ${JSON.stringify(k)}`);
    }
    return out;
  }

  array(value: JsonValue | undefined, path: Path): JsonValue[] | null {
    if (!Array.isArray(value)) {
      this.error(path, "must be an array");
      return null;
    }
    return value;
  }

  /** A seat name written out (a prefix is not one): `system` and `source` are reserved (4.3). */
  name(value: JsonValue | undefined, path: Path): string | null {
    if (typeof value !== "string" || !isName(value)) {
      this.error(path, "must be a name: [a-z0-9_-]+, at most 64 bytes");
      return null;
    }
    if (isReservedSeatName(value)) {
      this.error(path, `must not be a reserved name: ${RESERVED_SEAT_REASON}`);
      return null;
    }
    return value;
  }

  nameList(value: JsonValue | undefined, path: Path): NameEntry[] | null {
    const items = this.array(value, path);
    if (items === null) return null;
    const out: NameEntry[] = [];
    for (const [i, item] of items.entries()) {
      if (typeof item === "string") {
        const n = this.name(item, [...path, i]);
        if (n !== null) out.push({ exact: n });
        continue;
      }
      const o = this.object(item, [...path, i], ["prefix"], ["prefix"]);
      if (o === null || o["prefix"] === undefined) continue;
      const p = o["prefix"];
      if (typeof p !== "string" || !PREFIX_RE.test(p)) {
        this.error(
          [...path, i, "prefix"],
          "a prefix must be non-empty: [a-z0-9_-]+, at most 64 bytes",
        );
        continue;
      }
      out.push({ prefix: p });
    }
    return out;
  }

  /** A subscription pattern that can match one of the five forms of 4.3. */
  pattern(value: JsonValue | undefined, path: Path): string | null {
    if (typeof value !== "string") {
      this.error(path, "must be a subject pattern (a string)");
      return null;
    }
    const p = parsePattern(value);
    if (!p.ok) {
      this.error(path, p.reason);
      return null;
    }
    if (!intersects(value, value)) {
      this.error(path, "matches no subject of the five forms of 4.3");
      return null;
    }
    return value;
  }

  patternList(value: JsonValue | undefined, path: Path): string[] | null {
    const items = this.array(value, path);
    if (items === null) return null;
    const out: string[] = [];
    for (const [i, item] of items.entries()) {
      const p = this.pattern(item, [...path, i]);
      if (p !== null) out.push(p);
    }
    return out;
  }

  count(value: JsonValue | undefined, path: Path, positive: boolean): number | null {
    const min = positive ? 1 : 0;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) {
      this.error(path, positive ? "must be a positive integer" : "must be a non-negative integer");
      return null;
    }
    return value;
  }
}

const TOP_KEYS = [
  "version",
  "names",
  "sources",
  "star",
  "seats",
  "subscriptions",
  "limits",
  "manage",
  "devices",
  "grants",
  "open",
];
const LIMIT_KEYS: readonly LimitName[] = [
  "seat_hour",
  "sender_seat_hour",
  "person_seat_hour",
  "line_external_day",
  "line_day",
  "queue_messages",
  "queue_bytes",
];

/** The limits an entry of `seats` or `grants` may tighten (4.15). */
const ENTRY_LIMITS = ["seat_hour", "sender_seat_hour", "person_seat_hour"] as const;

/** Refuses a limit that a file of `version` cannot write yet. */
function tooEarly(c: Checker, k: LimitName, version: number, path: Path): boolean {
  if (k !== "person_seat_hour" || version >= PERSON_VERSION) return false;
  c.error(path, `person_seat_hour needs version ${PERSON_VERSION}`);
  return true;
}

/** The first segment of a pattern, literally. */
const firstSegment = (pattern: string): string => pattern.split(".")[0] as string;

/**
 * A Thread pattern a source may publish to: starts with `t.` and can match at least three segments.
 */
function sourcePatternOk(pattern: string): boolean {
  const segs = pattern.split(".");
  if (segs[0] !== "t") return false;
  return segs.length >= 3 || segs.at(-1) === ">";
}

/**
 * The parts a `seats[]` entry and a `grants` entry share (4.15): `publish` and `subscribe`
 * lists, `caps`, `limits` (seat_hour, sender_seat_hour, person_seat_hour), read from `o` into
 * `rule`, for a file of `version` (what a later one added is refused).
 */
function entryOf(
  c: Checker,
  o: Record<string, JsonValue>,
  path: Path,
  rule: Pick<SeatRule, "publish" | "subscribe" | "caps" | "limits">,
  version: number,
): void {
  for (const which of ["publish", "subscribe"] as const) {
    if (o[which] === undefined) continue;
    const lists = c.object(o[which], [...path, which], ["allow", "deny"]);
    if (lists === null) continue;
    for (const kind of ["allow", "deny"] as const) {
      if (lists[kind] === undefined) continue;
      const list = c.patternList(lists[kind], [...path, which, kind]) ?? [];
      for (const [j, p] of list.entries()) {
        const where = [...path, which, kind, j];
        if (which === "publish" && firstSegment(p) === "$sys") {
          c.error(where, "only the local process publishes to $sys subjects");
        }
        if (which === "publish" && namesPeople(p) && version < PERSON_VERSION) {
          c.error(where, `person.… in a publish list needs version ${PERSON_VERSION}`);
        }
        if (which === "publish" && p === OWN_PERSON) {
          c.error(where, `${OWN_PERSON} is no address: write person.* for the seats' own user`);
        }
        if (which === "subscribe") {
          const segs = p.split(".");
          if (segs[0] === "person") c.error(where, "no seat subscribes to person.… (4.3)");
          if (segs[0] === "seat" || (segs[0] === "$sys" && segs[1] === "notice")) {
            c.error(
              where,
              "seat.… and $sys.notice.… are subscribed to only by the seat itself (4.3)",
            );
          }
        }
      }
      if (kind === "allow") rule[which].allow = list;
      else rule[which].deny = list;
    }
  }
  if (o["caps"] !== undefined) {
    const keys = Object.keys((o["caps"] as Record<string, JsonValue>) ?? {}).filter(
      (k) => !k.startsWith("$comment"),
    );
    const caps = c.object(o["caps"], [...path, "caps"], keys);
    for (const [pattern, mode] of Object.entries(caps ?? {})) {
      const where = [...path, "caps", pattern];
      if (c.pattern(pattern, where) === null) continue;
      const segs = pattern.split(".");
      if (segs[0] === "seat" && segs[1] !== "*" && segs[1] !== ">") {
        c.error(where, "a cap can name only this seat's own inbox, as seat.*");
        continue;
      }
      if (typeof mode !== "string" || !(MODES as readonly string[]).includes(mode)) {
        c.error(where, `must be one of ${MODES.join(", ")}`);
        continue;
      }
      rule.caps.push({ pattern, mode: mode as DeliveryMode });
    }
  }
  if (o["limits"] !== undefined) {
    const limits = c.object(o["limits"], [...path, "limits"], [...ENTRY_LIMITS]);
    for (const k of ENTRY_LIMITS) {
      if (limits?.[k] === undefined || tooEarly(c, k, version, [...path, "limits", k])) continue;
      const n = c.count(limits[k], [...path, "limits", k], false);
      if (n !== null) rule.limits[k] = n;
    }
  }
}

/**
 * A stable user identifier (4.15 `grants`): `<provider id>:<account>`, both non-empty; the
 * account may hold colons itself (feishu's `tenant_key:open_id`), with no part of it empty. No
 * white space or control or format character anywhere (these may be shown on a terminal), and
 * at most USER_MAX bytes.
 */
const USER_RE = /^[^\s:\p{C}]+:[^\s:\p{C}]+(?::[^\s:\p{C}]+)*$/u;
const USER_MAX = 256;

/** Whether `value` is a stable user identifier as the rules write it (4.15 `grants`). */
export function isStableUser(value: unknown): value is string {
  return typeof value === "string" && Buffer.byteLength(value) <= USER_MAX && USER_RE.test(value);
}

function userOf(c: Checker, value: JsonValue | undefined, path: Path): string | null {
  if (!isStableUser(value)) {
    c.error(path, "must be a user: <provider id>:<account>, as in grants (4.15)");
    return null;
  }
  return value;
}

/**
 * 4.15 `grants` (version 3): one entry per collaborator, `user` required, the rest as a
 * `seats[]` entry has them, plus `sources` (as the top-level key). A user written twice is an
 * error. Whether `user` is a collaborator now, and whether the source names are in that user's
 * prefix, is the control plane's to check (5.10).
 */
function grantsOf(c: Checker, value: JsonValue, version: number): Grant[] {
  const out: Grant[] = [];
  const items = c.array(value, ["grants"]) ?? [];
  for (const [i, item] of items.entries()) {
    const path = ["grants", i];
    const o = c.object(
      item,
      path,
      ["user", "publish", "subscribe", "caps", "limits", "sources"],
      ["user"],
    );
    if (o === null || o["user"] === undefined) continue;
    const user = userOf(c, o["user"], [...path, "user"]);
    if (user === null) continue;
    const twice = out.findIndex((g) => g.user === user);
    if (twice >= 0) {
      c.error([...path, "user"], `this user has an entry already, /grants/${twice}`);
      continue;
    }
    const grant: Grant = {
      user,
      publish: { allow: null, deny: [] },
      subscribe: { allow: null, deny: [] },
      caps: [],
      limits: {},
      sources: new Map(),
    };
    entryOf(c, o, path, grant, version);
    if (o["sources"] !== undefined) {
      const keys = Object.keys((o["sources"] as Record<string, JsonValue>) ?? {}).filter(
        (k) => !k.startsWith("$comment"),
      );
      const sources = c.object(o["sources"], [...path, "sources"], keys);
      for (const [name, spec] of Object.entries(sources ?? {})) {
        const where = [...path, "sources", name];
        if (!isName(name)) {
          c.error(where, "a source name must be a name: [a-z0-9_-]+, at most 64 bytes");
          continue;
        }
        if (isReservedName(name)) {
          c.error(where, `a source name must not be a reserved name: ${RESERVED_REASON}`);
          continue;
        }
        const s = c.object(spec, where, ["publish"], ["publish"]);
        const list =
          s?.["publish"] === undefined ? null : c.patternList(s["publish"], [...where, "publish"]);
        for (const [j, pattern] of (list ?? []).entries()) {
          if (!sourcePatternOk(pattern)) {
            c.error(
              [...where, "publish", j],
              "a source publishes to Threads: t.… matching at least three segments",
            );
          }
        }
        grant.sources.set(name, list ?? []);
      }
    }
    out.push(grant);
  }
  return out;
}

/**
 * 4.15 `open` (version 3): `[{from, to, deliver}]`, `from` and `to` each `{user?, match}` (no
 * user: the owner), `match` a non-empty name list, the two sides different users; `deliver` one
 * of the modes, `passive` when not written.
 */
function openingsOf(c: Checker, value: JsonValue): Opening[] {
  const out: Opening[] = [];
  const items = c.array(value, ["open"]) ?? [];
  for (const [i, item] of items.entries()) {
    const path = ["open", i];
    const o = c.object(item, path, ["from", "to", "deliver"], ["from", "to"]);
    if (o === null || o["from"] === undefined || o["to"] === undefined) continue;
    const side = (which: "from" | "to"): OpenSide | null => {
      const where = [...path, which];
      const s = c.object(o[which], where, ["user", "match"], ["match"]);
      if (s === null || s["match"] === undefined) return null;
      const user = s["user"] === undefined ? null : userOf(c, s["user"], [...where, "user"]);
      if (s["user"] !== undefined && user === null) return null;
      if (Array.isArray(s["match"]) && s["match"].length === 0) {
        c.error([...where, "match"], "must not be empty");
        return null;
      }
      const match = c.nameList(s["match"], [...where, "match"]);
      if (match === null || match.length === 0) return null;
      return { user, match };
    };
    const from = side("from");
    const to = side("to");
    let deliver: DeliveryMode = "passive";
    if (o["deliver"] !== undefined) {
      if (
        typeof o["deliver"] !== "string" ||
        !(MODES as readonly string[]).includes(o["deliver"])
      ) {
        c.error([...path, "deliver"], `must be one of ${MODES.join(", ")}`);
        continue;
      }
      deliver = o["deliver"] as DeliveryMode;
    }
    if (from === null || to === null) continue;
    if (from.user === to.user) {
      c.error(path, "from and to are the same user: open is between two users (6.2)");
      continue;
    }
    out.push({ from, to, deliver });
  }
  return out;
}

export interface Validated {
  rules: Rules | null;
  problems: Problem[];
  /** Not adopted only because of cross-file conflicts (4.15): every error is one. */
  conflictOnly: boolean;
}

/**
 * Validates the text of `rules/<line>.json` (4.15). `rules` is null when any problem is an
 * error (the whole file is not adopted); warnings never prevent adoption. `directory` is used for
 * the cross-file checks (a source named like a declared or registered seat) and the warnings.
 * `localOnly`: the file is the rules of a line that is only on this device, where `devices` has
 * no effect (a warning).
 */
export function validateRules(
  text: string,
  line: string,
  file: string,
  directory: SeatDirectory = EMPTY_DIRECTORY,
  options: { localOnly?: boolean; view?: "collaborator" } = {},
): Validated {
  const parsed = parseJson(text);
  if (!parsed.ok) {
    const e = parsed.error;
    const problem: Problem =
      e.kind === "syntax"
        ? { file, severity: "error", path: "", line: e.line, column: e.column, message: e.message }
        : { file, severity: "error", path: e.pointer, message: e.message };
    return { rules: null, problems: [problem], conflictOnly: false };
  }
  const c = new Checker(file);
  // 4.15: the version first. A file of a version this implementation does not read is reported
  // as such, not for keys a later version added (devices, grants); it is not adopted.
  const v = parsed.value;
  let version = 1;
  if (v !== null && typeof v === "object" && !Array.isArray(v)) {
    const given = (v as Record<string, unknown>)["version"];
    if (given !== undefined && !RULES_VERSIONS.includes(given as number)) {
      c.error(
        ["version"],
        `version ${JSON.stringify(given)} is not supported (this implementation reads versions ${RULES_VERSIONS.slice(0, -1).join(", ")} and ${RULES_VERSIONS.at(-1)})`,
      );
      return { rules: null, problems: c.problems, conflictOnly: false };
    }
    if (given !== undefined) version = given as number;
  }
  const top = c.object(parsed.value, [], TOP_KEYS, ["version"]);
  if (top === null) return { rules: null, problems: c.problems, conflictOnly: false };
  if (top["manage"] !== undefined) {
    c.error(["manage"], "management rights (4.9) are not supported by this version");
  }

  const rules: Rules = {
    version,
    names: null,
    sources: new Map(),
    star: null,
    seats: [],
    subscriptions: [],
    limits: {},
    devices: [],
    grants: [],
    open: [],
    view: options.view ?? "full",
  };

  if (top["names"] !== undefined) rules.names = c.nameList(top["names"], ["names"]);

  if (top["sources"] !== undefined) {
    const sources = c.object(
      top["sources"],
      ["sources"],
      Object.keys(top["sources"] ?? {}).filter((k) => !k.startsWith("$comment")),
    );
    for (const [name, spec] of Object.entries(sources ?? {})) {
      const path = ["sources", name];
      if (!isName(name)) {
        c.error(path, "a source name must be a name: [a-z0-9_-]+, at most 64 bytes");
        continue;
      }
      if (isReservedName(name)) {
        c.error(path, `a source name must not be a reserved name: ${RESERVED_REASON}`);
        continue;
      }
      const o = c.object(spec, path, ["publish"], ["publish"]);
      const list =
        o?.["publish"] === undefined ? null : c.patternList(o["publish"], [...path, "publish"]);
      for (const [i, p] of (list ?? []).entries()) {
        if (!sourcePatternOk(p)) {
          c.error(
            [...path, "publish", i],
            "a source publishes to Threads: t.… matching at least three segments",
          );
        }
      }
      if (rules.names !== null && nameMatches(rules.names, name)) {
        c.error(
          path,
          "a source name must not be matched by names (sources and seats share one name space)",
        );
      }
      if (directory.state === "ok" && directory.isDeclared(line, name)) {
        c.conflict(
          path,
          "a source name must not be the name of a seat declared in the local configuration",
        );
      }
      if (directory.isRegistered(line, name)) {
        c.conflict(path, "a source name must not be the name of a seat that has registered");
      }
      rules.sources.set(name, list ?? []);
    }
  }

  if (top["star"] !== undefined) {
    const o = c.object(top["star"], ["star"], ["hub"], ["hub"]);
    const hub = o?.["hub"] === undefined ? null : c.name(o["hub"], ["star", "hub"]);
    if (hub !== null) rules.star = { hub };
  }

  if (top["seats"] !== undefined) {
    const items = c.array(top["seats"], ["seats"]) ?? [];
    for (const [i, item] of items.entries()) {
      const path = ["seats", i];
      const o = c.object(
        item,
        path,
        ["match", "publish", "subscribe", "caps", "limits"],
        ["match"],
      );
      if (o === null) continue;
      const rule: SeatRule = {
        match: o["match"] === undefined ? [] : (c.nameList(o["match"], [...path, "match"]) ?? []),
        publish: { allow: null, deny: [] },
        subscribe: { allow: null, deny: [] },
        caps: [],
        limits: {},
      };
      entryOf(c, o, path, rule, version);
      rules.seats.push(rule);
    }
  }

  if (top["limits"] !== undefined) {
    const limits = c.object(top["limits"], ["limits"], LIMIT_KEYS);
    for (const k of LIMIT_KEYS) {
      if (limits?.[k] !== undefined && tooEarly(c, k, version, ["limits", k])) continue;
      if (limits?.[k] === undefined) continue;
      const n = c.count(limits[k], ["limits", k], k === "queue_bytes");
      if (n !== null) rules.limits[k] = n;
    }
  }

  // Static subscriptions are checked against the seat lists, so they come after them.
  if (top["subscriptions"] !== undefined) {
    const items = c.array(top["subscriptions"], ["subscriptions"]) ?? [];
    for (const [i, item] of items.entries()) {
      const path = ["subscriptions", i];
      const o = c.object(item, path, ["seat", "subject", "fallback"], ["seat", "subject"]);
      if (o === null) continue;
      const seat = o["seat"] === undefined ? null : c.name(o["seat"], [...path, "seat"]);
      const subject =
        o["subject"] === undefined ? null : c.pattern(o["subject"], [...path, "subject"]);
      let fallback = false;
      if (o["fallback"] !== undefined) {
        if (typeof o["fallback"] !== "boolean")
          c.error([...path, "fallback"], "must be true or false");
        else fallback = o["fallback"];
      }
      if (seat === null || subject === null) continue;
      if (rules.subscriptions.some((s) => s.seat === seat && s.subject === subject)) {
        c.error(path, `the static subscription of ${seat} to ${subject} is written twice`);
        continue;
      }
      if (!c.failed) {
        const verdict = maySubscribeByRules(rules, seat, subject);
        if (!verdict.ok)
          c.error([...path, "subject"], `does not pass the subscription check: ${verdict.reason}`);
      }
      rules.subscriptions.push({ seat, subject, fallback });
    }
  }

  if (top["devices"] !== undefined) {
    // Without a version the file is already refused for it: no second error here.
    if (version < 2) {
      if (top["version"] !== undefined) c.error(["devices"], "devices needs version 2");
    } else rules.devices = devicesOf(c, top["devices"]);
  }

  for (const key of ["grants", "open"] as const) {
    if (top[key] === undefined) continue;
    // Without a version the file is already refused for it: no second error here.
    if (version < 3) {
      if (top["version"] !== undefined) c.error([key], `${key} needs version 3`);
    } else if (key === "grants") rules.grants = grantsOf(c, top[key], version);
    else rules.open = openingsOf(c, top[key]);
  }

  if (!c.failed) warnings(c, rules, line, directory);
  if (!c.failed && options.localOnly === true && rules.devices.length > 0) {
    c.warn(
      ["devices"],
      "this line is only on this device: devices binds names to devices on the cloud, and has no effect here",
    );
  }
  for (const key of ["grants", "open"] as const) {
    if (!c.failed && options.localOnly === true && rules[key].length > 0) {
      c.warn(
        [key],
        `this line is only on this device: ${key} is about collaborators on the cloud, and has no effect here`,
      );
    }
  }
  const errors = c.problems.filter((p) => p.severity === "error").length;
  return {
    rules: c.failed ? null : rules,
    problems: c.problems,
    conflictOnly: errors > 0 && errors === c.conflicts,
  };
}

/**
 * 4.15 `devices`: `[{device, match}]`, both required; a device written twice, or a name two
 * different devices' entries could both match, is an error.
 */
function devicesOf(c: Checker, value: JsonValue): DeviceBinding[] {
  const out: DeviceBinding[] = [];
  const items = c.array(value, ["devices"]) ?? [];
  for (const [i, item] of items.entries()) {
    const path = ["devices", i];
    const o = c.object(item, path, ["device", "match"], ["device", "match"]);
    if (o === null || o["device"] === undefined || o["match"] === undefined) continue;
    const device = o["device"];
    if (typeof device !== "string" || !DEVICE_RE.test(device)) {
      c.error(
        [...path, "device"],
        "must be a device identifier: its key's JWK thumbprint, 43 base64url characters (batolin device show)",
      );
      continue;
    }
    if (Array.isArray(o["match"]) && o["match"].length === 0) {
      c.error([...path, "match"], "must not be empty");
      continue;
    }
    const match = c.nameList(o["match"], [...path, "match"]);
    // A malformed entry is reported by nameList: none is left out silently.
    if (match === null || match.length === 0) continue;
    const twice = out.findIndex((d) => d.device === device);
    if (twice >= 0) {
      c.error([...path, "device"], `this device is written already, in /devices/${twice}`);
      continue;
    }
    for (const [j, e] of match.entries()) {
      for (const other of out) {
        const clash = other.match.find((f) => entriesOverlap(e, f));
        if (clash !== undefined) {
          c.error(
            [...path, "match", j],
            `a name both ${showEntry(e)} and ${showEntry(clash)} match would be bound to two devices`,
          );
        }
      }
    }
    out.push({ device, match });
  }
  return out;
}

/** The "提示" of 4.15: reported, never a reason to reject. */
function warnings(c: Checker, rules: Rules, line: string, directory: SeatDirectory): void {
  const known = (name: string) =>
    rules.names === null ||
    nameMatches(rules.names, name) ||
    (directory.state === "ok" && directory.isDeclared(line, name));
  if (rules.star !== null) {
    const hub = rules.star.hub;
    if (!known(hub))
      c.warn(["star", "hub"], `the hub ${hub} is not a name names allows, nor a declared seat`);
    for (const [i, rule] of rules.seats.entries()) {
      const onlyHub = rule.match.every((e) => "exact" in e && e.exact === hub);
      if (onlyHub) continue;
      for (const [j, p] of (rule.publish.allow ?? []).entries()) {
        const segs = p.split(".");
        if (segs[0] === "seat" && !(segs.length === 2 && segs[1] === hub)) {
          c.warn(
            ["seats", i, "publish", "allow", j],
            `the star preset lets seats other than ${hub} send only to seat.${hub}`,
          );
        }
      }
    }
  }
  for (const [i, rule] of rules.seats.entries()) {
    for (const cap of rule.caps) {
      if (MODES.indexOf(cap.mode) >= MODES.indexOf("passive")) continue;
      if (["t.>", "$sys.seat.*", "$sys.notice.*"].some((p) => intersects(cap.pattern, p))) {
        c.warn(
          ["seats", i, "caps", cap.pattern],
          `${cap.mode} is above the passive default for Threads and system subjects; a rule cap only tightens, so it has no effect there`,
        );
      }
    }
  }
  if (rules.names !== null) {
    const names = rules.names;
    for (const [i, rule] of rules.seats.entries()) {
      for (const [j, e] of rule.match.entries()) {
        const reachable = "exact" in e ? known(e.exact) : prefixReachable(names, e.prefix);
        if (!reachable)
          c.warn(
            ["seats", i, "match", j],
            "names never allows this, and it is not a declared seat",
          );
      }
    }
    for (const [i, s] of rules.subscriptions.entries()) {
      if (!known(s.seat))
        c.warn(
          ["subscriptions", i, "seat"],
          `${s.seat} is not a name names allows, nor a declared seat`,
        );
    }
  }
}

// ---- whose names (6.1, 6.2) ----

/**
 * Who the names of a line belong to (6.1): its collaborators, each with the name prefix that is
 * theirs, from the control plane (5.10 sync.pull `collaborators`; a collaborator's device knows
 * only its own entry). Whose a name is comes from one source: `ownerOf` when given (the control
 * plane's list by prefix on the cloud, `sync.pull`'s `names[].user` on a device), else the
 * prefixes. Every name no collaborator has is the owner's.
 */
export interface Parties {
  collaborators: readonly { user: string; prefix: string }[];
  /**
   * The user a name belongs to (a collaborator's stable identifier), or null for the owner's.
   * Absent: by the collaborators' prefixes.
   */
  ownerOf?: (name: string) => string | null;
}

/** Whose a name is by the collaborators' prefixes (6.1): the resolver the control plane uses. */
export function byPrefix(
  collaborators: readonly { user: string; prefix: string }[],
): (name: string) => string | null {
  return (name) => collaborators.find((c) => name.startsWith(c.prefix))?.user ?? null;
}

/** A line without collaborators: every name is the owner's. */
export const NO_PARTIES: Parties = { collaborators: [] };

/** The collaborator `name` belongs to, or null: the owner's name (6.1). By `ownerOf` if given. */
export function partyOf(name: string, parties: Parties = NO_PARTIES): string | null {
  // What the resolver gives, as it is (its errors too). Never `?? null` here: an unknown would
  // become the owner's, and the owner's keys give more than a collaborator's grant.
  return (parties.ownerOf ?? byPrefix(parties.collaborators))(name);
}

/** Rules that allow nothing: what a collaborator's view says of names it does not see. */
const NOTHING: Rules = {
  version: 3,
  names: [],
  sources: new Map(),
  star: null,
  seats: [
    {
      match: [{ prefix: "" }],
      publish: { allow: [], deny: [] },
      subscribe: { allow: [], deny: [] },
      caps: [],
      limits: {},
    },
  ],
  subscriptions: [],
  limits: {},
  devices: [],
  grants: [],
  open: [],
  view: "collaborator",
};

/**
 * The rules that judge what `name` may do itself (4.15, 6.2): whose it is by `partyOf`; the
 * owner's keys for the owner's names; for a collaborator's name, that user's `grants` entry
 * alone, as one `seats[]` entry for the name (publishing by default only to `seat.*`, not to
 * Threads), with the top-level `limits`. In a collaborator's view, a name of anyone else (the
 * owner, or a collaborator not its own) is not seen: nothing is allowed by it (that side is the
 * relay's to check, 5.3). Whether a message may cross users at all is `openedFor`'s.
 */
export function rulesFor(rules: Rules, name: string, parties: Parties = NO_PARTIES): Rules {
  const user = partyOf(name, parties);
  if (user === null) return rules.view === "collaborator" ? NOTHING : rules;
  // In a view, only its collaborator is seen: another's names, whatever says whose they are,
  // allow nothing here (their absent grant is not the defaults).
  if (rules.view === "collaborator" && !parties.collaborators.some((c) => c.user === user)) {
    return NOTHING;
  }
  const grant = rules.grants.find((g) => g.user === user);
  return {
    version: rules.version,
    names: null,
    sources: grant?.sources ?? new Map(),
    star: null,
    seats: [
      {
        // This name alone: whose it is was settled above, whatever its prefix.
        match: [{ exact: name }],
        publish: {
          allow: grant?.publish.allow ?? [...COLLABORATOR_PUBLISH_ALLOW],
          deny: grant?.publish.deny ?? [],
        },
        subscribe: grant?.subscribe ?? { allow: null, deny: [] },
        caps: grant?.caps ?? [],
        limits: grant?.limits ?? {},
      },
    ],
    subscriptions: [],
    limits: rules.limits,
    devices: [],
    grants: [],
    open: [],
    view: rules.view,
  };
}

/** A collaborator's default publish allow list (4.15 `grants`): seats and people, no Threads. */
export const COLLABORATOR_PUBLISH_ALLOW: readonly string[] = ["seat.*", "person.*"];

/** A name and the user it belongs to (null: the owner), one end of a message (6.2). */
export interface PartyName {
  user: string | null;
  name: string;
}

/**
 * Whether a message from `from` may reach `to` across users (4.15 `open`, 6.2), and at most how
 * intrusively: the most intrusive `deliver` of the entries matching both ends, or null when none
 * does. Each side is matched by its user first, then by name. Only for two different users; the
 * same user's messages are not `open`'s.
 */
export function openedFor(rules: Rules, from: PartyName, to: PartyName): DeliveryMode | null {
  let best: DeliveryMode | null = null;
  for (const o of rules.open) {
    if (o.from.user !== from.user || o.to.user !== to.user) continue;
    if (!nameMatches(o.from.match, from.name) || !nameMatches(o.to.match, to.name)) continue;
    if (best === null || MODES.indexOf(o.deliver) < MODES.indexOf(best)) best = o.deliver;
  }
  return best;
}

/**
 * Whom the seat `to` is open to: each other user that has an entry of `open` to it, once, with the
 * most intrusive `deliver` of theirs. By the entries alone: also where that user has no name yet
 * that an entry's `from` matches, for they may take one.
 */
export function openedTo(
  rules: Rules,
  to: PartyName,
): { user: string | null; deliver: DeliveryMode }[] {
  const by = new Map<string | null, DeliveryMode>();
  for (const o of rules.open) {
    if (o.to.user !== to.user || o.from.user === to.user) continue;
    if (!nameMatches(o.to.match, to.name)) continue;
    const had = by.get(o.from.user);
    if (had === undefined || MODES.indexOf(o.deliver) < MODES.indexOf(had))
      by.set(o.from.user, o.deliver);
  }
  return [...by].map(([user, deliver]) => ({ user, deliver }));
}

// ---- decisions ----

function entriesFor(rules: Rules, seat: string): SeatRule[] {
  return rules.seats.filter((r) => nameMatches(r.match, seat));
}

/**
 * A seat's effective lists: the union over its matched entries; the default allow if none has one.
 */
export function listsFor(
  rules: Rules,
  seat: string,
  which: "publish" | "subscribe",
  parties: Parties = NO_PARTIES,
): { allow: string[]; deny: string[] } {
  return listsOf(rulesFor(rules, seat, parties), seat, which);
}

/** listsFor over rules already narrowed to the seat's party (rulesFor): applied once only. */
function listsOf(
  rules: Rules,
  seat: string,
  which: "publish" | "subscribe",
): { allow: string[]; deny: string[] } {
  const entries = entriesFor(rules, seat);
  const withAllow = entries.filter((r) => r[which].allow !== null);
  const allow =
    withAllow.length === 0
      ? [...(which === "publish" ? DEFAULT_PUBLISH_ALLOW : DEFAULT_SUBSCRIBE_ALLOW)]
      : withAllow.flatMap((r) => r[which].allow as string[]);
  return { allow, deny: entries.flatMap((r) => r[which].deny) };
}

const deny = (reason: string): Verdict => ({ ok: false, reason });
const allowed: Verdict = { ok: true };

/**
 * Whether `actor` may publish to `subject` on this line: the hard-coded parts (4.3), then the
 * rules (4.15): a seat's publish lists and the star preset; a source's publish list.
 */
export function mayPublishByRules(
  all: Rules,
  actor: Actor,
  subject: string,
  parties: Parties = NO_PARTIES,
): Verdict {
  // An unclaimed session or the local process has no name of its own: the line's rules as they are.
  const rules = "name" in actor ? rulesFor(all, actor.name, parties) : all;
  const hard = mayPublish(actor, subject);
  if (!hard.ok) return hard;
  if (actor.kind === "source") {
    const list = rules.sources.get(actor.name);
    if (list === undefined) return deny(`the source ${actor.name} is not listed in the rules`);
    return list.some((p) => matches(p, subject))
      ? allowed
      : deny(`${subject} is not in the publish list of the source ${actor.name}`);
  }
  // The local process ($sys only) and a person (seats only), both checked above.
  if (actor.kind !== "seat") return allowed;
  const lists = listsOf(rules, actor.name, "publish");
  if (!lists.allow.some((p) => matches(p, subject)))
    return deny(`${subject} is not in the publish allow list of ${actor.name}`);
  const hit = lists.deny.find((p) => matches(p, subject));
  if (hit !== undefined) return deny(`${subject} is denied to ${actor.name} by ${hit}`);
  if (rules.star !== null && actor.name !== rules.star.hub) {
    const parsed = parseSubject(subject);
    if (parsed.ok && parsed.value.kind === "seat" && parsed.value.seat !== rules.star.hub) {
      return deny(`the star preset lets ${actor.name} send only to seat.${rules.star.hub}`);
    }
  }
  return allowed;
}

/** A verdict that also says whether the pattern itself is malformed (`bad_request`). */
export type SubscribeVerdict =
  | { ok: true }
  | { ok: false; code: "bad_request" | "not_allowed"; reason: string };

/**
 * Whether seat `seat` may subscribe to `pattern` (4.15 "订阅的判断"): the pattern must be able
 * to match one of the five forms (`bad_request` otherwise); the hard-coded parts (4.3); then
 * `seat.<self>` and `$sys.notice.<self>` bypass the lists; otherwise one `allow` must contain the
 * pattern and no `deny` may contain it.
 */
export function maySubscribeByRules(
  all: Rules,
  seat: string,
  pattern: string,
  parties: Parties = NO_PARTIES,
): SubscribeVerdict {
  const rules = rulesFor(all, seat, parties);
  if (!isPattern(pattern) || !intersects(pattern, pattern)) {
    return {
      ok: false,
      code: "bad_request",
      reason: `${pattern} matches no subject of the five forms of 4.3`,
    };
  }
  const hard = maySubscribe({ kind: "seat", name: seat }, pattern);
  if (!hard.ok) return { ok: false, code: "not_allowed", reason: hard.reason };
  if (pattern === `seat.${seat}` || pattern === `$sys.notice.${seat}`) return { ok: true };
  const lists = listsOf(rules, seat, "subscribe");
  if (!lists.allow.some((a) => contains(a, pattern))) {
    return {
      ok: false,
      code: "not_allowed",
      reason: `no subscribe allow entry of ${seat} contains ${pattern}`,
    };
  }
  const hit = lists.deny.find((d) => contains(d, pattern));
  if (hit !== undefined) {
    return { ok: false, code: "not_allowed", reason: `${pattern} is denied to ${seat} by ${hit}` };
  }
  return { ok: true };
}

/**
 * Whether a message on `subject` that matches one of `seat`'s subscriptions is delivered to it:
 * not when its subscribe `deny` matches the subject (4.15). Its own inbox and notices are never
 * filtered.
 */
export function deliverable(
  rules: Rules,
  seat: string,
  subject: string,
  parties: Parties = NO_PARTIES,
): boolean {
  if (subject === `seat.${seat}` || subject === `$sys.notice.${seat}`) return true;
  return !listsFor(rules, seat, "subscribe", parties).deny.some((d) => matches(d, subject));
}

/** A subscription, as routing sees it. */
export interface Subscription {
  seat: string;
  subject: string;
  fallback: boolean;
}

/**
 * Which seats a message on `subject` from `publisher` (a seat name, or null) goes to (4.4, 4.15):
 * every seat with a normal subscription that matches and is not filtered by its `deny`; if there
 * is none (the publisher's own subscriptions not counting), every seat with such a fallback
 * subscription.
 */
export function route(
  rules: Rules,
  subject: string,
  subscriptions: readonly Subscription[],
  publisher: string | null,
  parties: Parties = NO_PARTIES,
): string[] {
  const hits = (fallback: boolean) =>
    subscriptions.filter(
      (s) =>
        s.fallback === fallback &&
        matches(s.subject, subject) &&
        deliverable(rules, s.seat, subject, parties),
    );
  const normal = hits(false);
  const seats = new Set(normal.map((s) => s.seat));
  if (normal.some((s) => s.seat !== publisher)) return [...seats];
  for (const s of hits(true)) seats.add(s.seat);
  return [...seats];
}

/**
 * The cap an `open` entry puts on a message from the name `from` to the seat `to` (6.2): what
 * `openedFor` says for the users `parties` gives (the most intrusive `deliver` matching both
 * ends), or null when nothing opens it. Null for two names of the same user too: valid rules
 * have no entry with one user on both sides (4.15 `open`). Whether it may go at all is
 * `reachable`'s.
 */
export function openedCap(
  rules: Rules,
  parties: Parties,
  from: string,
  to: string,
): DeliveryMode | null {
  return openedFor(
    rules,
    { user: partyOf(from, parties), name: from },
    { user: partyOf(to, parties), name: to },
  );
}

/**
 * Whether a message from the name `from` may reach the seat `to` (6.2): both the same user's,
 * or an `open` entry from `from`'s user and name to `to`'s. A boundary where the relay checks
 * it; a guardrail on a device.
 */
export function reachable(rules: Rules, parties: Parties, from: string, to: string): boolean {
  return (
    partyOf(from, parties) === partyOf(to, parties) || openedCap(rules, parties, from, to) !== null
  );
}

/**
 * Which seats a Thread message from the name `from` (a seat or a source; `publisher` is its seat
 * name, or null for a source) goes to, across users (4.4, 6.2): the publisher's own
 * subscriptions and those of seats it cannot reach are taken out first; then, for each user
 * apart, `route` over theirs: their normal subscriptions that match, or if there is none their
 * fallback ones. One user's subscriptions never take another's fallback's message.
 */
export function routeAcrossUsers(
  rules: Rules,
  subject: string,
  subscriptions: readonly Subscription[],
  from: string,
  publisher: string | null,
  parties: Parties = NO_PARTIES,
): string[] {
  const byUser = new Map<string | null, Subscription[]>();
  for (const s of subscriptions) {
    if (s.seat === publisher || !reachable(rules, parties, from, s.seat)) continue;
    const user = partyOf(s.seat, parties);
    byUser.set(user, [...(byUser.get(user) ?? []), s]);
  }
  const seats = new Set<string>();
  for (const subs of byUser.values()) {
    for (const name of route(rules, subject, subs, null, parties)) seats.add(name);
  }
  return [...seats];
}

/**
 * Whether `source` may ask `sub.exists` about `pattern`: one of its publish entries contains it.
 */
export function mayAskExists(
  rules: Rules,
  source: string,
  pattern: string,
  parties: Parties = NO_PARTIES,
): Verdict {
  const list = rulesFor(rules, source, parties).sources.get(source);
  if (list === undefined) return deny(`the source ${source} is not listed in the rules`);
  return list.some((p) => contains(p, pattern))
    ? allowed
    : deny(`${pattern} is not contained in the publish list of ${source}`);
}

/**
 * The answer to `sub.exists` (4.15): for a concrete subject, whether some normal subscription
 * matches it and is not filtered by its seat's `deny`; for a pattern with wildcards, whether
 * some normal subscription intersects it (`deny` not considered, so it may over-report).
 */
export function exists(
  rules: Rules,
  pattern: string,
  subscriptions: readonly Subscription[],
  parties: Parties = NO_PARTIES,
): boolean {
  const normal = subscriptions.filter((s) => !s.fallback);
  if (isSubject(pattern))
    return normal.some(
      (s) => matches(s.subject, pattern) && deliverable(rules, s.seat, pattern, parties),
    );
  return normal.some((s) => intersects(s.subject, pattern));
}

/** The less intrusive of two modes. */
function lessIntrusive(a: DeliveryMode, b: DeliveryMode): DeliveryMode {
  return MODES.indexOf(a) >= MODES.indexOf(b) ? a : b;
}

/**
 * The origin's default ceiling (4.6 item 3): `session` and `person` to `seat.` are `now`; everything
 * else `passive`.
 */
export function originDefault(origin: MessageOrigin, subject: string): DeliveryMode {
  const wakes = origin === "session" || origin === "person";
  return wakes && subject.startsWith("seat.") ? "now" : "passive";
}

/** What kind of sender a message is from (4.14 `origin`). */
export type MessageOrigin = "session" | "person" | "external" | "system";

export interface CeilingInput {
  /** The sender's `deliver` (4.6 item 1). */
  deliver: DeliveryMode;
  origin: MessageOrigin;
  /** The recipient seat's own `cap.set` entries. */
  capSet?: readonly { pattern: string; mode: DeliveryMode }[];
}

/**
 * How intrusive a message on `subject` to `seat` may be, from 4.6 items 1–3 (4.15 "送达上限"):
 * the least intrusive of the sender's `deliver`, every rule cap that matches, and the least
 * intrusive matching `cap.set` entry (the origin's default when none matches). Rule caps only
 * tighten; only `cap.set` can go above the default, and never above a rule cap.
 */
export function ceiling(
  rules: Rules,
  seat: string,
  subject: string,
  input: CeilingInput,
  parties: Parties = NO_PARTIES,
): DeliveryMode {
  let mode = input.deliver;
  for (const cap of entriesFor(rulesFor(rules, seat, parties), seat).flatMap((r) => r.caps)) {
    if (matches(cap.pattern, subject)) mode = lessIntrusive(mode, cap.mode);
  }
  const own = (input.capSet ?? []).filter((c) => matches(c.pattern, subject));
  const recipient =
    own.length === 0
      ? originDefault(input.origin, subject)
      : own.map((c) => c.mode).reduce(lessIntrusive);
  return lessIntrusive(mode, recipient);
}

/** The initial values of the usage limits (4.10): what applies when the rules do not set one. */
export const INITIAL_LIMITS: Readonly<Record<LimitName, number>> = {
  seat_hour: 30,
  sender_seat_hour: 10,
  person_seat_hour: 30,
  line_external_day: 200,
  line_day: 1000,
  queue_messages: 1000,
  queue_bytes: 32 * 1024 * 1024,
};

/**
 * The usage limits that apply to `seat` as a recipient (4.10, 4.15): the line's limits, or the
 * initial values where the line sets none; `seat_hour` and `sender_seat_hour` lowered by the
 * seat's matched entries (the smallest wins). An entry only tightens: a value above the line's
 * (or the initial one) has no effect.
 */
export function limitsFor(
  all: Rules,
  seat: string,
  parties: Parties = NO_PARTIES,
): Record<LimitName, number> {
  return limitsOf(rulesFor(all, seat, parties), seat);
}

/** limitsFor over rules already narrowed to the seat's party (rulesFor): applied once only. */
function limitsOf(rules: Rules, seat: string): Record<LimitName, number> {
  const out: Record<LimitName, number> = { ...INITIAL_LIMITS, ...rules.limits };
  for (const r of entriesFor(rules, seat)) {
    for (const k of ENTRY_LIMITS) {
      const v = r.limits[k];
      if (v !== undefined) out[k] = Math.min(out[k], v);
    }
  }
  return out;
}

/**
 * Whether `name` may be taken by temporary registration or claim, as far as the names list says.
 */
export function nameListed(rules: Rules, name: string): boolean {
  return rules.names === null || nameMatches(rules.names, name);
}

// ---- explain ----

/**
 * A human-readable account of what the rules let `seat` do (4.14 `rules.explain`), judged as the
 * other checks judge it: by `rulesFor` with `parties` (6.2), once. Without them, every name is
 * the owner's, as before.
 */
export function explain(
  all: Rules,
  line: string,
  seat: string,
  parties: Parties = NO_PARTIES,
): string {
  const out: string[] = [`Rules for seat ${seat} on line ${line}:`];
  const rules = rulesFor(all, seat, parties);
  if (rules === NOTHING) {
    // A collaborator's view, a name not theirs: what it may do is not in it (6.2).
    out.push("- not covered by this collaborator's view of the rules: nothing is allowed by it");
    return `${out.join("\n")}\n`;
  }
  const user = partyOf(seat, parties);
  const entries = entriesFor(rules, seat);
  if (user !== null) {
    out.push(`- a name of the collaborator ${user}: judged by their grants entry alone`);
  } else {
    out.push(
      rules.names === null
        ? "- names: any name may register or be claimed"
        : `- names: ${nameListed(rules, seat) ? "this name is allowed" : "this name is not allowed (unless declared in the local configuration)"}`,
    );
    out.push(
      entries.length === 0
        ? "- matched seats[] entries: none"
        : `- matched seats[] entries: ${entries.map((r) => rules.seats.indexOf(r)).join(", ")}`,
    );
  }
  const pub = listsOf(rules, seat, "publish");
  out.push(
    `- may publish to: ${pub.allow.join(", ") || "nothing"}${pub.deny.length ? `; except: ${pub.deny.join(", ")}` : ""}`,
  );
  if (rules.star !== null && rules.star.hub !== seat) {
    out.push(`- star preset: among seat subjects, only seat.${rules.star.hub}`);
  }
  const sub = listsOf(rules, seat, "subscribe");
  out.push(
    `- may subscribe to patterns contained in: ${sub.allow.join(", ") || "nothing"}${sub.deny.length ? `; except those contained in: ${sub.deny.join(", ")}` : ""}`,
  );
  out.push(`- always: seat.${seat} and $sys.notice.${seat}`);
  const caps = entries.flatMap((r) => r.caps);
  if (caps.length)
    out.push(`- delivery ceilings: ${caps.map((c) => `${c.pattern} → ${c.mode}`).join(", ")}`);
  const statics = rules.subscriptions.filter((s) => s.seat === seat);
  if (statics.length)
    out.push(
      `- static subscriptions: ${statics.map((s) => `${s.subject}${s.fallback ? " (fallback)" : ""}`).join(", ")}`,
    );
  const limits = limitsOf(rules, seat);
  out.push(
    `- limits: ${Object.entries(limits)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ")}`,
  );
  return `${out.join("\n")}\n`;
}
