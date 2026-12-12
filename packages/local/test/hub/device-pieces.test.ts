import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CLOSE_CODE, endFrame, readMessage } from "../../src/hub/device/frames.ts";
import { GRACE_MS, Grace, Heartbeat, PING_INTERVAL_MS } from "../../src/hub/device/liveness.ts";
import { StreamEvents } from "../../src/hub/device/streams.ts";
import { fakeTimers } from "./fake-timers.ts";

// The device connection's pieces that do not need a socket (5.10 "连接", 5.5): reading a
// WebSocket message as a frame, the frame a connection ends with, the heartbeat and the grace
// period before a device is lost.

describe("frames (5.10)", () => {
  // Fails if a text message holding a JSON object (a trailing newline allowed) is not read as
  // a frame, anything else is not bad_request, or a binary message or one over the limit does
  // not end the connection with frame_too_large.
  it("a JSON object per text message; binary or too big: frame_too_large", () => {
    assert.deepEqual(readMessage('{"op":"hello"}\n', false), {
      kind: "frame",
      frame: { op: "hello" },
    });
    assert.deepEqual(readMessage(Buffer.from('{"a":1}'), false), {
      kind: "frame",
      frame: { a: 1 },
    });
    for (const bad of ["[1]", "1", "null", "{nope", "", Buffer.from([0xff, 0xfe])]) {
      const r = readMessage(bad, false);
      assert.equal(r.kind, "bad", String(bad));
      assert.equal(r.kind === "bad" && r.error.code, "bad_request");
    }
    const binary = readMessage(Buffer.from("{}"), true);
    assert.equal(binary.kind, "end");
    assert.equal(binary.kind === "end" && binary.error.code, "frame_too_large");
    assert.equal(readMessage("{}".padEnd(11, " "), false, 10).kind, "end");
    assert.equal(readMessage("{}".padEnd(10, " "), false, 10).kind, "frame", "at the limit: taken");
    assert.equal(readMessage("é".repeat(6), false, 10).kind, "end", "the limit is in bytes");
  });

  // Fails if the frame a connection ends with is not an error with id null, or the close code
  // is not 1008.
  it("ending: an error frame with id null, then 1008", () => {
    assert.deepEqual(JSON.parse(endFrame("replaced", "a newer connection")), {
      id: null,
      ok: false,
      error: { code: "replaced", message: "a newer connection" },
    });
    assert.equal(CLOSE_CODE, 1008);
  });
});

describe("the heartbeat (5.10)", () => {
  // Fails if pings do not go every 30 seconds, a connection whose pongs come is taken as gone,
  // or one is not taken as gone after two pings in a row unanswered (and not before).
  it("a ping every 30 s; gone after two unanswered in a row", () => {
    const clock = fakeTimers();
    let pings = 0;
    let gone = 0;
    const hb = new Heartbeat(
      clock.timers,
      () => pings++,
      () => gone++,
    );
    hb.start();
    clock.advance(PING_INTERVAL_MS - 1);
    assert.equal(pings, 0);
    clock.advance(1);
    assert.equal(pings, 1);
    hb.pong();
    clock.advance(PING_INTERVAL_MS);
    hb.pong();
    clock.advance(PING_INTERVAL_MS);
    assert.equal(pings, 3);
    assert.equal(gone, 0, "answered: not gone");
    clock.advance(PING_INTERVAL_MS);
    assert.equal(pings, 4);
    assert.equal(gone, 0, "one unanswered: not yet");
    clock.advance(PING_INTERVAL_MS);
    assert.equal(gone, 1, "two unanswered in a row: gone");
    assert.equal(pings, 4, "no ping after that");
    assert.equal(clock.pending(), 0, "and nothing left scheduled");
  });

  // Fails if a stopped heartbeat still pings or declares the connection gone.
  it("stopped: nothing more", () => {
    const clock = fakeTimers();
    let calls = 0;
    const hb = new Heartbeat(
      clock.timers,
      () => calls++,
      () => calls++,
    );
    hb.start();
    hb.stop();
    clock.advance(10 * PING_INTERVAL_MS);
    assert.equal(calls, 0);
  });
});

describe("the grace period (5.5)", () => {
  // Fails if a device is told lost before the grace period runs out, a reconnect within it
  // does not cancel the loss, or a device gone again starts a fresh period.
  it("lost after 60 s gone; back within it: not lost", () => {
    const clock = fakeTimers();
    const lost: string[] = [];
    const grace = new Grace(clock.timers, (d) => lost.push(d));
    grace.gone("a1");
    grace.gone("a2");
    clock.advance(GRACE_MS - 1);
    assert.deepEqual(lost, []);
    assert.equal(grace.waiting("a1"), true);
    grace.back("a2");
    clock.advance(1);
    assert.deepEqual(lost, ["a1"]);
    assert.equal(grace.waiting("a1"), false);
    grace.gone("a2");
    clock.advance(GRACE_MS / 2);
    grace.gone("a2");
    clock.advance(GRACE_MS / 2);
    assert.deepEqual(lost, ["a1"], "gone again: the period starts over");
    clock.advance(GRACE_MS / 2);
    assert.deepEqual(lost, ["a1", "a2"]);
    grace.gone("a3");
    grace.stop();
    clock.advance(GRACE_MS);
    assert.deepEqual(lost, ["a1", "a2"], "stopped: no loss");
  });
});

describe("stream events (5.10, 4.14 lost)", () => {
  // Fails if more events than the limit are in flight, dropped ones are not counted and told
  // as lost (then the current value), the catch-up goes before there is room for both, or a
  // stream forgotten is still owed a catch-up.
  it("past the limit: dropped, then lost and the current value", () => {
    const out: Record<string, unknown>[] = [];
    const flush: (() => void)[] = [];
    const events = new StreamEvents((frame, flushed) => {
      out.push(frame);
      flush.push(flushed);
    }, 2);
    let value = 0;
    const s = { id: "s1", current: () => ({ event: "state", stream: "s1", v: value }) };
    const other = { id: "s2", current: () => ({ event: "state", stream: "s2" }) };
    for (value = 1; value <= 4; value++) events.emit(s, { event: "state", stream: "s1", v: value });
    value = 4;
    events.emit(other, { event: "state", stream: "s2" });
    assert.deepEqual(
      out.map((f) => f["v"]),
      [1, 2],
    );
    (flush.shift() as () => void)();
    assert.equal(out.length, 2, "room for one only: no catch-up yet");
    events.emit(s, { event: "state", stream: "s1", v: 5 });
    value = 5;
    assert.equal(out.length, 2, "while it is behind, its events wait for the catch-up");
    (flush.shift() as () => void)();
    assert.deepEqual(out.slice(2), [
      { event: "lost", stream: "s1", count: 3 },
      { event: "state", stream: "s1", v: 5 },
    ]);
    events.forget(other);
    (flush.shift() as () => void)();
    (flush.shift() as () => void)();
    assert.equal(out.length, 4, "the forgotten stream is owed nothing");
  });
});

describe("a stream's end (5.10)", () => {
  // Fails if a stream that ends while it owes a catch-up ends without lost first (the device
  // would take its last value as complete), or one that owes nothing gets lost.
  it("owing a catch-up: lost, then end; owing nothing: end", () => {
    const out: Record<string, unknown>[] = [];
    const flush: (() => void)[] = [];
    const events = new StreamEvents((frame, flushed) => {
      out.push(frame);
      flush.push(flushed);
    }, 2);
    const s = { id: "s1", current: () => ({ event: "state", stream: "s1" }) };
    const t = { id: "s2", current: () => ({ event: "state", stream: "s2" }) };
    events.emit(s, { event: "state", stream: "s1" });
    events.emit(s, { event: "state", stream: "s1" });
    events.emit(s, { event: "state", stream: "s1" });
    events.end(s, { event: "end", stream: "s1", reason: "released" });
    events.end(t, { event: "end", stream: "s2", reason: "released" });
    assert.deepEqual(out.slice(2), [
      { event: "lost", stream: "s1", count: 1 },
      { event: "end", stream: "s1", reason: "released" },
      { event: "end", stream: "s2", reason: "released" },
    ]);
    for (const f of flush.splice(0)) f();
    assert.equal(out.length, 5, "ended: owed no catch-up afterwards");
  });
});
