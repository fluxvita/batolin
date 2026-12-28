// Subjects (specification 4.3): syntax and kinds, patterns and wildcards, transliteration, and
// the hard-coded publish and subscribe permissions.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  type Actor,
  decodeSegment,
  encodeSegment,
  isPattern,
  isSubject,
  matches,
  mayPublish,
  maySubscribe,
  parsePattern,
  parseSubject,
} from "../src/subjects.ts";

// ---- syntax and kinds ----

test("the four kinds of subject", () => {
  assert.deepEqual(parseSubject("seat.dev"), { ok: true, value: { kind: "seat", seat: "dev" } });
  assert.deepEqual(parseSubject("t.github.acme.app.issue.42"), {
    ok: true,
    value: { kind: "thread", system: "github", object: ["acme", "app", "issue", "42"] },
  });
  assert.deepEqual(parseSubject("t.timer.hourly"), {
    ok: true,
    value: { kind: "thread", system: "timer", object: ["hourly"] },
  });
  assert.deepEqual(parseSubject("$sys.seat.dev"), {
    ok: true,
    value: { kind: "sys_seat", seat: "dev" },
  });
  assert.deepEqual(parseSubject("$sys.notice.dev"), {
    ok: true,
    value: { kind: "sys_notice", seat: "dev" },
  });
});

test("invalid subjects", () => {
  const invalid = [
    "",
    "t.github", // a Thread needs at least one object segment
    "t",
    "seat",
    "seat.dev.extra",
    "seat.Dev",
    `seat.${"x".repeat(65)}`, // seat names are at most 64 bytes
    "$sys",
    "$sys.seat",
    "$sys.seat.dev.x",
    "$sys.other.dev",
    "$sys.notice.*",
    "foo.bar", // not one of the four kinds
    "t.github.$x", // only the first segment may start with $
    "t..x",
    "t.github.",
    ".t.github.x",
    "t.git hub.x",
    "t.github.Acme",
    "t.github.é",
    "t.github.*", // a subject has no wildcards
    "t.github.>",
    `t.${Array.from({ length: 15 }, () => "a").join(".")}`, // 16 segments: fine
  ];
  for (const s of invalid.slice(0, -1)) assert.equal(isSubject(s), false, s);
  assert.equal(isSubject(invalid.at(-1) as string), true);
  assert.equal(
    isSubject(`t.${Array.from({ length: 16 }, () => "a").join(".")}`),
    false,
    "17 segments",
  );
  const long = `t.x.${"a".repeat(252)}`; // 256 bytes
  assert.equal(long.length, 256);
  assert.equal(isSubject(long), true);
  assert.equal(isSubject(`${long}a`), false, "257 bytes");
});

// ---- patterns and wildcards ----

test("pattern syntax", () => {
  for (const p of ["t.github.>", "t.*.acme.>", "*", ">", "$sys.seat.*", "seat.dev", "*.seat.dev"]) {
    assert.equal(isPattern(p), true, p);
  }
  for (const p of ["t.>.x", ">.x", "t.*x", "t.x*", "t.>>", "t.$x", "", "t..x", "t.X"]) {
    assert.equal(isPattern(p), false, p);
  }
  assert.match((parsePattern("t.>.x") as { reason: string }).reason, /last segment/);
});

test("every row of the example table in 4.3", () => {
  const subjects = [
    "t.github.acme.app.issue.42.comment",
    "t.github.acme.app.issue.42.closed",
    "t.github.acme.app.issue.7.comment",
    "t.github.acme.app.issue.42",
  ];
  const table: [string, boolean[]][] = [
    ["t.github.acme.app.issue.42.comment", [true, false, false, false]],
    ["t.github.acme.app.issue.42.*", [true, true, false, false]],
    ["t.github.acme.app.issue.*.comment", [true, false, true, false]],
    ["t.github.acme.app.issue.>", [true, true, true, true]],
    ["t.github.acme.app.issue.42.>", [true, true, false, false]],
  ];
  for (const [pattern, expected] of table) {
    assert.deepEqual(
      subjects.map((s) => matches(pattern, s)),
      expected,
      pattern,
    );
  }
});

test("wildcards never match a $ segment; a $ segment matches only itself", () => {
  assert.equal(matches("$sys.seat.*", "$sys.seat.dev"), true);
  assert.equal(matches("$sys.seat.>", "$sys.seat.dev"), true);
  assert.equal(matches("$sys.*.dev", "$sys.notice.dev"), true);
  assert.equal(matches("t.>", "$sys.seat.dev"), false);
  assert.equal(matches("*.seat.dev", "$sys.seat.dev"), false);
  assert.equal(matches(">", "$sys.seat.dev"), false);
  assert.equal(matches("*.*.*", "$sys.seat.dev"), false);
  assert.equal(matches(">", "seat.dev"), true);
  assert.equal(matches("*.dev", "seat.dev"), true);
  assert.equal(matches("t.github.>", "t.github.acme"), true);
  assert.equal(matches("t.github.>", "t.gitlab.acme"), false);
});

test("an invalid pattern or subject matches nothing", () => {
  assert.equal(matches("t.>.x", "t.a.x"), false);
  assert.equal(matches("t.github.>", "t.github"), false);
  assert.equal(matches("seat.*", "seat.Dev"), false);
});

// ---- transliteration ----

test("transliteration: the examples and the rule", () => {
  assert.equal(encodeSegment("Acme"), "_41cme");
  assert.equal(encodeSegment("a_b"), "a_5fb");
  assert.equal(encodeSegment(""), "_");
  assert.equal(encodeSegment("acme-app-42"), "acme-app-42");
  assert.equal(encodeSegment("a.b c"), "a_2eb_20c");
  assert.equal(encodeSegment("é"), "_c3_a9"); // UTF-8 bytes, one at a time
  assert.equal(encodeSegment("😀"), "_f0_9f_98_80");
  assert.equal(decodeSegment("_41cme"), "Acme");
  assert.equal(decodeSegment("a_5fb"), "a_b");
  assert.equal(decodeSegment("_"), "");
  assert.throws(() => encodeSegment("\uD800"), /lone surrogate/);
});

test("transliteration: decoding refuses what encoding never makes", () => {
  for (const s of [
    "", // the empty name is "_", not ""
    "a_", // _ without two hex digits
    "a_4", // one hex digit
    "_4G",
    "_4A", // uppercase hex
    "_61", // "a" is kept as it is, never escaped
    "_2d", // "-" likewise
    "__",
    "A",
    "a.b",
    "a b",
    "_ff", // not UTF-8
    "_c3", // a truncated UTF-8 sequence
  ]) {
    assert.equal(decodeSegment(s), null, JSON.stringify(s));
  }
});

/** mulberry32: a small deterministic PRNG, so a failure can be replayed from its seed. */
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

/** A random well-formed string: ASCII, kept and escaped characters, and wider code points. */
function randomName(next: () => number): string {
  const pools = [
    () => 0x20 + Math.floor(next() * 0x5f), // printable ASCII
    () => "abc-_ AZ.09".charCodeAt(Math.floor(next() * 11)),
    () => Math.floor(next() * 0x20), // control characters
    () => 0x80 + Math.floor(next() * 0x780), // two-byte UTF-8
    () => 0x800 + Math.floor(next() * (0xd800 - 0x800)), // three-byte, below the surrogates
    () => 0x10000 + Math.floor(next() * 0xfffff), // four-byte
  ];
  const length = Math.floor(next() * 12);
  let out = "";
  for (let i = 0; i < length; i++) {
    const pick = pools[Math.floor(next() * pools.length)] as () => number;
    out += String.fromCodePoint(pick());
  }
  return out;
}

test("transliteration round-trips on random names, and the result is one segment", () => {
  const seed = 20261202;
  const next = rng(seed);
  for (let i = 0; i < 5000; i++) {
    const name = randomName(next);
    const segment = encodeSegment(name);
    assert.match(segment, /^[a-z0-9_-]+$/, `seed ${seed}, case ${i}`);
    assert.equal(decodeSegment(segment), name, `seed ${seed}, case ${i}: ${JSON.stringify(name)}`);
  }
});

test("transliteration is one-to-one: a decodable segment re-encodes to itself", () => {
  const seed = 7;
  const next = rng(seed);
  const alphabet = "abz09-_fc3A.";
  let decodable = 0;
  for (let i = 0; i < 20000; i++) {
    const length = 1 + Math.floor(next() * 8);
    let s = "";
    for (let j = 0; j < length; j++) s += alphabet[Math.floor(next() * alphabet.length)];
    const name = decodeSegment(s);
    if (name === null) continue;
    decodable++;
    assert.equal(encodeSegment(name), s, `seed ${seed}, case ${i}: ${JSON.stringify(s)}`);
  }
  assert.ok(decodable > 1000, `only ${decodable} decodable cases`);
});

// ---- who may publish and subscribe ----

const DEV: Actor = { kind: "seat", name: "dev" };
const ORCH: Actor = { kind: "seat", name: "orch" };
const GITHUB: Actor = { kind: "source", name: "github" };
const LOCAL: Actor = { kind: "local" };
const ok = (v: { ok: boolean }) => v.ok;

test("publishing: seat.*, t.…, $sys", () => {
  // Seats, and an operator as a person (0042), publish to seat.*.
  assert.equal(ok(mayPublish({ kind: "operator" }, "seat.dev")), true);
  assert.equal(ok(mayPublish(ORCH, "seat.dev")), true);
  assert.equal(ok(mayPublish(GITHUB, "seat.dev")), false);
  assert.equal(ok(mayPublish(LOCAL, "seat.dev")), false);
  // Seats and sources publish to t.…; sources nowhere else.
  assert.equal(ok(mayPublish(DEV, "t.github.acme.app.issue.42")), true);
  assert.equal(ok(mayPublish(GITHUB, "t.github.acme.app.issue.42")), true);
  // Only the local process publishes to $sys, $sys.notice included; no client does.
  for (const s of ["$sys.seat.dev", "$sys.notice.dev"]) {
    assert.equal(ok(mayPublish(LOCAL, s)), true, s);
    const clients: Actor[] = [DEV, GITHUB, { kind: "operator" }, { kind: "adapter" }];
    for (const client of clients) {
      assert.equal(ok(mayPublish(client, s)), false, `${client.kind} → ${s}`);
    }
  }
  // Only seats publish to person.*, a person to nothing but seats.
  assert.equal(ok(mayPublish(DEV, "person.local")), true);
  for (const a of [GITHUB, LOCAL, { kind: "operator" }] as Actor[]) {
    assert.equal(ok(mayPublish(a, "person.local")), false, a.kind);
  }
  assert.equal(ok(mayPublish({ kind: "operator" }, "t.github.x")), false);
  // Unclaimed sessions and adapters do not publish at all.
  for (const a of [{ kind: "unclaimed" }, { kind: "adapter" }] as Actor[]) {
    assert.equal(ok(mayPublish(a, "t.github.x")), false, a.kind);
    assert.equal(ok(mayPublish(a, "seat.dev")), false, a.kind);
  }
  // Not a subject: refused with the reason.
  assert.match((mayPublish(DEV, "t.github") as { reason: string }).reason, /Thread/);
  assert.equal(ok(mayPublish(DEV, "t.github.*")), false);
});

test("subscribing: only seat x to seat.<x> and $sys.notice.<x>, wildcards included", () => {
  assert.equal(ok(maySubscribe(DEV, "seat.dev")), true);
  assert.equal(ok(maySubscribe(DEV, "$sys.notice.dev")), true);
  for (const p of [
    "person.local",
    "person.*",
    "seat.orch",
    "seat.*",
    "seat.>",
    "*.orch",
    "*.*",
    "*.>",
    ">",
    "$sys.notice.orch",
    "$sys.notice.*",
    "$sys.notice.>",
    "$sys.*.orch",
    "$sys.*.*",
    "$sys.>",
  ]) {
    assert.equal(ok(maySubscribe(DEV, p)), false, p);
  }
  // Others are left to the rules.
  for (const p of [
    "t.github.>",
    "t.github.acme.app.issue.42",
    "$sys.seat.orch",
    "$sys.seat.*",
    "*.dev", // matches seat.dev, its own
    "t.>",
  ]) {
    assert.equal(ok(maySubscribe(DEV, p)), true, p);
  }
  // Subscriptions belong to seats.
  for (const a of [GITHUB, LOCAL, { kind: "operator" } as Actor, { kind: "unclaimed" } as Actor]) {
    assert.equal(ok(maySubscribe(a, "t.github.>")), false, a.kind);
  }
  assert.equal(ok(maySubscribe(DEV, "t.>.x")), false, "an invalid pattern");
});

test("the module imports neither node:net nor node:fs", () => {
  const source = readFileSync(new URL("../src/subjects.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /from "node:/);
});
