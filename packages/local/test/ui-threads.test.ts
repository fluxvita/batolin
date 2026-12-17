// The collaboration room's threads (src/ui/page/threads.js): which messages make a task, how
// tasks relate (spawned through refs, sharing a seat), and what state each is in.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildThreads,
  campaigns,
  descendants,
  recipient,
  relations,
  rootOf,
  threadOrder,
  titleOf,
} from "../src/ui/page/threads.js";

/** @param {Partial<Record<string, unknown>> & { id: string, ts: string, subject: string, from: object }} m */
function msg(m) {
  return { reply_to: null, refs: [], body: "", ...m };
}

const seat = (name: string) => ({ kind: "seat", name });
const person = (name: string) => ({ kind: "person", name });

describe("batolin ui: threads", () => {
  it("a message with no known reply_to starts a thread; replies join it", () => {
    const threads = buildThreads(
      [
        msg({
          id: "a",
          ts: "2026-01-01T10:00:00Z",
          subject: "seat.orch",
          from: person("zyr"),
          body: "Ship 0.2.0\nsoon",
        }),
        msg({
          id: "b",
          ts: "2026-01-01T10:01:00Z",
          subject: "person.zyr",
          from: seat("orch"),
          reply_to: "a",
          body: "ok",
        }),
        msg({
          id: "c",
          ts: "2026-01-01T10:02:00Z",
          subject: "seat.x",
          from: seat("orch"),
          reply_to: "zzz",
          body: "orphan",
        }),
      ],
      new Map(),
    );
    assert.deepEqual([...threads.keys()], ["a", "c"]);
    const a = threads.get("a");
    assert.equal(a?.title, "Ship 0.2.0");
    assert.equal(a?.messages.length, 2);
    assert.equal(a?.opener, "zyr");
    assert.equal(a?.status, "done");
  });

  it("refs make a spawned thread; a parent stays active while a part is open", () => {
    const states = new Map([["build", { seat: "build", state: "working", instance: {} }]]);
    const threads = buildThreads(
      [
        msg({
          id: "root",
          ts: "2026-01-01T10:00:00Z",
          subject: "seat.orch",
          from: person("zyr"),
          body: "release",
        }),
        msg({
          id: "p1",
          ts: "2026-01-01T10:01:00Z",
          subject: "seat.build",
          from: seat("orch"),
          refs: ["root"],
          body: "pack",
        }),
      ],
      states,
    );
    assert.equal(threads.get("p1")?.parent, "root");
    assert.deepEqual(threads.get("root")?.children, ["p1"]);
    assert.equal(threads.get("p1")?.status, "active");
    assert.equal(threads.get("root")?.status, "active");
  });

  it("a question to a person, or a blocked seat on the thread, needs you", () => {
    const states = new Map([["ios", { seat: "ios", state: "blocked", instance: {} }]]);
    const threads = buildThreads(
      [
        msg({
          id: "t",
          ts: "2026-01-01T10:00:00Z",
          subject: "seat.ios",
          from: seat("orch"),
          body: "TestFlight",
        }),
        msg({
          id: "q",
          ts: "2026-01-01T10:01:00Z",
          subject: "person.zyr",
          from: seat("ios"),
          reply_to: "t",
          body: "which id?",
        }),
      ],
      states,
    );
    assert.equal(threads.get("t")?.status, "needs_you");
  });

  it("open threads busy with the same seat are related as shared", () => {
    const states = new Map([["ui", { seat: "ui", state: "working", instance: {} }]]);
    const threads = buildThreads(
      [
        msg({
          id: "one",
          ts: "2026-01-01T10:00:00Z",
          subject: "seat.ui",
          from: seat("orch"),
          body: "notes page",
        }),
        msg({
          id: "two",
          ts: "2026-01-01T10:05:00Z",
          subject: "seat.ui",
          from: seat("orch"),
          body: "fix login",
        }),
      ],
      states,
    );
    const rel = relations(threads, "two", states);
    assert.equal(rel.shared.length, 1);
    assert.equal(rel.shared[0]?.thread.id, "one");
    assert.deepEqual(rel.shared[0]?.seats, ["ui"]);
  });

  it("a big task counts the parts under it, at every depth", () => {
    const states = new Map([["api", { seat: "api", state: "working", instance: {} }]]);
    const threads = buildThreads(
      [
        msg({
          id: "r",
          ts: "2026-01-01T10:00:00Z",
          subject: "seat.orch",
          from: person("zyr"),
          body: "release",
        }),
        msg({
          id: "a",
          ts: "2026-01-01T10:01:00Z",
          subject: "seat.ios",
          from: seat("orch"),
          refs: ["r"],
          body: "ios",
        }),
        msg({
          id: "b",
          ts: "2026-01-01T10:02:00Z",
          subject: "seat.api",
          from: seat("ios"),
          refs: ["a"],
          body: "account",
        }),
        msg({
          id: "x",
          ts: "2026-01-01T10:03:00Z",
          subject: "seat.copy",
          from: person("zyr"),
          body: "copy",
        }),
      ],
      states,
    );
    assert.deepEqual(
      descendants(threads, "r").map((d) => [d.thread.id, d.depth]),
      [
        ["a", 1],
        ["b", 2],
      ],
    );
    assert.equal(rootOf(threads, "b"), "r");
    const rows = campaigns(threads, new Map([["api", "b"]]));
    assert.deepEqual(
      rows.map((r) => r.thread.id),
      ["r", "x"],
    );
    assert.equal(rows[0]?.parts.length, 2);
    assert.equal(rows[0]?.updated, "2026-01-01T10:02:00Z", "the latest time in the tree, as text");
    assert.deepEqual(rows[0]?.busy, ["api"]);
  });

  it("small helpers", () => {
    assert.deepEqual(recipient("seat.a.b"), { kind: "seat", name: "a.b" });
    assert.equal(recipient("topic.x"), null);
    assert.equal(titleOf("\n# Title here\nmore"), "Title here");
    const a = { status: "done", updated: "2" };
    const b = { status: "needs_you", updated: "1" };
    assert.ok(threadOrder(/** @type {never} */ (b), /** @type {never} */ (a)) < 0);
  });
});
