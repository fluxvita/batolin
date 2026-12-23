import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { ConnectionLost } from "../src/cloud/connection.ts";
import { adoptLocalSubscriptions, CloudSubs } from "../src/cloud/subscriptions.ts";
import type { CachedSubscription, SubChange } from "../src/local/store/cloud-lines.ts";
import { Store } from "../src/local/store/store.ts";
import { removeTree } from "./helpers.ts";

// Subscriptions on lines taken part in on the cloud (5.0, 5.10 sub.add, sub.remove, step 4):
// the table (snapshot, answered changes not yet pulled, queued ones), changes made at once or
// queued offline, the queue sent in order after hello, refusals.

const ME = "A".repeat(43);

function open(t: TestContext): Store {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "blsubs-")));
  t.after(() => removeTree(dir));
  const store = Store.open(join(dir, "local.db"));
  t.after(() => store.close());
  return store;
}

const sub = (subject: string, o: Partial<CachedSubscription> = {}): CachedSubscription => ({
  seat: "dev",
  subject,
  fallback: false,
  static: false,
  ...o,
});
const add = (subject: string, fallback = false): SubChange => ({
  action: "add",
  seat: "dev",
  subject,
  fallback,
});
const remove = (subject: string): SubChange => ({
  action: "remove",
  seat: "dev",
  subject,
  fallback: false,
});

/** `ops` taken part in, pulled with these subscriptions (a pull begun now, unless `began`). */
function pulled(store: Store, subscriptions: CachedSubscription[], began?: number) {
  store.cloudLines.put(
    {
      line: "ops",
      version: 1,
      retention_days: 14,
      rulesText: JSON.stringify({ version: 1 }),
      rulesProblem: null,
      names: [],
      subscriptions,
    },
    began,
  );
}

type Answer = Record<string, unknown> | Error;

function rig(t: TestContext, answer: (op: string, p: Record<string, unknown>) => Answer) {
  const store = open(t);
  store.cloudLines.setJoined(["ops"]);
  pulled(store, []);
  const sent: { op: string; params: Record<string, unknown> }[] = [];
  const refused: [string, SubChange, string][] = [];
  const subs = new CloudSubs({
    lines: store.cloudLines,
    deviceId: () => ME,
    request: async (op, params) => {
      sent.push({ op, params });
      const a = answer(op, params);
      if (a instanceof Error) throw a;
      return a;
    },
    log: () => {},
  });
  subs.onRefused = (line, change, code) => refused.push([line, { ...change } as SubChange, code]);
  return { store, subs, sent, refused };
}

const OK = { id: "1", ok: true };
const offline = (sent = false) => new ProtocolError("offline", "gone", { sent });
const subjects = (table: CachedSubscription[]) => table.map((s) => s.subject).sort();

describe("the table", () => {
  // Fails if a change the cloud answered is not in the table until a pull begun after the
  // answer lands (a pull begun before it that lands late does not show it), or stays after.
  it("an answered change: kept over a late pull begun before it", async (t) => {
    const r = rig(t, () => OK);
    const early = r.store.cloudLines.beginPull();
    assert.equal(await r.subs.change("ops", add("t.a.>")), "done");
    assert.deepEqual(subjects(r.subs.table("ops")), ["t.a.>"]);
    pulled(r.store, [], early);
    assert.deepEqual(subjects(r.subs.table("ops")), ["t.a.>"], "the late pull lacks it");
    pulled(r.store, [sub("t.b.>")]);
    assert.deepEqual(subjects(r.subs.table("ops")), ["t.b.>"], "a pull begun after decides");
  });

  // Fails if a static subscription (the rules') is changed by a change, or the table is not
  // the snapshot, then answered, then queued changes, in order.
  it("static ones stay; answered, then queued, over the snapshot", async (t) => {
    let up = true;
    const r = rig(t, () => (up ? OK : offline()));
    pulled(r.store, [sub("t.s.>", { static: true }), sub("t.x.>")]);
    await r.subs.change("ops", remove("t.s.>"));
    await r.subs.change("ops", add("t.s.>", true));
    await r.subs.change("ops", add("t.y.>"));
    up = false;
    await r.subs.change("ops", remove("t.x.>"));
    await r.subs.change("ops", add("t.y.>", true));
    assert.deepEqual(r.subs.table("ops"), [
      sub("t.s.>", { static: true }),
      sub("t.y.>", { fallback: true }),
    ]);
    assert.deepEqual(r.subs.table("nowhere"), [], "a line not taken part in");
  });

  // Fails if an answer kept for one device counts for another (cloud.json naming another).
  it("an answered change is this device's alone", async (t) => {
    const store = open(t);
    store.cloudLines.setJoined(["ops"]);
    pulled(store, []);
    let device = ME;
    const subs = new CloudSubs({
      lines: store.cloudLines,
      deviceId: () => device,
      request: async () => OK,
      log: () => {},
    });
    await subs.change("ops", add("t.a.>"));
    device = "B".repeat(43);
    assert.deepEqual(subs.table("ops"), []);
  });
});

describe("a change", () => {
  // Fails if a sub.add the cloud answers as static (its rules newer than the cache) is not
  // reported so, or goes into the table as a dynamic one.
  it("answered as static: reported and kept so", async (t) => {
    const r = rig(t, () => ({ id: "1", ok: true, result: { static: true } }));
    assert.equal(await r.subs.change("ops", add("t.s.>")), "static");
    assert.deepEqual(r.subs.table("ops"), [sub("t.s.>", { static: true })]);
  });

  // Fails if sub.add and sub.remove are not sent as 5.10 says (line, seat, subject; fallback
  // only for add).
  it("sent with line and seat", async (t) => {
    const r = rig(t, () => OK);
    await r.subs.change("ops", add("t.a.>", true));
    await r.subs.change("ops", remove("t.a.>"));
    assert.deepEqual(r.sent, [
      { op: "sub.add", params: { line: "ops", seat: "dev", subject: "t.a.>", fallback: true } },
      { op: "sub.remove", params: { line: "ops", seat: "dev", subject: "t.a.>" } },
    ]);
  });

  // Fails if offline (not connected, no reply, a connection lost) does not queue the change
  // and count it as made, or a change made while others are queued for its line is sent ahead
  // of them; or an earlier queued change of the same subscription stays.
  it("offline: queued; behind a queue: queued too; the same one replaced", async (t) => {
    let up = false;
    const answers: Answer[] = [offline(false), offline(true), new ConnectionLost("gone")];
    const r = rig(t, () => (up ? OK : (answers.shift() ?? offline())));
    assert.equal(await r.subs.change("ops", add("t.a.>")), "queued");
    up = true;
    assert.equal(await r.subs.change("ops", add("t.b.>")), "queued", "behind the queue");
    assert.equal(r.sent.length, 1, "not sent");
    await r.subs.change("ops", add("t.a.>", true));
    assert.deepEqual(
      r.store.cloudLines.queued().map((q) => [q.subject, q.fallback]),
      [
        ["t.b.>", false],
        ["t.a.>", true],
      ],
    );
  });

  // Fails if the cloud's refusal of a change made at once is not the caller's error as 4.14
  // has it (not_owner as not_allowed; the cloud's own codes internal, keeping the code), or
  // the change is kept anywhere.
  it("refused at once: the caller's error; nothing kept", async (t) => {
    const cases: [string, string, string | null][] = [
      ["not_allowed", "not_allowed", null],
      ["bad_request", "bad_request", null],
      ["not_owner", "not_allowed", null],
      ["not_joined", "internal", "not_joined"],
    ];
    for (const [cloud, local, kept] of cases) {
      const r = rig(t, () => ({ ok: false, error: { code: cloud, message: "no" } }));
      await assert.rejects(r.subs.change("ops", add("t.a.>")), (err: ProtocolError) => {
        assert.equal(err.code, local, cloud);
        assert.equal(err.extra["cloud_code"], kept ?? undefined);
        return true;
      });
      assert.deepEqual(r.subs.table("ops"), []);
      assert.deepEqual(r.store.cloudLines.queued(), []);
    }
  });
});

describe("step 4: the queue sent after hello", () => {
  // Fails if the queue is not sent in order, an answered change leaves the table before it is
  // pulled, a refused one is not reported (with its code) and taken off, or one refused stops
  // the rest.
  it("in order; answered kept; refused reported and dropped", async (t) => {
    let up = false;
    const r = rig(t, (op, p) => {
      if (!up) return offline();
      if (op === "sub.add" && p["subject"] === "t.bad.>") {
        return { ok: false, error: { code: "not_allowed", message: "no" } };
      }
      return OK;
    });
    await r.subs.change("ops", add("t.a.>"));
    await r.subs.change("ops", add("t.bad.>"));
    await r.subs.change("ops", remove("t.c.>"));
    up = true;
    r.sent.length = 0;
    await r.subs.flush();
    assert.deepEqual(
      r.sent.map((s) => `${s.op} ${s.params["subject"]}`),
      ["sub.add t.a.>", "sub.add t.bad.>", "sub.remove t.c.>"],
    );
    assert.deepEqual(r.store.cloudLines.queued(), []);
    assert.deepEqual(subjects(r.subs.table("ops")), ["t.a.>"]);
    assert.deepEqual(r.refused, [["ops", add("t.bad.>"), "not_allowed"]]);
  });

  // Fails if offline does not stop the round with the rest kept for the next hello, or a change
  // sent without a reply (sent: true) is not sent again then (making it again comes to the
  // same, 5.10).
  it("offline: stops; what was sent without a reply is sent again", async (t) => {
    const answers: Answer[] = [offline(), OK, offline(true), OK];
    const r = rig(t, () => answers.shift() ?? OK);
    await r.subs.change("ops", add("t.a.>"));
    await r.subs.change("ops", add("t.b.>"));
    await r.subs.flush();
    assert.deepEqual(
      r.store.cloudLines.queued().map((q) => q.subject),
      ["t.b.>"],
      "t.a.> made; t.b.> sent, no reply",
    );
    await r.subs.flush();
    assert.deepEqual(r.store.cloudLines.queued(), []);
    assert.deepEqual(
      r.sent.slice(1).map((s) => s.params["subject"]),
      ["t.a.>", "t.b.>", "t.b.>"],
    );
  });

  // Fails if a change queued while the round is going is not sent in it (after the others),
  // or a second round starts alongside the first.
  it("one round at a time; a change queued meanwhile sent in it", async (t) => {
    let release!: () => void;
    let up = false;
    let inFlight = 0;
    let most = 0;
    const r = rig(t, () => (up ? OK : offline()));
    const plain = r.subs as unknown as { o: { request: (op: string, p: object) => unknown } };
    const request = plain.o.request;
    plain.o.request = async (op, p) => {
      inFlight++;
      most = Math.max(most, inFlight);
      if (up && (p as Record<string, unknown>)["subject"] === "t.a.>") {
        await new Promise<void>((res) => {
          release = res;
        });
      }
      inFlight--;
      return request(op, p);
    };
    await r.subs.change("ops", add("t.a.>"));
    up = true;
    const round = r.subs.flush();
    const second = r.subs.flush();
    await new Promise((res) => setImmediate(res));
    assert.equal(await r.subs.change("ops", add("t.b.>")), "queued", "behind t.a.>");
    release();
    await round;
    await second;
    assert.deepEqual(r.store.cloudLines.queued(), []);
    assert.deepEqual(subjects(r.subs.table("ops")), ["t.a.>", "t.b.>"]);
    assert.equal(most, 1);
  });
});

describe("what goes with a seat or a line", () => {
  // Fails if a seat whose name went keeps queued or answered changes in the table.
  it("forgetSeat: its queued and answered changes go", async (t) => {
    let up = true;
    const r = rig(t, () => (up ? OK : offline()));
    await r.subs.change("ops", add("t.a.>"));
    up = false;
    await r.subs.change("ops", add("t.b.>"));
    await r.subs.change("ops", { ...add("t.c.>"), seat: "ops" });
    r.subs.forgetSeat("ops", "dev");
    assert.deepEqual(r.subs.table("ops"), [{ ...sub("t.c.>"), seat: "ops" }]);
    assert.equal(r.store.cloudLines.queued().length, 1);
  });

  // Fails if a change whose line is left while the cloud is not answering is queued anyway
  // (for a line no longer taken part in, never to be sent).
  it("the line left while the cloud did not answer: not queued", async (t) => {
    const store = open(t);
    store.cloudLines.setJoined(["ops"]);
    pulled(store, []);
    const subs = new CloudSubs({
      lines: store.cloudLines,
      deviceId: () => ME,
      request: async () => {
        store.cloudLines.setJoined([]);
        throw offline(true);
      },
      log: () => {},
    });
    await subs.change("ops", add("t.a.>"));
    assert.deepEqual(store.cloudLines.queued(), []);
  });

  // Fails if a line left keeps its queued changes, or the cache made another's (cloud.json
  // naming another cloud or device) keeps them.
  it("a line left, or the cache another's: the queue goes", async (t) => {
    const r = rig(t, () => offline());
    await r.subs.change("ops", add("t.a.>"));
    r.store.cloudLines.setJoined([]);
    assert.deepEqual(r.store.cloudLines.queued(), []);
    r.store.cloudLines.setJoined(["ops"]);
    await r.subs.change("ops", add("t.a.>"));
    r.store.cloudLines.claim("https://other.example.com", ME);
    assert.deepEqual(r.store.cloudLines.queued(), []);
  });

  // Fails if a line newly joined keeps its local dynamic subscriptions instead of queuing them
  // for the control plane (5.0 "第一次参加一条 line"), or its static ones are queued or lost
  // (the rules file's, in effect again once the line is left); or adopting again queues more.
  it("a line joined: its dynamic subscriptions queued; the static ones kept", (t) => {
    const store = open(t);
    store.messaging.putSubscription("ops", "dev", "t.a.>", true);
    store.messaging.replaceStatic("ops", [{ seat: "dev", subject: "t.s.>", fallback: false }]);
    store.messaging.putSubscription("other", "dev", "t.o.>", false);
    store.cloudLines.setJoined(["ops"]);
    adoptLocalSubscriptions(store, ["ops"]);
    assert.deepEqual(
      store.cloudLines.queued().map((q) => [q.line, q.action, q.seat, q.subject, q.fallback]),
      [["ops", "add", "dev", "t.a.>", true]],
    );
    assert.deepEqual(store.messaging.subscriptions("ops"), [
      { seat: "dev", subject: "t.s.>", fallback: false, static: true },
    ]);
    assert.equal(store.messaging.subscriptions("other").length, 1, "another line untouched");
    adoptLocalSubscriptions(store, ["ops"]);
    assert.equal(store.cloudLines.queued().length, 1, "again: nothing more");
  });
});

describe("a seat whose name is not registered there yet (5.0)", () => {
  // Fails if its subscription is sent before its name (refused, not_owner, and lost), does not
  // count here meanwhile, is not sent once the name is in, in the order made; or if another
  // seat's changes wait behind it.
  it("held back until it is; the others' go at once", async (t) => {
    const store = open(t);
    store.cloudLines.setJoined(["ops"]);
    pulled(store, []);
    const unregistered = new Set(["dev", "new"]);
    const sent: string[] = [];
    const subs = new CloudSubs({
      lines: store.cloudLines,
      deviceId: () => ME,
      request: async (op, p) => {
        sent.push(`${op} ${p["seat"]} ${p["subject"]}`);
        return OK;
      },
      unregistered: (_line, seat) => unregistered.has(seat),
      log: () => {},
    });
    // One there when the line was joined, one made since.
    store.cloudLines.enqueue("ops", add("t.a.>"));
    assert.equal(await subs.change("ops", add("t.b.>")), "queued");
    // One with nothing queued yet.
    assert.equal(await subs.change("ops", { ...add("t.d.>"), seat: "new" }), "queued");
    await subs.flush();
    assert.deepEqual(sent, []);
    assert.deepEqual(subjects(subs.table("ops")), ["t.a.>", "t.b.>", "t.d.>"]);
    assert.equal(await subs.change("ops", { ...add("t.c.>"), seat: "rev" }), "done");
    assert.deepEqual(sent, ["sub.add rev t.c.>"]);
    unregistered.clear();
    await subs.flush();
    assert.deepEqual(sent.slice(1), [
      "sub.add dev t.a.>",
      "sub.add dev t.b.>",
      "sub.add new t.d.>",
    ]);
    assert.deepEqual(store.cloudLines.queued(), []);
  });

  // Fails if a Thread's subscriber here that the relay does not reach yet is not given: its name
  // on its way (its own subscription or the rules'), or its name in and the subscription that
  // came along not answered; or if one is given once answered, for a change queued while
  // offline, for a removal, for another subject, or for a seat whose name nobody waits for.
  it("unreached: what came along with the line, until answered", async (t) => {
    const r = rig(t, () => OK);
    pulled(r.store, [sub("t.rules.>", { seat: "ruled", static: true })]);
    const pending = new Set(["dev", "ruled"]);
    const held = new Set(["rev"]);
    const at = (subject: string) =>
      r.subs
        .unreached(
          "ops",
          subject,
          (seat) => pending.has(seat),
          (seat) => held.has(seat),
        )
        .sort();
    r.store.cloudLines.enqueue("ops", { ...add("t.off.>"), seat: "rev" });
    assert.deepEqual(at("t.off.x"), [], "queued while offline");
    r.store.cloudLines.enqueue("ops", add("t.a.>"));
    r.store.cloudLines.enqueue("ops", { ...add("t.a.>"), seat: "old" });
    r.store.cloudLines.enqueue("ops", { ...remove("t.b.>"), seat: "rev" });
    r.subs.bring(["ops"]);
    assert.deepEqual(at("t.a.x"), ["dev"], "not old: nobody waits for its name");
    assert.deepEqual([at("t.b.x"), at("t.other.x")], [[], []]);
    assert.deepEqual(at("t.rules.x"), ["ruled"]);
    // Its name in, the subscription not answered.
    pending.delete("dev");
    held.add("dev");
    assert.deepEqual(at("t.a.x"), ["dev"]);
    await r.subs.flush();
    assert.deepEqual(at("t.a.x"), [], "answered");
  });
});
