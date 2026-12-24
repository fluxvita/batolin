import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { QueueEvent } from "@fluxvita/batolin/src/hub/relay/relay.ts";
import { A1, A2, B1, env, rig } from "./relay-rig.ts";

// A line removed (5.10 line.remove, decision 0047), in the control plane and the relay: what of
// it stays nowhere, and what a new line of the same name must not get of the old one.

type Rig = ReturnType<typeof rig>;

const BOB = [{ user: "corp:bob", devices: 1 }];
/** `line` removed by alice, who was shown her devices on it now, and `collaborators`. */
const remove = (r: Rig, line = "team", collaborators = BOB) => {
  const devices = r.cp.devicesOf(line).filter((d) => d !== "b1");
  return r.cp.inTransaction((ops) =>
    ops.removeLine("alice", { line, shown: { devices, collaborators } }),
  );
};
const send = (r: Rig, over: Record<string, unknown> = {}) => {
  const e = env(over);
  assert.deepEqual(r.relay.send(A1, e), { accepted: true });
  return e["id"] as string;
};
const kinds = (r: Rig, device: string) => r.items(device).map((i) => i.kind);
/** team again, as it was: alice's two devices on it, dev and ops registered. */
const again = (r: Rig, rules: object = { version: 1 }) => {
  r.cp.createLine("alice", { name: "team", rules: JSON.stringify(rules) });
  r.cp.setDeviceLines("a1", ["team"]);
  r.cp.setDeviceLines("a2", ["team"]);
  r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
  r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "ops" });
};
const holderOf = (r: Rig, name: string) =>
  r.control().prepare("SELECT holder FROM names WHERE line = 'team' AND name = ?").get(name)?.[
    "holder"
  ];

describe("a line removed", () => {
  // Fails if a row of the line stays in any table that names a line (but what 0047 keeps), or
  // one of another line goes.
  it("nothing of it stays, another line whole", (t) => {
    const r = rig(t);
    r.cp.createLine("alice", { name: "side", rules: '{"version": 1}' });
    r.cp.setDeviceLines("a1", ["team", "side"]);
    r.cp.setDeviceLines("a2", ["team", "side"]);
    r.cp.nameRegister(A1, { line: "side", kind: "seat", name: "dev" });
    r.cp.nameRegister(A2, { line: "side", kind: "seat", name: "ops" });
    r.cp.nameHold(A2, { line: "team", prefix: "wild-", max_names: 3 });
    r.control()
      .prepare(
        `INSERT INTO invites (id, code_hash, line, inviter, prefix, proposal_id, created, expires, state)
         VALUES ('i', 'h', 'team', 'alice', 'x', 'p', 0, 1, 'open')`,
      )
      .run();
    send(r);
    const kept = send(r, { line: "side" });
    const rows = (db: ReturnType<Rig["db"]>, line: string) =>
      Object.fromEntries(
        (
          db
            .prepare(
              `SELECT m.name AS "table" FROM sqlite_schema m JOIN pragma_table_info(m.name) c
               WHERE m.type = 'table' AND c.name = 'line' ORDER BY m.name`,
            )
            .all() as { table: string }[]
        ).map(({ table }) => [
          table,
          Number(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE line = ?`).get(line)?.["n"]),
        ]),
      );
    const side = [rows(r.control(), "side"), rows(r.db(), "side")];
    const before = rows(r.control(), "team");
    for (const table of [
      "names",
      "name_holds",
      "device_lines",
      "collaborators",
      "invites",
      "line_rules",
    ]) {
      assert.ok((before[table] ?? 0) > 0, `${table} has rows of it before`);
    }
    remove(r);
    const left = Object.entries({ ...rows(r.control(), "team") }).filter(([, n]) => n > 0);
    assert.deepEqual(
      left.map(([table]) => table),
      ["name_holders", "removed_lines"],
    );
    assert.equal(r.control().prepare("SELECT 1 FROM lines WHERE name = 'team'").get(), undefined);
    assert.deepEqual(rows(r.db(), "team")["item_seats"], 0);
    assert.deepEqual([rows(r.control(), "side"), rows(r.db(), "side")], side);
    assert.equal(
      r.db().prepare("SELECT message_id FROM items WHERE line = 'side'").get()?.["message_id"],
      kept,
    );
  });

  // Fails if the text of a message stays (one pushed already too), the sender of one never
  // pushed is not told, or that of one pushed is.
  it("its messages go, text and all; the sender of one never pushed is told", (t) => {
    const r = rig(t);
    const a2 = r.relay.connect("a2", null, { push() {}, end() {} });
    r.relay.ready(a2);
    send(r, { body: "pushed text" });
    r.relay.disconnect(a2);
    const waiting = send(r, { body: "waiting text" });
    assert.equal(r.relay.queuedOn("team"), 2);
    remove(r);
    assert.equal(r.relay.queuedOn("team"), 0);
    assert.deepEqual(kinds(r, "a2"), []);
    assert.deepEqual(r.items("a1"), [
      { seq: 1, kind: "rejected", seat: "ops", reason: "unregistered" },
    ]);
    const told = r.db().prepare("SELECT message_id FROM items WHERE device = 'a1'").get();
    assert.equal(told?.["message_id"], waiting);
    assert.ok(!JSON.stringify(r.db().prepare("SELECT * FROM items").all()).includes("text"));
  });

  // Fails if a hub stopped between the two databases' commits keeps the line's messages, or
  // clears another line's.
  it("stopped before the relay heard: cleared at the next start", (t) => {
    let deaf = true;
    const r = rig(
      t,
      { version: 1 },
      {
        view: (cp) =>
          deaf
            ? new Proxy(cp, {
                get(target, key) {
                  // The relay never hears of what follows: as if stopped there.
                  if (key === "onReleased" || key === "onLineRemoved") return () => () => {};
                  const v = Reflect.get(target, key) as unknown;
                  return typeof v === "function" ? v.bind(target) : v;
                },
              })
            : cp,
      },
    );
    r.cp.createLine("alice", { name: "side", rules: '{"version": 1}' });
    r.cp.setDeviceLines("a1", ["team", "side"]);
    r.cp.setDeviceLines("a2", ["team", "side"]);
    r.cp.nameRegister(A1, { line: "side", kind: "seat", name: "dev" });
    r.cp.nameRegister(A2, { line: "side", kind: "seat", name: "ops" });
    const a2 = r.relay.connect("a2", null, { push() {}, end() {} });
    r.relay.ready(a2);
    send(r, { body: "pushed" });
    r.relay.disconnect(a2);
    send(r);
    send(r, { line: "side" });
    remove(r);
    assert.equal(r.relay.queuedOn("team"), 2, "the relay did not hear");
    deaf = false;
    r.reopen();
    assert.equal(r.relay.queuedOn("team"), 0);
    assert.equal(r.relay.queuedOn("side"), 1);
    assert.deepEqual(kinds(r, "a1"), ["rejected"]);
  });
});

describe("a line made again under the name", () => {
  // Fails if its version or a name's holder number starts from the beginning: a device long
  // offline would take it for the line in its cache.
  it("version and holder numbers go on from the removed one", (t) => {
    const r = rig(t);
    const holder = Number(holderOf(r, "ops"));
    const { version } = remove(r);
    again(r);
    const now = r.control().prepare("SELECT version FROM lines WHERE name = 'team'").get();
    assert.ok(Number(now?.["version"]) > version);
    assert.equal(holderOf(r, "ops"), holder + 1);
    // And a second time.
    const second = remove(r, "team", []);
    assert.ok(second.version > version);
    again(r);
    assert.equal(holderOf(r, "ops"), holder + 2);
  });

  // Fails if a message of the old line reaches the new one: queued before, sent again with its
  // id, or a source's first message taken for a repeat of the old line's.
  it("nothing of the old line's messages on it", (t) => {
    const rules = { version: 1, sources: { ci: { publish: ["t.ci.>"] } } };
    const r = rig(t, rules);
    const withSource = () => {
      // Put there as registered: the rules cannot bind it to a1 (not a real device's identifier).
      r.control()
        .prepare(
          `INSERT INTO names (line, name, kind, device, holder, registered)
           VALUES ('team', 'ci', 'source', 'a1', 1, 'x')`,
        )
        .run();
      r.cp.subAdd(A2, { line: "team", seat: "ops", subject: "t.ci.>" });
    };
    withSource();
    const from = { kind: "source", name: "ci" };
    const source = { from, origin: "external", dedup_key: "build-1", subject: "t.ci.done" };
    const first = r.relay.send(A1, env(source));
    assert.deepEqual(first, { accepted: true });
    const e = env();
    assert.deepEqual(r.relay.send(A1, e), { accepted: true });
    remove(r);
    again(r, rules);
    withSource();
    assert.deepEqual(r.relay.send(A1, e), { accepted: true }, "answered as before");
    const got: QueueEvent[] = [];
    r.relay.ready(r.relay.connect("a2", null, { push: (x) => got.push(x), end() {} }));
    assert.deepEqual(got, []);
    assert.deepEqual(r.relay.send(A1, env(source)), { accepted: true });
    assert.equal(got.length, 1, "the source's message is no repeat");
  });
});

describe("who and what it is removed against", () => {
  const code = (fn: () => unknown) => {
    try {
      fn();
    } catch (err) {
      return (err as { code?: string }).code;
    }
    return null;
  };
  // Fails if another user removes it, or it goes while its devices or collaborators are not
  // those shown to who confirmed, or a refusal changes anything.
  it("the owner only, and only as it was shown", (t) => {
    const r = rig(t);
    const by = (user: string, devices: string[], collaborators: typeof BOB) =>
      code(() =>
        r.cp.inTransaction((ops) =>
          ops.removeLine(user, { line: "team", shown: { devices, collaborators } }),
        ),
      );
    assert.equal(by(B1.user, ["a1", "a2"], BOB), "not_allowed");
    assert.equal(by("alice", ["a1"], BOB), "lines_changed", "a device joined");
    assert.equal(by("alice", ["a1", "a2", "x"], BOB), "lines_changed", "one left");
    assert.equal(by("alice", ["a1", "a2"], []), "lines_changed", "a collaborator joined");
    const two = [{ user: "corp:bob", devices: 2 }];
    assert.equal(by("alice", ["a1", "a2"], two), "lines_changed", "one of theirs left");
    assert.deepEqual(r.cp.devicesOf("team"), ["a1", "a2", "b1"]);
    assert.equal(by("alice", ["a2", "a1"], BOB), null, "in any order");
  });

  // Fails if a device still following a seat of the line, or its status follow, is left without
  // an end, or the devices are not told their lines.
  it("follows end", (t) => {
    const r = rig(t);
    const ends: string[] = [];
    r.cp.statusFollow(
      A1,
      { line: "team", seat: "ops" },
      { status() {}, end: (reason) => ends.push(reason) },
    );
    remove(r);
    assert.deepEqual(ends, ["released"]);
  });
});
