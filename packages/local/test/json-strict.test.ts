// The strict JSON parser against JSON.parse: the same value for every input JSON.parse accepts
// (except a duplicate key, which only the strict parser rejects), and a failure for every input
// JSON.parse rejects. Random cases come from a seeded generator, so a failure can be replayed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { parseJson, pointerOf } from "../src/protocol/json-strict.ts";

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

const pick = <T>(next: () => number, xs: readonly T[]): T =>
  xs[Math.floor(next() * xs.length)] as T;

function randomString(next: () => number): string {
  const pools = [
    () => 0x20 + Math.floor(next() * 0x5f),
    () => Math.floor(next() * 0x20), // control characters (escaped when written)
    () => pick(next, [0x22, 0x5c, 0x2f, 0x7f, 0x2028, 0x2029, 0xfeff]),
    () => 0x80 + Math.floor(next() * 0x780),
    () => 0x800 + Math.floor(next() * (0xd800 - 0x800)),
    () => 0x10000 + Math.floor(next() * 0xfffff), // a surrogate pair
    () => 0xd800 + Math.floor(next() * 0x800), // a lone surrogate
  ];
  let s = "";
  const n = Math.floor(next() * 10);
  for (let i = 0; i < n; i++) {
    const c = pick(next, pools)();
    s += c >= 0x10000 ? String.fromCodePoint(c) : String.fromCharCode(c);
  }
  return s;
}

function randomNumber(next: () => number): number | string {
  // Some as literal text, to cover forms JSON.stringify never writes.
  return pick(next, [
    () => Math.floor(next() * 1000) - 500,
    () => (next() - 0.5) * 10 ** Math.floor(next() * 40 - 20),
    () => -0,
    () => Number.MAX_SAFE_INTEGER + Math.floor(next() * 4),
    () => "1e400",
    () => "-1E-400",
    () => "123456789012345678901234567890",
    () => "0.1000000000000000055511151231257827",
    () => "-0.0e+0",
    () => "2.5E3",
  ])();
}

type Node = null | boolean | number | string | { num: string } | Node[] | [string, Node][];
// Arrays of [key, value] pairs stand for objects, so duplicate keys can be generated on purpose.
type Obj = { obj: [string, Node][] };
type V = null | boolean | number | string | { num: string } | V[] | Obj;

function randomValue(next: () => number, depth: number, dupes: boolean): V {
  const kinds =
    depth > 5
      ? ["null", "bool", "num", "str"]
      : ["null", "bool", "num", "str", "arr", "obj", "obj"];
  switch (pick(next, kinds)) {
    case "null":
      return null;
    case "bool":
      return next() < 0.5;
    case "num": {
      const n = randomNumber(next);
      return typeof n === "string" ? { num: n } : n;
    }
    case "str":
      return randomString(next);
    case "arr":
      return Array.from({ length: Math.floor(next() * 4) }, () =>
        randomValue(next, depth + 1, dupes),
      );
    default: {
      const keys = ["a", "__proto__", "constructor", "1", "01", "a/b", "m~n", "", "é"];
      const entries: [string, Node][] = [];
      const n = Math.floor(next() * 4);
      const used = new Set<string>();
      for (let i = 0; i < n; i++) {
        let k = next() < 0.5 ? pick(next, keys) : randomString(next);
        if (!dupes) {
          while (used.has(k)) k += "x";
        }
        used.add(k);
        entries.push([k, randomValue(next, depth + 1, dupes) as Node]);
      }
      return { obj: entries };
    }
  }
}

/** Writes a string literal, escaping characters in random but valid ways. */
function writeString(next: () => number, s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const u = () => `\\u${c.toString(16).padStart(4, "0")}`;
    const U = () => `\\u${c.toString(16).toUpperCase().padStart(4, "0")}`;
    if (c === 0x22) out += next() < 0.5 ? '\\"' : u();
    else if (c === 0x5c) out += next() < 0.5 ? "\\\\" : u();
    else if (c < 0x20)
      out += pick(next, [
        u,
        U,
        () => ({ 8: "\\b", 9: "\\t", 10: "\\n", 12: "\\f", 13: "\\r" })[c] ?? u(),
      ])();
    else if (c === 0x2f) out += pick(next, ["/", "\\/", u()]);
    else if (c >= 0xd800 && c <= 0xdfff)
      out += next() < 0.7 ? u() : s[i]; // raw or escaped surrogate
    else out += next() < 0.15 ? pick(next, [u, U])() : s[i];
  }
  return `${out}"`;
}

const WS = [" ", "\t", "\n", "\r", "\r\n", "  ", ""];

function write(next: () => number, v: V): string {
  const w = () => (next() < 0.3 ? pick(next, WS) : "");
  if (v === null) return "null";
  if (typeof v === "boolean") return String(v);
  if (typeof v === "number") return Object.is(v, -0) ? "-0" : JSON.stringify(v);
  if (typeof v === "string") return writeString(next, v);
  if (Array.isArray(v))
    return `[${w()}${v.map((x) => `${w()}${write(next, x)}${w()}`).join(",")}${w()}]`;
  if ("num" in v) return v.num;
  return `{${w()}${v.obj.map(([k, x]) => `${w()}${writeString(next, k)}${w()}:${w()}${write(next, x as V)}${w()}`).join(",")}${w()}}`;
}

function hasDuplicate(v: V): boolean {
  if (v === null || typeof v !== "object") return false;
  if (Array.isArray(v)) return v.some(hasDuplicate);
  if ("num" in v) return false;
  const keys = v.obj.map(([k]) => k);
  return new Set(keys).size !== keys.length || v.obj.some(([, x]) => hasDuplicate(x as V));
}

test("random valid documents: the same value as JSON.parse", () => {
  const seed = 4150;
  const next = rng(seed);
  for (let i = 0; i < 4000; i++) {
    const v = randomValue(next, 0, false);
    const text = `${pick(next, WS)}${write(next, v)}${pick(next, WS)}`;
    const strict = parseJson(text);
    assert.ok(
      strict.ok,
      `seed ${seed}, case ${i}: ${text.slice(0, 200)} → ${JSON.stringify(strict)}`,
    );
    assert.deepStrictEqual(strict.value, JSON.parse(text), `seed ${seed}, case ${i}`);
  }
});

test("random documents with duplicate keys: rejected exactly when a key repeats", () => {
  const seed = 99;
  const next = rng(seed);
  let dup = 0;
  for (let i = 0; i < 10000; i++) {
    const v = randomValue(next, 0, true);
    const text = write(next, v);
    const strict = parseJson(text);
    if (hasDuplicate(v)) {
      dup++;
      assert.equal(strict.ok, false, `seed ${seed}, case ${i}`);
      assert.equal(!strict.ok && strict.error.kind, "duplicate", `seed ${seed}, case ${i}`);
    } else {
      assert.ok(strict.ok, `seed ${seed}, case ${i}`);
      assert.deepStrictEqual(strict.value, JSON.parse(text));
    }
  }
  assert.ok(dup > 100, `only ${dup} duplicate cases`);
});

test("random mutations: whatever JSON.parse rejects, the strict parser rejects as a syntax error", () => {
  const seed = 31337;
  const next = rng(seed);
  const junk = [
    '"',
    "\\",
    ",",
    ":",
    "{",
    "}",
    "[",
    "]",
    "-",
    ".",
    "e",
    "0",
    "x",
    " ",
    "\u0000",
    "﻿",
    "u",
    "t",
    "n",
  ];
  for (let i = 0; i < 6000; i++) {
    const base = write(next, randomValue(next, 0, false));
    const at = Math.floor(next() * (base.length + 1));
    const r = next();
    const text =
      r < 0.4
        ? base.slice(0, at) + base.slice(at + 1)
        : r < 0.8
          ? base.slice(0, at) + pick(next, junk) + base.slice(at)
          : base.slice(0, at);
    let reference: unknown;
    let rejected = false;
    try {
      reference = JSON.parse(text);
    } catch {
      rejected = true;
    }
    const strict = parseJson(text);
    if (rejected) {
      assert.equal(strict.ok, false, `seed ${seed}, case ${i}: ${JSON.stringify(text)}`);
      assert.equal(!strict.ok && strict.error.kind, "syntax", `seed ${seed}, case ${i}`);
    } else if (strict.ok) {
      assert.deepStrictEqual(strict.value, reference, `seed ${seed}, case ${i}`);
    } else {
      assert.equal(
        strict.error.kind,
        "duplicate",
        `seed ${seed}, case ${i}: ${JSON.stringify(text)}`,
      );
    }
  }
});

test("edge cases agree with JSON.parse", () => {
  const cases = [
    "0",
    "-0",
    "1e400",
    "-1e400",
    "1E-400",
    "0.1",
    "1.7976931348623157e308",
    "5e-324",
    "123456789012345678901234567890",
    '""',
    '"\\u0000"',
    '"\\ud83d\\ude00"',
    '"\\uD83D\\uDE00"',
    '"\\ud800"',
    '"\\udc00\\ud800"',
    '"\ud800"',
    '"  "',
    '"\\/"',
    "[]",
    "{}",
    " [ ] ",
    '{"__proto__": 1}',
    '{"__proto__": {"x": 1}}',
    '{"constructor": {"prototype": {}}}',
    '{"1": 1, "0": 0, "b": 2, "a": 1}',
    "true",
    "false",
    "null",
    "\t\n\r 1 \t\n\r",
  ];
  for (const text of cases) {
    const strict = parseJson(text);
    assert.ok(strict.ok, text);
    assert.deepStrictEqual(strict.value, JSON.parse(text), text);
  }
  const proto = parseJson('{"__proto__": {"polluted": true}}');
  assert.ok(proto.ok);
  assert.equal(Object.getPrototypeOf(proto.value), Object.prototype);
  assert.equal(({} as Record<string, unknown>)["polluted"], undefined);
  assert.ok(Object.hasOwn(proto.value as object, "__proto__"));
});

test("invalid inputs JSON.parse rejects are rejected too", () => {
  const cases = [
    "",
    " ",
    "﻿{}",
    "01",
    "-",
    "1.",
    ".1",
    "1e",
    "+1",
    "0x10",
    "NaN",
    "Infinity",
    "[1,]",
    "{,}",
    '{"a":1,}',
    '{"a" 1}',
    "{a:1}",
    "'a'",
    '"a',
    '"\\x"',
    '"\\u12"',
    '"\t"',
    "[1 2]",
    "tru",
    "nul",
    "true false",
    '{"a":1}}',
    "[[]",
    " 1",
    "1 ",
  ];
  for (const text of cases) {
    assert.throws(
      () => JSON.parse(text),
      SyntaxError,
      `JSON.parse should reject ${JSON.stringify(text)}`,
    );
    const strict = parseJson(text);
    assert.equal(strict.ok, false, JSON.stringify(text));
    assert.equal(!strict.ok && strict.error.kind, "syntax", JSON.stringify(text));
  }
});

test("deep nesting and large inputs: the same as JSON.parse, without overflowing the stack", () => {
  const depth = 200_000;
  const deepArray = `${"[".repeat(depth)}${"]".repeat(depth)}`;
  const strict = parseJson(deepArray);
  assert.ok(strict.ok);
  let v = strict.value as unknown[];
  let d = 1;
  while (v.length === 1) {
    v = v[0] as unknown[];
    d++;
  }
  assert.equal(d, depth);
  const deepObject = `${'{"a":'.repeat(50_000)}1${"}".repeat(50_000)}`;
  const so = parseJson(deepObject);
  assert.ok(so.ok);
  const big = JSON.stringify(Array.from({ length: 200_000 }, (_, i) => ({ i, s: `x${i}` })));
  const sb = parseJson(big);
  assert.ok(sb.ok);
  assert.deepStrictEqual(sb.value, JSON.parse(big));
});

test("a duplicate key is located by its JSON Pointer, escaped keys included", () => {
  const r = parseJson('{"a": {"b": [ {"c": 1}, {"x/y": 1, "m~n": 2, "c": 3, "c": 4} ]}}');
  assert.deepEqual(r, {
    ok: false,
    error: { kind: "duplicate", message: 'the key "c" appears twice', pointer: "/a/b/1/c" },
  });
  const escaped = parseJson('{"x/y": {"m~n": 1, "m\\u007en": 2}}');
  assert.equal(
    !escaped.ok && escaped.error.kind === "duplicate" && escaped.error.pointer,
    "/x~1y/m~0n",
  );
  const top = parseJson('{"version": 1, "version": 1}');
  assert.equal(!top.ok && top.error.kind === "duplicate" && top.error.pointer, "/version");
  assert.equal(pointerOf(["a/b", "c~d", 0]), "/a~1b/c~0d/0");
});

test("a syntax error is located by line and column", () => {
  const r = parseJson('{\n  "version": 1,\n  "names": ["a", ]\n}');
  assert.equal(r.ok, false);
  assert.deepEqual(!r.ok && r.error.kind === "syntax" && [r.error.line, r.error.column], [3, 18]);
  const open = parseJson('{"a": "never closed');
  assert.deepEqual(
    !open.ok && open.error.kind === "syntax" && [open.error.line, open.error.column],
    [1, 7],
  );
  const end = parseJson('{"a": 1');
  assert.deepEqual(
    !end.ok && end.error.kind === "syntax" && [end.error.line, end.error.column],
    [1, 8],
  );
});
