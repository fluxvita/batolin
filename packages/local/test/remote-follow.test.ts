import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { RemoteFollows } from "../src/cloud/remote-follow.ts";
import type { RemoteSeatStatus } from "../src/cloud/status-link.ts";
import type { StreamHandlers } from "../src/cloud/streams.ts";

// Seats on other devices followed for the local callers (5.10 status.follow, seat.wait): one
// cloud stream per seat, shared; its end every follower's; the last one leaving closes it.

const state = (s: string, since = "2026-12-08T10:00:00.000Z") => ({
  event: "state",
  status: { state: s, since, instance: "2.1", waiting_for: null, capabilities: null },
});

/** A control channel whose streams the test drives. */
function opener() {
  const opened: { params: Record<string, unknown>; h: StreamHandlers; closed: boolean }[] = [];
  let refuse: Error | null = null;
  let gate: Promise<void> | null = null;
  return {
    opened,
    /** Holds the next opens until the promise returned is resolved. */
    hold() {
      let release: () => void = () => {};
      gate = new Promise((r) => {
        release = r;
      });
      return () => {
        gate = null;
        release();
      };
    },
    refuseNext(err: Error) {
      refuse = err;
    },
    link: {
      openStream: async (_op: string, params: Record<string, unknown>, h: StreamHandlers) => {
        if (refuse !== null) {
          const e = refuse;
          refuse = null;
          throw e;
        }
        const s = { params, h, closed: false };
        opened.push(s);
        if (gate !== null) await gate;
        return {
          close() {
            s.closed = true;
          },
        };
      },
    },
  };
}

function listener() {
  const states: string[] = [];
  const ends: string[] = [];
  return {
    states,
    ends,
    l: { state: (o: RemoteSeatStatus) => states.push(o.state), end: (r: string) => ends.push(r) },
  };
}

describe("RemoteFollows", () => {
  // Fails if a second follower of the same seat opens a second cloud stream, does not get the
  // latest state at once, or a change does not reach every follower.
  it("one stream per seat, shared; the latest state to a joiner", async () => {
    const o = opener();
    const f = new RemoteFollows({ link: o.link, log: () => {} });
    const a = listener();
    await f.follow("ops", "w-2", a.l);
    assert.deepEqual(o.opened[0]?.params, { line: "ops", seat: "w-2" });
    o.opened[0]?.h.onEvent(state("working"));
    const b = listener();
    await f.follow("ops", "w-2", b.l);
    assert.equal(o.opened.length, 1, "shared");
    assert.deepEqual(b.states, ["working"], "the latest at once");
    assert.equal(f.latest("ops", "w-2")?.state, "working");
    assert.equal(f.latest("ops", "w-9"), null, "not followed");
    o.opened[0]?.h.onEvent(state("idle"));
    assert.deepEqual(a.states, ["working", "idle"]);
    assert.deepEqual(b.states, ["working", "idle"]);
    await f.follow("ops", "w-9", listener().l);
    assert.equal(o.opened.length, 2, "another seat, another stream");
  });

  // Fails if the stream is closed while a follower is left, or not closed when the last leaves,
  // or a seat followed again after that does not open a new one.
  it("the last follower leaving closes it", async () => {
    const o = opener();
    const f = new RemoteFollows({ link: o.link, log: () => {} });
    const stopA = await f.follow("ops", "w-2", listener().l);
    const stopB = await f.follow("ops", "w-2", listener().l);
    stopA();
    stopA();
    assert.equal(o.opened[0]?.closed, false);
    stopB();
    assert.equal(o.opened[0]?.closed, true);
    assert.equal(f.open, 0);
    await f.follow("ops", "w-2", listener().l);
    assert.equal(o.opened.length, 2);
  });

  // Fails if the cloud's end does not end every follower with its reason, or the seat is not
  // followed afresh after it; or a state that is not one reaches a follower.
  it("the cloud's end, every follower's; a bad state dropped", async () => {
    const o = opener();
    const logs: string[] = [];
    const f = new RemoteFollows({ link: o.link, log: (l) => logs.push(l) });
    const a = listener();
    const b = listener();
    await f.follow("ops", "w-2", a.l);
    await f.follow("ops", "w-2", b.l);
    o.opened[0]?.h.onEvent({ event: "state", status: { state: "asleep" } });
    assert.deepEqual(a.states, []);
    assert.ok(logs.some((l) => /refused/.test(l)));
    o.opened[0]?.h.onEnd("released");
    assert.deepEqual([a.ends, b.ends], [["released"], ["released"]]);
    assert.equal(f.open, 0);
    await f.follow("ops", "w-2", listener().l);
    assert.equal(o.opened.length, 2);
  });

  // Fails if a refusal to open is not passed on (offline said to be about a remote seat), or
  // leaves the seat taken for open.
  it("a refusal to open: passed on; nothing left open", async () => {
    const o = opener();
    const f = new RemoteFollows({ link: o.link, log: () => {} });
    o.refuseNext(new ProtocolError("not_found", "no such seat"));
    await assert.rejects(
      f.follow("ops", "w-2", listener().l),
      (e: unknown) => (e as ProtocolError).code === "not_found",
    );
    o.refuseNext(new ProtocolError("offline", "cannot be reached", { sent: false }));
    await assert.rejects(
      f.follow("ops", "w-2", listener().l),
      (e: unknown) =>
        (e as ProtocolError).code === "offline" && /not on this device/.test((e as Error).message),
    );
    assert.equal(f.open, 0);
    await f.follow("ops", "w-2", listener().l);
    assert.equal(o.opened.length, 1);
  });

  // Fails if seat.wait does not resolve on the first state among until (the current one, or a
  // later), does not stop following then, or its timeout, the stream ending (offline, released)
  // or an abort do not end it as 4.14 and 5.10 say.
  it("wait: until a state; timeout; offline; released; aborted", async () => {
    const o = opener();
    const f = new RemoteFollows({ link: o.link, log: () => {} });
    const never = new AbortController().signal;
    const met = f.wait("ops", "w-2", new Set(["idle"]), undefined, never);
    await new Promise((r) => setImmediate(r));
    o.opened[0]?.h.onEvent(state("working"));
    o.opened[0]?.h.onEvent(state("idle", "2026-12-08T11:00:00.000Z"));
    const got = await met;
    assert.deepEqual([got.state, got.since], ["idle", "2026-12-08T11:00:00.000Z"]);
    assert.equal(o.opened[0]?.closed, true, "no longer followed");
    await assert.rejects(
      f.wait("ops", "w-2", new Set(["idle"]), 20, never),
      (e: unknown) => (e as ProtocolError).code === "timeout",
    );
    for (const [reason, code] of [
      ["offline", "offline"],
      ["released", "not_found"],
    ] as const) {
      const p = f.wait("ops", "w-3", new Set(["idle"]), undefined, never);
      await new Promise((r) => setImmediate(r));
      o.opened.at(-1)?.h.onEnd(reason);
      await assert.rejects(p, (e: unknown) => (e as ProtocolError).code === code, reason);
    }
    const stop = new AbortController();
    const p = f.wait("ops", "w-4", new Set(["idle"]), undefined, stop.signal);
    await new Promise((r) => setImmediate(r));
    stop.abort(new ProtocolError("caller_changed", "changed"));
    await assert.rejects(p, (e: unknown) => (e as ProtocolError).code === "caller_changed");
    assert.equal(f.open, 0, "nothing left open");
  });

  // Fails if a wait aborted or timed out while its stream was still opening leaves that stream
  // open once it opens (the stop must run then).
  it("wait ended before its stream opened: the stream closed once open", async () => {
    for (const how of ["aborted", "timeout"] as const) {
      const o = opener();
      const f = new RemoteFollows({ link: o.link, log: () => {} });
      const release = o.hold();
      const stop = new AbortController();
      const p = f.wait(
        "ops",
        "w-2",
        new Set(["idle"]),
        how === "timeout" ? 10 : undefined,
        stop.signal,
      );
      await new Promise((r) => setImmediate(r));
      if (how === "aborted") stop.abort(new ProtocolError("internal", "the connection closed"));
      await assert.rejects(p, how);
      release();
      for (let i = 0; i < 20 && !o.opened[0]?.closed; i++)
        await new Promise((r) => setImmediate(r));
      assert.equal(o.opened[0]?.closed, true, how);
      assert.equal(f.open, 0, how);
    }
  });

  // Fails if one follower failing holds back the others of the shared stream.
  it("a follower failing: the others hear", async () => {
    const o = opener();
    const logs: string[] = [];
    const f = new RemoteFollows({ link: o.link, log: (l) => logs.push(l) });
    await f.follow("ops", "w-2", {
      state: () => {
        throw new Error("broke");
      },
      end: () => {
        throw new Error("broke");
      },
    });
    const b = listener();
    await f.follow("ops", "w-2", b.l);
    o.opened[0]?.h.onEvent(state("idle"));
    o.opened[0]?.h.onEnd("released");
    assert.deepEqual([b.states, b.ends], [["idle"], ["released"]]);
    assert.ok(logs.some((l) => /failed/.test(l)));
  });
});
