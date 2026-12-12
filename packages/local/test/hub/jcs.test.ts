// RFC 8785 (JCS): the RFC's own examples and every row of its Appendix B number table, the
// sorting by UTF-16 code units, and the values that are not JSON refused rather than written.

import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalize, JcsError } from "../../src/hub/proposals/jcs.ts";

const fromHex = (hex: string) => Buffer.from(hex, "hex").readDoubleBE(0);

// Fails if a number is written otherwise than RFC 8785 Appendix B gives it (ES2015
// Number-to-String: the exponent form, -0, the shortest round trip, round half to even).
test("numbers: RFC 8785 Appendix B, every finite row", () => {
  const rows: [string, string][] = [
    ["0000000000000000", "0"],
    ["8000000000000000", "0"],
    ["0000000000000001", "5e-324"],
    ["8000000000000001", "-5e-324"],
    ["7fefffffffffffff", "1.7976931348623157e+308"],
    ["ffefffffffffffff", "-1.7976931348623157e+308"],
    ["4340000000000000", "9007199254740992"],
    ["c340000000000000", "-9007199254740992"],
    ["4430000000000000", "295147905179352830000"],
    ["44b52d02c7e14af5", "9.999999999999997e+22"],
    ["44b52d02c7e14af6", "1e+23"],
    ["44b52d02c7e14af7", "1.0000000000000001e+23"],
    ["444b1ae4d6e2ef4e", "999999999999999700000"],
    ["444b1ae4d6e2ef4f", "999999999999999900000"],
    ["444b1ae4d6e2ef50", "1e+21"],
    ["3eb0c6f7a0b5ed8c", "9.999999999999997e-7"],
    ["3eb0c6f7a0b5ed8d", "0.000001"],
    ["41b3de4355555553", "333333333.3333332"],
    ["41b3de4355555554", "333333333.33333325"],
    ["41b3de4355555555", "333333333.3333333"],
    ["41b3de4355555556", "333333333.3333334"],
    ["41b3de4355555557", "333333333.33333343"],
    ["becbf647612f3696", "-0.0000033333333333333333"],
    ["43143ff3c1cb0959", "1424953923781206.2"],
  ];
  for (const [hex, expected] of rows) assert.equal(canonicalize(fromHex(hex)), expected, hex);
  // The table's NaN and Infinity rows: not JSON, so an error (3.2.2.3).
  for (const hex of ["7fffffffffffffff", "7ff0000000000000", "fff0000000000000"]) {
    assert.throws(() => canonicalize(fromHex(hex)), JcsError, hex);
  }
});

// Fails if the RFC's example (3.2.2, 3.2.3) does not come out byte for byte: members sorted,
// strings escaped only as JSON.stringify does, literals as they are.
test("the RFC's example object, sorted and serialized", () => {
  const input = JSON.parse(
    '{"numbers": [333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001], ' +
      '"string": "\\u20ac$\\u000F\\u000aA\'\\u0042\\u0022\\u005c\\\\\\"\\/", ' +
      '"literals": [null, true, false]}',
  );
  const out =
    '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],' +
    '"string":"€$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}';
  assert.equal(canonicalize(input), out);
  // 3.2.4: its UTF-8 begins and ends as the RFC's dump does.
  const bytes = Buffer.from(canonicalize(input), "utf8");
  assert.equal(bytes.subarray(0, 20).toString("hex"), "7b226c69746572616c73223a5b6e756c6c2c7472");
  assert.equal(bytes.subarray(-2).toString("hex"), "227d");
  assert.equal(bytes.length, Buffer.byteLength(out));
});

// Fails if members are sorted by anything but their names' UTF-16 code units (code points, or
// UTF-8 bytes, put the emoji after U+FB33).
test("members sorted by UTF-16 code units (RFC 8785 3.2.3)", () => {
  const input = {
    "€": "Euro Sign",
    "\r": "Carriage Return",
    דּ: "Hebrew Letter Dalet With Dagesh",
    "1": "One",
    "😀": "Emoji: Grinning Face",
    "\u0080": "Control",
    ö: "Latin Small Letter O With Diaeresis",
  };
  const order = Object.values(JSON.parse(canonicalize(input)) as Record<string, string>);
  // JSON.parse keeps "1" first (an integer-like key); read the order from the text instead.
  const text = canonicalize(input);
  const seen = [...text.matchAll(/:"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(seen, [
    "Carriage Return",
    "One",
    "Control",
    "Latin Small Letter O With Diaeresis",
    "Euro Sign",
    "Emoji: Grinning Face",
    "Hebrew Letter Dalet With Dagesh",
  ]);
  assert.equal(order.length, 7);
  // A shorter name that is a prefix of another comes first; nesting is sorted too.
  assert.equal(
    canonicalize({ ab: 1, a: { z: 1, y: [{ d: 1, c: 2 }] } }),
    '{"a":{"y":[{"c":2,"d":1}],"z":1},"ab":1}',
  );
});

// Fails if a string is escaped beyond what JSON.stringify does (the solidus, non-ASCII), or a
// control character is not escaped, or escapes are not lower case.
test("strings: only the required escapes", () => {
  assert.equal(canonicalize("/é€😀"), '"/é€😀"');
  assert.equal(canonicalize('\u0000\u001f\b\t\n\f\r"\\'), '"\\u0000\\u001f\\b\\t\\n\\f\\r\\"\\\\"');
  assert.equal(canonicalize("\u007f "), '"\u007f "');
});

// Fails if something that is not JSON is written instead of refused (JSON.stringify writes
// some of these as null or drops them silently).
test("not JSON: refused, never written", () => {
  const bad: [string, unknown][] = [
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
    ["a lone high surrogate", "a\ud800b"],
    ["a lone low surrogate", "\udc00"],
    ["a lone surrogate in a name", { "\ud800": 1 }],
    ["undefined", undefined],
    ["undefined in an object", { a: undefined }],
    ["undefined in an array", [undefined]],
    [
      "a hole",
      (() => {
        const holey: unknown[] = [1];
        holey[2] = 2;
        return holey;
      })(),
    ],
    ["a function", () => 1],
    ["a symbol", Symbol("s")],
    ["a bigint", 1n],
    ["a Date", new Date(0)],
    ["a Map", new Map()],
    ["NaN deep inside", { a: [{ b: Number.NaN }] }],
  ];
  for (const [what, value] of bad) assert.throws(() => canonicalize(value), JcsError, what);
  assert.equal(canonicalize(Object.create(null)), "{}", "a null-prototype object is plain");
  assert.equal(canonicalize([]), "[]");
  assert.equal(canonicalize(-0), "0");
});
