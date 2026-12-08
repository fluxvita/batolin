// The rules file of a line (specification 4.5, 4.15): strict validation into a model, and the
// decisions made from it, on top of the hard-coded parts of 4.3 (subjects.ts).
//
// Pure: no node:net, no node:fs. Reading the file, caching and the "adopted" record are in
// src/local/rules-store.ts.

import { type JsonValue, parseJson, pointerOf } from "./json-strict.ts";
import { isName } from "./names.ts";
import {
  type Actor,
  contains,
  intersects,
  isPattern,
  isSubject,
  matches,
  mayPublish,
  maySubscribe,
  parsePattern,
  parseSubject,
  type Verdict,
} from "./subjects.ts";

// ---- the model ----

/** An entry of a name list: an exact name, or a prefix (4.15 "名字的写法"). */
export type NameEntry = { exact: string } | { prefix: string };

export type DeliveryMode = "now" | "turn" | "passive" | "hold";
/** From most to least intrusive (4.6). */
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
  limits: { seat_hour?: number; sender_seat_hour?: number };
}

export interface StaticSubscription {
  seat: string;
  subject: string;
  fallback: boolean;
}

export type LimitName =
  | "seat_hour"
  | "sender_seat_hour"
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

/** The rules file versions this implementation reads (4.15); 2 only adds `devices`. */
export const RULES_VERSIONS: readonly number[] = [1, 2];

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
};

export const DEFAULT_PUBLISH_ALLOW: readonly string[] = ["seat.*", "t.>"];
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
function entriesOverlap(a: NameEntry, b: NameEntry): boolean {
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

  name(value: JsonValue | undefined, path: Path): string | null {
    if (typeof value !== "string" || !isName(value)) {
      this.error(path, "must be a name: [a-z0-9_-]+, at most 64 bytes");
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

  /** A subscription pattern that can match one of the four forms of 4.3. */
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
      this.error(path, "matches no subject of the four forms of 4.3");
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
];
const LIMIT_KEYS: readonly LimitName[] = [
  "seat_hour",
  "sender_seat_hour",
  "line_external_day",
  "line_day",
  "queue_messages",
  "queue_bytes",
];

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
  options: { localOnly?: boolean } = {},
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
        `version ${JSON.stringify(given)} is not supported (this implementation reads versions ${RULES_VERSIONS.join(" and ")})`,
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
            if (which === "subscribe") {
              const segs = p.split(".");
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
        const limits = c.object(
          o["limits"],
          [...path, "limits"],
          ["seat_hour", "sender_seat_hour"],
        );
        for (const k of ["seat_hour", "sender_seat_hour"] as const) {
          if (limits?.[k] === undefined) continue;
          const n = c.count(limits[k], [...path, "limits", k], false);
          if (n !== null) rule.limits[k] = n;
        }
      }
      rules.seats.push(rule);
    }
  }

  if (top["limits"] !== undefined) {
    const limits = c.object(top["limits"], ["limits"], LIMIT_KEYS);
    for (const k of LIMIT_KEYS) {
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

  if (!c.failed) warnings(c, rules, line, directory);
  if (!c.failed && options.localOnly === true && rules.devices.length > 0) {
    c.warn(
      ["devices"],
      "this line is only on this device: devices binds names to devices on the cloud, and has no effect here",
    );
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
export function mayPublishByRules(rules: Rules, actor: Actor, subject: string): Verdict {
  const hard = mayPublish(actor, subject);
  if (!hard.ok) return hard;
  if (actor.kind === "source") {
    const list = rules.sources.get(actor.name);
    if (list === undefined) return deny(`the source ${actor.name} is not listed in the rules`);
    return list.some((p) => matches(p, subject))
      ? allowed
      : deny(`${subject} is not in the publish list of the source ${actor.name}`);
  }
  if (actor.kind !== "seat") return allowed; // the local process: $sys only, checked above
  const lists = listsFor(rules, actor.name, "publish");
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
 * to match one of the four forms (`bad_request` otherwise); the hard-coded parts (4.3); then
 * `seat.<self>` and `$sys.notice.<self>` bypass the lists; otherwise one `allow` must contain the
 * pattern and no `deny` may contain it.
 */
export function maySubscribeByRules(rules: Rules, seat: string, pattern: string): SubscribeVerdict {
  if (!isPattern(pattern) || !intersects(pattern, pattern)) {
    return {
      ok: false,
      code: "bad_request",
      reason: `${pattern} matches no subject of the four forms of 4.3`,
    };
  }
  const hard = maySubscribe({ kind: "seat", name: seat }, pattern);
  if (!hard.ok) return { ok: false, code: "not_allowed", reason: hard.reason };
  if (pattern === `seat.${seat}` || pattern === `$sys.notice.${seat}`) return { ok: true };
  const lists = listsFor(rules, seat, "subscribe");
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
export function deliverable(rules: Rules, seat: string, subject: string): boolean {
  if (subject === `seat.${seat}` || subject === `$sys.notice.${seat}`) return true;
  return !listsFor(rules, seat, "subscribe").deny.some((d) => matches(d, subject));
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
): string[] {
  const hits = (fallback: boolean) =>
    subscriptions.filter(
      (s) =>
        s.fallback === fallback &&
        matches(s.subject, subject) &&
        deliverable(rules, s.seat, subject),
    );
  const normal = hits(false);
  const seats = new Set(normal.map((s) => s.seat));
  if (normal.some((s) => s.seat !== publisher)) return [...seats];
  for (const s of hits(true)) seats.add(s.seat);
  return [...seats];
}

/**
 * Whether `source` may ask `sub.exists` about `pattern`: one of its publish entries contains it.
 */
export function mayAskExists(rules: Rules, source: string, pattern: string): Verdict {
  const list = rules.sources.get(source);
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
): boolean {
  const normal = subscriptions.filter((s) => !s.fallback);
  if (isSubject(pattern))
    return normal.some((s) => matches(s.subject, pattern) && deliverable(rules, s.seat, pattern));
  return normal.some((s) => intersects(s.subject, pattern));
}

/** The less intrusive of two modes. */
function lessIntrusive(a: DeliveryMode, b: DeliveryMode): DeliveryMode {
  return MODES.indexOf(a) >= MODES.indexOf(b) ? a : b;
}

/**
 * The origin's default ceiling (4.6 item 3): `session` to `seat.` is `now`; everything else
 * `passive`.
 */
export function originDefault(
  origin: "session" | "external" | "system",
  subject: string,
): DeliveryMode {
  return origin === "session" && subject.startsWith("seat.") ? "now" : "passive";
}

export interface CeilingInput {
  /** The sender's `deliver` (4.6 item 1). */
  deliver: DeliveryMode;
  origin: "session" | "external" | "system";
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
): DeliveryMode {
  let mode = input.deliver;
  for (const cap of entriesFor(rules, seat).flatMap((r) => r.caps)) {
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
export function limitsFor(rules: Rules, seat: string): Record<LimitName, number> {
  const out: Record<LimitName, number> = { ...INITIAL_LIMITS, ...rules.limits };
  for (const r of entriesFor(rules, seat)) {
    for (const k of ["seat_hour", "sender_seat_hour"] as const) {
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

/** A human-readable account of what the rules let `seat` do (4.14 `rules.explain`). */
export function explain(rules: Rules, line: string, seat: string): string {
  const out: string[] = [`Rules for seat ${seat} on line ${line}:`];
  out.push(
    rules.names === null
      ? "- names: any name may register or be claimed"
      : `- names: ${nameListed(rules, seat) ? "this name is allowed" : "this name is not allowed (unless declared in the local configuration)"}`,
  );
  const entries = entriesFor(rules, seat);
  out.push(
    entries.length === 0
      ? "- matched seats[] entries: none"
      : `- matched seats[] entries: ${entries.map((r) => rules.seats.indexOf(r)).join(", ")}`,
  );
  const pub = listsFor(rules, seat, "publish");
  out.push(
    `- may publish to: ${pub.allow.join(", ") || "nothing"}${pub.deny.length ? `; except: ${pub.deny.join(", ")}` : ""}`,
  );
  if (rules.star !== null && rules.star.hub !== seat) {
    out.push(`- star preset: among seat subjects, only seat.${rules.star.hub}`);
  }
  const sub = listsFor(rules, seat, "subscribe");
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
  const limits = limitsFor(rules, seat);
  out.push(
    `- limits: ${Object.entries(limits)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ")}`,
  );
  return `${out.join("\n")}\n`;
}
