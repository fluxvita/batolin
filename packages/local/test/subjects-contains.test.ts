import assert from "node:assert/strict";
import { test } from "node:test";
import { contains, intersects, isSubject, matches } from "../src/protocol/subjects.ts";

test("contains: the spec's examples and the rule", () => {
  assert.equal(contains("t.github.acme.>", "t.github.acme.app.issue.*"), true);
  assert.equal(contains("t.github.*.app.>", "t.github.>"), false);
  assert.equal(contains("t.github.acme.>", "t.github.acme.>"), true);
  assert.equal(contains("t.github.acme.>", "t.github.acme"), false, "> needs one or more");
  assert.equal(contains("t.*.acme.x", "t.github.acme.x"), true);
  assert.equal(contains("t.github.acme.x", "t.*.acme.x"), false);
  assert.equal(contains("t.*.x", "t.>"), false);
  assert.equal(contains("$sys.seat.*", "$sys.seat.dev"), true);
  assert.equal(contains(">", "$sys.seat.dev"), false, "wildcards never match $");
  assert.equal(contains("*.seat.dev", "$sys.seat.dev"), false);
  assert.equal(contains("t.>", "t.github.acme.app.secrets.>"), true);
  assert.equal(contains("t.>.x", "t.a.x"), false, "invalid outer");
});

test("intersects: shared subjects, of the four forms only", () => {
  assert.equal(intersects("t.github.acme.>", "t.github.*.app.issue.42"), true);
  assert.equal(intersects("t.github.>", "t.gitlab.>"), false);
  assert.equal(intersects("t.>", "*.x"), false, "t.x is not a valid Thread");
  assert.equal(intersects("t.>", "*.x.y"), true);
  assert.equal(intersects("*.dev", "seat.*"), true);
  assert.equal(intersects("$sys.seat.*", "$sys.*.dev"), true);
  assert.equal(intersects("$sys.seat.*", ">"), false);
  assert.equal(intersects("t.a.>", "t.a"), false);
  assert.equal(intersects("t.a.b", "t.a.b"), true);
  assert.equal(intersects("foo.>", "foo.>"), false, "no valid subject at all");
});

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALPHA = ["seat", "t", "$sys", "notice", "dev", "a", "b", "*", ">"];

function randomPattern(next: () => number): string {
  const n = 1 + Math.floor(next() * 5);
  const segs: string[] = [];
  for (let i = 0; i < n; i++) {
    let s = ALPHA[Math.floor(next() * ALPHA.length)] as string;
    if (s === ">" && i !== n - 1) s = "*";
    if (s === "$sys" && i !== 0) s = "a";
    segs.push(s);
  }
  return segs.join(".");
}

/** Every valid subject over a small alphabet, up to five segments: the ground truth. */
function universe(): string[] {
  const names = ["seat", "t", "notice", "dev", "a", "b", "x"];
  const out: string[] = [];
  const walk = (acc: string[]) => {
    if (acc.length > 0) {
      const s = acc.join(".");
      if (isSubject(s)) out.push(s);
    }
    if (acc.length === 5) return;
    for (const n of acc.length === 0 ? [...names, "$sys"] : names) walk([...acc, n]);
  };
  walk([]);
  return out;
}

test("contains and intersects agree with brute force over a small universe", () => {
  const all = universe();
  const seed = 415;
  const next = rng(seed);
  for (let i = 0; i < 3000; i++) {
    const p = randomPattern(next);
    const q = randomPattern(next);
    const mp = all.filter((s) => matches(p, s));
    const mq = all.filter((s) => matches(q, s));
    const both = mp.some((s) => matches(q, s));
    assert.equal(intersects(p, q), both, `seed ${seed}, case ${i}: ${p} ∩ ${q}`);
    // Containment implies the inclusion of match sets (it may be stricter for patterns that match
    // no valid subject, so only this direction is checked).
    if (contains(p, q)) {
      assert.ok(
        mq.every((s) => matches(p, s)),
        `seed ${seed}, case ${i}: ${p} ⊇ ${q}`,
      );
    }
  }
});
