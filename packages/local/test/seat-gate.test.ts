// What a sandboxed seat's own endpoint takes and shows (4.14, decision 0044; local/seat-gate.ts).

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { RequestContext } from "../src/local/connections.ts";
import { ALLOWED, gate, shownEvent, shownResult } from "../src/local/seat-gate.ts";
import { identity, inProcessWithStore, Sandbox } from "./helpers.ts";

const ME = { line: "team", name: "coder" };

/** What the handler gets, or the error's code. */
function ask(op: string, params: Record<string, unknown> = {}) {
  try {
    const { id, op: same, ...rest } = gate(op, { id: "r1", op, ...params }, ME);
    assert.deepEqual([id, same], ["r1", op]);
    return rest;
  } catch (e) {
    assert.ok(e instanceof ProtocolError, String(e));
    return e.code;
  }
}

describe("what a seat's own endpoint takes", () => {
  // Fails if a request of the specification's table is refused, or its parameters are.
  it("the requests of the table, with their parameters", () => {
    for (const [op, params] of Object.entries(ALLOWED)) {
      const given = Object.fromEntries(params.map((p) => [p, `a ${p}`]));
      if ("seat" in given) given["seat"] = ME.name;
      if ("line" in given) given["line"] = ME.line;
      assert.deepEqual(ask(op, given), given, op);
    }
  });

  // Fails if a sandboxed seat cannot answer its person (0042) as it answers a seat: it reads who the
  // message is from, then sends to person.<id>.
  it("an answer to a person", () => {
    const answer = { subject: "person.local", body: "b", reply_to: "x" };
    assert.deepEqual(ask("msg.publish", answer), answer);
    const from = { kind: "person", user: null };
    const got = shownResult("msg.get", { id: "x", subject: "seat.coder", from }, ME);
    assert.deepEqual((got as { from: unknown }).from, from);
  });

  // Fails if a sandboxed seat cannot read what its line is for (0058), reads another line's, or can
  // change its own.
  it("its line's name and description: read only", () => {
    assert.deepEqual(ask("line.describe"), {});
    for (const more of [{ title: "x" }, { about: null }, { line: "other" }]) {
      assert.equal(ask("line.describe", more), "not_allowed", JSON.stringify(more));
    }
  });

  // Fails if a request or a parameter is added to the table by itself: written out again here, as
  // each one is to be thought about (4.14).
  it("the table, to the letter", () => {
    assert.deepEqual(
      Object.entries(ALLOWED).map(([op, params]) => `${op}: ${params.join(" ")}`),
      [
        "msg.publish: subject body deliver reply_to refs mark notify",
        "msg.get: message_id as mark_read offset max_bytes",
        "msg.recent: subject limit before",
        "inbox.take: at max_bytes wait_ms",
        "inbox.ack: ids stage reason",
        "sub.add: subject fallback",
        "sub.remove: subject",
        "sub.list: seat",
        "queue.list: seat",
        "rules.explain: seat",
        "cap.set: subject deliver",
        "seat.report: seq state waiting_for capabilities",
        "status.get: seat",
        "status.follow: seats",
        "seat.wait: seat until timeout_ms after",
        "rules.show: line",
        "line.describe: ",
        "stream.close: stream",
      ],
    );
  });

  // Fails if any other request that the local process knows, now or later, is taken: found in the
  // sources (with other words like them), so that a new one is here without anybody thinking of it.
  it("no other request", () => {
    const dir = new URL("../src/local/", import.meta.url);
    const known = new Set<string>();
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts") && n !== "seat-gate.ts")) {
      for (const [, op] of readFileSync(new URL(f, dir), "utf8").matchAll(
        /"([a-z]+\.[a-z._]+)"/g,
      )) {
        known.add(op as string);
      }
    }
    for (const op of ["seat.add", "line.init", "line.use", "local.stop", "local.status"]) {
      assert.ok(known.has(op), `${op} is found in the sources`);
    }
    for (const op of [...known, "adapter.attach", "log.follow", "setup.record", "no.such"]) {
      if (!Object.hasOwn(ALLOWED, op)) assert.equal(ask(op), "not_allowed", op);
    }
    for (const op of ["constructor", "__proto__", "toString", ""]) {
      assert.equal(ask(op), "not_allowed", JSON.stringify(op));
    }
  });

  // Fails if a parameter not in the table is let through, or only left out.
  it("no other parameter", () => {
    for (const [op, params] of [
      ["msg.publish", { subject: "seat.a", body: "b", urgent: true }],
      ["msg.publish", { subject: "seat.a", body: "b", urgent: undefined }],
      ["msg.publish", { subject: "seat.a", body: "b", from: { kind: "person" } }],
      ["seat.report", { seq: 1, session_id: "s" }],
      ["seat.report", { seq: 1, observed: {} }],
      ["inbox.ack", { ids: [], stage: "confirmed", seat: "other" }],
      ["status.get", { line: "other" }],
      ["cap.set", { subject: "seat.coder", deliver: null, seat: "other" }],
    ] as const) {
      assert.equal(ask(op, params), "not_allowed", JSON.stringify([op, params]));
    }
  });

  // Fails if a field a seat may publish with is neither taken here nor said here not to be: one
  // added to msg.publish later would be refused to a sandboxed seat without anybody having meant it.
  it("every field of a publish: taken, or left out on purpose", async (t) => {
    const leftOut = {
      urgent: "interrupting others is not for a session in a sandbox (4.6)",
      dedup_key: "a source's",
      author: "a source's",
      parts: "a person's (0059)",
      also_to: "a person's (0059)",
    };
    const sb = new Sandbox(t);
    const local = inProcessWithStore(t, sb);
    await local.start(identity(sb.home));
    const person = await sb.raw();
    t.after(() => person.close());
    await person.helloReply({ line: "default" });
    for (const name of ["coder", "a"]) await person.request("seat.register", { name });
    // What the real handler reads of a message that it takes.
    const read = new Set<string>();
    const frame = new Proxy<Record<string, unknown>>(
      { subject: "seat.a", body: "b" },
      {
        get(of, field) {
          read.add(String(field));
          return of[String(field)];
        },
        ownKeys: () => assert.fail("the frame is copied: what is read of a copy is not seen"),
      },
    );
    const publish = local.messages?.handlers().find(([op]) => op === "msg.publish")?.[1];
    const caller = { kind: "seat", line: "default", name: "coder", instance: "1.1" };
    const sent = await publish?.({
      ...{ conn: {}, caller },
      request: { id: "r", op: "msg.publish", frame },
    } as unknown as RequestContext);
    assert.equal(typeof (sent as { id?: unknown } | undefined)?.id, "string", "it was sent");
    const taken = ALLOWED["msg.publish"] ?? [];
    for (const field of read) {
      assert.notEqual(taken.includes(field), Object.hasOwn(leftOut, field), field);
    }
    for (const field of Object.keys(leftOut)) assert.ok(read.has(field), `${field} is still one`);
  });

  // Fails if another seat's queue, subscriptions or rules are given, another line's rules, or,
  // with nobody named, everybody's.
  it("its own queue, subscriptions and rules only", () => {
    for (const op of ["sub.list", "queue.list", "rules.explain"]) {
      assert.deepEqual(ask(op), { seat: "coder" });
      for (const seat of ["other", null, ["coder"], ""]) {
        assert.equal(ask(op, { seat }), "not_allowed", `${op} ${JSON.stringify(seat)}`);
      }
    }
    assert.deepEqual(ask("rules.show"), { line: "team" });
    assert.equal(ask("rules.show", { line: "other" }), "not_allowed");
  });

  // Fails if batolin's own subjects, which would show others' states whole, can be subscribed to.
  it("no subscription to batolin's own subjects", () => {
    for (const subject of ["$sys.seat.dev", "$sys.seat.*", "$sys.>", "$sys", "$other.x"]) {
      assert.equal(ask("sub.add", { subject }), "not_allowed", subject);
    }
    for (const subject of ["$sys.seat.dev", "$sys.notice.other", "$sys.notice.coder.x"]) {
      assert.equal(ask("msg.recent", { subject }), "not_allowed", subject);
    }
    for (const subject of ["$sys.notice.coder", "t.bugs", "seat.coder"]) {
      assert.deepEqual(ask("msg.recent", { subject }), { subject });
    }
    for (const subject of ["t.bugs", "t.>", ">", "*.seat.dev"]) {
      assert.deepEqual(ask("sub.add", { subject }), { subject });
    }
  });
});

describe("what a seat's own endpoint shows", () => {
  const whole = (seat: string, line = "team") => ({
    ...{ line, seat, state: "idle", since: "2026-12-24", reply_blocked: null },
    ...{ open: ["claude", "--resume"], launcher: { cwd: "/home/alice" }, later: "added" },
    ...{ title: "API", title_by: "person", about: "The API.", about_by: "session" },
  });
  const little = (seat: string, line = "team") => ({
    ...{ line, seat, state: "idle", since: "2026-12-24", reply_blocked: null },
    ...{ title: "API", about: "The API." },
  });

  // Fails if another's state object has more than the few keys, one added later included; its own
  // has less; or a seat of the same name on another line passes for it.
  it("its own state whole, others' a few keys", () => {
    const got = shownResult("status.get", [whole("coder"), whole("a"), whole("coder", "b")], ME);
    assert.deepEqual(got, [whole("coder"), little("a"), little("coder", "b")]);
    assert.deepEqual(shownResult("seat.wait", whole("a"), ME), little("a"));
    assert.deepEqual(shownResult("seat.wait", whole("coder"), ME), whole("coder"));
    assert.equal(shownResult("seat.wait", "text", ME), null);
    assert.deepEqual(shownResult("msg.recent", { messages: [] }, ME), { messages: [] });
  });

  // Fails if the stream of states says more than status.get does, or an event it does not know.
  it("the stream the same", () => {
    const state = (o: object) => ({ event: "state", stream: "s", status: o });
    assert.deepEqual(shownEvent(state(whole("a")), ME), state(little("a")));
    assert.deepEqual(shownEvent(state(whole("coder")), ME), state(whole("coder")));
    assert.deepEqual(shownEvent({ ...state(whole("a")), more: "x" }, ME), state(little("a")));
    const gone = { event: "gone", stream: "s", line: "team", seat: "a", reason: "released" };
    assert.deepEqual(shownEvent(gone, ME), gone);
    assert.equal(shownEvent({ event: "new", stream: "s", secret: "x" }, ME), null);
  });
});
