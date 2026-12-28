import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { noticesText } from "../src/cli/notices.ts";
import { NoticeKeeper, parseNotice } from "../src/cloud/notices.ts";
import { NOTICE_RETENTION_MS, type Notice } from "../src/local/store/cloud-notices.ts";
import { Store } from "../src/local/store/store.ts";

// The cloud's notices to all of a user's devices (5.10): checked, kept once per device by seq,
// acknowledged as the contiguous highest, shown once.

const DEVICE = "A".repeat(43);
const OTHER = "B".repeat(43);

function store(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "bl-notices-"));
  let clock = 1_000_000;
  const s = Store.open(join(dir, "local.db"), { now: () => clock });
  t.after(() => {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { store: s, advance: (ms: number) => (clock += ms) };
}

const notice = (seq: number, event = "passkey.added", extra: Record<string, unknown> = {}) => ({
  event,
  seq,
  at: 1_700_000_000_000 + seq,
  ...extra,
});

/** A keeper whose acks answer from `answers` (a frame, or an error to throw; the last repeats). */
function keeper(t: TestContext, answers: (Record<string, unknown> | Error)[] = [{ ok: true }]) {
  const s = store(t);
  let device: string | null = DEVICE;
  const acks: number[] = [];
  const kept: [string, Notice][] = [];
  const logs: string[] = [];
  const wentBack: string[][] = [];
  const on = { fails: false };
  const k = new NoticeKeeper({
    notices: s.store.cloudNotices,
    deviceId: () => device,
    ack: async (seq) => {
      acks.push(seq);
      const a = answers.length > 1 ? answers.shift() : answers[0];
      if (a instanceof Error) throw a;
      return { id: "1", ...(a as Record<string, unknown>) };
    },
    log: (l) => logs.push(l),
    kept: (d, n) => kept.push([d, n]),
    wentBack: (lines) => {
      if (on.fails) throw new Error("not written");
      wentBack.push(lines);
    },
  });
  return {
    k,
    on,
    wentBack,
    ...s,
    acks,
    kept,
    logs,
    setDevice: (d: string | null) => {
      device = d;
    },
  };
}

describe("parseNotice", () => {
  // Fails if a notice of 5.10's five events is refused, device.added is taken without a device
  // name or with a method other than the two, or a seq or at that is not a whole number gets in.
  it("the five events; device.added's fields; seq and at", () => {
    for (const event of [
      "passkey.added",
      "passkey.reset",
      "passkey.removed",
      "passkey.counter_regressed",
    ]) {
      assert.deepEqual(parseNotice(notice(1, event)), {
        seq: 1,
        event,
        at: 1_700_000_000_001,
        device_name: null,
        method: null,
      });
    }
    assert.deepEqual(
      parseNotice(notice(2, "device.added", { device_name: "ci-box", method: "join_key" })),
      {
        seq: 2,
        event: "device.added",
        at: 1_700_000_000_002,
        device_name: "ci-box",
        method: "join_key",
      },
    );
    for (const bad of [
      notice(2, "device.added", { method: "join_key" }),
      notice(2, "device.added", { device_name: "a‮b", method: "join_key" }),
      notice(2, "device.added", { device_name: "x".repeat(65), method: "join_key" }),
      notice(2, "device.added", { device_name: "box", method: "passkey" }),
      notice(0),
      notice(1.5),
      { ...notice(1), at: -1 },
      { ...notice(1), at: "now" },
      notice(1, "line.changed"),
    ]) {
      assert.equal(typeof parseNotice(bad), "string", JSON.stringify(bad));
    }
  });
});

describe("NoticeKeeper", () => {
  // Fails if hello's notices are not kept, the ack is not the contiguous highest (a gap waits),
  // a later event that fills the gap is not acknowledged up to the top, or a notice given again
  // is kept (told) twice or acknowledged again.
  it("kept once by seq; the contiguous highest acknowledged; a gap waits", async (t) => {
    const r = keeper(t);
    r.k.hello({ v: 1, notices: [notice(3), notice(4), notice(6)] });
    await r.k.settled();
    assert.deepEqual(r.acks, [4]);
    assert.equal(r.store.cloudNotices.acked(DEVICE), 4);
    assert.equal(r.k.event(notice(5, "passkey.removed")), true);
    await r.k.settled();
    assert.deepEqual(r.acks, [4, 6]);
    assert.equal(r.store.cloudNotices.acked(DEVICE), 6);
    // Given again (a hello before the ack reached the cloud): not kept again, nothing to ack.
    r.k.hello({ v: 1, notices: [notice(4), notice(5, "passkey.removed"), notice(6)] });
    assert.equal(r.k.event(notice(6)), true);
    await r.k.settled();
    assert.deepEqual(r.acks, [4, 6]);
    assert.deepEqual(
      r.kept.map(([, n]) => n.seq),
      [3, 4, 6, 5],
    );
  });

  // Fails if a hub gone back to an earlier storage gives its next notices to a device that drops them
  // for ones it has, or never acknowledges them; if one not shown yet is lost, or shown again; or if
  // a hub that says nothing of its numbering, or the same again, begins it anew.
  it("numbered anew by the hub (notices_id): none taken for one it has", async (t) => {
    const r = keeper(t);
    const hello = (notices: unknown[], notices_id?: unknown) => {
      const reply = { v: 1, notices, ...(notices_id === undefined ? {} : { notices_id }) };
      r.k.first.hello(reply);
      r.k.hello(reply);
      return r.k.settled();
    };
    const store = r.store.cloudNotices;
    const unshown = () => store.unshown(DEVICE).map((n) => n.event);
    const events = ["passkey.added", "passkey.removed", "passkey.reset"];
    await hello(events.map((e, i) => notice(i + 4, e)));
    store.markShown(store.unshown(DEVICE).flatMap((n) => (n.seq === 4 ? [n.id] : [])));
    assert.deepEqual([r.acks, store.acked(DEVICE)], [[6], 6]);
    // Its first name for them, as a restored hub gives.
    const [one, two] = ["1".repeat(22), "2".repeat(22)];
    await hello([notice(5, "passkey.counter_regressed")], one);
    assert.deepEqual([r.acks, store.acked(DEVICE)], [[6, 5], 5]);
    assert.deepEqual(unshown(), [...events.slice(1), "passkey.counter_regressed"]);
    // The same name, or none, or not one: as it was.
    await hello([notice(5, "passkey.counter_regressed"), notice(6)], one);
    await hello([notice(6)]);
    await hello([notice(6)], "x");
    assert.deepEqual([r.acks, unshown().length], [[6, 5, 6], 4]);
    // Restored again; those kept from both earlier numberings stay, in their order.
    await hello([notice(1, "passkey.reset")], two);
    assert.deepEqual([r.acks, store.acked(DEVICE)], [[6, 5, 6, 1], 1]);
    const all = [...events.slice(1), "passkey.counter_regressed", "passkey.added", "passkey.reset"];
    assert.deepEqual(unshown(), all);
    // The highest seq there can be, as a false hub may give: numbered anew all the same.
    await hello([notice(Number.MAX_SAFE_INTEGER, "passkey.added", { at: 1 })]);
    await hello([notice(1, "passkey.removed")], one);
    assert.deepEqual(unshown(), [...all, "passkey.added", "passkey.removed"]);
    assert.equal(store.acked(DEVICE), 1);
    assert.deepEqual(
      store.unshown(DEVICE).map((n) => n.seq),
      [-6, -5, -4, -3, -2, -1, 1],
      "dense, not farther down each time",
    );
    // Another device's stay as they are.
    r.setDevice(OTHER);
    await hello([notice(2)]);
    r.setDevice(DEVICE);
    await hello([], two);
    r.setDevice(OTHER);
    await hello([notice(2)]);
    assert.deepEqual([store.acked(OTHER), store.unshown(OTHER).length], [2, 1]);
  });

  // Fails if what a hub gone back says of the lines is not acted on, or again at every hello; or if,
  // when it could not be, the new numbering is kept (it would never be tried again) or a notice of
  // it is taken for one of the earlier.
  it("a hub gone back: its lines acted on first, tried again until done", async (t) => {
    const r = keeper(t);
    const hello = (notices_id: string, seq: number) => {
      const reply = { v: 1, notices_id, lines: ["team", "not a name", 7], notices: [notice(seq)] };
      r.k.first.hello(reply);
      r.k.hello(reply);
      return r.k.settled();
    };
    const [one, two] = ["1".repeat(22), "2".repeat(22)];
    await hello(one, 3);
    await hello(one, 3);
    assert.deepEqual(r.wentBack, [["team"]]);
    r.on.fails = true;
    await hello(two, 1);
    assert.equal(r.k.event(notice(2)), true);
    await r.k.settled();
    assert.equal(r.store.cloudNotices.numbering(DEVICE), one);
    assert.deepEqual([r.acks, r.kept.length], [[3], 1]);
    r.on.fails = false;
    await hello(two, 1);
    assert.deepEqual([r.acks, r.kept.length, r.wentBack.length], [[3, 1], 2, 2]);
    assert.equal(r.store.cloudNotices.numbering(DEVICE), two);
  });

  // Fails if an ack with no answer (offline) or refused is recorded as acknowledged, or the
  // next hello does not acknowledge again.
  it("offline or refused: not recorded; the next hello acknowledges", async (t) => {
    const r = keeper(t, [
      new ProtocolError("offline", "no reply in time", { sent: true }),
      { ok: false, error: { code: "bad_request", message: "no" } },
      { ok: true },
    ]);
    r.k.hello({ v: 1, notices: [notice(1)] });
    await r.k.settled();
    assert.equal(r.store.cloudNotices.acked(DEVICE), null);
    r.k.hello({ v: 1, notices: [notice(1)] });
    await r.k.settled();
    assert.equal(r.store.cloudNotices.acked(DEVICE), null);
    assert.ok(r.logs.some((l) => /refused: bad_request/.test(l)));
    r.k.hello({ v: 1, notices: [notice(1)] });
    await r.k.settled();
    assert.deepEqual(r.acks, [1, 1, 1]);
    assert.equal(r.store.cloudNotices.acked(DEVICE), 1);
  });

  // Fails if a notice that does not check out is kept or acknowledged, holds back the ones after
  // it, or an event that is not a notice is claimed.
  it("a bad notice: logged, not kept, not in the way; other events not claimed", async (t) => {
    const r = keeper(t);
    r.k.hello({ v: 1, notices: [notice(1), { event: "passkey.added", seq: 2 }, "x", notice(2)] });
    await r.k.settled();
    assert.deepEqual(r.acks, [2]);
    assert.equal(r.logs.filter((l) => /refused|not an object/.test(l)).length, 2);
    assert.equal(r.k.event({ event: "lines.changed", line: "ops" }), false);
    assert.equal(r.k.event({ event: "passkey.added", seq: "3" }), true, "claimed, refused");
    await r.k.settled();
    assert.deepEqual(r.acks, [2]);
    r.k.hello({ v: 1, notices: "x" });
    r.k.hello({ v: 1 });
    await r.k.settled();
    assert.deepEqual(r.acks, [2]);
  });

  // Fails if one device's notices or cursor are mixed with another's (a device that joined
  // again starts afresh), or a notice is kept with no device to keep it for.
  it("per device; none without a device", async (t) => {
    const r = keeper(t);
    r.k.hello({ v: 1, notices: [notice(7)] });
    await r.k.settled();
    r.setDevice(OTHER);
    r.k.hello({ v: 1, notices: [notice(2), notice(3)] });
    await r.k.settled();
    assert.deepEqual(r.acks, [7, 3]);
    assert.equal(r.store.cloudNotices.acked(DEVICE), 7);
    assert.equal(r.store.cloudNotices.acked(OTHER), 3);
    r.setDevice(null);
    r.k.hello({ v: 1, notices: [notice(9)] });
    await r.k.settled();
    assert.deepEqual(r.acks, [7, 3]);
    assert.deepEqual(
      r.kept.map(([d, n]) => [d, n.seq]),
      [
        [DEVICE, 7],
        [OTHER, 2],
        [OTHER, 3],
      ],
      "nothing kept without a device",
    );
    // The cursor never goes back.
    r.store.cloudNotices.setAcked(DEVICE, 5);
    assert.equal(r.store.cloudNotices.acked(DEVICE), 7);
  });
});

describe("the store's notices", () => {
  // Fails if a notice is shown twice, another device's is shown, or notices are kept past the
  // cloud's retention.
  it("shown once; per device; swept after 90 days", (t) => {
    const s = store(t);
    const n = s.store.cloudNotices;
    const p = parseNotice(notice(1)) as Notice;
    const q = parseNotice(notice(2, "device.added", { device_name: "box", method: "device_code" }));
    n.keep(DEVICE, p);
    n.keep(DEVICE, q as Notice);
    n.keep(OTHER, p);
    assert.deepEqual(
      n.unshown(DEVICE).map((x) => [x.seq, x.event, x.device_name, x.method]),
      [
        [1, "passkey.added", null, null],
        [2, "device.added", "box", "device_code"],
      ],
    );
    n.markShown(n.unshown(DEVICE).map((x) => x.id));
    assert.deepEqual(n.unshown(DEVICE), []);
    assert.equal(n.unshown(OTHER).length, 1);
    s.advance(NOTICE_RETENTION_MS + 1);
    n.keep(DEVICE, parseNotice(notice(3)) as Notice);
    assert.equal(n.sweep(), 3);
    assert.deepEqual(
      n.unshown(DEVICE).map((x) => x.seq),
      [3],
    );
  });

  // Fails if old notices are not swept at hello (the cloud keeps them 90 days).
  it("hello sweeps notices past the retention", async (t) => {
    const s = store(t);
    s.store.cloudNotices.keep(DEVICE, parseNotice(notice(1)) as Notice);
    s.advance(NOTICE_RETENTION_MS + 1);
    const k = new NoticeKeeper({
      notices: s.store.cloudNotices,
      deviceId: () => DEVICE,
      ack: async () => ({ ok: true }),
      log: () => {},
    });
    k.hello({ v: 1, notices: [] });
    assert.deepEqual(s.store.cloudNotices.unshown(DEVICE), []);
  });
});

describe("NoticeKeeper, after review", () => {
  // Fails if a bad notice whose seq can be read holds back the ones after it once there is a
  // cursor (it would be given again at every hello for 90 days), is shown or recorded, or one
  // whose seq cannot be read is kept at all.
  it("a bad notice with a seq: a placeholder, not shown, not recorded; the rest acknowledged", async (t) => {
    const r = keeper(t);
    r.k.hello({ v: 1, notices: [notice(1)] });
    await r.k.settled();
    assert.equal(r.store.cloudNotices.acked(DEVICE), 1);
    r.k.hello({
      v: 1,
      notices: [{ event: "passkey.added", seq: 2 }, notice(3), notice(4)],
    });
    await r.k.settled();
    assert.equal(r.store.cloudNotices.acked(DEVICE), 4);
    assert.deepEqual(
      r.store.cloudNotices.unshown(DEVICE).map((n) => n.seq),
      [1, 3, 4],
      "the placeholder is not shown",
    );
    assert.deepEqual(
      r.kept.map(([, n]) => n.seq),
      [1, 3, 4],
      "nor recorded",
    );
    r.k.hello({ v: 1, notices: [{ event: "passkey.added", seq: "5" }, notice(6)] });
    await r.k.settled();
    assert.equal(r.store.cloudNotices.acked(DEVICE), 4, "5 unreadable: 6 waits");
  });

  // Fails if a gap the cloud left is not logged, or logged again at every hello.
  it("a gap: logged once", async (t) => {
    const r = keeper(t);
    r.k.hello({ v: 1, notices: [notice(1), notice(3)] });
    await r.k.settled();
    r.k.hello({ v: 1, notices: [notice(3)] });
    await r.k.settled();
    assert.equal(r.logs.filter((l) => /notice 2 has not come/.test(l)).length, 1);
    assert.equal(r.store.cloudNotices.acked(DEVICE), 1);
  });

  // Fails if an at that a Date cannot show is taken (the command line would fail on it).
  it("at within what a Date can show", () => {
    assert.equal(typeof parseNotice({ ...notice(1), at: 8.64e12 }), "object");
    assert.equal(typeof parseNotice({ ...notice(1), at: 8.64e12 + 1 }), "string");
    assert.equal(typeof parseNotice({ ...notice(1), at: 1e14 }), "string");
  });

  // Fails if a failure reading the store, or recording a notice, stops the acks for good.
  it("a store failure or a recording failure: logged, acks go on", async (t) => {
    const s = store(t);
    let fail = true;
    const notices = new Proxy(s.store.cloudNotices, {
      get(target, prop, receiver) {
        if (prop === "contiguous" && fail) {
          fail = false;
          return () => {
            throw new Error("database is locked");
          };
        }
        const v = Reflect.get(target, prop, receiver);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    const logs: string[] = [];
    const acks: number[] = [];
    const k = new NoticeKeeper({
      notices,
      deviceId: () => DEVICE,
      ack: async (seq) => {
        acks.push(seq);
        return { ok: true };
      },
      log: (l) => logs.push(l),
      kept: () => {
        throw new Error("disk full");
      },
    });
    k.hello({ v: 1, notices: [notice(1)] });
    await k.settled();
    assert.deepEqual(acks, []);
    assert.ok(logs.some((l) => /database is locked/.test(l)));
    assert.ok(logs.some((l) => /not recorded: disk full/.test(l)));
    k.hello({ v: 1, notices: [notice(2)] });
    await k.settled();
    assert.deepEqual(acks, [2], "the chain goes on");
  });
});

describe("a LAN hub's notices (5.11)", () => {
  // Fails if confirm_key.added, confirm_key.revoked or user.reset is not taken with its fields
  // (the device's name; by: the device it was confirmed on, or null), or one without them is.
  it("confirm_key.added, confirm_key.revoked, user.reset", () => {
    assert.deepEqual(
      parseNotice({ event: "confirm_key.added", seq: 1, at: 10, device_name: "box", by: "phone" }),
      { seq: 1, event: "confirm_key.added", at: 10, device_name: "box", method: "phone" },
    );
    assert.deepEqual(
      parseNotice({ event: "confirm_key.revoked", seq: 2, at: 10, device_name: "box", by: null }),
      { seq: 2, event: "confirm_key.revoked", at: 10, device_name: "box", method: null },
    );
    assert.deepEqual(parseNotice({ event: "user.reset", seq: 3, at: 10, by: null }), {
      seq: 3,
      event: "user.reset",
      at: 10,
      device_name: null,
      method: null,
    });
    // Which key, when the hub says all of it; else as an older hub's, which does not.
    const base = { event: "confirm_key.added", seq: 1, at: 10, device_name: "box", by: null };
    const key = { device_id: "D".repeat(43), key: "K".repeat(43), first: true };
    const parsed = (f: object) => (parseNotice({ ...base, ...f }) as { key?: unknown }).key;
    assert.deepEqual(parsed(key), key);
    for (const part of [{ first: "yes" }, { key: "short" }, { device_id: null }]) {
      assert.equal(parsed({ ...key, ...part }), undefined, JSON.stringify(part));
    }
    for (const bad of [
      { event: "confirm_key.added", seq: 1, at: 10, by: null },
      { event: "confirm_key.added", seq: 1, at: 10, device_name: "box" },
      { event: "user.reset", seq: 3, at: 10 },
      { event: "user.reset", seq: 3, at: 10, by: "a\u001bb" },
      { event: "user.reset", seq: 3, at: 10, by: 7 },
    ]) {
      assert.equal(typeof parseNotice(bad), "string", JSON.stringify(bad));
    }
  });

  // Fails if a notice pushed while online is dropped, or one of a kind this version does not know
  // holds back the ones after it (its seq kept as a placeholder): the acks must reach the last.
  it("pushed online: kept and acknowledged; an unknown kind not in the way", async (t) => {
    const r = keeper(t);
    r.k.hello({ v: 1, notices: [notice(1)] });
    await r.k.settled();
    assert.equal(
      r.k.event({ event: "confirm_key.revoked", seq: 2, at: 10, device_name: "box", by: null }),
      true,
    );
    assert.equal(r.k.event({ event: "user.reset", seq: 3, at: 10, by: null }), true);
    assert.equal(r.k.event({ event: "some.future_notice", seq: 4, at: 10 }), true, "a placeholder");
    assert.equal(
      r.k.event({ event: "confirm_key.added", seq: 5, at: 10, device_name: "box", by: "phone" }),
      true,
    );
    await r.k.settled();
    assert.equal(r.acks.at(-1), 5, JSON.stringify(r.acks));
    assert.deepEqual(
      r.kept.map(([, n]) => n.event),
      ["passkey.added", "confirm_key.revoked", "user.reset", "confirm_key.added"],
    );
    // Not a notice: a queue's or a stream's event with a seq.
    assert.equal(r.k.event({ event: "msg.deliver", seq: 9, at: 1, queue: "q" }), false);
    assert.equal(r.k.event({ event: "hub.chunk", seq: 9, at: 1, stream: "s" }), false);
  });
});

describe("a LAN hub's notices on the command line (5.11)", () => {
  // Fails if the three are shown as unknown notices, or user.reset does not say where.
  it("said in words", () => {
    const text = noticesText([
      { action: "confirm_key.added", device: "box", reason: "phone", at: 10 },
      { action: "confirm_key.revoked", device: "box", at: 10 },
      { action: "user.reset", at: 10 },
    ]);
    assert.ok(!text.includes("cloud notice "), text);
    assert.match(
      text,
      /confirm key was registered for your device “box” \(confirmed on your device “phone”\)/,
    );
    assert.match(text, /confirm key of your device “box” was revoked/);
    assert.match(text, /confirm keys were reset on the hub's machine/);
  });
});
