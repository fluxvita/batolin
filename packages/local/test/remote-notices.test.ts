import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { RemoteFollows, type RemoteListener } from "../src/cloud/remote-follow.ts";
import {
  type LineSubscription,
  MAX_NOTICE_STREAMS,
  REFUSED_FIRST_MS,
  type RemoteSeatNotice,
  RemoteSeatNotices,
  remoteCurrent,
  remoteSeatNames,
} from "../src/cloud/remote-notices.ts";
import type { OwnedLines, RemoteSeatStatus } from "../src/cloud/status-link.ts";
import type { StreamHandlers } from "../src/cloud/streams.ts";

// The $sys.seat notices of seats on other devices (4.7, 5.10): which remote seats are followed
// (a seat here subscribed to them), a state told when it differs from the last told, the first
// a baseline, kept across connections, forgotten when released or no longer subscribed to.

const ME = "A".repeat(43);
const OTHER = "B".repeat(43);
const nm = (name: string, device: string, kind: "seat" | "source" = "seat") => ({
  kind,
  name,
  device,
  holder: 1,
});

function rig(
  subs: LineSubscription[] = [{ seat: "w-1", subject: "$sys.seat.w-2" }],
  clock = { now: 0 },
) {
  const names = [nm("w-1", ME), nm("w-2", OTHER), nm("w-3", OTHER), nm("gh", OTHER, "source")];
  const lines: OwnedLines = {
    joined: () => ["ops"],
    get: (line) => (line === "ops" ? { names } : null),
  };
  const table = { subs };
  const follows: { seat: string; l: RemoteListener; stopped: boolean }[] = [];
  const told: RemoteSeatNotice[] = [];
  const logs: string[] = [];
  let refuse: Error | null = null;
  let deviceId: string | null = ME;
  const n = new RemoteSeatNotices({
    lines,
    deviceId: () => deviceId,
    subscriptions: () => table.subs,
    follow: async (_line, seat, l) => {
      if (refuse !== null) {
        const e = refuse;
        refuse = null;
        throw e;
      }
      const f = { seat, l, stopped: false };
      follows.push(f);
      return () => {
        f.stopped = true;
      };
    },
    notify: (x) => told.push(x),
    log: (l) => logs.push(l),
    now: () => clock.now,
  });
  const say = (seat: string, state: string) => {
    const f = [...follows].reverse().find((x) => x.seat === seat && !x.stopped);
    f?.l.state({ state } as RemoteSeatStatus);
  };
  return {
    n,
    names,
    table,
    follows,
    told,
    logs,
    say,
    refuseNext: (e: Error) => {
      refuse = e;
    },
    setDevice: (d: string | null) => {
      deviceId = d;
    },
  };
}

const tick = () => new Promise((r) => setImmediate(r));

describe("RemoteSeatNotices", () => {
  // Fails if a remote seat no seat here subscribes to is followed, one a seat here subscribes
  // to (by name or $sys.seat.*) is not, a subscription of another device's seat counts, a source
  // or this device's own seat is taken, or with no device id anything is.
  it("which remote seats: subscribed to by a seat here", () => {
    const r = rig([
      { seat: "w-1", subject: "$sys.seat.w-2" },
      { seat: "w-9", subject: "$sys.seat.*" },
      { seat: "w-1", subject: "t.>" },
    ]);
    assert.deepEqual(r.n.wanted(), [{ line: "ops", seat: "w-2" }]);
    r.table.subs = [{ seat: "w-1", subject: "$sys.seat.*" }];
    assert.deepEqual(r.n.wanted(), [
      { line: "ops", seat: "w-2" },
      { line: "ops", seat: "w-3" },
    ]);
    r.setDevice(null);
    assert.deepEqual(r.n.wanted(), []);
  });

  // Fails if the first state of a follow is told (the subscriber had it from sub.add), a change
  // is not, or the same state is told twice.
  it("the first state a baseline; changes told once", async () => {
    const r = rig();
    r.n.reconcile();
    await tick();
    assert.equal(r.follows.length, 1);
    r.say("w-2", "working");
    r.say("w-2", "working");
    r.say("w-2", "idle");
    r.say("w-2", "idle");
    assert.deepEqual(r.told, [{ line: "ops", seat: "w-2", state: "idle", launcher: null }]);
  });

  // Fails if after an offline the follow is not opened again at the next reconcile, the state
  // then is told though it did not change, or not told though it did.
  it("offline: followed again; told only if it changed meanwhile", async () => {
    const r = rig();
    r.n.reconcile();
    await tick();
    r.say("w-2", "working");
    r.follows[0]?.l.end("offline");
    assert.equal(r.n.following, 0);
    r.n.reconcile();
    await tick();
    assert.equal(r.follows.length, 2, "followed again");
    r.say("w-2", "working");
    assert.equal(r.told.length, 0, "unchanged: not told");
    r.follows[1]?.l.end("offline");
    r.n.reconcile();
    await tick();
    r.say("w-2", "blocked");
    assert.deepEqual(
      r.told.map((x) => x.state),
      ["blocked"],
      "changed meanwhile: told",
    );
  });

  // Fails if a seat released is not forgotten (its next follow's first state must be a baseline
  // again), or one no longer subscribed to is not stopped and forgotten.
  it("released, or no longer subscribed to: stopped and forgotten", async () => {
    const r = rig();
    r.n.reconcile();
    await tick();
    r.say("w-2", "working");
    r.follows[0]?.l.end("released");
    r.n.reconcile();
    await tick();
    r.say("w-2", "idle");
    assert.equal(r.told.length, 0, "a baseline again after released");
    r.table.subs = [];
    r.n.reconcile();
    assert.equal(r.follows[1]?.stopped, true);
    assert.equal(r.n.following, 0);
    r.table.subs = [{ seat: "w-1", subject: "$sys.seat.w-2" }];
    r.n.reconcile();
    await tick();
    r.say("w-2", "blocked");
    assert.equal(r.told.length, 0, "a baseline again after no one subscribed");
  });

  // Fails if a follow dropped while it opened is left open once it opens.
  it("dropped while opening: stopped once open", async () => {
    const r = rig();
    r.n.reconcile();
    r.table.subs = [];
    r.n.reconcile();
    await tick();
    assert.equal(r.follows[0]?.stopped, true);
    r.n.stop();
    assert.equal(r.n.following, 0);
  });
});

describe("sub.add's current value of a remote seat", () => {
  // Fails if a seat of this device or a source is listed as remote, or with no device id any is.
  it("remoteSeatNames: other devices' seats", () => {
    const names = [nm("w-1", ME), nm("w-2", OTHER), nm("gh", OTHER, "source")];
    const lines: OwnedLines = { joined: () => ["ops"], get: () => ({ names }) };
    assert.deepEqual(remoteSeatNames(lines, ME, "ops"), ["w-2"]);
    assert.deepEqual(remoteSeatNames(lines, null, "ops"), []);
  });

  // Fails if the latest state on the shared stream is not preferred, the cloud is not asked
  // when there is none, or a failure to ask is not null (the subscription must stand).
  it("remoteCurrent: the stream's latest, else the cloud's, else null", async () => {
    const asked: string[] = [];
    const state = (s: string) => ({ state: s }) as RemoteSeatStatus;
    const o = (latest: RemoteSeatStatus | null, get: () => Promise<RemoteSeatStatus>) => ({
      latest: () => latest,
      get: async (_l: string, seat: string) => {
        asked.push(seat);
        return get();
      },
    });
    assert.deepEqual(
      await remoteCurrent(
        "ops",
        "w-2",
        o(state("idle"), async () => state("x")),
      ),
      {
        line: "ops",
        seat: "w-2",
        state: "idle",
        launcher: null,
      },
    );
    assert.deepEqual(asked, []);
    assert.equal(
      (
        await remoteCurrent(
          "ops",
          "w-2",
          o(null, async () => state("blocked")),
        )
      )?.state,
      "blocked",
    );
    assert.deepEqual(asked, ["w-2"]);
    const offline = async () => {
      throw new ProtocolError("offline", "cannot be reached");
    };
    assert.equal(await remoteCurrent("ops", "w-2", o(null, offline)), null);
  });
});

describe("RemoteSeatNotices, after review", () => {
  // Fails if a refused follow is tried again before its backoff (every reconcile would open
  // it again), not after it, not at step 6, or is logged more than once.
  it("refused: backed off, tried again after it or at step 6, logged once", async () => {
    const clock = { now: 0 };
    const r = rig(undefined, clock);
    r.refuseNext(new ProtocolError("limit_reached", "64 streams"));
    r.n.reconcile();
    await tick();
    r.refuseNext(new ProtocolError("limit_reached", "64 streams"));
    r.n.reconcile();
    await tick();
    assert.equal(r.follows.length, 0, "not tried again within the backoff");
    clock.now = REFUSED_FIRST_MS;
    r.n.reconcile();
    await tick();
    assert.equal(r.follows.length, 0, "tried again after it, refused again");
    // Refused again at REFUSED_FIRST_MS: the next wait is twice as long.
    clock.now = REFUSED_FIRST_MS + REFUSED_FIRST_MS + 1;
    r.n.reconcile();
    await tick();
    assert.equal(r.follows.length, 0, "the backoff doubled");
    r.n.ready();
    await tick();
    assert.equal(r.follows.length, 1, "step 6 tries again at once");
    assert.equal(r.logs.filter((l) => /not followed/.test(l)).length, 1, "logged once");
  });

  // Fails if a state told before an offline, the subscription gone meanwhile, makes the next
  // subscription's first state a notice (sub.add already gave it).
  it("unsubscribed while offline: the next follow starts from a baseline", async () => {
    const r = rig();
    r.n.reconcile();
    await tick();
    r.say("w-2", "working");
    r.say("w-2", "busy");
    assert.equal(r.told.length, 1);
    r.follows[0]?.l.end("offline");
    r.table.subs = [];
    r.n.reconcile();
    r.table.subs = [{ seat: "w-1", subject: "$sys.seat.w-2" }];
    r.n.reconcile();
    await tick();
    r.say("w-2", "idle");
    assert.equal(r.told.length, 1, "not told again");
  });

  // Fails if notices hold more than MAX_NOTICE_STREAMS streams, the seats left out are not
  // listed, or the degraded run log event (remote_follow_limit) is not written once on going
  // over, again only after back within (4.14, !237).
  it("at most MAX_NOTICE_STREAMS streams; the left out listed; one degraded record per going over", async () => {
    const r = rig([{ seat: "w-1", subject: "$sys.seat.*" }]);
    const records: unknown[] = [];
    const n = new RemoteSeatNotices({
      lines: { joined: () => ["ops"], get: () => ({ names: r.names }) },
      deviceId: () => ME,
      subscriptions: () => r.table.subs,
      follow: async () => () => {},
      log: () => {},
      record: (e) => records.push(e),
    });
    // w-2, w-3 and these: MAX_NOTICE_STREAMS + 5 remote seats in all.
    for (let i = 0; i < MAX_NOTICE_STREAMS + 3; i++) r.names.push(nm(`r-${i}`, OTHER));
    n.reconcile();
    n.reconcile();
    await tick();
    assert.equal(n.following, MAX_NOTICE_STREAMS);
    assert.equal(n.dropped().length, 5);
    assert.ok(n.dropped().every((d) => d.line === "ops"));
    assert.equal(records.length, 1, "once while over");
    assert.deepEqual(Object.keys(records[0] as object).sort(), ["reason", "ts", "type"]);
    assert.equal((records[0] as { reason: string }).reason, "remote_follow_limit");
    // Back within: no seat left out, and no record.
    r.names.splice(2 + MAX_NOTICE_STREAMS - 2);
    n.reconcile();
    assert.deepEqual(n.dropped(), []);
    assert.equal(records.length, 1);
    // Over again: a new record.
    for (let i = 0; i < 10; i++) r.names.push(nm(`s-${i}`, OTHER));
    n.reconcile();
    assert.equal(records.length, 2);
  });

  // Fails if a subscription that matches $sys.seat.<seat> without starting with it ($sys.>,
  // $sys.*.w-2) does not follow it, as the local routing delivers seats here's states to it.
  it("any subscription matching $sys.seat.<seat>", () => {
    const r = rig([{ seat: "w-1", subject: "$sys.>" }]);
    assert.deepEqual(
      r.n.wanted().map((w) => w.seat),
      ["w-2", "w-3"],
    );
    r.table.subs = [{ seat: "w-1", subject: "$sys.*.w-2" }];
    assert.deepEqual(
      r.n.wanted().map((w) => w.seat),
      ["w-2"],
    );
  });

  // Fails if, with the follows shared with status.follow (RemoteFollows), one stream is not
  // shared, closing one side ends the other, or a notice failing holds back the other side.
  it("one stream shared with status.follow; either may close; a failing notice holds none back", async () => {
    const opened: { h: StreamHandlers; closed: boolean }[] = [];
    const follows = new RemoteFollows({
      link: {
        openStream: async (_op, _params, h) => {
          const st = { h, closed: false };
          opened.push(st);
          return {
            close() {
              st.closed = true;
            },
          };
        },
      },
      log: () => {},
    });
    const names = [nm("w-1", ME), nm("w-2", OTHER)];
    const table = { subs: [{ seat: "w-1", subject: "$sys.seat.w-2" }] };
    let fail = false;
    const told: string[] = [];
    const n = new RemoteSeatNotices({
      lines: { joined: () => ["ops"], get: () => ({ names }) },
      deviceId: () => ME,
      subscriptions: () => table.subs,
      follow: (line, seat, l) => follows.follow(line, seat, l),
      notify: (x) => {
        if (fail) throw new Error("the store is locked");
        told.push(x.state);
      },
      log: () => {},
    });
    n.reconcile();
    await tick();
    const seen: string[] = [];
    const stopFollow = await follows.follow("ops", "w-2", {
      state: (o) => seen.push(o.state),
      end: () => {},
    });
    assert.equal(opened.length, 1, "one stream");
    const say = (st: string) =>
      opened[0]?.h.onEvent({
        event: "state",
        status: { state: st, since: null, instance: null, waiting_for: null, capabilities: null },
      });
    say("working");
    fail = true;
    say("blocked");
    fail = false;
    assert.deepEqual(seen, ["working", "blocked"], "status.follow got it though the notice failed");
    stopFollow();
    assert.equal(opened[0]?.closed, false, "the notices still follow");
    say("idle");
    assert.deepEqual(told, ["idle"]);
    table.subs = [];
    n.reconcile();
    assert.equal(opened[0]?.closed, true, "the last one gone: closed");
  });

  // Fails if follows an offline ended are not opened again at step 6 (W2: ready()).
  it("step 6 follows again what an offline ended", async () => {
    const r = rig();
    r.n.reconcile();
    await tick();
    r.follows[0]?.l.end("offline");
    r.n.ready();
    await tick();
    assert.equal(r.follows.length, 2);
    assert.equal(r.n.following, 1);
  });

  // Fails if a notice that cannot be sent throws into the stream's dispatch, or stops the
  // notices after it.
  it("a notice failing: logged, the next ones told", async () => {
    const names = [nm("w-1", ME), nm("w-2", OTHER)];
    let fail = true;
    const told: string[] = [];
    const logs: string[] = [];
    let listener: RemoteListener | null = null;
    const n = new RemoteSeatNotices({
      lines: { joined: () => ["ops"], get: () => ({ names }) },
      deviceId: () => ME,
      subscriptions: () => [{ seat: "w-1", subject: "$sys.seat.w-2" }],
      follow: async (_l, _s, l) => {
        listener = l;
        return () => {};
      },
      notify: (x) => {
        if (fail) throw new Error("the store is locked");
        told.push(x.state);
      },
      log: (l) => logs.push(l),
    });
    n.reconcile();
    await tick();
    const l = listener as unknown as RemoteListener;
    l.state({ state: "working" } as RemoteSeatStatus);
    l.state({ state: "blocked" } as RemoteSeatStatus);
    assert.ok(logs.some((x) => /not told/.test(x)));
    fail = false;
    l.state({ state: "idle" } as RemoteSeatStatus);
    assert.deepEqual(told, ["idle"]);
  });
});

describe("RemoteSeatNotices: watchers of a whole-line status.follow (4.14, 5.10)", () => {
  // Fails if a watched remote seat is not followed, or followed twice when a seat here also
  // subscribes to it; a watcher misses its states, is not told unknown when its follow is
  // refused or ends; or the follow is not stopped once neither wants it.
  it("one follow shared with the notices; states, unknown, stopped when unwanted", async () => {
    const r = rig();
    const states: string[] = [];
    const w = {
      state: (o: RemoteSeatStatus) => states.push(o.state),
      unknown: () => states.push("unknown"),
    };
    const stop2 = r.n.watch("ops", "w-2", w);
    r.n.reconcile();
    await tick();
    assert.deepEqual(
      r.follows.map((f) => f.seat),
      ["w-2"],
      "w-2 once: subscribed to and watched",
    );
    r.say("w-2", "idle");
    assert.deepEqual(states, ["idle"]);
    r.refuseNext(new ProtocolError("limit_reached", "full"));
    const stop3 = r.n.watch("ops", "w-3", w);
    await tick();
    assert.deepEqual(states, ["idle", "unknown"], "refused: unknown");
    stop3();
    r.follows[0]?.l.end("offline");
    assert.deepEqual(states, ["idle", "unknown", "unknown"], "ended: unknown");
    r.n.ready();
    await tick();
    r.table.subs = [];
    stop2();
    await tick();
    assert.equal(r.follows.length, 2, "followed again at step 6");
    assert.equal(r.follows.at(-1)?.stopped, true, "neither wants w-2: stopped");
  });
});

describe("RemoteSeatNotices: watchers, after review", () => {
  /** Notices over `count` remote seats r-NN, whose follows the test settles by hand. */
  function manual(count: number) {
    const names = [nm("w-1", ME)];
    for (let i = 0; i < count; i++) names.push(nm(`r-${String(i).padStart(2, "0")}`, OTHER));
    const opens: {
      seat: string;
      l: RemoteListener;
      resolve: (stop: () => void) => void;
      reject: (e: Error) => void;
    }[] = [];
    const n = new RemoteSeatNotices({
      lines: { joined: () => ["ops"], get: () => ({ names }) },
      deviceId: () => ME,
      subscriptions: () => [],
      follow: (_line, seat, l) =>
        new Promise((resolve, reject) => opens.push({ seat, l, resolve, reject })),
      log: () => {},
    });
    return { n, names, opens };
  }
  const counting = () => {
    const seen: string[] = [];
    return {
      seen,
      w: {
        state: (o: RemoteSeatStatus) => seen.push(o.state),
        unknown: () => seen.push("unknown"),
      },
    };
  };

  // Fails if a remote seat over the budget is told unknown more than once when watched, or a
  // slot freed by a released stream is not given at once to the one left out (5.10).
  it("over the budget: unknown once; a released stream's slot taken at once", async () => {
    const m = manual(MAX_NOTICE_STREAMS + 1);
    for (let i = 0; i < MAX_NOTICE_STREAMS; i++) {
      m.n.watch("ops", `r-${String(i).padStart(2, "0")}`, counting().w);
    }
    const last = counting();
    m.n.watch("ops", `r-${MAX_NOTICE_STREAMS}`, last.w);
    assert.deepEqual(last.seen, ["unknown"], "told once");
    assert.equal(m.opens.length, MAX_NOTICE_STREAMS);
    for (const o of m.opens) o.resolve(() => {});
    await tick();
    // r-00 released: gone from the cache, its stream ended (its watcher not stopped yet).
    m.names.splice(1, 1);
    m.opens[0]?.l.end("released");
    await tick();
    assert.equal(m.opens.at(-1)?.seat, `r-${MAX_NOTICE_STREAMS}`, "followed once a slot freed");
    assert.deepEqual(m.n.dropped(), []);
  });

  // Fails if a follow dropped and started again (unwatched, watched again) is held back by the
  // first open's late refusal: its new watcher told unknown, its backoff counted.
  it("a late refusal of a follow already dropped: ignored", async () => {
    const m = manual(1);
    const first = counting();
    const stop = m.n.watch("ops", "r-00", first.w);
    stop();
    const again = counting();
    m.n.watch("ops", "r-00", again.w);
    assert.equal(m.opens.length, 2);
    m.opens[0]?.reject(new ProtocolError("limit_reached", "full"));
    await tick();
    assert.deepEqual(again.seen, [], "nothing for the new watcher");
    m.opens[1]?.resolve(() => {});
    await tick();
    m.opens[1]?.l.state({ state: "idle" } as RemoteSeatStatus);
    assert.deepEqual(again.seen, ["idle"]);
  });
});
