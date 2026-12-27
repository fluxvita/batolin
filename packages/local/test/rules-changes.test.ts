// Which changes of a line's rules may give more than before (5.10): of its openings, one only taken
// back is not among them, for they add up (4.15).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openedFor, validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import { rulesChanges } from "../src/hub/proposals/rules-diff.ts";

const ALICE = "lan:alice";
const BOB = "lan:bob";
type Side = { user?: string; match: (string | { prefix: string })[] };
type Opening = { from: Side; to: Side; deliver?: string };
const open = (from: Side, to: Side, deliver?: string): Opening => ({
  ...{ from, to },
  ...(deliver === undefined ? {} : { deliver }),
});
const mine = (...match: Side["match"]): Side => ({ match });
const of = (user: string, ...match: Side["match"]): Side => ({ user, match });
const rules = (opened: Opening[], more: object = {}) =>
  JSON.stringify({ version: 3, open: opened, ...more });

/** What is said of a change, each as its kind and between whom. */
const said = (before: Opening[], after: Opening[], more: [object?, object?] = []) => {
  const { raising, other } = rulesChanges(rules(before, more[0]), rules(after, more[1]));
  const kinds = (l: typeof raising) =>
    l.map((c) => [c.change, ...(c.users ?? []).map((u) => u ?? "owner")].join(" "));
  return [kinds(raising), kinds(other)];
};

describe("an opening taken back", () => {
  const out = open(mine("dev"), of(ALICE, { prefix: "alice-" }));
  const back = open(of(ALICE, { prefix: "alice-" }), mine("dev"));
  const bobs = open(mine("dev"), of(BOB, { prefix: "bob-" }));

  // Fails if what only takes away stands among what may give more: a person who takes back what they
  // opened reads that they may be giving; or if a change of one is told as two things apart.
  it("alone: with the rest; with another added between the same two: a change", () => {
    assert.deepEqual(said([out, back, bobs], [bobs]), [
      [],
      ["opening_removed owner lan:alice", "opening_removed lan:alice owner"],
    ]);
    const wider = open(mine("dev", "ops"), of(ALICE, { prefix: "alice-" }));
    assert.deepEqual(said([out], [wider]), [
      ["opening_removed owner lan:alice", "opening_added owner lan:alice"],
      [],
    ]);
    // Added between others, or the other way about: no change of this one.
    assert.deepEqual(said([out], [bobs]), [
      ["opening_added owner lan:bob"],
      ["opening_removed owner lan:alice"],
    ]);
    assert.deepEqual(said([out], [back]), [
      ["opening_added lan:alice owner"],
      ["opening_removed owner lan:alice"],
    ]);
  });

  // Fails if a grant taken out goes with it: what holds instead, the default, may be wider.
  it("a grant taken out stays among what may give more", () => {
    const grants = { grants: [{ user: ALICE, publish: { allow: [] } }] };
    assert.deepEqual(said([out], [], [grants, {}]), [
      ["grant_removed lan:alice"],
      ["opening_removed owner lan:alice"],
    ]);
  });

  // Fails if openings stop adding up, by a rule that takes the first or the narrowest, say: then one
  // taken out could let through more, and is to be told as such.
  it("whatever the openings, one less gives no pair of names more", () => {
    const MODES = ["now", "turn", "passive", "hold"];
    // The same each run: a failure is one that can be run again.
    let seed = 987;
    const random = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * n);
    };
    const pick = <T>(from: readonly T[]): T => from[random(from.length)] as T;
    const names: Record<string, string[]> = {
      owner: ["dev", "ops", "dev-2"],
      [ALICE]: ["alice-a", "alice-ab"],
      [BOB]: ["bob-a", "bob-b"],
    };
    const users = Object.keys(names);
    const side = (user: string): Side => {
      const own = names[user] as string[];
      const prefix = user === "owner" ? "de" : `${user.slice(4)}-`;
      const match = [pick([...own, { prefix }]), ...(random(2) === 0 ? [pick(own)] : [])];
      return user === "owner" ? { match } : { user, match };
    };
    const strength = (m: string | null) => (m === null ? MODES.length : MODES.indexOf(m));
    let narrowed = 0;
    for (let round = 0; round < 300; round++) {
      const all = Array.from({ length: 1 + random(6) }, () => {
        const from = pick(users);
        const to = pick(users.filter((u) => u !== from));
        return open(side(from), side(to), pick([undefined, ...MODES]));
      });
      const gone = random(all.length);
      const less = all.filter((_, i) => i !== gone);
      const [before, after] = [all, less].map((o) => {
        const { rules: r, problems } = validateRules(rules(o), "team", "rules.json");
        assert.ok(r !== null, JSON.stringify([o, problems]));
        return r;
      }) as [NonNullable<ReturnType<typeof validateRules>["rules"]>, never];
      for (const from of users) {
        for (const to of users.filter((u) => u !== from)) {
          for (const a of names[from] as string[]) {
            for (const b of names[to] as string[]) {
              const party = (u: string, name: string) => ({ user: u === "owner" ? null : u, name });
              const pair = [party(from, a), party(to, b)] as const;
              const [was, is] = [openedFor(before, ...pair), openedFor(after, ...pair)];
              assert.ok(
                strength(is) >= strength(was),
                JSON.stringify({ all, gone, pair, was, is }),
              );
              if (strength(is) > strength(was)) narrowed++;
            }
          }
        }
      }
    }
    assert.ok(narrowed > 100, `nothing was taken away: ${narrowed}`);
  });
});
