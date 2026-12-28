// What the store keeps of several hubs (decision 0043): each registration's own, none of them
// touching another's.

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { localParts } from "../src/local/process.ts";
import type { CloudLines, PulledSnapshot } from "../src/local/store/cloud-lines.ts";
import { MIGRATIONS } from "../src/local/store/schema.ts";
import { Store, type StoredMessage } from "../src/local/store/store.ts";
import { openDatabase } from "../src/sqlite.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";

assertNotRoot();

const snapshot = (line: string, owner: string): PulledSnapshot => ({
  ...{ line, version: 1, retention_days: 14, rulesText: '{"version":1}', rulesProblem: null },
  ...{ names: [], subscriptions: [], owner },
});

/** Two hubs, each with a line, and one of everything that is kept for it. */
function two(t: TestContext) {
  const path = new Sandbox(t).paths.store;
  const store = Store.open(path, { fullfsync: false });
  t.after(() => store.close());
  const all = store.cloudLines;
  const [a, b] = [all.of(""), all.of("second")];
  const fill = (hub: CloudLines, line: string, user: string) => {
    hub.claim(`net-${line}`, `device-${line}`);
    hub.setSelfUser(user);
    hub.setJoined([line, `${line}-left`]);
    hub.put(snapshot(line, user));
    hub.put(snapshot(`${line}-left`, user));
    hub.setJoined([line]);
    hub.addDeclared(line, "dev");
    hub.enqueue(line, { action: "add", seat: "dev", subject: "t.x", fallback: false });
    hub.outboxAdd(`m-${line}`, line, "2026-12-26T10:00:00.000Z");
  };
  fill(a, "alpha", "corp:alice");
  fill(b, "beta", "local:alice");
  const of = (hub: CloudLines) => ({
    ...{ joined: hub.joined(), user: hub.selfUser(), device: hub.ownerDevice() },
    ...{ declared: hub.declared().length, queued: hub.queued().length },
    outbox: hub.outbox().map((i) => i.messageId),
    former: ["alpha-left", "beta-left"].filter((l) =>
      ["", "second"].some((h) => store.lineRemovals.formerVersion(l, h) === 1),
    ),
  });
  return { path, store, all, a, b, of };
}
const A = {
  ...{ joined: ["alpha"], user: "corp:alice", device: "device-alpha" },
  ...{ declared: 1, queued: 1, outbox: ["m-alpha"] },
};
const B = {
  ...{ joined: ["beta"], user: "local:alice", device: "device-beta" },
  ...{ declared: 1, queued: 1, outbox: ["m-beta"] },
};
const former = ["alpha-left", "beta-left"];

describe("two hubs in one store", () => {
  // Fails if a hub's view has another's lines, account or what waits for it, or the cache of all
  // has not both.
  it("each its own; all together", (t) => {
    const s = two(t);
    assert.deepEqual(s.of(s.a), { ...A, former });
    assert.deepEqual(s.of(s.b), { ...B, former });
    assert.deepEqual(s.all.joined(), ["alpha", "beta"]);
    assert.deepEqual(
      [s.all.outbox().length, s.all.queued().length, s.all.declared().length],
      [2, 2, 2],
    );
    assert.deepEqual([s.a.isJoined("beta"), s.b.isJoined("beta")], [false, true]);
    assert.deepEqual([s.all.hubOf("beta"), s.all.hubOf("none")], ["second", null]);
    assert.deepEqual(
      ["alpha", "beta", "none"].map((l) => s.all.selfUserOn(l)),
      ["corp:alice", "local:alice", null],
    );
  });

  // Fails if leaving one hub, or its becoming another, takes away anything of the other: its lines,
  // its account, the messages waiting to go out there; or if their senders are told so.
  it("one left, or made another's: the other as it was", (t) => {
    for (const how of ["clear", "claim"] as const) {
      for (const [gone, kept, still, left] of [
        ["a", "b", B, "beta-left"],
        ["b", "a", A, "alpha-left"],
      ] as const) {
        const s = two(t);
        const dropped: string[] = [];
        const told: string[] = [];
        s.all.onOutboxDropped((ids) => dropped.push(...ids));
        s.all.onLineChanged((line) => told.push(line));
        if (how === "clear") s[gone].clear();
        else assert.equal(s[gone].claim("net-new", "device-new"), true);
        assert.deepEqual(s.of(s[kept]), { ...still, former: [left] }, `${how} ${gone}`);
        const own = gone === "a" ? A : B;
        assert.deepEqual([dropped, told], [own.outbox, own.joined], `${how} ${gone}`);
        assert.deepEqual([s[gone].joined(), s[gone].outbox()], [[], []]);
        assert.equal(s[gone].ownerDevice(), how === "clear" ? null : "device-new");
      }
    }
  });

  // Fails if what was kept just after its line was left (a name registered meanwhile) is nobody's:
  // not seen by its hub, so never cleared up, or left there when the hub is.
  it("kept after its line was left: still its hub's", (t) => {
    const s = two(t);
    s.b.setJoined([]);
    s.b.addDeclared("beta", "late");
    s.b.enqueue("beta", { action: "remove", seat: "late", subject: "t.x", fallback: false });
    assert.deepEqual(s.b.declared(), [{ line: "beta", name: "late" }]);
    assert.deepEqual([s.a.declared().length, s.a.queued().length], [1, 1]);
    s.b.clear();
    assert.deepEqual([s.all.declared().length, s.all.queued().length], [1, 1]);
  });

  // Fails if a message out for a hub's relay now, its answer awaited, is taken for unsent and its
  // sender told so, when the line is removed elsewhere: the hub may have it. By whichever view, and
  // as the local process has it wired: the removal is told to the cache of all.
  it("a message on its way out: not dropped with its line", (t) => {
    const s = two(t);
    const dropped: string[] = [];
    s.all.onOutboxDropped((ids) => dropped.push(...ids));
    s.b.sending = (id) => id === "m-beta";
    for (const view of [s.all, s.b]) view.dropOutboxUpTo("beta", 9);
    s.b.setJoined([]);
    assert.deepEqual([dropped, s.of(s.b).outbox], [[], ["m-beta"]]);
    s.all.dropOutboxUpTo("alpha", 9);
    assert.deepEqual(dropped, ["m-alpha"], "one that only waits is");

    const sb = new Sandbox(t);
    const store = Store.open(sb.paths.store, { fullfsync: false });
    t.after(() => store.close());
    const parts = localParts(sb.paths, store, () => {});
    parts.outbox.sending = () => true;
    store.cloudLines.setJoined(["team"]);
    store.cloudLines.outboxAdd("m1", "team", "2026-12-26T10:00:00.000Z");
    store.cloudLines.dropOutboxUpTo("team", 9);
    assert.equal(store.cloudLines.outbox().length, 1);
  });

  // Fails if through one hub's view what is kept for a line that is another's can be taken out,
  // read or added to.
  it("what waits for another hub's line: not to be reached", (t) => {
    const s = two(t);
    const before = s.of(s.a);
    s.b.dropOutboxUpTo("alpha", 9);
    s.b.dequeueSeat("alpha", "dev");
    s.b.removeDeclared("alpha", "dev");
    s.b.addDeclared("alpha", "mine");
    s.b.enqueue("alpha", { action: "remove", seat: "dev", subject: "t.x", fallback: false });
    assert.deepEqual(s.of(s.a), before);
    assert.deepEqual([s.b.queued("alpha"), s.b.hereBefore("alpha", 0)], [[], false]);
    assert.deepEqual([s.a.queued("alpha").length, s.a.hereBefore("alpha", 0)], [1, true]);
    assert.deepEqual(s.of(s.b).declared, 1);
  });

  // Fails if of two hubs that each had a line of one name, or hold a prefix or a declared name on
  // one, only one is kept.
  it("the same names at two hubs, one after the other: both kept", (t) => {
    const { store, a, b } = two(t);
    for (const hub of [a, b]) {
      hub.setJoined(["same"]);
      hub.put(snapshot("same", "x"));
      hub.addDeclared("same", "dev");
      hub.setJoined([]);
      hub.addDeclared("same", "late");
    }
    const { lineRemovals, cloudHolds } = store;
    assert.deepEqual(
      [lineRemovals.formerVersion("same"), lineRemovals.formerVersion("same", "second")],
      [1, 1],
    );
    assert.deepEqual([a.declared().length, b.declared().length], [1, 1]);
    for (const hub of ["", "second"]) cloudHolds.of(hub).add("same", "dev");
    cloudHolds.of("second").remove("same", "dev");
    assert.deepEqual(
      [cloudHolds.of("").all().length, cloudHolds.of("second").all().length],
      [1, 0],
    );
  });

  // Fails if one hub can take over, change or take out a line that is another's, by having one of
  // the same name; or if the lines it does have are then not taken.
  it("a line of another hub's by the same name: not touched", (t) => {
    const s = two(t);
    const { added, removed } = s.b.setJoined(["beta", "alpha", "gamma"]);
    assert.deepEqual([added, removed], [["gamma"], []]);
    assert.equal(s.b.put({ ...snapshot("alpha", "local:mallory"), version: 9 }), false);
    s.b.setDescribed("alpha", { title: "Mine", about: null, by: null, at: "2026-12-26T10:00:00Z" });
    s.b.remove("alpha");
    assert.equal(s.b.setDraft("alpha", { base: "x" }), false);
    assert.deepEqual(
      [s.b.get("alpha"), s.b.rulesOf("alpha"), s.b.describedOf("alpha")],
      [null, null, null],
    );
    const line = s.a.get("alpha");
    assert.deepEqual([line?.version, line?.owner, line?.draftBase], [1, "corp:alice", null]);
    assert.equal(s.a.describedOf("alpha"), null);
    s.b.setJoined([]);
    assert.deepEqual(s.all.joined(), ["alpha"]);
  });

  // Fails if a message to the person is not noted for the account of the hub its line is on, or
  // those of one of their accounts are not shown; or if, one hub left, its are still shown and the
  // other's are not.
  it("messages to the person: each for the account of its line's hub", (t) => {
    const s = two(t);
    const raw = openDatabase(s.path, { migrations: MIGRATIONS });
    t.after(() => raw.close());
    const put = raw.prepare(
      `INSERT INTO messages (id, line, ts, subject, from_kind, from_name, origin, deliver, refs, body)
       VALUES (?, ?, '2026-12-26T10:00:00.000Z', ?, 'seat', 'dev', 'session', 'turn', '[]', 'x')`,
    );
    const to = (id: string, line: string, subject: string) => {
      put.run(id, line, subject);
      s.store.forPerson.kept(s.store.getMessage(id) as StoredMessage);
    };
    const [corp, local] = ["person.corp_3aalice", "person.local_3aalice"];
    to("m1", "alpha", corp);
    to("m2", "beta", local);
    to("m3", "beta", corp);
    to("m4", "alpha", "person.local");
    const shown = () => s.store.forPerson.page({ waiting: false, limit: 9 }).map((m) => m.id);
    assert.deepEqual(shown(), ["m4", "m2", "m1"], "m3: to an account of the other hub");
    s.a.clear();
    assert.deepEqual(shown(), ["m4", "m2"]);
  });

  // Fails if a prefix held at one hub is let go at the other.
  it("the prefixes held", (t) => {
    const { store } = two(t);
    const [a, b] = [store.cloudHolds.of(""), store.cloudHolds.of("second")];
    a.add("alpha", "dev");
    b.add("beta", "rev");
    const of = (h: typeof a) => h.all().map((x) => `${x.line}/${x.prefix}`);
    assert.deepEqual([of(a), of(b)], [["alpha/dev"], ["beta/rev"]]);
    assert.equal(store.cloudHolds.all().length, 2);
  });

  // Fails if what is written of one hub takes the place of the other's (#1024): when it was reached,
  // that it was seen restored, the certificates followed and those gone back from.
  it("what is remembered of a hub: each its own, also after a restart", (t) => {
    const s = two(t);
    const [NET_A, NET_B] = ["lan:net-a", "lan:net-b"];
    const pin = (fingerprint: string) => ({
      ...{ origin: "https://192.0.2.1:7443", certificate: "c", fingerprint, epoch: 1 },
    });
    /** The device goes over to `to` and back again: not followed any more. */
    const backFrom = (hub: string, link: string, to: string) => {
      const { follows } = s.store.hubSettings(hub);
      follows.follow(link, `device-${hub}`, pin("first"), to, false);
      const step = follows.last(link, to);
      assert.ok(step !== null);
      follows.goBack(link, `device-${hub}`, step);
    };
    const first = s.store.hubSettings("");
    first.setLastConnectedAt(NET_A, 1);
    backFrom("", NET_A, "bad");
    first.setWentBackAt(NET_A, 2);
    // Then the same of the other hub, its going back too, which forgets that it was restored.
    const second = s.store.hubSettings("second");
    second.setLastConnectedAt(NET_B, 10);
    second.setWentBackAt(NET_B, 20);
    backFrom("second", NET_B, "worse");
    const is = (store: Store) => {
      const [a, b] = [store.hubSettings(""), store.hubSettings("second")];
      assert.deepEqual([a.lastConnectedAt(NET_A), b.lastConnectedAt(NET_B)], [1, 10]);
      assert.deepEqual([a.wentBackAt(NET_A), b.wentBackAt(NET_B)], [2, null]);
      assert.deepEqual(
        [a.follows.isUnwanted(NET_A, "bad"), b.follows.isUnwanted(NET_B, "worse")],
        [true, true],
        "gone back from: not followed again",
      );
      assert.equal(a.follows.isUnwanted(NET_A, "worse"), false);
      // Of a network it is not of: nothing, as ever.
      assert.equal(a.lastConnectedAt(NET_B), null);
    };
    is(s.store);
    s.store.close();
    const again = Store.open(s.path, { fullfsync: false });
    t.after(() => again.close());
    is(again);
  });

  // Fails if the upgrade loses what was remembered of the one hub: a certificate gone back from would
  // be followed again; or leaves it in both places.
  it("remembered before the upgrade: the first registration's", (t) => {
    const { paths } = new Sandbox(t);
    // As 0.4.0 left it, whose store has the table they were in.
    const next = MIGRATIONS.findIndex((m) => m.includes("CREATE TABLE start_values"));
    const old = openDatabase(paths.store, { migrations: MIGRATIONS.slice(0, next) });
    const put = old.prepare("INSERT INTO local_settings (key, value) VALUES (?, ?)");
    const link = "lan:net-a";
    put.run("cloud_last_connected_at", JSON.stringify({ link, at: 5 }));
    put.run("hub_went_back_at", JSON.stringify({ link, at: 6 }));
    put.run("hub_follows", JSON.stringify({ link, steps: [], unwanted: ["bad"] }));
    put.run("current_line", "team");
    old.close();
    const store = Store.open(paths.store, { fullfsync: false });
    const its = store.hubSettings("");
    assert.deepEqual([its.lastConnectedAt(link), its.wentBackAt(link)], [5, 6]);
    assert.ok(its.follows.isUnwanted(link, "bad"));
    assert.equal(store.hubSettings("second").lastConnectedAt(link), null);
    assert.equal(store.currentLine(), "team");
    store.close();
    const raw = openDatabase(paths.store, { migrations: MIGRATIONS });
    t.after(() => raw.close());
    const left = raw
      .prepare("SELECT key FROM local_settings")
      .all()
      .map((r) => String(r["key"]));
    assert.ok(left.includes("current_line"));
    assert.deepEqual(
      left.filter((k) => /^hub_|^cloud_last/.test(k)),
      [],
    );
  });

  // Fails if the upgrade loses whose the one cache was, or anything in it is not the first's.
  it("a store of before: all of it the first registration's", (t) => {
    const { paths } = new Sandbox(t);
    // As 0.4.0 left it: the steps up to the first that came after.
    const next = MIGRATIONS.findIndex((m) => m.includes("CREATE TABLE start_values"));
    assert.ok(next > 0 && next < MIGRATIONS.length - 1);
    const old = openDatabase(paths.store, { migrations: MIGRATIONS.slice(0, next) });
    old.exec(`
      INSERT INTO cloud_cache_owner (id, origin, device_id, user) VALUES (1, 'net-1', 'd1', 'corp:a');
      INSERT INTO cloud_lines (line) VALUES ('team');
      INSERT INTO cloud_outbox (message_id, line, ts) VALUES ('m1', 'team', 'x');
      INSERT INTO cloud_holds (line, prefix) VALUES ('team', 'dev');
      INSERT INTO former_lines (line, version) VALUES ('was', '3');`);
    old.close();
    const store = Store.open(paths.store, { fullfsync: false });
    t.after(() => store.close());
    const first = store.cloudLines.of("");
    assert.deepEqual(
      [first.joined(), first.selfUser(), first.ownerDevice()],
      [["team"], "corp:a", "d1"],
    );
    assert.equal(first.outbox().length, 1);
    assert.equal(store.cloudHolds.of("").all().length, 1);
    assert.equal(first.claim("net-1", "d1"), false, "still its own: nothing forgotten");
    first.clear();
    assert.equal(store.lineRemovals.formerVersion("was"), null);
  });
});
