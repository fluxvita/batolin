// What changes between two versions of a line's rules, for the page that confirms a line.rules
// proposal (5.10): the changes that may raise privileges first, then the rest. Compared as parsed
// documents, so layout and the order of keys are not changes; `$comment` keys are left out (their
// changes show only in the full texts). Privileges are read broadly, "changed means listed":
// any change to devices, sources, star, manage or seats; names gaining an entry or losing the
// key; a limit above what was in effect (an absent one at its initial value) or a limit removed;
// any change to grants (by user), or an entry of open added, each with the users it is about.
// Entries of open add up (4.15): one that is only taken out leaves fewer seats that can be reached,
// and is with the rest; where another is added between the same two, it is a change, both listed.
// Pure: no database, no HTML.

import { INITIAL_LIMITS, type LimitName } from "@fluxvita/batolin-protocol/rules.ts";
import { canonicalize } from "./jcs.ts";

export type ChangeKind =
  | ("bound" | "unbound" | "rebound" | "key_changed")
  | ("grant_added" | "grant_removed" | "grant_changed" | "opening_added" | "opening_removed")
  | ("names_removed" | "names_widened" | "names_narrowed")
  | ("limit_written" | "limit_removed" | "limit_raised" | "limit_lowered")
  | ("subscriptions_changed" | "version_changed");

/** One change: which part of the rules, and the values before and after (undefined: absent). */
export interface RulesChange {
  /** A top-level key, or `devices` with the device it is about. */
  key: string;
  device?: string;
  /** For grants and open: the users it is about, by stable identifier; null is the owner. */
  users?: (string | null)[];
  /** What kind of change it is, for a page that says it in its reader's language. */
  change: ChangeKind;
  /** For limits: which one. */
  limit?: LimitName;
  /** The same said in English words. */
  what: string;
  before: unknown;
  after: unknown;
}

export interface RulesChanges {
  /** Changes that may give more than before (5.10's list). */
  raising: RulesChange[];
  /** The others: names narrowed, limits lowered, static subscriptions, version. */
  other: RulesChange[];
}

type Doc = Record<string, unknown>;

/** The document without `$comment…` keys at any depth. */
function bare(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(bare);
  if (typeof value !== "object" || value === null) return value;
  const out: Doc = {};
  for (const [k, v] of Object.entries(value)) {
    if (!k.startsWith("$comment")) out[k] = bare(v);
  }
  return out;
}

const same = (a: unknown, b: unknown): boolean =>
  a === undefined || b === undefined ? a === b : canonicalize(a) === canonicalize(b);

/** `previous` and `next` are rules texts that validate (4.15). */
export function rulesChanges(previous: string, next: string): RulesChanges {
  const before = bare(JSON.parse(previous)) as Doc;
  const after = bare(JSON.parse(next)) as Doc;
  const raising: RulesChange[] = [];
  const other: RulesChange[] = [];

  // devices: by device, each one added, removed or changed.
  const bindings = (d: Doc) =>
    new Map(
      ((d["devices"] as { device: string; match: unknown }[] | undefined) ?? []).map((b) => [
        b.device,
        b.match,
      ]),
    );
  const was = bindings(before);
  const is = bindings(after);
  for (const device of new Set([...was.keys(), ...is.keys()])) {
    const b = was.get(device);
    const a = is.get(device);
    if (same(b, a)) continue;
    const [change, what]: [ChangeKind, string] =
      b === undefined
        ? ["bound", "names bound to a device"]
        : a === undefined
          ? ["unbound", "a binding removed"]
          : ["rebound", "a device's names changed"];
    raising.push({ key: "devices", device, change, what, before: b, after: a });
  }

  for (const key of ["sources", "star", "manage", "seats"]) {
    if (!same(before[key], after[key])) {
      raising.push({
        key,
        change: "key_changed",
        what: `${key} changed`,
        before: before[key],
        after: after[key],
      });
    }
  }

  // grants: by user, each entry added, removed or changed.
  const grantsOf = (d: Doc) =>
    new Map(((d["grants"] as { user: string }[] | undefined) ?? []).map((g) => [g.user, g]));
  const gb = grantsOf(before);
  const ga = grantsOf(after);
  for (const user of new Set([...gb.keys(), ...ga.keys()])) {
    const b = gb.get(user);
    const a = ga.get(user);
    if (same(b, a)) continue;
    const [change, what]: [ChangeKind, string] =
      b === undefined
        ? ["grant_added", "a grant added"]
        : a === undefined
          ? ["grant_removed", "a grant removed"]
          : ["grant_changed", "a grant changed"];
    raising.push({ key: "grants", users: [user], change, what, before: b, after: a });
  }

  // open: as a set of entries, each one added or removed.
  type Opening = { from: { user?: string }; to: { user?: string } };
  const ob = (before["open"] as Opening[] | undefined) ?? [];
  const oa = (after["open"] as Opening[] | undefined) ?? [];
  const sides = (o: Opening) => [o.from.user ?? null, o.to.user ?? null];
  const opened = oa.filter((o) => !ob.some((x) => same(x, o)));
  for (const o of ob) {
    if (!oa.some((x) => same(x, o))) {
      const changed = opened.some((x) => same(sides(x), sides(o)));
      (changed ? raising : other).push({
        key: "open",
        users: sides(o),
        change: "opening_removed",
        what: "an opening removed",
        before: o,
        after: undefined,
      });
    }
  }
  for (const o of opened) {
    raising.push({
      key: "open",
      users: sides(o),
      change: "opening_added",
      what: "an opening added",
      before: undefined,
      after: o,
    });
  }

  // names: a new entry, or the key gone (any name again), may let more in.
  const nb = before["names"] as unknown[] | undefined;
  const na = after["names"] as unknown[] | undefined;
  // Compared as sets: the same entries in another order (or one written twice) is no change.
  const has = (list: unknown[], e: unknown) => list.some((f) => same(e, f));
  const both = nb !== undefined && na !== undefined ? { nb, na } : null;
  const added = both?.na.some((e) => !has(both.nb, e)) ?? false;
  const removed = both?.nb.some((e) => !has(both.na, e)) ?? false;
  if ((nb === undefined) !== (na === undefined) || added || removed) {
    const raises = (nb !== undefined && na === undefined) || added;
    (raises ? raising : other).push({
      key: "names",
      change: na === undefined ? "names_removed" : raises ? "names_widened" : "names_narrowed",
      what:
        na === undefined
          ? "names removed: any name may be used"
          : raises
            ? "names widened"
            : "names narrowed",
      before: nb,
      after: na,
    });
  }

  // limits: one above what was in effect, or one removed (back to its initial value), raises.
  const lb = (before["limits"] as Partial<Record<LimitName, number>> | undefined) ?? {};
  const la = (after["limits"] as Partial<Record<LimitName, number>> | undefined) ?? {};
  for (const k of Object.keys(INITIAL_LIMITS) as LimitName[]) {
    const b = lb[k];
    const a = la[k];
    if (b === a) continue;
    const inEffect = b ?? INITIAL_LIMITS[k];
    if (a === inEffect) {
      // Written now at the value that was in effect anyway: nothing changes but the text.
      other.push({
        key: "limits",
        change: "limit_written",
        limit: k,
        what: `limits.${k} written at its effective value`,
        before: b,
        after: a,
      });
      continue;
    }
    const raises = a === undefined || a > inEffect;
    (raises ? raising : other).push({
      key: "limits",
      change: a === undefined ? "limit_removed" : raises ? "limit_raised" : "limit_lowered",
      limit: k,
      what:
        a === undefined
          ? `limits.${k} removed: back to ${INITIAL_LIMITS[k]}`
          : `limits.${k} ${raises ? "raised" : "lowered"}`,
      before: b,
      after: a,
    });
  }

  if (!same(before["subscriptions"], after["subscriptions"])) {
    other.push({
      key: "subscriptions",
      change: "subscriptions_changed",
      what: "static subscriptions changed",
      before: before["subscriptions"],
      after: after["subscriptions"],
    });
  }
  if (!same(before["version"], after["version"])) {
    other.push({
      key: "version",
      change: "version_changed",
      what: "version changed",
      before: before["version"],
      after: after["version"],
    });
  }
  return { raising, other };
}
