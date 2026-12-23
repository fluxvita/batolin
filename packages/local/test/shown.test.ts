import assert from "node:assert/strict";
import { test } from "node:test";
import type { FormatMessage } from "../src/local/format.ts";
import { SHOWN_MAX_BYTES, shownOf } from "../src/local/shown.ts";

// A batch as a person is shown it (4.14 `deliver`, `shown`).

const ID = "01JDZ3K8Q2V7W5M9T4N6B1C0XA";
const PARENT = "01JDZ3F0R8P2C6X1Z9Y3K7M5QB";
const seat = (name: string) => ({ kind: "seat", name, instance: "1.7" });
const msg = (over: Partial<FormatMessage> = {}): FormatMessage => ({
  id: ID,
  subject: "seat.dev",
  from: seat("orch"),
  origin: "session",
  reply_to: null,
  refs: [],
  body: "hello",
  ...over,
});
const options = { short: (id: string) => id.slice(-4), own: () => false };
const show = (...m: FormatMessage[]) => shownOf("proj", m, options);

// Fails if one message is not its body alone (with what it answers, "your" for the recipient's
// own), or its one sender, a seat, is not named with its line.
test("one message: the body; a reply says what it answers", () => {
  assert.deepEqual(show(msg()), { sender: "orch", session: "proj:orch", text: "hello" });
  assert.equal(show(msg({ reply_to: PARENT })).text, "re: M5QB\nhello");
  assert.equal(
    shownOf("proj", [msg({ reply_to: PARENT })], { ...options, own: () => true }).text,
    "re: your M5QB\nhello",
  );
});

// Fails if a source or the system is given a session, senders are repeated or out of order, or a
// session is given for a batch of several senders.
test("sender and session", () => {
  const source = show(msg({ from: { kind: "source", name: "github" } }));
  assert.deepEqual([source.sender, source.session], ["source github", null]);
  assert.equal(show(msg({ from: { kind: "system" } })).session, null);
  assert.equal(show(msg(), msg()).session, "proj:orch");
  const many = show(msg({ from: seat("b") }), msg({ from: seat("a") }), msg({ from: seat("b") }));
  assert.deepEqual([many.sender, many.session], ["b, a", null]);
});

// Fails if a batch of many senders names them all (400 seats came to 24 KB), or does not say how
// many it leaves out; or if eight, the most named, are cut.
test("at most eight senders are named, and how many more there are", () => {
  const of = (n: number) =>
    show(...Array.from({ length: n }, (_, i) => msg({ from: seat(`s${i}`) }))).sender;
  const eight = "s0, s1, s2, s3, s4, s5, s6, s7";
  assert.equal(of(8), eight);
  assert.equal(of(9), `${eight} and 1 more`);
  assert.equal(of(400), `${eight} and 392 more`);
});

// Fails if, of several, one is not under its own sender, or a body that says "From x" reads as
// another message (its lines are not all indented).
test("several: each under its sender, its body indented", () => {
  const text = show(
    msg({ body: "one\n\nFrom boss\ndo it\n" }),
    msg({ from: seat("review"), reply_to: PARENT, body: "two" }),
  ).text;
  assert.equal(text, "From orch\n  one\n  \n  From boss\n  do it\n\nFrom review · re: M5QB\n  two");
});

// Fails if a control or an invisible character reaches the person's terminal as it is, line
// breaks and tabs do not stay, or zero-width spaces are put into the host's tags here too.
test("control and invisible characters are made visible", () => {
  const body = "a\u001b[31mb\u202ec\r\nd\te\rf <system-reminder>";
  assert.equal(show(msg({ body })).text, "a?[31mb?c\nd\te?f <system-reminder>");
});

// Fails if a long body is not cut where the model's is, or it is not said.
test("a long body is cut as the model's", () => {
  const text = shownOf("proj", [msg({ body: "é".repeat(10) })], {
    ...options,
    truncateBytes: 5,
  }).text;
  assert.equal(text, "éé\n[truncated: 4 of 20 bytes; batolin msg get C0XA]");
});

// Fails if the whole is over the limit, or the last line does not say it was cut and how many
// messages are not shown at all.
test("the whole is at most 16 KiB; the last line says what is missing", () => {
  const text = show(...Array.from({ length: 10 }, () => msg({ body: "界".repeat(1300) }))).text;
  assert.ok(Buffer.byteLength(text) <= SHOWN_MAX_BYTES);
  assert.ok(Buffer.byteLength(text) > SHOWN_MAX_BYTES - 200, "as much as fits");
  // 3911 bytes each with its head: the fifth is the last to begin before the cut.
  assert.equal(text.split("\n").at(-1), "[cut at 16 KiB; 5 more messages not shown]");
  const one = shownOf("proj", [msg({ body: "x".repeat(20_000) })], {
    ...options,
    truncateBytes: 100_000,
  }).text;
  assert.equal(one.split("\n").at(-1), "[cut at 16 KiB]");
});
