// What a person's message carries beside its body (4.14 `parts`, `also_to`; decision 0059).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LIMITS } from "../src/limits.ts";
import { ENVELOPE_VERSIONS, messageFields } from "../src/message.ts";
import {
  alsoTo,
  askedParts,
  checkSizes,
  MAX_FILE_BYTES,
  MAX_PARTS_BYTES,
  MAX_QUOTE_BYTES,
  PARTS_ENVELOPE,
  type Part,
  partsBytes,
  quoteText,
  sentParts,
} from "../src/parts.ts";

const ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const file = (name: unknown, text: unknown = "x") => ({ kind: "file", name, text });
const quote = (more: object = {}) => ({
  kind: "quote",
  from: { kind: "seat", name: "api" },
  message_id: ID,
  text: "Done.",
  ...more,
});
const refused = (code: string) => (e: unknown) => (e as { code?: unknown }).code === code;
const bad = refused("bad_request");
const large = refused("body_too_large");

describe("parts of a message", () => {
  // Fails if version 3 is spoken while an envelope's parts are not read: they would be dropped
  // unsaid.
  it("version 3 is spoken, and an envelope's parts are read", () => {
    assert.equal(ENVELOPE_VERSIONS.includes(PARTS_ENVELOPE), true);
    const p = { subject: "seat.dev", body: "", parts: [file("a")] };
    assert.deepEqual(messageFields(p, "person", true).parts, [file("a")]);
    assert.deepEqual(messageFields(p, "person").asked_parts, [file("a")]);
  });

  it("none given is none; an empty list, nine, and what is no object are refused", () => {
    for (const read of [askedParts, (v: unknown) => sentParts(v, "")]) {
      assert.equal(read(undefined), null);
      assert.equal(read(null), null);
      assert.equal(read(Array(8).fill(file("a")))?.length, 8);
      for (const v of [[], Array(9).fill(file("a")), {}, "x", [null], [["x"]], [{ kind: "image" }]])
        assert.throws(() => read(v), bad, JSON.stringify(v));
    }
  });

  // Fails if what the asker says a message's words or sender are is taken.
  it("a quoted message is asked for by its id alone", () => {
    assert.deepEqual(askedParts([{ kind: "quote", message_id: "M4TX" }]), [
      { kind: "quote", message_id: "M4TX" },
    ]);
    for (const more of [{ text: "x" }, { seat: "api" }, { from: { kind: "person" } }])
      assert.throws(() => askedParts([{ kind: "quote", message_id: ID, ...more }]), bad);
  });

  it("a quote from a session's record is asked for by its seat and text", () => {
    const asked = { kind: "quote", seat: "api", text: "Done." };
    assert.deepEqual(askedParts([{ ...asked, extra: 1 }]), [asked]);
    for (const more of [{ seat: "Not A Name" }, { seat: undefined }, { text: " \n" }, { text: 1 }])
      assert.throws(() => askedParts([{ ...asked, ...more }]), bad, JSON.stringify(more));
  });

  it("an envelope's quote: only the fields it has, from a seat, a source or a person", () => {
    assert.deepEqual(sentParts([quote({ extra: 1, cut: true })], ""), [quote({ cut: true })]);
    assert.deepEqual(sentParts([quote({ cut: false })], ""), [quote()]);
    for (const from of [
      { kind: "source", name: "Git Hub" },
      { kind: "source" },
      { kind: "person" },
    ])
      assert.deepEqual(sentParts([quote({ from })], ""), [quote({ from })]);
    for (const more of [
      { from: { kind: "seat" } },
      { from: { kind: "seat", name: "a b" } },
      { from: { kind: "person", name: "someone" } },
      { from: { kind: "system" } },
      { from: null },
      { message_id: "M4TX" },
      { cut: 1 },
      { text: "" },
    ])
      assert.throws(() => sentParts([quote(more)], ""), bad, JSON.stringify(more));
  });

  it("a file's name: any but with a slash, what nobody sees, or too long", () => {
    for (const name of ["build.log", "日志 1.txt", "a".repeat(255)])
      assert.deepEqual(askedParts([file(name)]), [file(name)]);
    for (const name of [
      "",
      "a/b",
      "a\nb",
      "a\u202eb",
      "a\u200bb",
      "a\u2028b",
      "\ud800",
      "a".repeat(256),
      1,
    ])
      assert.throws(() => askedParts([file(name)]), bad, JSON.stringify(name));
  });

  it("a text is UTF-8 without NUL", () => {
    assert.deepEqual(askedParts([file("a", "")]), [file("a", "")]);
    assert.deepEqual(askedParts([file("a", "好😀\r\n")]), [file("a", "好😀\r\n")]);
    for (const text of ["a\0b", "\udc00", null])
      assert.throws(() => askedParts([file("a", text)]), bad, JSON.stringify(text));
  });

  // Counted in bytes, three to each of these characters.
  it("sizes: a quote, a file, all of them, and with the body", () => {
    const of = (n: number) => "好".repeat(Math.floor(n / 3)) + "x".repeat(n % 3);
    const files = (...sizes: number[]) => sizes.map((n) => file("a", of(n))) as Part[];
    assert.equal(partsBytes(files(5, 7)), 12);
    sentParts([quote({ text: of(MAX_QUOTE_BYTES) })], "");
    assert.throws(() => sentParts([quote({ text: of(MAX_QUOTE_BYTES + 1) })], ""), large);
    assert.throws(() => sentParts(files(MAX_FILE_BYTES + 1), ""), large);
    const most = files(MAX_FILE_BYTES, MAX_FILE_BYTES);
    assert.equal(partsBytes(most), MAX_PARTS_BYTES);
    checkSizes(most, of(LIMITS.body - MAX_PARTS_BYTES));
    assert.throws(() => checkSizes(most, of(LIMITS.body - MAX_PARTS_BYTES + 1)), large);
    assert.throws(() => checkSizes([...most, ...files(1)], ""), large);
  });

  it("a long quote is cut at a whole character, and says so", () => {
    assert.deepEqual(quoteText("a".repeat(MAX_QUOTE_BYTES)), { text: "a".repeat(MAX_QUOTE_BYTES) });
    const cut = quoteText(`${"a".repeat(MAX_QUOTE_BYTES - 2)}😀b`);
    assert.deepEqual(cut, { text: "a".repeat(MAX_QUOTE_BYTES - 2), cut: true });
  });

  it("also_to: one to four other seats, each once", () => {
    assert.equal(alsoTo(undefined, "api"), null);
    assert.deepEqual(alsoTo(["qa", "dev", "b", "c"], "api"), ["qa", "dev", "b", "c"]);
    for (const v of [[], ["a", "b", "c", "d", "e"], ["qa", "qa"], ["api"], ["A b"], "qa", [1]])
      assert.throws(() => alsoTo(v, "api"), bad, JSON.stringify(v));
  });
});
