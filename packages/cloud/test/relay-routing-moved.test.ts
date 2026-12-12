// The relay's checks across users moved into the rules code (reachable, routeAcrossUsers): the
// relay's answers must be what they were. The relay's own code before the move is kept here, as
// it was, and compared with what it calls now, over many rules, subscriptions and senders made
// at random (with a fixed seed: a failure comes again the same).

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  byPrefix,
  openedCap,
  openedFor,
  type Parties,
  partyOf,
  type Rules,
  reachable,
  route,
  routeAcrossUsers,
  type Subscription,
  validateRules,
} from "@fluxvita/batolin-protocol/rules.ts";

// ---- the relay's code before the move, unchanged ----

function reachableBefore(rules: Rules, parties: Parties, from: string, to: string): boolean {
  const a = partyOf(from, parties);
  const b = partyOf(to, parties);
  return a === b || openedFor(rules, { user: a, name: from }, { user: b, name: to }) !== null;
}

function routeBefore(
  rules: Rules,
  subject: string,
  subscriptions: readonly Subscription[],
  from: string,
  publisher: string | null,
  parties: Parties,
): string[] {
  const reaches = (seat: string) => reachableBefore(rules, parties, from, seat);
  const byUser = new Map<string | null, Subscription[]>();
  for (const s of subscriptions) {
    if (s.seat === publisher || !reaches(s.seat)) continue;
    const user = partyOf(s.seat, parties);
    byUser.set(user, [...(byUser.get(user) ?? []), s]);
  }
  const seats = new Set<string>();
  for (const subs of byUser.values()) {
    for (const name of route(rules, subject, subs, null, parties)) seats.add(name);
  }
  return [...seats];
}

// ---- inputs at random ----

/** A small PRNG (mulberry32): the same seed, the same inputs. */
function prng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BOB = "corp:bob";
const CAROL = "corp:carol";
/** Each user's names; the owner's are outside both prefixes. */
const NAMES: Record<string, string[]> = {
  owner: ["orch", "ops"],
  [BOB]: ["b-1", "b-2"],
  [CAROL]: ["c-1"],
};
const ALL = Object.values(NAMES).flat();
const SUBJECTS = ["t.a.x", "t.b.y", "t.c.z"];
const PATTERNS = ["t.a.x", "t.a.>", "t.>", "t.b.y", "t.*.z"];
const MODES = ["now", "turn", "passive", "hold"];
const COLLABORATORS = [
  { user: BOB, prefix: "b-" },
  { user: CAROL, prefix: "c-" },
];

function inputs(rand: () => number) {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
  const some = <T>(xs: readonly T[]): T[] => {
    const out = xs.filter(() => rand() < 0.5);
    return out.length > 0 ? out : [pick(xs)];
  };
  const users = Object.keys(NAMES);
  const open = Array.from({ length: Math.floor(rand() * 4) }, () => {
    const from = pick(users);
    const to = pick(users.filter((u) => u !== from));
    const side = (u: string) => ({
      ...(u === "owner" ? {} : { user: u }),
      match: some(NAMES[u] as string[]),
    });
    return { from: side(from), to: side(to), deliver: pick(MODES) };
  });
  const grants = [BOB, CAROL].map((user) => ({
    user,
    ...(rand() < 0.5 ? { subscribe: { deny: some(["t.a.>", "t.b.>"]) } } : {}),
  }));
  const doc = { version: 3, grants, open };
  const checked = validateRules(JSON.stringify(doc), "team", "team.json");
  assert.ok(checked.rules, JSON.stringify(checked.problems));
  const subscriptions: Subscription[] = Array.from({ length: Math.floor(rand() * 8) }, () => ({
    seat: pick(ALL),
    subject: pick(PATTERNS),
    fallback: rand() < 0.4,
  }));
  const parties: Parties =
    rand() < 0.5
      ? { collaborators: COLLABORATORS }
      : { collaborators: COLLABORATORS, ownerOf: byPrefix(COLLABORATORS) };
  const from = pick(ALL);
  return {
    rules: checked.rules,
    parties,
    subscriptions,
    from,
    // The sender as a seat, or as a source of that name (no publishing seat).
    publisher: rand() < 0.8 ? from : null,
    subject: pick(SUBJECTS),
  };
}

// Fails if, for any of the inputs, the relay would now reach another set of seats, or judge
// another pair of names reachable, than before the move; or if reachable disagrees with
// openedCap (the same user, or a cap from open).
test("the relay's routing and reach, before and after the move: the same", () => {
  const rand = prng(20261212);
  let routedSomewhere = 0;
  for (let i = 0; i < 2000; i++) {
    const x = inputs(rand);
    for (const a of ALL) {
      for (const b of ALL) {
        const before = reachableBefore(x.rules, x.parties, a, b);
        assert.equal(reachable(x.rules, x.parties, a, b), before, `${i}: ${a} → ${b}`);
        const same = partyOf(a, x.parties) === partyOf(b, x.parties);
        assert.equal(before, same || openedCap(x.rules, x.parties, a, b) !== null);
      }
    }
    const before = routeBefore(x.rules, x.subject, x.subscriptions, x.from, x.publisher, x.parties);
    const after = routeAcrossUsers(
      x.rules,
      x.subject,
      x.subscriptions,
      x.from,
      x.publisher,
      x.parties,
    );
    assert.deepEqual([...after].sort(), [...before].sort(), `${i}: ${JSON.stringify(x)}`);
    if (before.length > 0) routedSomewhere++;
  }
  // The inputs are not all trivial: many messages reach someone.
  assert.ok(routedSomewhere > 300, String(routedSomewhere));
});
