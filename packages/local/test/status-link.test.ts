import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ProtocolError } from "@batolin/protocol/errors.ts";
import {
  cutBytes,
  heldHere,
  type OwnedLines,
  type StatusReport,
  StatusReporter,
  seatsHeldHere,
} from "../src/cloud/status-link.ts";
import type { SeatStatus, SourceStatus } from "../src/local/status.ts";

// This device's seats on lines on the cloud reported to the cloud (5.10 status.report): only
// the seats held here, only the fields other devices are shown, each change while ready, all of
// them once at step 6.

const ME = "A".repeat(43);
const OTHER = "B".repeat(43);

const name = (n: string, device: string, kind: "seat" | "source" = "seat") => ({
  kind,
  name: n,
  device,
  holder: 3,
});
const LINES: OwnedLines = {
  joined: () => ["ops", "dev"],
  get: (line) =>
    line === "ops"
      ? { names: [name("w-1", ME), name("w-2", OTHER), name("gh", ME, "source")] }
      : line === "dev"
        ? { names: [name("w-3", ME)] }
        : null,
};

function seat(line: string, s: string, extra: Partial<SeatStatus> = {}): SeatStatus {
  return {
    line,
    seat: s,
    state: "working",
    since: "2026-12-07T10:00:00.000Z",
    instance: "1.4",
    host: "claude-code",
    session_id: "37e39487-0594-427d-901d-fde89620dd6d",
    last_active: null,
    capabilities: { push: [], take: ["passive"], confirms: false },
    undelivered: 2,
    unconfirmed: 0,
    usage: [],
    waiting_for: null,
    same_name: [],
    launcher: null,
    open: null,
    ...extra,
  };
}

function reporter(o: { send?: (r: StatusReport) => Promise<Record<string, unknown>> } = {}) {
  const sent: StatusReport[] = [];
  const logs: string[] = [];
  const asked: string[] = [];
  const r = new StatusReporter({
    lines: LINES,
    deviceId: () => ME,
    current: async (line, s) => {
      asked.push(`${s}@${line}`);
      return seat(line, s);
    },
    send:
      o.send ??
      (async (report) => {
        sent.push(report);
        return { ok: true, result: {} };
      }),
    log: (l) => logs.push(l),
  });
  return { r, sent, logs, asked };
}

describe("which seats are held here", () => {
  // Fails if a seat of another device, a source, a line not on the cloud, or no device at all
  // counts as held here.
  it("the cache's seats of this device", () => {
    assert.equal(heldHere(LINES, ME, "ops", "w-1"), true);
    assert.equal(heldHere(LINES, ME, "ops", "w-2"), false);
    assert.equal(heldHere(LINES, ME, "ops", "gh"), false);
    assert.equal(heldHere(LINES, ME, "none", "w-1"), false);
    assert.equal(heldHere(LINES, null, "ops", "w-1"), false);
    assert.deepEqual(seatsHeldHere(LINES, ME), [
      { line: "ops", seat: "w-1" },
      { line: "dev", seat: "w-3" },
    ]);
    assert.deepEqual(seatsHeldHere(LINES, null), []);
  });
});

describe("StatusReporter", () => {
  // Fails if a report carries more than 5.10's fields, waiting_for is not cut to 256 bytes on a
  // character's edge, or the instance is not the one the cloud is to see.
  it("only the fields other devices are shown", () => {
    const { r } = reporter();
    const long = "é".repeat(200);
    assert.deepEqual(r.report(seat("ops", "w-1", { waiting_for: long })), {
      line: "ops",
      seat: "w-1",
      state: "working",
      since: "2026-12-07T10:00:00.000Z",
      instance: "1.4",
      waiting_for: "é".repeat(128),
      capabilities: { push: [], take: ["passive"], confirms: false },
    });
    assert.equal(cutBytes("aé", 2), "a", "not inside a character");
    assert.equal(r.report(seat("ops", "w-1", { instance: null })).instance, null);
  });

  // Fails if anything is reported before the connection is ready or after it is gone, a seat
  // not held here or a source is reported, or a seat held here is not.
  it("changes while ready, of seats held here only", async () => {
    const { r, sent } = reporter();
    r.changed(seat("ops", "w-1"));
    await r.settled();
    assert.equal(sent.length, 0, "not ready yet");
    await r.ready();
    sent.length = 0;
    r.changed(seat("ops", "w-1", { state: "idle" }));
    r.changed(seat("ops", "w-2"));
    const source: SourceStatus = {
      line: "ops",
      seat: "gh",
      state: "connected",
      since: "2026-12-07T10:00:00.000Z",
      usage: [],
    };
    r.changed(source);
    await r.settled();
    assert.deepEqual(
      sent.map((s) => [s.seat, s.state]),
      [["w-1", "idle"]],
    );
    r.disconnected();
    r.changed(seat("ops", "w-1", { state: "blocked" }));
    await r.settled();
    assert.equal(sent.length, 1, "nothing after the connection went");
  });

  // Fails if step 6 does not report every seat held here once (from its current object), or
  // reports another device's.
  it("ready: every seat held here once", async () => {
    const { r, sent, asked } = reporter();
    await r.ready();
    assert.deepEqual(asked, ["w-1@ops", "w-3@dev"]);
    assert.deepEqual(
      sent.map((s) => `${s.seat}@${s.line}`),
      ["w-1@ops", "w-3@dev"],
    );
  });

  // Fails if a change of nothing reported (the launcher's account only) is sent again, a real
  // one is not, a new connection does not report every seat again, or a connection's state
  // other than connected does not stop the reports.
  it("only changes of what is reported; again on each new connection; stopped by the state", async () => {
    const { r, sent } = reporter();
    await r.ready();
    const reported = sent.length;
    r.changed(seat("ops", "w-1", { launcher: { code: "no_adapter", kind: "claude-code" } }));
    await r.settled();
    assert.equal(sent.length, reported, "the launcher is not reported");
    r.changed(seat("ops", "w-1", { state: "idle" }));
    await r.settled();
    assert.equal(sent.length, reported + 1);
    await r.ready();
    assert.equal(sent.length, reported + 1 + 2, "every seat again");
    r.state("offline");
    r.changed(seat("ops", "w-1", { state: "blocked" }));
    await r.settled();
    assert.equal(sent.length, reported + 3);
    r.state("connected");
    r.changed(seat("ops", "w-1", { state: "blocked" }));
    await r.settled();
    assert.equal(sent.length, reported + 3, "connected again: not ready until step 6");
  });

  // Fails if the state objects given later (useStatus) are not used at step 6, or step 6
  // reports before there are any.
  it("useStatus: the state objects given later", async () => {
    const sent: StatusReport[] = [];
    const r = new StatusReporter({
      lines: LINES,
      deviceId: () => ME,
      send: async (report) => {
        sent.push(report);
        return { ok: true };
      },
      log: () => {},
    });
    await r.ready();
    assert.equal(sent.length, 0, "no state objects yet");
    r.useStatus(async (line, s) => seat(line, s, { state: "idle" }));
    await r.ready();
    assert.deepEqual(
      sent.map((x) => [x.seat, x.state]),
      [
        ["w-1", "idle"],
        ["w-3", "idle"],
      ],
    );
  });

  // Fails if changes while a report is in flight are each sent (only the latest needs to be),
  // or the latest is lost.
  it("in flight: the latest change after it, the ones between dropped", async () => {
    const releases: (() => void)[] = [];
    const sent: StatusReport[] = [];
    const { r } = reporter({
      send: (report) =>
        new Promise((resolve) => {
          sent.push(report);
          releases.push(() => resolve({ ok: true, result: {} }));
        }),
    });
    const ready = r.ready();
    await new Promise((res) => setImmediate(res));
    // The first seat's report is in flight; three changes meanwhile.
    r.changed(seat("ops", "w-1", { state: "idle" }));
    r.changed(seat("ops", "w-1", { state: "blocked" }));
    r.changed(seat("ops", "w-1", { state: "working", since: "2026-12-07T11:00:00.000Z" }));
    for (let turns = 0; releases.length > 0 || sent.length < 3; turns++) {
      assert.ok(turns < 1000, `stuck after ${sent.length} reports`);
      const next = releases.shift();
      if (next) next();
      await new Promise((res) => setImmediate(res));
    }
    await ready;
    assert.deepEqual(
      sent.map((s) => [s.seat, s.state, s.since]),
      [
        ["w-1", "working", "2026-12-07T10:00:00.000Z"],
        ["w-3", "working", "2026-12-07T10:00:00.000Z"],
        ["w-1", "working", "2026-12-07T11:00:00.000Z"],
      ],
    );
  });

  // Fails if offline or a refusal breaks the reporter (later reports must still go), or is not
  // logged.
  it("offline or refused: logged; the next ones go", async () => {
    const answers: (Error | Record<string, unknown>)[] = [
      new ProtocolError("offline", "no reply in time", { sent: true }),
      { ok: false, error: { code: "bad_request", message: "holder" } },
    ];
    const sent: string[] = [];
    const { r, logs } = reporter({
      send: async (report) => {
        sent.push(report.seat);
        const a = answers.shift() ?? { ok: true, result: {} };
        if (a instanceof Error) throw a;
        return a;
      },
    });
    await r.ready();
    r.changed(seat("ops", "w-1", { state: "idle" }));
    await r.settled();
    assert.deepEqual(sent, ["w-1", "w-3", "w-1"]);
    assert.ok(logs.some((l) => /no reply in time/.test(l)));
    assert.ok(logs.some((l) => /refused: bad_request/.test(l)));
  });
});

describe("StatusReporter, after review", () => {
  /** A reporter whose sends wait until released, on lines whose names the test changes. */
  function held() {
    const names = [name("w-1", ME)];
    const lines: OwnedLines = {
      joined: () => ["ops"],
      get: (line) => (line === "ops" ? { names } : null),
    };
    const sent: StatusReport[] = [];
    const pending: ((reply: Record<string, unknown>) => void)[] = [];
    let current: (line: string, s: string) => Promise<SeatStatus | null> = async (line, s) =>
      seat(line, s);
    const r = new StatusReporter({
      lines,
      deviceId: () => ME,
      current: (line, s) => current(line, s),
      send: (report) =>
        new Promise((resolve) => {
          sent.push(report);
          pending.push(resolve);
        }),
      log: () => {},
    });
    const answer = async (reply: Record<string, unknown> = { ok: true }) => {
      for (let i = 0; i < 100 && pending.length === 0; i++) {
        await new Promise((res) => setImmediate(res));
      }
      pending.shift()?.(reply);
      await new Promise((res) => setImmediate(res));
    };
    return {
      r,
      names,
      sent,
      answer,
      setCurrent: (c: typeof current) => {
        current = c;
      },
    };
  }

  // Fails if a report the cloud refused is never sent again: the same change must go again.
  it("refused: the same change goes again", async () => {
    const h = held();
    const ready = h.r.ready();
    await h.answer({ ok: false, error: { code: "bad_request" } });
    await ready;
    h.r.changed(seat("ops", "w-1"));
    await h.answer();
    await h.r.settled();
    assert.equal(h.sent.length, 2, "sent again after the refusal");
    h.r.changed(seat("ops", "w-1"));
    await h.r.settled();
    assert.equal(h.sent.length, 2, "taken: not again");
  });

  // Fails if a change waiting behind a report in flight is sent after the connection went.
  it("the connection gone with a change waiting: nothing more sent", async () => {
    const h = held();
    const ready = h.r.ready();
    await new Promise((res) => setImmediate(res));
    h.r.changed(seat("ops", "w-1", { state: "idle" }));
    h.r.state("offline");
    await h.answer();
    // Anything sent after it is answered too, so that it shows rather than waits.
    await h.answer();
    await ready;
    assert.equal(h.sent.length, 1);
  });

  // Fails if step 6 reports a state older than a change told while it read it.
  it("step 6 does not report a state older than a change meanwhile", async () => {
    const h = held();
    let release: () => void = () => {};
    h.setCurrent(
      (line, s) =>
        new Promise((resolve) => {
          release = () => resolve(seat(line, s, { state: "working" }));
        }),
    );
    const ready = h.r.ready();
    await new Promise((res) => setImmediate(res));
    // Ready already (the reports go); a newer change while step 6 reads the old one.
    h.r.changed(seat("ops", "w-1", { state: "idle" }));
    release();
    await h.answer();
    await h.answer();
    await ready;
    assert.deepEqual(
      h.sent.map((x) => x.state),
      ["idle"],
    );
  });

  // Fails if a change of a seat no longer held here (released meanwhile) is still sent.
  it("no longer held here: its waiting change not sent", async () => {
    const h = held();
    const ready = h.r.ready();
    await new Promise((res) => setImmediate(res));
    h.r.changed(seat("ops", "w-1", { state: "idle" }));
    h.names.length = 0;
    await h.answer();
    await h.answer();
    await ready;
    assert.equal(h.sent.length, 1);
  });
});
