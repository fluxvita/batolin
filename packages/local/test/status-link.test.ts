import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import {
  heldElsewhere,
  heldHere,
  type OwnedLines,
  RemoteSeats,
  remoteObject,
  remoteSignals,
  type StatusReport,
  StatusReporter,
  seatsHeldHere,
} from "../src/cloud/status-link.ts";
import { cutBytes } from "../src/cut-bytes.ts";
import { reportedSignals } from "../src/hub/control/signals-check.ts";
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
      ? {
          names: [
            name("w-1", ME),
            name("w-2", OTHER),
            name("gh", ME, "source"),
            name("ci", OTHER, "source"),
          ],
        }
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
    closed: null,
    attention: null,
    same_name: [],
    name_mismatch: null,
    follows_name: null,
    reply_blocked: null,
    batches_full: null,
    host_note: null,
    failed_deliveries: 0,
    title: null,
    about: null,
    title_by: null,
    about_by: null,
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

  // Fails if a hub that is not known to be one's own is told until when no work is taken (0061),
  // for its owner would read it there; or one's own is not, or not that others may know.
  it("until when it takes no work: to one's own hub only, or where it is for everybody", () => {
    const until = "2026-12-30T00:00:00.000Z";
    const closed = { until, others_only: true };
    const report = (own: boolean, tell: boolean) =>
      new StatusReporter({
        ...{ lines: LINES, deviceId: () => ME, log: () => {} },
        send: async () => ({ ok: true, result: {} }),
        ...{ ownHub: () => own, tellOthers: () => tell },
      }).report(seat("ops", "w-1", { closed }));
    assert.deepEqual(report(false, false).closed, { until: null, others_only: true });
    assert.ok(!JSON.stringify(report(false, false)).includes(until));
    assert.deepEqual(report(true, false).closed, closed);
    assert.deepEqual(report(false, true).closed, { ...closed, tell: true });
    assert.deepEqual(reporter().r.report(seat("ops", "w-1", { closed })).closed, {
      until: null,
      others_only: true,
    });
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

describe("seats on other devices", () => {
  // Fails if a seat of this device, a source, or a name not in the cache counts as on another
  // device.
  it("heldElsewhere: the cache's seats of other devices", () => {
    assert.equal(heldElsewhere(LINES, ME, "ops", "w-2"), true);
    assert.equal(heldElsewhere(LINES, ME, "ops", "w-1"), false);
    assert.equal(heldElsewhere(LINES, ME, "ops", "gh"), false);
    assert.equal(heldElsewhere(LINES, ME, "ops", "ci"), false, "a source on another device");
    assert.equal(heldElsewhere(LINES, ME, "ops", "nobody"), false);
    assert.equal(heldElsewhere(LINES, ME, "none", "w-2"), false);
    // Not joined (or the key not cloud.json's): none is taken for another device's.
    assert.equal(heldElsewhere(LINES, null, "ops", "w-2"), false);
    assert.equal(heldElsewhere(LINES, null, "ops", "w-1"), false);
  });

  // Fails if a remote seat's object is not a seat's shape with only 4.14's seven fields filled
  // (!227), device_name and remote_reason added, the rest null or empty; the cloud's unknown not
  // told apart by its since (never reported, its holder gone); a device_name that is not a string
  // or an answer that is not a state taken.
  it("remoteObject: a seat's shape, seven fields filled", () => {
    const o = remoteObject("ops", "w-2", {
      state: "blocked",
      since: "2026-12-07T10:00:00.000Z",
      instance: "3.2",
      waiting_for: "approval",
      capabilities: { push: ["turn"], take: [], confirms: true },
      host: "claude-code",
      device_name: "laptop",
    });
    assert.ok(typeof o !== "string");
    assert.deepEqual(
      Object.keys(o).sort(),
      [
        ...Object.keys(seat("ops", "w-1")),
        "device_name",
        "remote_reason",
        "signals",
        "attach_argv",
        "account_ref",
      ].sort(),
      "a seat's shape, and what only a remote one has",
    );
    assert.deepEqual(o, {
      line: "ops",
      seat: "w-2",
      state: "blocked",
      since: "2026-12-07T10:00:00.000Z",
      instance: "3.2",
      host: null,
      session_id: null,
      last_active: null,
      capabilities: { push: ["turn"], take: [], confirms: true },
      undelivered: null,
      unconfirmed: null,
      usage: [],
      waiting_for: "approval",
      closed: null,
      attention: null,
      same_name: [],
      name_mismatch: null,
      follows_name: null,
      reply_blocked: null,
      batches_full: null,
      host_note: null,
      failed_deliveries: null,
      title: null,
      about: null,
      title_by: null,
      about_by: null,
      launcher: null,
      open: null,
      device_name: "laptop",
      // Nothing reported of them (0033): unknown, null.
      signals: {
        question: null,
        context: { state: "unknown", reason: "not_reported" },
        background: { state: "unknown", reason: "not_reported" },
        quota_level: "unknown",
      },
      attach_argv: null,
      account_ref: null,
      remote_reason: null,
    });
    const unknown = remoteObject("ops", "w-2", {
      state: "unknown",
      since: null,
      instance: null,
      waiting_for: null,
      capabilities: null,
    });
    assert.ok(typeof unknown !== "string" && unknown.since === null);
    assert.deepEqual([unknown.remote_reason, unknown.device_name], ["not_reported", null]);
    const gone = remoteObject("ops", "w-2", {
      state: "unknown",
      since: "2026-12-07T11:00:00.000Z",
      instance: null,
      waiting_for: null,
      capabilities: null,
      lost: true,
    });
    assert.ok(typeof gone !== "string" && gone.remote_reason === "holder_offline");
    assert.equal("lost" in (gone as object), false, "not passed on");
    // Its device's own report of unknown (no session, say), with or without an instance: known.
    for (const instance of ["1.1", null]) {
      const own = remoteObject("ops", "w-2", {
        state: "unknown",
        since: "2026-12-07T11:00:00.000Z",
        instance,
        waiting_for: null,
        capabilities: null,
      });
      assert.ok(typeof own !== "string" && own.remote_reason === null, String(instance));
    }
    for (const bad of [
      { state: "asleep", since: null, instance: null, waiting_for: null, capabilities: null },
      { state: "idle", since: 5, instance: null, waiting_for: null, capabilities: null },
      { state: "idle", since: null, instance: 3, waiting_for: null, capabilities: null },
      { state: "idle", since: null, instance: null, waiting_for: [], capabilities: null },
      { state: "idle", since: null, instance: null, waiting_for: null, capabilities: { push: 1 } },
      {
        state: "idle",
        since: null,
        instance: null,
        waiting_for: null,
        capabilities: null,
        device_name: 7,
      },
      // Shown on this device's terminal: since a time, instance an instance, both bounded.
      { state: "idle", since: "yesterday", instance: null, waiting_for: null, capabilities: null },
      {
        state: "idle",
        since: "2026-12-07T10:00:00Z\u001b[2J",
        instance: null,
        waiting_for: null,
        capabilities: null,
      },
      {
        state: "idle",
        since: `2026-12-07T10:00:00.${"1".repeat(40)}Z`,
        instance: null,
        waiting_for: null,
        capabilities: null,
      },
      { state: "idle", since: null, instance: "x.1", waiting_for: null, capabilities: null },
      { state: "idle", since: null, instance: "1.1\u001b", waiting_for: null, capabilities: null },
      {
        state: "idle",
        since: null,
        instance: `1.${"9".repeat(40)}`,
        waiting_for: null,
        capabilities: null,
      },
    ]) {
      assert.equal(typeof remoteObject("ops", "w-2", bad), "string", JSON.stringify(bad));
    }
  });

  // Fails if status.get of a remote seat is not asked of the cloud for that line and seat, the
  // cloud's not_found is not passed on, a code 4.14 lacks is not internal with the cloud's code,
  // offline is not offline, or an answer that is not a state is passed on.
  it("RemoteSeats.get: asked of the cloud; its refusals; offline", async () => {
    const asked: unknown[] = [];
    const answers: (Error | Record<string, unknown>)[] = [];
    const remote = new RemoteSeats({
      lines: LINES,
      deviceId: () => ME,
      channel: {
        request: async (op, params) => {
          asked.push([op, params]);
          const a = answers.shift();
          if (a instanceof Error) throw a;
          return a ?? {};
        },
      },
    });
    assert.equal(remote.isRemote("ops", "w-2"), true);
    // Registered here just now, the names not pulled again yet: this device's.
    const just = new RemoteSeats({
      lines: LINES,
      deviceId: () => ME,
      holds: (line, seat) => line === "ops" && seat === "w-2",
      channel: { request: async () => ({}) },
    });
    assert.equal(just.isRemote("ops", "w-2"), false);
    answers.push({
      ok: true,
      result: {
        state: "idle",
        since: null,
        instance: "3.1",
        waiting_for: null,
        capabilities: null,
      },
    });
    assert.equal((await remote.get("ops", "w-2")).state, "idle");
    assert.deepEqual(asked, [["status.get", { line: "ops", seat: "w-2" }]]);
    const refused = (code: string) => ({ ok: false, error: { code, message: `${code} here` } });
    answers.push(refused("not_found"));
    await assert.rejects(
      remote.get("ops", "w-2"),
      (e: unknown) => (e as ProtocolError).code === "not_found",
    );
    answers.push(refused("not_joined"));
    await assert.rejects(
      remote.get("ops", "w-2"),
      // A code of 4.14 since 0035: passed on as it is.
      (e: unknown) => (e as ProtocolError).code === "not_joined",
    );
    answers.push(new ProtocolError("offline", "cannot be reached now", { sent: false }));
    await assert.rejects(
      remote.get("ops", "w-2"),
      (e: unknown) =>
        (e as ProtocolError).code === "offline" && /not on this device/.test((e as Error).message),
    );
    answers.push({ ok: true, result: { state: "nope" } });
    await assert.rejects(
      remote.get("ops", "w-2"),
      (e: unknown) => (e as ProtocolError).code === "internal",
    );
  });
});

describe("StatusReporter: a seat first held here after a pull", () => {
  /** A reporter over a cache whose names the test changes, and the line listener's call. */
  function moving(
    names: { kind: "seat" | "source"; name: string; device: string; holder: number }[],
  ) {
    const lines: OwnedLines = {
      joined: () => ["ops", "dev"],
      get: (line) => (line === "ops" ? { names } : line === "dev" ? { names: [] } : null),
    };
    const sent: StatusReport[] = [];
    const reads: string[] = [];
    let current = async (line: string, s: string): Promise<SeatStatus | null> => seat(line, s);
    const r = new StatusReporter({
      lines,
      deviceId: () => ME,
      current: (line, s) => {
        reads.push(s);
        return current(line, s);
      },
      send: async (report) => {
        sent.push(report);
        return { ok: true, result: {} };
      },
      log: () => {},
    });
    return {
      r,
      sent,
      reads,
      names,
      setCurrent: (fn: typeof current) => {
        current = fn;
      },
    };
  }

  // Fails if a seat registered while connected (its change told before the cache has its
  // name) is not reported once the pull brings the name, is reported again on a later pull, or
  // anything is reported for another line or before the connection is ready.
  it("registered while connected: reported once the cache has its name", async () => {
    const m = moving([]);
    await m.r.lineChanged("ops");
    assert.equal(m.sent.length, 0, "not ready: nothing");
    await m.r.ready();
    m.r.changed(seat("ops", "w-9", { state: "stopped" }));
    await m.r.settled();
    assert.equal(m.sent.length, 0, "the cache does not have it yet");
    m.names.push(name("w-9", ME));
    await m.r.lineChanged("dev");
    await m.r.settled();
    assert.equal(m.sent.length, 0, "another line's pull");
    assert.deepEqual(m.reads, [], "nothing even read for it");
    await m.r.lineChanged("ops");
    await m.r.settled();
    assert.deepEqual(
      m.sent.map((s) => [s.seat, s.line]),
      [["w-9", "ops"]],
    );
    const read = m.reads.length;
    await m.r.lineChanged("ops");
    await m.r.settled();
    assert.equal(m.sent.length, 1, "reported already on this connection");
    assert.equal(m.reads.length, read, "not even read again");
    m.r.state("offline");
    m.names.push(name("w-8", ME));
    const before = m.reads.length;
    await m.r.lineChanged("ops");
    await m.r.settled();
    assert.equal(m.sent.length, 1, "not while not ready");
    assert.equal(m.reads.length, before, "nor read");
  });

  // Fails if a name moved to this device (another holder before) is not reported once the
  // cache shows it held here, or is while the cache still says another device's.
  it("a name moved to this device: reported once the cache shows it here", async () => {
    const m = moving([name("w-2", OTHER)]);
    await m.r.ready();
    await m.r.lineChanged("ops");
    await m.r.settled();
    assert.equal(m.sent.length, 0, "another device's");
    m.names.splice(0, 1, { ...name("w-2", ME), holder: 4 });
    await m.r.lineChanged("ops");
    await m.r.settled();
    assert.deepEqual(
      m.sent.map((s) => s.seat),
      ["w-2"],
    );
  });

  // Fails if the object read for a pull overwrites a change told while it was read (the
  // change is newer), or a seat with no state object is reported.
  it("a change told meanwhile wins; no object, nothing", async () => {
    const m = moving([]);
    await m.r.ready();
    m.names.push(name("w-9", ME));
    m.setCurrent(async () => null);
    await m.r.lineChanged("ops");
    await m.r.settled();
    assert.equal(m.sent.length, 0, "no state object: nothing");
    let release: (() => void) | null = null;
    m.setCurrent(
      (line, s) =>
        new Promise((res) => {
          release = () => res(seat(line, s, { state: "idle" }));
        }),
    );
    const pulled = m.r.lineChanged("ops");
    await new Promise((res) => setImmediate(res));
    m.r.changed(seat("ops", "w-9", { state: "blocked" }));
    (release as unknown as () => void)();
    await pulled;
    await m.r.settled();
    assert.deepEqual(
      m.sent.map((s) => s.state),
      ["blocked"],
    );
  });
});

describe("signals, attach and accounts reported (5.10, 0033)", () => {
  const SIGNALS = {
    question: {
      kind: "question" as const,
      tool: "AskUserQuestion",
      text: "Which?",
      options: ["a"],
      since: "2026-12-18T10:00:00.000Z",
    },
    context: { state: "unknown" as const, reason: "not_read" },
    background: { state: "unknown" as const, reason: "not_read" },
    quota_level: "ok" as const,
  };

  // Fails if status.report leaves out the signals, the attach command's argv (never its env:
  // the account's path does not leave the device) or the account; or carries them when unknown.
  it("report: signals, attach_argv and account_ref when known", () => {
    const { r } = reporter();
    const s = seat("ops", "w-1", {
      signals: SIGNALS,
      account_ref: "QWxpY2VBY2NvdW50UmVmMDE",
    }) as SeatStatus & { attach?: unknown };
    s.attach = {
      argv: ["claude", "attach", "x1"],
      env: { CLAUDE_CONFIG_DIR: "/home/alice/.claude" },
    };
    const out = r.report(s);
    assert.deepEqual(out.signals, SIGNALS);
    assert.deepEqual(out.attach_argv, ["claude", "attach", "x1"]);
    assert.equal(out.account_ref, "QWxpY2VBY2NvdW50UmVmMDE");
    assert.equal(JSON.stringify(out).includes("/home/alice"), false, "no env");
    const bare = r.report(seat("ops", "w-1"));
    for (const k of ["signals", "attach_argv", "account_ref"]) assert.equal(k in bare, false, k);
  });

  it("report: nothing of why its last turn ended; and one that says so is not believed (4.16)", () => {
    const { r } = reporter();
    const attention = {
      reason: "account" as const,
      since: "2026-12-26T10:00:00.000Z",
      error: "account" as const,
    };
    const out = r.report(seat("ops", "w-1", { state: "blocked", attention }));
    assert.equal(out.state, "blocked");
    assert.equal("attention" in out, false);
    assert.equal(JSON.stringify(out).includes("account"), false);
    const got = remoteObject("ops", "w-2", { ...out, seat: "w-2", attention });
    assert.equal(typeof got === "string" ? got : got.attention, null);
  });

  // Fails if a seat's name and description are not reported, or are when there are none; or if, of
  // another device's, one that is not right is shown, or takes the rest with it (0057).
  it("a seat's name and description: reported, and checked again when received", () => {
    const { r } = reporter();
    const said = { title: "API", title_by: "person", about: "The API.", about_by: "session" };
    const of = (o: object) =>
      Object.fromEntries(Object.entries(o).filter(([k]) => Object.hasOwn(said, k)));
    assert.deepEqual(of(r.report(seat("ops", "w-1", said as Partial<SeatStatus>))), said);
    assert.deepEqual(of(r.report(seat("ops", "w-1"))), {});
    const given = (over: object) => {
      const o = remoteObject("ops", "w-2", {
        ...{ state: "idle", since: "2026-12-07T10:00:00.000Z", instance: "3.2" },
        ...{ waiting_for: null, capabilities: null, ...over },
      });
      assert.ok(typeof o !== "string", String(o));
      return of(o);
    };
    const none = { title: null, title_by: null, about: null, about_by: null };
    assert.deepEqual(given(said), said);
    assert.deepEqual(given({}), none, "an older hub");
    const bad = { ...said, title: "a\u001b[31m" };
    assert.deepEqual(given(bad), { ...said, title: null, title_by: null });
  });

  // Fails if another device's signals are not checked again here: a collaborator's question
  // ({kind, since}) must stay a question with no text, control characters go, what is not a
  // signal becomes unknown, never refusing the seat.
  it("remoteSignals: checked again, unknown where not", () => {
    const cut = remoteSignals({
      question: { kind: "permission", since: "2026-12-18T10:00:00.000Z" },
      context: {
        state: "known",
        used_percent: 30,
        window_tokens: 100,
        source: "status_line",
        observed_at: "2026-12-18T10:00:00.000Z",
      },
      quota_level: "at",
    });
    assert.deepEqual(cut.question, {
      kind: "permission",
      tool: null,
      text: null,
      options: null,
      since: "2026-12-18T10:00:00.000Z",
    });
    assert.equal(cut.context.state, "known");
    assert.equal(cut.background.state, "unknown");
    assert.equal(cut.quota_level, "at");
    const odd = remoteSignals({
      question: { kind: "question", text: "a\u001b[2Jb", since: "2026-12-18T10:00:00.000Z" },
      context: { state: "known", used_percent: "lots" },
      quota_level: "full",
    });
    assert.equal(odd.question?.text?.includes("\u001b"), false);
    assert.equal(odd.context.state, "unknown");
    assert.equal(odd.quota_level, "unknown");
    assert.equal(remoteSignals("nonsense").question, null);
    // Numerator-only context (`state: "unknown"`, `reason: "no_window_size"`, `used_tokens`)
    // and known context with `used_tokens` round-trip cleanly through hub validation and
    // remote decoding (4.7, 5.10, 0033).
    const hubNumOnly = reportedSignals({
      question: null,
      context: {
        state: "unknown",
        reason: "no_window_size",
        used_tokens: 148_200,
        source: "transcript",
        observed_at: "2026-12-18T10:00:00.000Z",
      },
      background: { state: "unknown", reason: "not_read" },
      quota_level: "ok",
    });
    assert.deepEqual(remoteSignals(hubNumOnly).context, {
      state: "unknown",
      reason: "no_window_size",
      used_tokens: 148_200,
      source: "transcript",
      observed_at: "2026-12-18T10:00:00.000Z",
    });
    const hubKnownTokens = reportedSignals({
      question: null,
      context: {
        state: "known",
        used_percent: 21.2,
        window_tokens: 258_400,
        used_tokens: 54_874,
        source: "rollout",
        observed_at: "2026-12-18T10:00:00.000Z",
      },
      background: { state: "unknown", reason: "not_read" },
      quota_level: "ok",
    });
    assert.deepEqual(remoteSignals(hubKnownTokens).context, {
      state: "known",
      used_percent: 21.2,
      window_tokens: 258_400,
      used_tokens: 54_874,
      source: "rollout",
      observed_at: "2026-12-18T10:00:00.000Z",
    });
    // Hub validation rejects invalid numerator-only unknown signals (wrong reason, bad tokens, bad source).
    const badHubContexts: Record<string, unknown>[] = [
      { state: "unknown", reason: "not_read", used_tokens: 100 },
      { state: "unknown", reason: "no_window_size", used_tokens: -1 },
      { state: "unknown", reason: "no_window_size", used_tokens: 12.5 },
      { state: "unknown", reason: "no_window_size", used_tokens: 100, source: "x".repeat(65) },
      { state: "unknown", reason: "no_window_size", used_tokens: 100, source: "bad\u0007src" },
    ];
    for (const ctx of badHubContexts) {
      assert.throws(() =>
        reportedSignals({
          question: null,
          context: ctx,
          background: { state: "unknown", reason: "not_read" },
          quota_level: "ok",
        }),
      );
    }
    // Remote decoding ignores used_tokens unless reason is no_window_size and caps source at 64 chars.
    assert.deepEqual(
      remoteSignals({
        context: { state: "unknown", reason: "not_read", used_tokens: 500, source: "transcript" },
      }).context,
      { state: "unknown", reason: "not_reported" },
    );
    const longSrc = "s".repeat(100);
    const longUnknown = remoteSignals({
      context: {
        state: "unknown",
        reason: "no_window_size",
        used_tokens: 500,
        source: longSrc,
        observed_at: "not-a-timestamp",
      },
    }).context;
    assert.deepEqual(longUnknown, {
      state: "unknown",
      reason: "no_window_size",
      used_tokens: 500,
      source: "s".repeat(64),
    });
    const longKnown = remoteSignals({
      context: {
        state: "known",
        used_percent: 40,
        window_tokens: 200_000,
        source: longSrc,
        observed_at: "2026-12-18T10:00:00.000Z",
      },
    }).context;
    assert.equal(longKnown.state === "known" ? longKnown.source.length : 0, 64);
    // Another device's attach command with characters not seen as they are: not taken.
    for (const argv of [
      ["claude", "a\u202eb"],
      ["claude", "a\ud800"],
    ]) {
      const o = remoteObject("ops", "w-2", {
        state: "idle",
        since: null,
        instance: null,
        waiting_for: null,
        capabilities: null,
        attach_argv: argv,
      });
      assert.ok(typeof o !== "string");
      assert.equal(o.attach_argv, null, JSON.stringify(argv));
    }
  });
});
