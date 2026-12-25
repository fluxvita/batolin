// What the store keeps of several hubs (decision 0043): each registration's own, none of them
// touching another's.

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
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
    former: ["alpha-left", "beta-left"].filter((l) => store.lineRemovals.formerVersion(l) === 1),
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

  // Fails if the upgrade loses whose the one cache was, or anything in it is not the first's.
  it("a store of before: all of it the first registration's", (t) => {
    const { paths } = new Sandbox(t);
    const hubs = MIGRATIONS.findIndex((m) => m.includes("CREATE TABLE cloud_owners"));
    const old = openDatabase(paths.store, { migrations: MIGRATIONS.slice(0, hubs) });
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
