import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { prefixClash } from "@fluxvita/batolin/src/hub/control/collaborators.ts";
import { ControlError } from "@fluxvita/batolin/src/hub/control/errors.ts";
import {
  ControlPlane,
  type DeviceEvent,
  type ReleasedName,
  rulesFor,
} from "@fluxvita/batolin/src/hub/control/plane.ts";
import { FROZEN_OPS } from "@fluxvita/batolin/src/hub/device/server.ts";
import { openDatabase } from "@fluxvita/batolin/src/sqlite.ts";
import { DEFAULT_RULES } from "@fluxvita/batolin-protocol/rules.ts";
import { CONTROL_MIGRATIONS, openStores } from "../src/storage.ts";
import { checkName as rc0CheckName } from "./fixtures-rc0-check-name.ts";

// The control plane (5.0, 5.10): lines and their first rules, which lines a device takes part
// in, names and their holder numbers, revoking a device, and what the relay reads (0009).

/** A control plane on a fresh control.db: alice with devices a1, a2; bob with b1. */
function rig(t: TestContext, frameLimit?: number) {
  const dir = mkdtempSync(join(tmpdir(), "bl-control-"));
  let stores = openStores(dir);
  t.after(() => {
    stores.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const events: [string, DeviceEvent][] = [];
  const logs: string[] = [];
  /** Devices whose delivery throws (a connection layer that fails). */
  const failing = new Set<string>();
  let clock = 0;
  const make = (db: DatabaseSync) =>
    new ControlPlane({
      db,
      toDevice: (d, e) => {
        if (failing.has(d)) throw new Error(`no connection to ${d}`);
        events.push([d, e]);
      },
      // Each time asked, a second later.
      now: () => ++clock * 1000,
      log: (line) => logs.push(line),
      ...(frameLimit === undefined ? {} : { frameLimit }),
    });
  let cp = make(stores.control);
  cp.addUser("alice");
  cp.addUser("bob");
  cp.addDevice({ id: "a1", user: "alice", name: "laptop" });
  cp.addDevice({ id: "a2", user: "alice", name: "desktop" });
  cp.addDevice({ id: "b1", user: "bob", name: "bobs" });
  return {
    get cp() {
      return cp;
    },
    db: () => stores.control,
    events,
    logs,
    failing,
    /** Closes and opens control.db again, as a restart of the cloud would. */
    reopen() {
      stores.close();
      stores = openStores(dir);
      cp = make(stores.control);
    },
  };
}

const A1 = { device: "a1", user: "alice" };
const A2 = { device: "a2", user: "alice" };
const B1 = { device: "b1", user: "bob" };

/** `line` owned by alice, a1 and a2 taking part. */
/** bob a collaborator of team with the prefix bobs (6.1), his b1 on the line. */
function bobJoins(r: ReturnType<typeof rig>): void {
  r.db()
    .prepare(
      `INSERT INTO user_identities (user_id, issuer, subject, provider, email_verified, orgs, last_login)
       VALUES ('bob', 'https://idp.example.com', 'bob', 'corp', 0, '[]', 0)`,
    )
    .run();
  // Who bob is in the rules (the core's user_ids, as a login writes it).
  r.db()
    .prepare("INSERT INTO user_ids (user_id, stable, name) VALUES ('bob', 'corp:bob', NULL)")
    .run();
  r.db()
    .prepare(
      "INSERT INTO collaborators (line, user_id, prefix, added) VALUES ('team', 'bob', 'bobs', 'x')",
    )
    .run();
  r.db().prepare("INSERT INTO device_lines (device, line) VALUES ('b1', 'team')").run();
}

function team(r: ReturnType<typeof rig>, rules: object = { version: 1 }, line = "team") {
  r.cp.createLine("alice", { name: line, rules: JSON.stringify(rules) });
  r.cp.setDeviceLines("a1", [line]);
  r.cp.setDeviceLines("a2", [line]);
}

const code = (f: () => unknown): string => {
  try {
    f();
  } catch (err) {
    assert.ok(err instanceof ControlError, String(err));
    return err.code;
  }
  assert.fail("no error");
};

const version = (r: ReturnType<typeof rig>, line = "team") => r.cp.snapshot(line)?.version;
const rulesVersion = (r: ReturnType<typeof rig>, line = "team") =>
  (
    r.db().prepare("SELECT rules_version FROM lines WHERE name = ?").get(line) as {
      rules_version: string;
    }
  ).rules_version;

describe("names and their holders (5.0, 5.10 name.register)", () => {
  // Fails if registering does not give holder 1, a retry from the same device changes the
  // holder or the version, or a name registered again after it went does not count on (also on
  // another device).
  it("a retry keeps the holder; after a name goes, the next counts on", (t) => {
    const r = rig(t);
    team(r);
    const v0 = version(r);
    assert.deepEqual(r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" }), {
      holder: 1,
    });
    const v1 = version(r);
    assert.notEqual(v1, v0);
    assert.deepEqual(r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" }), {
      holder: 1,
    });
    assert.equal(version(r), v1, "a retry changes nothing");
    r.cp.nameUnregister(A1, { line: "team", kind: "seat", name: "dev" });
    assert.deepEqual(r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" }).holder, 2);
    r.cp.nameUnregister(A1, { line: "team", kind: "seat", name: "dev" });
    assert.deepEqual(r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "dev" }).holder, 3);
  });

  // Fails if a name another device holds is taken, or the holding device is named to another
  // user (only the same user is told which device, 5.0); a seat and a source share one name.
  it("taken: the device named only to the same user", (t) => {
    const r = rig(t);
    team(r);
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    try {
      r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "dev" });
      assert.fail("taken");
    } catch (err) {
      assert.ok(err instanceof ControlError);
      assert.equal(err.code, "name_taken");
      assert.equal(err.extra["device"], "laptop");
    }
    // bob, a collaborator: the owner's name is refused before it is found taken, not told whose
    // or by which device (5.10: whose the name is goes first).
    bobJoins(r);
    try {
      r.cp.nameRegister(B1, { line: "team", kind: "seat", name: "dev" });
      assert.fail("refused");
    } catch (err) {
      assert.ok(err instanceof ControlError);
      assert.equal(err.code, "not_allowed");
      assert.equal("device" in err.extra, false);
    }
    // The same name as another kind on the holding device (a source, as a later step may
    // register): taken, not given back as if it were the seat.
    r.db()
      .prepare(
        "INSERT INTO names (line, name, kind, device, holder, registered) VALUES ('team', 'feed', 'source', 'a1', 1, 'x')",
      )
      .run();
    assert.equal(
      code(() => r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "feed" })),
      "name_taken",
    );
  });

  // Fails if a name the rules do not list is registered, a source is registered (a line's first
  // rules name none, 5.10), or a malformed request is not bad_request.
  it("the rules decide; sources not yet", (t) => {
    const r = rig(t);
    team(r, { version: 1, names: ["orch", { prefix: "dev-" }] });
    assert.equal(
      code(() => r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "x" })),
      "not_allowed",
    );
    assert.equal(r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev-1" }).holder, 1);
    assert.equal(
      code(() => r.cp.nameRegister(A1, { line: "team", kind: "source", name: "orch" })),
      "not_allowed",
    );
    assert.equal(
      code(() => r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "No" })),
      "bad_request",
    );
    assert.equal(
      code(() => r.cp.nameRegister(A1, { line: "team", kind: "other" as "seat", name: "orch" })),
      "bad_request",
    );
  });

  // Fails if a line the device does not take part in, or one that does not exist, answers
  // anything but not_joined (whether it exists is not told).
  it("not_joined: not taking part, or no such line", (t) => {
    const r = rig(t);
    team(r);
    r.cp.createLine("alice", { name: "other", rules: '{"version": 1}' });
    assert.equal(
      code(() => r.cp.nameRegister(A1, { line: "other", kind: "seat", name: "dev" })),
      "not_joined",
    );
    assert.equal(
      code(() => r.cp.nameRegister(A1, { line: "nowhere", kind: "seat", name: "dev" })),
      "not_joined",
    );
    assert.equal(
      code(() => r.cp.nameUnregister(A1, { line: "nowhere", kind: "seat", name: "dev" })),
      "not_joined",
    );
  });

  // Fails if a device unregisters a name it does not hold (another's, none, another kind), or
  // a name's subscriptions outlive it.
  it("unregister: only the device's own; its subscriptions go", (t) => {
    const r = rig(t);
    team(r);
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    assert.equal(
      code(() => r.cp.nameUnregister(A2, { line: "team", kind: "seat", name: "dev" })),
      "not_owner",
    );
    assert.equal(
      code(() => r.cp.nameUnregister(A1, { line: "team", kind: "seat", name: "nobody" })),
      "not_owner",
    );
    assert.equal(
      code(() => r.cp.nameUnregister(A1, { line: "team", kind: "source", name: "dev" })),
      "not_owner",
    );
    r.db()
      .prepare(
        "INSERT INTO subscriptions (line, seat, pattern, fallback, created) VALUES ('team', 'dev', 't.a.>', 0, 'x')",
      )
      .run();
    assert.equal(r.cp.snapshot("team")?.subscriptions.length, 1);
    r.cp.nameUnregister(A1, { line: "team", kind: "seat", name: "dev" });
    assert.deepEqual(r.cp.snapshot("team")?.subscriptions, []);
    assert.deepEqual(r.cp.snapshot("team")?.names, []);
  });

  // Fails if a change to a line's names is not told to the relay (its version; the names
  // released) and to the line's devices (sync.changed with the new version).
  it("told: the relay and the line's devices", (t) => {
    const r = rig(t);
    team(r);
    const changes: [string, number][] = [];
    const released: [string, ReleasedName[]][] = [];
    // Told after the change is committed: what a listener reads is what was written.
    const inTransaction: boolean[] = [];
    r.cp.onChange((l, v) => {
      inTransaction.push(r.db().isTransaction);
      changes.push([l, r.cp.snapshot(l)?.version === v ? v : -1]);
    });
    r.cp.onReleased((l, n) => {
      inTransaction.push(r.db().isTransaction);
      released.push([l, n]);
    });
    r.events.length = 0;
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    const v = version(r) as number;
    assert.deepEqual(changes, [["team", v]]);
    assert.deepEqual(r.events, [
      ["a1", { event: "sync.changed", line: "team", version: v }],
      ["a2", { event: "sync.changed", line: "team", version: v }],
    ]);
    r.events.length = 0;
    r.cp.nameUnregister(A1, { line: "team", kind: "seat", name: "dev" });
    assert.deepEqual(released, [["team", [{ name: "dev", device: "a1", holder: 1 }]]]);
    assert.equal(version(r), v + 1, "unregistering changes the version");
    assert.deepEqual(changes, [
      ["team", v],
      ["team", v + 1],
    ]);
    assert.deepEqual(r.events, [
      ["a1", { event: "sync.changed", line: "team", version: v + 1 }],
      ["a2", { event: "sync.changed", line: "team", version: v + 1 }],
    ]);
    assert.deepEqual(inTransaction, [false, false, false], "told after COMMIT");
  });

  // Fails if a listener or a delivery that throws keeps the rest from being told, or fails the
  // caller for a change already committed (a retry would change nothing and tell no one).
  it("one that throws: the rest are told; the caller is not failed", (t) => {
    const r = rig(t);
    team(r);
    r.cp.createLine("alice", { name: "side", rules: '{"version": 1}' });
    r.cp.setDeviceLines("a1", ["team", "side"]);
    r.cp.setDeviceLines("a2", ["team", "side"]);
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "x" });
    r.cp.nameRegister(A1, { line: "side", kind: "seat", name: "y" });
    const released: [string, string[]][] = [];
    const changes: string[] = [];
    r.cp.onReleased(() => {
      throw new Error("relay boom");
    });
    r.cp.onReleased((l, n) => released.push([l, n.map((x) => x.name)]));
    r.cp.onChange(() => {
      throw new Error("change boom");
    });
    r.cp.onChange((l) => changes.push(l));
    r.failing.add("a2");
    r.events.length = 0;
    r.cp.setDeviceLines("a1", []);
    assert.deepEqual(released, [
      ["side", ["y"]],
      ["team", ["x"]],
    ]);
    assert.deepEqual(changes, ["side", "team"]);
    assert.deepEqual(r.events, [["a1", { event: "lines.changed", lines: [] }]]);
    r.failing.clear();
    r.failing.add("a1");
    r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "z" });
    assert.deepEqual(r.events.at(-1), [
      "a2",
      { event: "sync.changed", line: "team", version: version(r) },
    ]);
    r.cp.setDeviceLines("a1", ["team"]);
    assert.ok(r.logs.some((l) => l.includes("lines.changed to a1")));
    assert.ok(r.logs.some((l) => l.includes("relay boom")));
    assert.ok(r.logs.some((l) => l.includes("change boom")));
    assert.ok(r.logs.some((l) => l.includes("no connection to a2")));
  });

  // Fails if a change that fails part-way leaves any of it written.
  it("a change that fails part-way writes nothing", (t) => {
    const r = rig(t);
    team(r);
    // The version's update (the last write of a registration) fails.
    r.db().exec(
      "CREATE TRIGGER fail_bump BEFORE UPDATE ON lines BEGIN SELECT RAISE(ABORT, 'disk boom'); END",
    );
    assert.throws(
      () => r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" }),
      /disk boom/,
    );
    assert.equal(r.db().isTransaction, false);
    r.db().exec("DROP TRIGGER fail_bump");
    assert.deepEqual(r.cp.snapshot("team")?.names, []);
    assert.equal(r.db().prepare("SELECT count(*) AS n FROM name_holders").get()?.["n"], 0);
    assert.equal(r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" }).holder, 1);
  });
});

describe("lines (5.0, 5.10 line.create, device.lines)", () => {
  // Fails if invalid rules or keys this version refuses are taken, the default line is created,
  // or a name in use is told whose.
  it("created: invalid rules, default and a name in use refused", (t) => {
    const r = rig(t);
    const create = (name: string, rules: object | string) =>
      code(() =>
        r.cp.createLine("alice", {
          name,
          rules: typeof rules === "string" ? rules : JSON.stringify(rules),
        }),
      );
    // manage (4.9 not supported), grants (6.2 not defined yet), devices only at version 2.
    for (const extra of [{ manage: [] }, { grants: [] }, { devices: [] }]) {
      assert.equal(create("l", { version: 1, ...extra }), "bad_request", JSON.stringify(extra));
    }
    assert.equal(r.cp.snapshot("l"), null, "none of them created it");
    assert.equal(create("l", "{nope"), "bad_request");
    assert.equal(create("default", { version: 1 }), "not_allowed");
    r.cp.createLine("alice", {
      name: "l",
      rules: JSON.stringify({
        version: 1,
        names: ["a"],
        limits: { seat_hour: 5 },
        seats: [
          { match: ["a"], publish: { deny: ["t.x.>"] }, subscribe: { deny: [] }, limits: {} },
        ],
      }),
    });
    assert.equal(r.cp.snapshot("l")?.version, 1);
    try {
      r.cp.createLine("bob", { name: "l", rules: '{"version": 1}' });
      assert.fail("taken");
    } catch (err) {
      assert.ok(err instanceof ControlError);
      assert.equal(err.code, "line_taken");
      assert.ok(!err.message.includes("alice"), err.message);
    }
  });

  // Fails if a device takes part in a line its user does not own, or leaving a line leaves its
  // names there (with their subscriptions), the relay and the remaining devices untold, or the
  // device itself not told its lines.
  it("a device's lines: only its user's; leaving one releases its names", (t) => {
    const r = rig(t);
    team(r);
    assert.equal(
      code(() => r.cp.setDeviceLines("b1", ["team"])),
      "not_allowed",
    );
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "ops" });
    const released: [string, string[]][] = [];
    r.cp.onReleased((l, n) => released.push([l, n.map((x) => x.name)]));
    const before = version(r) as number;
    r.events.length = 0;
    r.cp.setDeviceLines("a1", []);
    assert.deepEqual(released, [["team", ["dev", "ops"]]]);
    assert.deepEqual(r.cp.snapshot("team")?.names, []);
    assert.equal(version(r), before + 1);
    assert.deepEqual(r.cp.devicesOf("team"), ["a2"]);
    assert.deepEqual(r.events, [
      ["a2", { event: "sync.changed", line: "team", version: before + 1 }],
      ["a1", { event: "lines.changed", lines: [] }],
    ]);
    assert.equal(
      code(() => r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" })),
      "not_joined",
    );
    r.events.length = 0;
    r.cp.setDeviceLines("a2", ["team"]);
    assert.deepEqual(r.events, [], "the same lines: nothing to tell");
  });
});

describe("users and devices", () => {
  // Fails if a device recorded for one user is taken as another's, a revoked one is recorded
  // again, or recording the same one again for its user fails.
  it("a device stays its user's; a revoked one is not recorded again", (t) => {
    const r = rig(t);
    r.cp.addDevice({ id: "a1", user: "alice", name: "laptop" });
    assert.equal(
      code(() => r.cp.addDevice({ id: "a1", user: "bob", name: "laptop" })),
      "not_allowed",
    );
    const owner = r.db().prepare("SELECT user FROM devices WHERE id = 'a1'").get();
    assert.equal(owner?.["user"], "alice");
    r.cp.revokeDevice("a2");
    assert.equal(
      code(() => r.cp.addDevice({ id: "a2", user: "alice", name: "desktop" })),
      "not_allowed",
    );
    assert.equal(
      code(() => r.cp.createLine("carol", { name: "l", rules: '{"version": 1}' })),
      "not_found",
    );
  });
});

describe("a revoked device (5.10 设备被吊销之后)", () => {
  // Fails if a revoked device keeps its names on any line, takes part in a line, is not marked
  // revoked, or the next holder of its names does not count on.
  it("its names released everywhere; the next holder counts on", (t) => {
    const r = rig(t);
    team(r);
    r.cp.createLine("alice", { name: "side", rules: '{"version": 1}' });
    r.cp.setDeviceLines("a1", ["team", "side"]);
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    r.cp.nameRegister(A1, { line: "side", kind: "seat", name: "ops" });
    // A name on a line it no longer takes part in (none should be left; released all the same).
    r.cp.createLine("alice", { name: "old", rules: '{"version": 1}' });
    r.db()
      .prepare(
        "INSERT INTO names (line, name, kind, device, holder, registered) VALUES ('old', 'gone', 'seat', 'a1', 1, 'x')",
      )
      .run();
    const released: [string, string[]][] = [];
    r.cp.onReleased((l, n) => released.push([l, n.map((x) => x.name)]));
    const told: string[] = [];
    r.cp.onRevoked((d) => told.push(d));
    r.cp.revokeDevice("a1");
    assert.deepEqual(told, ["a1"], "the relay is told");
    assert.deepEqual(released.sort(), [
      ["old", ["gone"]],
      ["side", ["ops"]],
      ["team", ["dev"]],
    ]);
    assert.deepEqual(r.cp.linesOf("a1"), []);
    assert.deepEqual(r.cp.devicesOf("team"), ["a2"]);
    const revoked = r.db().prepare("SELECT revoked_at FROM devices WHERE id = 'a1'").get() as {
      revoked_at: string | null;
    };
    assert.notEqual(revoked.revoked_at, null);
    r.cp.revokeDevice("a1");
    const again = r.db().prepare("SELECT revoked_at FROM devices WHERE id = 'a1'").get();
    assert.equal(again?.["revoked_at"], revoked.revoked_at, "revoked once: the first time kept");
    assert.equal(r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "dev" }).holder, 2);
    assert.equal(
      code(() => r.cp.setDeviceLines("a1", ["team"])),
      "not_allowed",
      "not again",
    );
  });
});

describe("kept by control.db", () => {
  // Fails if a restart loses names, holder counters, rules or versions.
  it("names, holders, rules and versions after a restart", (t) => {
    const r = rig(t);
    team(r, { version: 1, names: ["dev"] });
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    r.cp.nameUnregister(A1, { line: "team", kind: "seat", name: "dev" });
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    const before = r.cp.snapshot("team");
    r.reopen();
    assert.deepEqual(r.cp.snapshot("team"), before);
    assert.equal(before?.names[0]?.holder, 2);
    assert.deepEqual(before?.rules.names, [{ exact: "dev" }]);
    assert.equal(before?.rules_text, JSON.stringify({ version: 1, names: ["dev"] }));
    r.cp.nameUnregister(A1, { line: "team", kind: "seat", name: "dev" });
    assert.equal(r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" }).holder, 3);
  });
});

describe("subscriptions (5.10 sub.add, sub.remove)", () => {
  // Fails if a device subscribes or unsubscribes a seat that is not its own, the rules are not
  // applied, doing it again changes the line's version, or a change is not told.
  it("only the device's own seats; the rules; again changes nothing", (t) => {
    const r = rig(t);
    team(r, { version: 1, seats: [{ match: ["dev"], subscribe: { deny: ["t.secret.>"] } }] });
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    const sub = { line: "team", seat: "dev", subject: "t.a.>" };
    assert.equal(
      code(() => r.cp.subAdd(A2, sub)),
      "not_owner",
    );
    assert.equal(
      code(() => r.cp.subAdd(A1, { ...sub, seat: "nobody" })),
      "not_owner",
    );
    // A source of the device's under that name is not a seat.
    r.db()
      .prepare(
        "INSERT INTO names (line, name, kind, device, holder, registered) VALUES ('team', 'feed', 'source', 'a1', 1, 'x')",
      )
      .run();
    assert.equal(
      code(() => r.cp.subAdd(A1, { ...sub, seat: "feed" })),
      "not_owner",
    );
    assert.equal(
      code(() => r.cp.subAdd(A1, { ...sub, subject: "t.secret.x" })),
      "not_allowed",
    );
    assert.equal(
      code(() => r.cp.subAdd(A1, { ...sub, subject: "nope" })),
      "bad_request",
    );
    const v0 = version(r) as number;
    r.events.length = 0;
    assert.deepEqual(r.cp.subAdd(A1, sub), {
      seat: "dev",
      subject: "t.a.>",
      fallback: false,
      static: false,
    });
    assert.equal(version(r), v0 + 1);
    assert.deepEqual(r.events[0], ["a1", { event: "sync.changed", line: "team", version: v0 + 1 }]);
    r.cp.subAdd(A1, sub);
    assert.equal(version(r), v0 + 1, "again: nothing changes");
    r.cp.subAdd(A1, { ...sub, fallback: true });
    assert.equal(version(r), v0 + 2, "a new fallback replaces the old");
    assert.deepEqual(r.cp.snapshot("team")?.subscriptions, [
      { seat: "dev", subject: "t.a.>", fallback: true, static: false },
    ]);
    assert.equal(
      code(() => r.cp.subRemove(A2, sub)),
      "not_owner",
    );
    r.cp.subRemove(A1, sub);
    assert.equal(version(r), v0 + 3);
    r.cp.subRemove(A1, sub);
    assert.equal(version(r), v0 + 3, "none to remove: nothing changes");
    assert.equal(
      code(() => r.cp.subAdd(A1, { ...sub, line: "nowhere" })),
      "not_joined",
    );
  });
});

describe("static subscriptions (4.15, 5.10 sync.pull as of !223)", () => {
  // Fails if the snapshot leaves out the rules' subscriptions, does not mark them static (or
  // marks sub.add's so), lists one the rules and sub.add both have twice, or sub.add and
  // sub.remove treat a static one as the local protocol does not (4.15).
  it("given with static; sub.add reports it, another fallback and sub.remove refused", (t) => {
    const r = rig(t);
    team(r, { version: 1, names: ["dev"] });
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    r.cp.subAdd(A1, { line: "team", seat: "dev", subject: "t.b.>" });
    r.cp.subAdd(A1, { line: "team", seat: "dev", subject: "t.z.>" });
    // The rules changed (5.1) to subscribe dev to t.b.> and t.c.> statically.
    const rules = {
      version: 1,
      names: ["dev"],
      subscriptions: [
        { seat: "dev", subject: "t.c.>" },
        { seat: "dev", subject: "t.b.>", fallback: true },
      ],
    };
    r.db().prepare("UPDATE line_rules SET text = ? WHERE line = 'team'").run(JSON.stringify(rules));
    assert.deepEqual(r.cp.snapshot("team")?.subscriptions, [
      { seat: "dev", subject: "t.b.>", fallback: true, static: true },
      { seat: "dev", subject: "t.c.>", fallback: false, static: true },
      { seat: "dev", subject: "t.z.>", fallback: false, static: false },
    ]);
    const sub = { line: "team", seat: "dev", subject: "t.c.>" };
    const v0 = version(r);
    assert.deepEqual(r.cp.subAdd(A1, sub), {
      seat: "dev",
      subject: "t.c.>",
      fallback: false,
      static: true,
    });
    assert.equal(version(r), v0, "nothing added");
    assert.equal(
      code(() => r.cp.subAdd(A1, { ...sub, fallback: true })),
      "not_allowed",
    );
    assert.equal(
      code(() => r.cp.subRemove(A1, sub)),
      "not_allowed",
    );
    const pulled = r.cp.syncPull(A1, { lines: ["team"] });
    const subs = (pulled.snapshots[0] as { subscriptions: unknown[] }).subscriptions;
    assert.equal(subs.length, 3, "given to the device as they are");
  });
});

describe("sync.pull (5.10)", () => {
  // Fails if a pull shows another user's subscriptions, or their names with their device (6.2:
  // the owner sees every name, a device only its user's devices), leaves out the rules as
  // written, or pulls a line the device does not take part in.
  it("what the user sees: its own names and subscriptions, the rules", (t) => {
    const r = rig(t);
    const rules = { version: 1, names: ["dev", "ops", "bobs"] };
    team(r, rules);
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "ops" });
    r.cp.subAdd(A1, { line: "team", seat: "dev", subject: "t.a.>" });
    // bob's device on the line, as a collaborator will be (6.1), with a name and a subscription.
    bobJoins(r);
    r.cp.nameRegister(B1, { line: "team", kind: "seat", name: "bobs" });
    r.cp.subAdd(B1, { line: "team", seat: "bobs", subject: "t.b.>" });
    const pulled = r.cp.syncPull(A1);
    assert.equal(pulled.next, undefined);
    assert.deepEqual(pulled.snapshots, [
      {
        line: "team",
        version: version(r),
        // Users here have no identity: their stable identifier falls back to their id.
        view: "owner",
        owner: "alice",
        rules_version: rulesVersion(r),
        retention_days: 14,
        title: null,
        about: null,
        described: null,
        // A line with collaborators: its rules at version 3 (4.15).
        rules: { ...rules, version: 3 },
        collaborators: [{ user: "corp:bob", name: null, prefix: "bobs" }],
        // No prefix held on the line (5.10 name.hold).
        holds: [],
        names: [
          { kind: "seat", name: "bobs", device: null, holder: 1, user: "corp:bob" },
          { kind: "seat", name: "dev", device: "a1", holder: 1, user: "alice" },
          { kind: "seat", name: "ops", device: "a2", holder: 1, user: "alice" },
        ],
        subscriptions: [{ seat: "dev", subject: "t.a.>", fallback: false, static: false }],
      },
    ]);
    const bobs = r.cp.syncPull(B1).snapshots[0];
    assert.deepEqual(
      bobs?.names.map((n) => n.name),
      ["bobs"],
    );
    r.cp.createLine("alice", { name: "side", rules: '{"version": 1}' });
    assert.equal(
      code(() => r.cp.syncPull(A1, { lines: ["side"] })),
      "not_joined",
    );
    assert.equal(
      code(() => r.cp.syncPull(A1, { lines: ["nowhere"] })),
      "not_joined",
    );
  });

  /** team with `n` names of a1's, `dev0`…, each with a subscription. */
  function many(t: TestContext, n: number, frameLimit: number) {
    const r = rig(t, frameLimit);
    team(r);
    for (let i = 0; i < n; i++) {
      r.cp.nameRegister(A1, { line: "team", kind: "seat", name: `dev${i}` });
      r.cp.subAdd(A1, { line: "team", seat: `dev${i}`, subject: `t.d${i}.>` });
    }
    r.cp.createLine("alice", { name: "side", rules: '{"version": 1}' });
    r.cp.setDeviceLines("a1", ["team", "side"]);
    return r;
  }

  // Fails if a pull too big for one frame is not paged under it, or the pages do not add up to
  // the whole (each line's rules and retention once, its names and subscriptions in order, the
  // other line after it).
  it("paged under the frame: the pages add up to the whole", (t) => {
    const whole = many(t, 60, 4 * 1024 * 1024).cp.syncPull(A1).snapshots;
    const limit = 3000;
    const r = many(t, 60, limit);
    const parts: ReturnType<typeof r.cp.syncPull>["snapshots"] = [];
    let next: string | undefined;
    let pages = 0;
    do {
      const page = r.cp.syncPull(A1, next === undefined ? {} : { next });
      assert.ok(JSON.stringify(page).length < limit, "under the frame");
      parts.push(...page.snapshots);
      next = page.next;
      pages++;
    } while (next !== undefined);
    assert.ok(pages > 2, `paged: ${pages}`);
    // Put back together: one entry per line, rules from its first part.
    const joined = new Map<string, (typeof parts)[number]>();
    for (const p of parts) {
      const had = joined.get(p.line);
      if (had === undefined) {
        joined.set(p.line, { ...p, names: [...p.names], subscriptions: [...p.subscriptions] });
        continue;
      }
      assert.equal("rules" in p, false, "rules only in a line's first part");
      assert.equal("retention_days" in p, false, "retention_days only in a line's first part");
      assert.equal("rules_version" in p, false, "rules_version only in a line's first part");
      assert.equal(p.version, had.version);
      had.names.push(...p.names);
      had.subscriptions.push(...p.subscriptions);
    }
    // Each rig made its own rules versions (random): compared apart from them.
    const bare = (s: (typeof parts)[number]) => {
      assert.equal(typeof s.rules_version, "string");
      const { rules_version: _, ...rest } = s;
      return rest;
    };
    assert.deepEqual([...joined.values()].map(bare), whole.map(bare));
  });

  // Fails if a change between pages is not snapshot_changed, a line left between pages is
  // pulled on, or a next not given by the cloud is taken.
  it("a change between pages: snapshot_changed; a made-up next: bad_request", (t) => {
    const r = many(t, 60, 3000);
    const first = r.cp.syncPull(A1);
    assert.ok(first.next);
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "late" });
    assert.equal(
      code(() => r.cp.syncPull(A1, { next: first.next as string })),
      "snapshot_changed",
    );
    assert.equal(
      code(() => r.cp.syncPull(A1, { next: "bm9wZQ" })),
      "bad_request",
    );
    // Left a line of the pull between pages: not_joined, not the rest of it.
    const again = r.cp.syncPull(A1);
    r.cp.setDeviceLines("a1", ["team"]);
    assert.equal(
      code(() => r.cp.syncPull(A1, { next: again.next as string })),
      "not_joined",
    );
    const shaped = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    for (const bad of [
      { lines: 1 },
      { lines: [["team", 1]], at: [0] },
      { lines: [], at: [-1, 0] },
    ]) {
      assert.equal(
        code(() => r.cp.syncPull(A1, { next: shaped(bad) })),
        "bad_request",
      );
    }
  });
});

describe("seat status (5.10 status.report, status.get, status.follow; 5.5)", () => {
  const report = (over: Record<string, unknown> = {}) => ({
    line: "team",
    seat: "dev",
    state: "working",
    since: "2026-12-05T10:00:00.000Z",
    instance: "1.7",
    waiting_for: null,
    capabilities: { push: ["now", "turn"], take: ["passive"], confirms: false },
    ...over,
  });
  // As alice's devices are given it: dev is held by her a1, named laptop (5.10 device_name).
  const reported = {
    line: "team",
    seat: "dev",
    state: "working",
    since: "2026-12-05T10:00:00.000Z",
    instance: "1.7",
    waiting_for: null,
    capabilities: { push: ["now", "turn"], take: ["passive"], confirms: false },
    device_name: "laptop",
  };
  const unknown = (since: string | null = null) => ({
    line: "team",
    seat: "dev",
    state: "unknown",
    since,
    instance: null,
    waiting_for: null,
    capabilities: null,
    device_name: "laptop",
  });

  /** team with a1's seat dev, and bob's b1 on the line holding bobs. */
  function seated(t: TestContext) {
    const r = rig(t);
    team(r, { version: 1, names: ["dev", "bobs"] });
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    bobJoins(r);
    r.cp.nameRegister(B1, { line: "team", kind: "seat", name: "bobs" });
    return r;
  }

  // Fails if a device reports a seat not its own, a field outside 4.7 is taken, a seat nothing
  // was reported for is not unknown, or another user's seat (or none) is shown to someone not
  // the owner (6.2: the owner sees them all).
  it("reported by its device; seen by its user and the owner", (t) => {
    const r = seated(t);
    const at = { line: "team", seat: "dev" };
    assert.deepEqual(r.cp.statusGet(A2, at), unknown());
    assert.equal(
      code(() => r.cp.statusReport(A2, report())),
      "not_owner",
    );
    for (const bad of [
      { state: "busy" },
      { state: undefined },
      { since: "yesterday" },
      { since: "2026-12-05" },
      { since: "2026-13-45T10:00:00Z" },
      { since: 5 },
      { instance: 7 },
      { waiting_for: false },
      { capabilities: [] },
      { capabilities: "push" },
      { capabilities: { push: ["now"], take: [] } },
      { capabilities: { push: ["hold"], take: [], confirms: true } },
      { capabilities: { push: ["now", "now"], take: [], confirms: true } },
      { capabilities: { push: ["now"], take: "passive", confirms: true } },
      { instance: "x.1" },
      { instance: "0.1" },
      { waiting_for: "w".repeat(257) },
      { waiting_for: "é".repeat(129) },
      { waiting_for: "approval\u001b[2J" },
      { waiting_for: "a\u0085b" },
      { since: "2026-12-05T10:00:00.0000Z" },
      { since: `2026-12-05T10:00:00.${"1".repeat(4_000)}Z` },
      { since: "2026-12-05T10:00:00+08:00" },
      { since: "2026-02-30T10:00:00Z" },
      { since: "2026-12-05T24:00:00Z" },
      { instance: `1.${"9".repeat(4_000)}` },
      { instance: "1.07" },
      { instance: "99999999999999999.1" },
      { line: 1 },
      { seat: 1 },
    ]) {
      assert.equal(
        code(() => r.cp.statusReport(A1, report(bad))),
        "bad_request",
        JSON.stringify(bad),
      );
    }
    assert.equal(
      code(() => r.cp.statusReport(A1, report({ line: "nowhere" }))),
      "not_joined",
    );
    assert.equal(
      r.cp.statusReport(
        A1,
        report({
          extra: "dropped",
          // Only the control plane marks a status lost (5.5): a device's is dropped.
          lost: true,
          capabilities: { push: ["now", "turn"], take: ["passive"], confirms: false, more: 1 },
        }),
      ),
      null,
    );
    assert.deepEqual(r.cp.statusGet(A2, at), reported);
    assert.deepEqual(r.cp.statusGet(A1, at), reported);
    r.cp.statusReport(A1, report({ instance: undefined, capabilities: undefined }));
    assert.deepEqual(r.cp.statusGet(A2, at), { ...reported, instance: null, capabilities: null });
    // At the bounds: 256 bytes of waiting_for (128 two-byte characters), milliseconds, seq 0.
    r.cp.statusReport(
      A1,
      report({ waiting_for: "é".repeat(128), since: "2026-12-05T10:00:00.123Z", instance: "1.0" }),
    );
    assert.equal(r.cp.statusGet(A2, at).waiting_for, "é".repeat(128));
    assert.equal(
      code(() => r.cp.statusGet(B1, at)),
      "not_found",
      "another user's seat",
    );
    // The owner sees every seat of the line (6.2), bob's too.
    assert.equal(r.cp.statusGet(A1, { line: "team", seat: "bobs" }).state, "unknown");
    assert.equal(
      code(() => r.cp.statusGet(A1, { line: "team", seat: "nobody" })),
      "not_found",
    );
    assert.equal(
      code(() => r.cp.statusGet(A1, { line: "nowhere", seat: "dev" })),
      "not_joined",
    );
    assert.equal(
      code(() => r.cp.statusFollow(B1, at, { status() {}, end() {} })),
      "not_found",
    );
  });

  // Fails if the holding device's name is given to another user's device (6.2, a boundary: the
  // owner sees bob's seat, not which device holds it) or not given to the user's own.
  it("device_name: for the user's own devices only", (t) => {
    const r = seated(t);
    const bobs = { line: "team", seat: "bobs" };
    assert.equal("device_name" in r.cp.statusGet(A1, bobs), false, "alice sees bob's seat");
    assert.equal(r.cp.statusGet(B1, bobs).device_name, "bobs", "bob's own");
    const seen: object[] = [];
    const f = r.cp.statusFollow(A2, bobs, { status: (s) => seen.push(s), end() {} });
    assert.equal("device_name" in f.status, false);
    r.cp.statusReport(B1, { ...report(), seat: "bobs", instance: "1.1" });
    assert.equal(seen.length, 1);
    assert.equal("device_name" in (seen[0] as object), false, "nor in what follows");
    f.close();
  });

  // Fails if status.list misses a name of another device the caller's user sees, gives one of
  // the caller's own device or one the user does not see (a collaborator's view, 6.2), gives a
  // source anything but its name and unknown, gives device_name for another user's device, or
  // takes a line the device does not take part in.
  it("status.list: the names of other devices the user sees", (t) => {
    const r = rig(t);
    // A third device of alice's, its identifier as 5.10 has them, the source hook bound to it.
    const HOOK = `${"H".repeat(42)}1`;
    r.cp.addDevice({ id: HOOK, user: "alice", name: "hookbox" });
    team(r, {
      version: 2,
      names: ["dev", "bobs", "ops"],
      sources: { hook: { publish: ["t.hook.>"] } },
      devices: [{ match: ["hook"], device: HOOK }],
    });
    r.cp.setDeviceLines(HOOK, ["team"]);
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    bobJoins(r);
    r.cp.nameRegister(B1, { line: "team", kind: "seat", name: "bobs" });
    r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "ops" });
    const hookbox = { device: HOOK, user: "alice", rulesVersions: [1, 2] };
    r.cp.nameRegister(hookbox, { line: "team", kind: "source", name: "hook" });
    r.cp.statusReport(A1, report());
    const byName = (l: readonly { seat: string }[]) =>
      [...l].sort((a, b) => (a.seat < b.seat ? -1 : 1));
    // a2 sees bob's bobs (no device named: another user's), a1's dev, hookbox's hook.
    assert.deepEqual(byName(r.cp.statusList(A2, { line: "team" })), [
      {
        line: "team",
        seat: "bobs",
        state: "unknown",
        since: null,
        instance: null,
        waiting_for: null,
        capabilities: null,
      },
      reported,
      { line: "team", seat: "hook", state: "unknown" },
    ]);
    // a1 sees a2's ops (named desktop), not its own dev.
    assert.deepEqual(
      byName(r.cp.statusList(A1, { line: "team" })).map((s) => [
        s.seat,
        (s as { device_name?: string }).device_name,
      ]),
      [
        ["bobs", undefined],
        ["hook", undefined],
        ["ops", "desktop"],
      ],
    );
    // bob, a collaborator to whom nothing is opened, sees none of alice's; b1 is his only device.
    assert.deepEqual(r.cp.statusList(B1, { line: "team" }), []);
    assert.equal(
      code(() => r.cp.statusList(A1, { line: "nowhere" })),
      "not_joined",
    );
    assert.equal(
      code(() => r.cp.statusList(A1, { line: "no such/line" })),
      "bad_request",
    );
  });

  // Fails if a follow does not start with the current status, misses a change, is told one
  // that changed nothing, is told after it was closed, or a device found lost leaves its seats
  // as they were (5.5).
  it("followed: the current status, then each change; lost makes it unknown", (t) => {
    const r = seated(t);
    const seen: unknown[] = [];
    const followed = r.cp.statusFollow(
      A2,
      { line: "team", seat: "dev" },
      { status: (s) => seen.push(s), end: (why) => seen.push(why) },
    );
    assert.deepEqual(followed.status, unknown());
    r.cp.statusReport(A1, report());
    r.cp.statusReport(A1, report());
    r.cp.statusReport(A1, report({ state: "idle" }));
    assert.deepEqual(seen, [reported, { ...reported, state: "idle" }]);
    seen.length = 0;
    r.cp.deviceLost("a1");
    assert.equal(seen.length, 1);
    const lost = seen[0] as { state: string; since: string };
    // Marked lost: the control plane's own unknown (5.5), not one the device reported.
    assert.deepEqual(lost, { ...unknown(lost.since), lost: true });
    assert.ok(lost.since !== null && !Number.isNaN(Date.parse(lost.since)));
    assert.deepEqual(r.cp.statusGet(A2, { line: "team", seat: "dev" }), lost);
    r.cp.deviceLost("b1");
    assert.equal(seen.length, 1, "another device's seats: nothing here");
    followed.close();
    r.cp.statusReport(A1, report());
    assert.equal(seen.length, 1, "closed: told nothing more");
    // Reported again by its device: lost goes with the unknown.
    assert.deepEqual(r.cp.statusGet(A2, { line: "team", seat: "dev" }), reported);
  });

  // Fails if a follow goes on after its seat was released (without telling it unknown first)
  // or after the following device left the line or was revoked (each with its reason), or a
  // follower that throws keeps the others from being told.
  it("ends: the seat released, or the follower gone from the line", (t) => {
    const r = seated(t);
    const follow = (c: typeof A1) => {
      const seen: unknown[] = [];
      r.cp.statusFollow(
        c,
        { line: "team", seat: "dev" },
        { status: (s) => seen.push(s.state), end: (why) => seen.push(why) },
      );
      return seen;
    };
    r.cp.statusFollow(
      A2,
      { line: "team", seat: "dev" },
      {
        status() {
          throw new Error("follow boom");
        },
        end() {
          throw new Error("end boom");
        },
      },
    );
    const byA2 = follow(A2);
    const byA1 = follow(A1);
    // Another line more: the follow on team goes on.
    r.cp.createLine("alice", { name: "side", rules: '{"version": 1}' });
    r.cp.setDeviceLines("a2", ["team", "side"]);
    r.cp.statusReport(A1, report());
    r.cp.setDeviceLines("a2", ["side"]);
    assert.deepEqual(byA2, ["working", "not_joined"]);
    r.cp.statusReport(A1, report({ state: "idle" }));
    assert.deepEqual(byA2, ["working", "not_joined"], "ended: told nothing more");
    r.cp.nameUnregister(A1, { line: "team", kind: "seat", name: "dev" });
    assert.deepEqual(byA1, ["working", "idle", "unknown", "released"]);
    assert.ok(r.logs.some((l) => l.includes("follow boom")));
    // Registered again: nothing of the old status is left.
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    assert.deepEqual(r.cp.statusGet(A1, { line: "team", seat: "dev" }), unknown());
    r.cp.setDeviceLines("a2", ["team"]);
    const again = follow(A2);
    r.cp.revokeDevice("a2");
    assert.deepEqual(again, ["revoked"]);
  });

  // Fails if a report whose instance is of another holder of the seat than the current one is
  // taken (an earlier holder's report arriving late would speak for the new one, 5.10).
  it("the instance of the current holder only", (t) => {
    const r = seated(t);
    const at = { line: "team", seat: "dev" };
    assert.equal(
      code(() => r.cp.statusReport(A1, report({ instance: "2.1" }))),
      "bad_request",
    );
    r.cp.statusReport(A1, report());
    r.cp.nameUnregister(A1, { line: "team", kind: "seat", name: "dev" });
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    assert.equal(
      code(() => r.cp.statusReport(A1, report({ instance: "1.7" }))),
      "bad_request",
      "registered again: the old holder's instance is refused",
    );
    r.cp.statusReport(A1, report({ instance: "2.1" }));
    assert.equal(r.cp.statusGet(A2, at).instance, "2.1");
    r.cp.statusReport(A1, report({ instance: null }));
    assert.equal(r.cp.statusGet(A2, at).instance, null, "no instance: nothing to compare");
  });

  // Fails if a status outlives a restart of the cloud (5.10: in memory only).
  it("not kept: unknown after a restart", (t) => {
    const r = seated(t);
    r.cp.statusReport(A1, report());
    r.reopen();
    assert.deepEqual(r.cp.statusGet(A2, { line: "team", seat: "dev" }), unknown());
  });
});

describe("confirmed operations in a caller's transaction (inTransaction)", () => {
  // Fails if what the operations announce (events to devices, the relay's listeners, revocation
  // listeners) goes out when the transaction is rolled back, or before it commits; or if a
  // failure under attempt() keeps what it did or announces it.
  it("announced only after the commit; nothing when rolled back", (t) => {
    const r = rig(t);
    team(r);
    r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "dev" });
    r.cp.createLine("alice", { name: "other", rules: JSON.stringify({ version: 1 }) });
    const heard: string[] = [];
    r.cp.onChange((line) => heard.push(`change:${line}`));
    r.cp.onReleased((line) => heard.push(`released:${line}`));
    r.cp.onRevoked((device) => heard.push(`revoked:${device}`));
    r.events.length = 0;
    // Rolled back as a whole: nothing changed, nothing heard.
    assert.throws(
      () =>
        r.cp.inTransaction((ops) => {
          ops.setDeviceLines("a2", ["other"]);
          ops.revokeDevice("a1");
          throw new ControlError("not_allowed", "the caller changed its mind");
        }),
      ControlError,
    );
    // Lengths, not deepEqual with []: that would narrow the arrays' types for what follows.
    assert.equal(heard.length, 0, heard.join(", "));
    assert.equal(r.events.length, 0);
    assert.deepEqual(r.cp.linesOf("a2"), ["team"]);
    const a1 = r.db().prepare("SELECT revoked_at FROM devices WHERE id = 'a1'").get() as {
      revoked_at: string | null;
    };
    assert.equal(a1.revoked_at, null);
    // Under attempt(): its part undone and silent, the rest of the transaction goes on.
    let during: string[] = [];
    r.cp.inTransaction((ops) => {
      assert.throws(() =>
        ops.attempt(() => {
          ops.setDeviceLines("a2", ["other"]);
          throw new ControlError("not_allowed", "this part fails");
        }),
      );
      ops.revokeDevice("a1");
      during = [...heard];
    });
    assert.deepEqual(during, [], "nothing heard before the commit");
    assert.deepEqual(r.cp.linesOf("a2"), ["team"], "the attempt undone");
    assert.deepEqual(heard, ["revoked:a1"], "only what committed is heard");
    assert.ok(!r.events.some(([d, e]) => d === "a2" && e.event === "lines.changed"));
    // A committed change is announced.
    r.cp.inTransaction((ops) => ops.setDeviceLines("a2", ["other"]));
    assert.ok(heard.includes("released:team") && heard.includes("change:team"));
    assert.ok(r.events.some(([d, e]) => d === "a2" && e.event === "lines.changed"));
  });

  // Fails if, when SQLite has rolled the whole transaction back itself (a full disk), the
  // savepoint's undo throws "no such savepoint" over the error that caused it.
  it("attempt(): the original error when the transaction is already gone", (t) => {
    const r = rig(t);
    assert.throws(
      () =>
        r.cp.inTransaction((ops) =>
          ops.attempt(() => {
            r.db().exec("ROLLBACK"); // as SQLite does on SQLITE_FULL or an I/O error
            throw new Error("database or disk is full");
          }),
        ),
      /database or disk is full/,
    );
    assert.equal(r.db().isTransaction, false);
  });

  // Fails if a public method called inside a caller's transaction rolls back the caller's work
  // instead of refusing to nest.
  it("never nested: the caller's transaction is left alone", (t) => {
    const r = rig(t);
    r.cp.inTransaction(() => {
      r.db().prepare("INSERT INTO users (id, created) VALUES ('carol', 'x')").run();
      assert.throws(
        () => r.cp.createLine("alice", { name: "nested", rules: JSON.stringify({ version: 1 }) }),
        /cannot be nested/,
      );
      assert.ok(r.db().isTransaction, "still in the caller's transaction");
    });
    assert.ok(r.db().prepare("SELECT 1 FROM users WHERE id = 'carol'").get(), "committed");
    assert.equal(r.db().prepare("SELECT 1 FROM lines WHERE name = 'nested'").get(), undefined);
  });
});

describe("rules given to the control plane, names bound to devices (5.10, 4.15 devices)", () => {
  /** Device identifiers as 5.10 has them (43 base64url characters): alice's K1, K2; bob's KB. */
  const K1 = `${"K".repeat(42)}1`;
  const K2 = `${"K".repeat(42)}2`;
  const KB = `${"K".repeat(42)}b`;
  const C1 = { device: K1, user: "alice", rulesVersions: [1, 2] };
  const C2 = { device: K2, user: "alice", rulesVersions: [1, 2] };

  function bound(t: TestContext, rules: object) {
    const r = rig(t);
    r.cp.addDevice({ id: K1, user: "alice", name: "laptop-k" });
    r.cp.addDevice({ id: K2, user: "alice", name: "desktop-k" });
    r.cp.addDevice({ id: KB, user: "bob", name: "bobs-k" });
    r.cp.createLine("alice", { name: "team", rules: JSON.stringify(rules) });
    r.cp.setDeviceLines(K1, ["team"]);
    r.cp.setDeviceLines(K2, ["team"]);
    return r;
  }

  const error = (f: () => unknown): ControlError => {
    try {
      f();
    } catch (err) {
      assert.ok(err instanceof ControlError, String(err));
      return err;
    }
    assert.fail("no error");
  };

  // Fails if first rules that give by name (sources, static subscriptions, allow lists, caps)
  // are still refused; a hub not bound by devices is taken; a device that is not the owner's
  // (another user's, or none) is taken or told apart; the owner's revoked device is taken or not
  // said to be revoked; or rules over 256 KiB are taken.
  it("first rules: give by name with the hub bound; only the owner's devices, not revoked", (t) => {
    const r = bound(t, { version: 1 });
    const create = (name: string, rules: object | string) =>
      error(() =>
        r.cp.createLine("alice", {
          name,
          rules: typeof rules === "string" ? rules : JSON.stringify(rules),
        }),
      );
    r.cp.createLine("alice", {
      name: "open",
      rules: JSON.stringify({
        version: 2,
        sources: { gh: { publish: ["t.gh.>"] } },
        star: { hub: "orch" },
        seats: [{ match: ["a"], publish: { allow: ["t.>"] }, caps: { "t.a.>": "passive" } }],
        subscriptions: [{ seat: "a", subject: "t.gh.x" }],
        devices: [{ device: K1, match: ["orch", "gh"] }],
      }),
    });
    assert.ok(r.cp.snapshot("open"));
    assert.notEqual(rulesVersion(r, "open"), "");
    const hub = create("l", { version: 2, star: { hub: "orch" } });
    assert.equal(hub.code, "bad_request");
    assert.match(hub.message, /\/star\/hub: .*must be bound/);
    const hubElsewhere = create("l", {
      version: 2,
      star: { hub: "orch" },
      devices: [{ device: K1, match: ["dev"] }],
    });
    assert.equal(hubElsewhere.code, "bad_request", "bound, but not the hub");
    const others = create("l", { version: 2, devices: [{ device: KB, match: ["a"] }] });
    const none = create("l", {
      version: 2,
      devices: [{ device: `${"Z".repeat(43)}`, match: ["a"] }],
    });
    assert.equal(others.code, "not_allowed");
    assert.equal(none.code, "not_allowed");
    assert.equal(others.message, none.message, "another's and none are not told apart");
    assert.match(others.message, /^\/devices\/0\/device: /);
    r.db().prepare("UPDATE devices SET revoked_at = 'x' WHERE id = ?").run(K2);
    const revoked = create("l", {
      version: 2,
      devices: [
        { device: K1, match: ["a"] },
        { device: K2, match: ["b"] },
      ],
    });
    assert.equal(revoked.code, "not_allowed");
    assert.match(revoked.message, /^\/devices\/1\/device: the device is revoked/);
    const big = { version: 1, $comment: "x".repeat(256 * 1024) };
    assert.equal(create("l", big).code, "bad_request");
    assert.equal(r.cp.snapshot("l"), null, "none of them created it");
  });

  // Fails if a name bound to one device can be registered from another (an exact name or one
  // its prefix matches), a source can be registered without being listed and bound to this
  // device (an unbound one is the inbound channels'), a seat can take a source's name, or an
  // unbound seat name is not first come, first served.
  it("name.register: a bound name only from its device; sources only bound", (t) => {
    const r = bound(t, {
      version: 2,
      sources: { gh: { publish: ["t.gh.>"] }, hook: { publish: ["t.hook.>"] } },
      star: { hub: "orch" },
      devices: [{ device: K1, match: ["orch", "gh", { prefix: "w-" }] }],
    });
    const reg = (c: typeof C1, kind: "seat" | "source", name: string) =>
      error(() => r.cp.nameRegister(c, { line: "team", kind, name }));
    assert.match(reg(C2, "seat", "orch").message, /bind the name orch to another device/);
    assert.equal(reg(C2, "seat", "w-1").code, "not_allowed");
    assert.equal(reg(C2, "source", "gh").code, "not_allowed");
    assert.match(reg(C1, "source", "hook").message, /only an inbound channel/);
    assert.match(reg(C1, "source", "other").message, /list no source other/);
    assert.match(reg(C1, "seat", "hook").message, /is a source of team, not a seat/);
    assert.equal(r.cp.nameRegister(C1, { line: "team", kind: "seat", name: "orch" }).holder, 1);
    assert.equal(r.cp.nameRegister(C1, { line: "team", kind: "seat", name: "w-1" }).holder, 1);
    assert.equal(r.cp.nameRegister(C1, { line: "team", kind: "source", name: "gh" }).holder, 1);
    assert.equal(r.cp.nameRegister(C2, { line: "team", kind: "seat", name: "dev" }).holder, 1);
  });

  // Fails if sync.pull gives devices to a device of another user (6.2: it gets a view, never the
  // owner's rules), or to one that reads
  // version 1 only (which must get the rules at version 1 instead), or leaves it out for the
  // owner's device that reads version 2; or the rules version is not in the snapshot, or
  // changes when only the names do.
  it("sync.pull: devices only to the owner's devices that read version 2; rules_version", (t) => {
    const rules = { version: 2, names: ["dev"], devices: [{ device: K1, match: ["dev"] }] };
    const r = bound(t, rules);
    r.db().prepare("INSERT INTO device_lines (device, line) VALUES (?, 'team')").run(KB);
    const first = (c: { device: string; user: string; rulesVersions?: number[] }) =>
      r.cp.syncPull(c, { lines: ["team"] }).snapshots[0] as {
        rules: Record<string, unknown>;
        rules_version: string;
      };
    assert.deepEqual(first(C1).rules, rules);
    assert.deepEqual(first({ device: K2, user: "alice", rulesVersions: [1] }).rules, {
      version: 1,
      names: ["dev"],
    });
    assert.deepEqual(first({ device: K2, user: "alice" }).rules, { version: 1, names: ["dev"] });
    assert.deepEqual(first({ device: KB, user: "bob", rulesVersions: [1, 2] }).rules, {
      version: 3,
      grants: [],
      open: [],
    });
    const rv = first(C1).rules_version;
    assert.equal(rv, rulesVersion(r));
    const v = version(r);
    r.cp.nameRegister(C1, { line: "team", kind: "seat", name: "dev" });
    assert.notEqual(version(r), v, "the line's version moves with its names");
    assert.equal(first(C1).rules_version, rv, "the rules version does not");
  });
});

// Fails if lines made before rules_version existed do not each get one of their own when
// control.db is migrated, or the migration changes a line's version.
it("migrated: each earlier line gets its own rules_version, its version kept", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-rules-version-mig-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "control.db");
  const index = CONTROL_MIGRATIONS.findIndex((m) => m.includes("ADD COLUMN rules_version"));
  assert.ok(index > 0, "the migration that adds rules_version");
  let db: DatabaseSync = openDatabase(path, { migrations: CONTROL_MIGRATIONS.slice(0, index) });
  db.prepare("INSERT INTO users (id, created) VALUES ('alice', 'x')").run();
  const lines: [string, number][] = [
    ["one", 1],
    ["two", 7],
    ["three", 42],
  ];
  for (const [name, version] of lines) {
    db.prepare("INSERT INTO lines (name, owner, version, created) VALUES (?, 'alice', ?, 'x')").run(
      name,
      version,
    );
  }
  db.close();
  db = openDatabase(path, { migrations: CONTROL_MIGRATIONS });
  t.after(() => db.close());
  const rows = db.prepare("SELECT name, version, rules_version FROM lines ORDER BY name").all() as {
    name: string;
    version: number;
    rules_version: string;
  }[];
  assert.deepEqual(
    rows.map((r) => [r.name, Number(r.version)]),
    [
      ["one", 1],
      ["three", 42],
      ["two", 7],
    ],
  );
  const versions = rows.map((r) => r.rules_version);
  assert.ok(
    versions.every((v) => v !== ""),
    "each has one",
  );
  assert.equal(new Set(versions).size, versions.length, "each its own");
});

describe("rules version 3 before the control plane keeps collaborators (4.15, 5.10)", () => {
  // Fails if a line's rules may name collaborators (grants, open) while the control plane keeps
  // none: no user they name can be a collaborator now (5.10), so none may pass; or version 3
  // itself, without them, is refused.
  it("grants and open refused; version 3 without them taken", (t) => {
    const r = rig(t);
    const create = (name: string, rules: object) =>
      code(() => r.cp.createLine("alice", { name, rules: JSON.stringify(rules) }));
    assert.equal(create("g", { version: 3, grants: [{ user: "github:1" }] }), "bad_request");
    assert.equal(
      create("o", {
        version: 3,
        open: [{ from: { match: ["orch"] }, to: { user: "github:1", match: ["x-a"] } }],
      }),
      "bad_request",
    );
    r.cp.createLine("alice", { name: "three", rules: '{"version": 3, "names": ["dev"]}' });
    assert.ok(r.cp.snapshot("three"));
  });

  // Fails if rules whose grants and open are empty, on a line without collaborators, are not
  // given at the highest version the device reads (devices kept for the owner only); or if
  // grants or open are ever taken out: rules with them, and every line with collaborators, go
  // at version 3 as they are, which a device reading only 1 and 2 refuses and keeps its cache
  // (4.15), rather than judge a collaborator's names by the owner's keys.
  it("rulesFor: lower versions only when nothing of version 3 is in use", () => {
    const text = JSON.stringify({
      version: 3,
      names: ["dev"],
      devices: [{ device: "D".repeat(43), match: ["dev"] }],
      grants: [],
      open: [],
    });
    assert.deepEqual(rulesFor(text, { owner: true, versions: [1, 2, 3] }), JSON.parse(text));
    assert.deepEqual(rulesFor(text, { owner: true, versions: [1, 2] }), {
      version: 2,
      names: ["dev"],
      devices: [{ device: "D".repeat(43), match: ["dev"] }],
    });
    assert.deepEqual(rulesFor(text, { owner: true, versions: [1] }), {
      version: 1,
      names: ["dev"],
    });
    assert.deepEqual(rulesFor(text, { owner: false, versions: [1, 2] }), {
      version: 2,
      names: ["dev"],
    });
    const granted = JSON.stringify({
      version: 3,
      names: ["dev"],
      grants: [{ user: "corp:bob" }],
      open: [],
    });
    const opened = JSON.stringify({
      version: 3,
      open: [{ from: { match: ["dev"] }, to: { user: "corp:bob", match: ["b-x"] } }],
    });
    for (const versions of [[1], [1, 2], [1, 2, 3]]) {
      assert.deepEqual(rulesFor(granted, { owner: true, versions }), JSON.parse(granted));
      assert.deepEqual(rulesFor(opened, { owner: false, versions }), JSON.parse(opened));
    }
    // A line with collaborators: version 3 whatever the text says, nothing taken out.
    const plain = JSON.stringify({ version: 1, names: ["dev"] });
    for (const versions of [[1], [1, 2]]) {
      assert.deepEqual(rulesFor(plain, { owner: true, versions, shared: true }), {
        version: 3,
        names: ["dev"],
      });
    }
  });
});

describe("name.hold: seat name prefixes held by a device (5.10, 4.8 wildcard seats)", () => {
  const hold = (prefix: string, max_names = 8) => ({ line: "team", prefix, max_names });
  const error = (f: () => unknown): ControlError => {
    try {
      f();
    } catch (err) {
      assert.ok(err instanceof ControlError, String(err));
      return err;
    }
    assert.fail("no error");
  };

  // Fails if an overlapping prefix (either way) of another device is taken, a prefix over another
  // device's registered name is taken, the same device holding it again is refused (rather than
  // max_names updated), or bad parameters pass.
  it("first come: overlaps and names of other devices are name_taken", (t) => {
    const r = rig(t);
    team(r);
    r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "qa1" });
    r.cp.nameHold(A1, hold("dev"));
    for (const p of ["devx", "de"]) {
      const e = error(() => r.cp.nameHold(A2, hold(p)));
      assert.equal(e.code, "name_taken", p);
      assert.deepEqual(e.extra, { device: "laptop" }, "the same user's: which device");
    }
    assert.equal(
      code(() => r.cp.nameHold(A1, hold("qa"))),
      "name_taken",
      "a2's qa1 under it",
    );
    r.cp.nameHold(A1, hold("dev", 4));
    assert.equal(
      (
        r.db().prepare("SELECT max_names FROM name_holds WHERE prefix = 'dev'").get() as {
          max_names: number;
        }
      ).max_names,
      4,
    );
    for (const bad of [
      hold("d"),
      hold("Dev"),
      hold("dev", 0),
      hold("dev", 257),
      hold("dev", 1.5),
    ]) {
      assert.equal(
        code(() => r.cp.nameHold(A1, bad)),
        "bad_request",
        JSON.stringify(bad),
      );
    }
    assert.equal(
      code(() => r.cp.nameHold(A1, { ...hold("ops"), line: "nowhere" })),
      "not_joined",
    );
  });

  // Fails if another device registers a seat under a held prefix, the holder cannot, or a source
  // name is held back by it.
  it("held: another device's name.register under it is name_taken", (t) => {
    const r = rig(t);
    team(r);
    r.cp.nameHold(A1, hold("dev"));
    assert.equal(
      code(() => r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "dev001" })),
      "name_taken",
    );
    assert.equal(r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev001" }).holder, 1);
    // The prefix alone is no name under it.
    assert.equal(r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "dev" }).holder, 1);
  });

  // Fails if a prefix the rules' names do not wholly cover, one matching the star's hub, or one
  // outside the caller's range (the owner's over a collaborator's prefix, a collaborator's
  // outside theirs) is held.
  it("the rules and the ranges: not_allowed", (t) => {
    const r = rig(t);
    team(r, { version: 1, names: ["dev001", { prefix: "qa" }] });
    assert.equal(
      code(() => r.cp.nameHold(A1, hold("dev"))),
      "not_allowed",
      "dev001 alone",
    );
    r.cp.nameHold(A1, hold("qa1"));
    bobJoins(r);
    assert.equal(
      code(() => r.cp.nameHold(A1, hold("bo"))),
      "not_allowed",
      "over bob's bobs",
    );
    assert.equal(
      code(() => r.cp.nameHold(B1, hold("qa2"))),
      "not_allowed",
      "outside bob's",
    );
  });

  // Fails if a name sent to under a held prefix is not registered for the holder, one past its
  // max_names is, a name under no prefix or registered already is touched, or the holds stay
  // once the device leaves the line; or name.unhold does not let it go.
  it("registerHeld; max_names; gone with the device's names; name.unhold", (t) => {
    const r = rig(t);
    team(r);
    r.cp.nameHold(A1, hold("dev", 1));
    assert.deepEqual(r.cp.registerHeld("team", "dev001"), { holder: 1 });
    const row = r.db().prepare("SELECT device FROM names WHERE name = 'dev001'").get() as {
      device: string;
    };
    assert.equal(row.device, "a1");
    const full = r.cp.registerHeld("team", "dev002");
    assert.ok(full !== null && "refused" in full && full.refused === "limit_reached");
    assert.equal(r.db().prepare("SELECT 1 FROM names WHERE name = 'dev002'").get(), undefined);
    assert.equal(r.cp.registerHeld("team", "zzz1"), null, "under no prefix");
    assert.equal(r.cp.registerHeld("team", "dev001"), null, "registered already");
    r.cp.nameUnhold(A1, { line: "team", prefix: "dev" });
    assert.equal(r.cp.registerHeld("team", "dev003"), null, "let go");
    assert.ok(r.db().prepare("SELECT 1 FROM names WHERE name = 'dev001'").get(), "its names stay");
    r.cp.nameHold(A1, hold("dev"));
    r.cp.setDeviceLines("a1", []);
    assert.equal(r.db().prepare("SELECT count(*) AS n FROM name_holds").get()?.["n"], 0);
  });
});

describe("sync.pull's holds, apart from names (5.10, compatible with devices before them)", () => {
  /**
   * Whether a device of 0.2.0-rc.0 takes a name it is given: that version's own checkName, kept
   * verbatim (fixtures-rc0-check-name.ts); a name it refuses makes it refuse the whole snapshot.
   */
  const oldCheck = (n: Record<string, unknown>) => {
    try {
      rc0CheckName(n, (why) => new Error(why));
      return true;
    } catch {
      return false;
    }
  };

  // Fails if a prefix held goes into names (a device before holds would refuse the snapshot), is
  // missing from holds, or holds give another user's device.
  it("holds in their own field; every name still one an older device takes", (t) => {
    const r = rig(t);
    team(r);
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    r.cp.nameHold(A1, { line: "team", prefix: "wk", max_names: 8 });
    assert.deepEqual(r.cp.registerHeld("team", "wk001"), { holder: 1 });
    bobJoins(r);
    const own = r.cp.syncPull(A2, { lines: ["team"] }).snapshots[0] as unknown as Record<
      string,
      unknown
    >;
    assert.deepEqual(own["holds"], [{ prefix: "wk", kind: "seat", device: "a1", user: "alice" }]);
    const names = own["names"] as Record<string, unknown>[];
    assert.ok(names.length >= 2);
    for (const n of names) assert.ok(oldCheck(n), `an older device refuses ${JSON.stringify(n)}`);
    // bob, a collaborator to whom nothing is opened, sees none of alice's holds.
    const bobs = r.cp.syncPull(B1, { lines: ["team"] }).snapshots[0] as unknown as Record<
      string,
      unknown
    >;
    assert.deepEqual(bobs["holds"], []);
  });
});

describe("name.hold's bounds (5.10; #277's review)", () => {
  const hold = (prefix: string, max_names = 8) => ({ line: "team", prefix, max_names });
  const holdsOf = (r: ReturnType<typeof rig>) =>
    (
      r.db().prepare("SELECT prefix, device FROM name_holds ORDER BY prefix").all() as {
        prefix: string;
        device: string;
      }[]
    ).map((h) => `${h.device}:${h.prefix}`);
  const version = (r: ReturnType<typeof rig>) =>
    (r.db().prepare("SELECT version FROM lines WHERE name = 'team'").get() as { version: number })
      .version;

  // Fails if a revoked device keeps a prefix it holds on a line where it has no name (the relay
  // would go on registering names for it), the line's version does not move, or a hold of a
  // device no longer on the line, or revoked, still gets names registered for it.
  it("revoked, or off the line: its holds go, nothing registered for it", (t) => {
    const r = rig(t);
    team(r);
    r.cp.nameHold(A2, hold("wk"));
    const before = version(r);
    r.cp.revokeDevice("a2");
    assert.deepEqual(holdsOf(r), [], "gone with the revocation");
    assert.ok(version(r) > before, "the line changed");
    assert.equal(r.cp.registerHeld("team", "wk001"), null);
    // A hold left behind (written as an older version might have): refused, nothing registered.
    r.db()
      .prepare(
        "INSERT INTO name_holds (line, prefix, device, max_names, held_at) VALUES ('team', 'zz', 'a2', 8, 'x')",
      )
      .run();
    // Its device off the line: the hold counts for nothing (holdOf), or is refused; either way
    // nothing is registered.
    const left = r.cp.registerHeld("team", "zz001");
    assert.ok(left === null || ("refused" in left && left.refused === "not_allowed"));
    assert.equal(r.db().prepare("SELECT 1 FROM names WHERE name = 'zz001'").get(), undefined);
  });

  // Fails if a device leaving a line where it holds only prefixes keeps them, or the line's
  // version does not move.
  it("leaving the line with holds only: they go, the version moves", (t) => {
    const r = rig(t);
    team(r);
    r.cp.nameHold(A1, hold("wk"));
    const before = version(r);
    r.cp.setDeviceLines("a1", []);
    assert.deepEqual(holdsOf(r), []);
    assert.ok(version(r) > before);
  });

  // Fails if an owner's prefix is held over an open invitation's (a collaborator to come), a
  // collaborator's prefix is invited over a held one, or a name under a hold is registered for a
  // holder whose range it is not in (another user's prefix).
  it("the ranges: open invitations, held prefixes, whose a name is", (t) => {
    const r = rig(t);
    team(r);
    r.db()
      .prepare(
        `INSERT INTO invites (id, code_hash, line, inviter, prefix, bind, proposal_id, created, expires, state)
         VALUES ('i1', 'h1', 'team', 'alice', 'qq', NULL, 'p1', 0, ?, 'open')`,
      )
      .run(Date.now() + 3_600_000);
    assert.equal(
      code(() => r.cp.nameHold(A1, hold("q"))),
      "bad_request",
      "too short anyway",
    );
    assert.equal(
      code(() => r.cp.nameHold(A1, hold("qqx"))),
      "not_allowed",
      "under the invite",
    );
    r.cp.nameHold(A1, hold("bo"));
    assert.equal(
      prefixClash(r.db(), "team", "bobs", { ...DEFAULT_RULES }, Date.now()),
      "it overlaps a prefix a device holds",
    );
    // bob a collaborator with bobs after all (written as a race might leave it): bobs1 is his,
    // never alice's hold's.
    bobJoins(r);
    const theirs = r.cp.registerHeld("team", "bobs1");
    assert.ok(theirs !== null && "refused" in theirs && theirs.refused === "not_allowed");
  });

  // Fails if a device holds more than 32 prefixes of a line, or a collaborator's prefix is judged
  // by the owner's names rather than their grants.
  it("32 a device; a collaborator's prefix by their grants", (t) => {
    const r = rig(t);
    team(r);
    for (let i = 0; i < 32; i++) r.cp.nameHold(A1, hold(`p${String(i).padStart(2, "0")}`));
    assert.equal(
      code(() => r.cp.nameHold(A1, hold("p99"))),
      "limit_reached",
    );
    r.cp.nameHold(A1, hold("p00", 4)); // the same one again: max_names updated, no new hold
    const s = rig(t);
    team(s, { version: 1, names: ["dev"] });
    bobJoins(s);
    assert.doesNotThrow(() => s.cp.nameHold(B1, hold("bobsw")), "by bob's grants");
    assert.deepEqual(holdsOf(s), ["b1:bobsw"]);
  });

  // Fails if holds are not paged item by item (a page over the frame limit, or one with no next
  // while some are left), or some are lost across the pages.
  it("paged item by item", (t) => {
    const r = rig(t, 8192);
    team(r);
    const put = r
      .db()
      .prepare(
        "INSERT INTO name_holds (line, prefix, device, max_names, held_at) VALUES ('team', ?, 'a1', 8, 'x')",
      );
    for (let i = 0; i < 300; i++) put.run(`h${String(i).padStart(3, "0")}`);
    let next: string | undefined;
    let seen = 0;
    let pages = 0;
    do {
      const page = r.cp.syncPull(A2, next === undefined ? { lines: ["team"] } : { next });
      assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 8192, `page ${pages} under the limit`);
      for (const part of page.snapshots) seen += (part.holds ?? []).length;
      next = page.next;
      pages++;
    } while (next !== undefined && pages < 100);
    assert.equal(seen, 300);
    assert.ok(pages > 1, "more than one page");
  });
});

describe("name.hold and the rules' devices and star (5.10 4.15; #277's review)", () => {
  const K1 = `${"K".repeat(42)}1`;
  const K2 = `${"K".repeat(42)}2`;
  const C1 = { device: K1, user: "alice", rulesVersions: [1, 2] };
  const C2 = { device: K2, user: "alice", rulesVersions: [1, 2] };
  function bound(t: TestContext, rules: object) {
    const r = rig(t);
    r.cp.addDevice({ id: K1, user: "alice", name: "laptop-k" });
    r.cp.addDevice({ id: K2, user: "alice", name: "desktop-k" });
    r.cp.createLine("alice", { name: "team", rules: JSON.stringify(rules) });
    r.cp.setDeviceLines(K1, ["team"]);
    r.cp.setDeviceLines(K2, ["team"]);
    return r;
  }

  // Fails if a prefix is held over a name the rules' devices bind to another device, a bound
  // device's name.register is refused for a hold over it, or a prefix over the star's hub is held.
  it("bound names and the star hub", (t) => {
    const r = bound(t, {
      version: 2,
      star: { hub: "wkhub" },
      devices: [
        { device: K1, match: ["wkhub"] },
        { device: K2, match: ["qqx"] },
      ],
    });
    assert.equal(
      code(() => r.cp.nameHold(C1, { line: "team", prefix: "wk", max_names: 8 })),
      "not_allowed",
      "the hub under it",
    );
    assert.equal(
      code(() => r.cp.nameHold(C1, { line: "team", prefix: "qq", max_names: 8 })),
      "not_allowed",
      "K2's qqx under it",
    );
    // A hold over it left behind: the binding wins.
    r.db()
      .prepare(
        `INSERT INTO name_holds (line, prefix, device, max_names, held_at) VALUES ('team', 'qq', ?, 8, 'x')`,
      )
      .run(K1);
    assert.doesNotThrow(
      () => r.cp.nameRegister(C2, { line: "team", kind: "seat", name: "qqx" }),
      "the binding wins over the hold",
    );
  });
});

describe("every path that releases names lets holds go (5.10; #277's second review)", () => {
  const hold = (prefix: string) => ({ line: "team", prefix, max_names: 8 });
  const holds = (r: ReturnType<typeof rig>) =>
    (
      r.db().prepare("SELECT prefix FROM name_holds ORDER BY prefix").all() as { prefix: string }[]
    ).map((h) => h.prefix);

  // Fails if a removed collaborator's prefix stays held (pulled by the owner, refusing the
  // owner's names under it, back as it was if they are invited again).
  it("a collaborator removed: their holds go; the owner registers under the prefix", (t) => {
    const r = rig(t);
    team(r);
    bobJoins(r);
    r.cp.nameHold(B1, hold("bobsw"));
    r.cp.inTransaction((ops) =>
      ops.removeCollaborator("alice", { line: "team", user: "corp:bob" }),
    );
    assert.deepEqual(holds(r), []);
    assert.doesNotThrow(() =>
      r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "bobswx" }),
    );
  });

  // Fails if the rules narrowed leave held a prefix they no longer allow: an owner's the names no
  // longer cover, one over the star's hub. One they still allow stays.
  it("the rules narrowed: the holds they no longer allow go", (t) => {
    const r = rig(t);
    team(r);
    r.cp.nameHold(A1, hold("wk"));
    r.cp.nameHold(A1, hold("qa"));
    const base = (
      r.db().prepare("SELECT rules_version FROM lines WHERE name = 'team'").get() as {
        rules_version: string;
      }
    ).rules_version;
    r.cp.inTransaction((ops) =>
      ops.changeRules("alice", {
        line: "team",
        base,
        rules: JSON.stringify({ version: 1, names: ["dev", { prefix: "q" }] }),
      }),
    );
    assert.deepEqual(holds(r), ["qa"], "wk no longer covered; qa still is");
  });

  // Fails if a hold whose device no longer takes part in the line (left behind) still counts:
  // names registered for it, or another device's name.register under it refused.
  it("a hold of a device off the line counts for nothing", (t) => {
    const r = rig(t);
    team(r);
    r.db()
      .prepare(
        "INSERT INTO name_holds (line, prefix, device, max_names, held_at) VALUES ('team', 'wk', 'b1', 8, 'x')",
      )
      .run();
    assert.equal(r.cp.registerHeld("team", "wk001"), null);
    assert.doesNotThrow(() => r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "wk002" }));
  });
});

describe("signals, attach and accounts across devices (5.10, 0033)", () => {
  const SIGNALS = {
    question: {
      kind: "permission",
      tool: "Bash",
      text: "rm -rf build",
      options: ["yes", "no"],
      since: "2026-12-18T10:00:00.000Z",
    },
    context: {
      state: "known",
      used_percent: 40,
      window_tokens: 200_000,
      source: "status_line",
      observed_at: "2026-12-18T10:00:00.000Z",
    },
    background: { state: "unknown", reason: "not_read" },
    quota_level: "near",
  };
  const REF = "QWxpY2VBY2NvdW50UmVmMDE";
  const ARGV = ["claude", "attach", "abc123"];

  /** team with bob, a collaborator, holding bobs on b1; bob's second device b2 on the line. */
  function seated(t: TestContext) {
    const r = rig(t);
    team(r, { version: 1, names: ["dev", "bobs"] });
    bobJoins(r);
    r.cp.nameRegister(B1, { line: "team", kind: "seat", name: "bobs" });
    r.cp.addDevice({ id: "b2", user: "bob", name: "bobs-mac" });
    r.db().prepare("INSERT INTO device_lines (device, line) VALUES ('b2', 'team')").run();
    const report = (over: Record<string, unknown> = {}) =>
      r.cp.statusReport(B1, {
        line: "team",
        seat: "bobs",
        state: "blocked",
        since: "2026-12-18T10:00:00.000Z",
        instance: "1.1",
        waiting_for: null,
        capabilities: null,
        signals: SIGNALS,
        attach_argv: ARGV,
        account_ref: REF,
        ...over,
      });
    return { r, report };
  }
  const B2 = { device: "b2", user: "bob" };
  const bobs = { line: "team", seat: "bobs" };

  // Fails if the user's own other device is not given the signals whole, the attach command and
  // the account; or another user's device (the owner seeing a collaborator's seat, 6.2) is given
  // the question's text or options, the attach command, the account or the device's name, in
  // status.get, status.list or status.follow alike; or loses the numbers and levels.
  it("whole to the user's own devices; to another user's, the question as {kind, since}", (t) => {
    const { r, report } = seated(t);
    const seen: Record<string, unknown>[] = [];
    const f = r.cp.statusFollow(A1, bobs, {
      status: (s) => seen.push(s as unknown as Record<string, unknown>),
      end() {},
    });
    report();
    const own = r.cp.statusGet(B2, bobs) as unknown as Record<string, unknown>;
    assert.deepEqual(own["signals"], SIGNALS);
    assert.deepEqual(own["attach_argv"], ARGV);
    assert.equal(own["account_ref"], REF);
    const listed = r.cp.statusList(A1, { line: "team" }).find((s) => s.seat === "bobs");
    const got = r.cp.statusGet(A1, bobs) as unknown as Record<string, unknown>;
    for (const other of [got, listed as unknown as Record<string, unknown>, seen.at(-1)]) {
      assert.ok(other !== undefined);
      const s = other["signals"] as Record<string, unknown>;
      assert.deepEqual(s["question"], { kind: "permission", since: "2026-12-18T10:00:00.000Z" });
      assert.deepEqual(s["context"], SIGNALS.context, "the numbers stay");
      assert.equal(s["quota_level"], "near");
      for (const k of ["attach_argv", "account_ref", "device_name"]) {
        assert.equal(k in other, false, k);
      }
    }
    f.close();
  });

  const SAID = {
    ...{ title: "API work", title_by: "person" },
    ...{ about: "Owns the public API.", about_by: "session" },
  };
  const saidOf = (s: object) =>
    Object.fromEntries(Object.entries(s).filter(([k]) => Object.hasOwn(SAID, k)));

  // Fails if the user's own other device is not given a seat's name and description (0057), or a
  // collaborator's is, by status.get, status.list or status.follow, or is told that they changed.
  it("a seat's name and description: the user's own devices only", (t) => {
    const { r, report } = seated(t);
    report();
    const theirs: object[] = [];
    const own: object[] = [];
    r.cp.statusFollow(A1, bobs, { status: (s) => theirs.push(s), end() {} });
    r.cp.statusFollow(B2, bobs, { status: (s) => own.push(s), end() {} });
    report(SAID);
    const list = (c: typeof B2) =>
      r.cp.statusList(c, { line: "team" }).find((s) => s.seat === "bobs") ?? {};
    for (const s of [r.cp.statusGet(B2, bobs), list(B2), own.at(-1) ?? {}]) {
      assert.deepEqual(saidOf(s), SAID);
    }
    assert.equal(theirs.length, 0, "not told of it");
    report({ ...SAID, state: "working" });
    assert.equal(theirs.length, 1);
    for (const s of [r.cp.statusGet(A1, bobs), list(A1), theirs.at(-1) ?? {}]) {
      assert.deepEqual(saidOf(s), {});
      assert.ok(!JSON.stringify(s).includes("API"), JSON.stringify(s));
    }
    report();
    assert.deepEqual(saidOf(r.cp.statusGet(B2, bobs)), {}, "taken away");
  });

  // Fails if until when a seat takes no work is given to another user (0061), by any of the three
  // ways or by being told that only that changed, though its owner did not say it is for others; if
  // it is not given to the user's own; or if one that is not right has the whole report refused.
  it("a seat that takes no work: until when, for the user's own devices only", (t) => {
    const { r, report } = seated(t);
    const theirs: object[] = [];
    r.cp.statusFollow(A1, bobs, { status: (s) => theirs.push(s), end() {} });
    const until = "2026-12-30T00:00:00.000Z";
    const list = (c: typeof B2) =>
      r.cp.statusList(c, { line: "team" }).find((s) => s.seat === "bobs") ?? {};
    const closed = (s: object) => (s as { closed?: unknown }).closed;
    report({ closed: { until, others_only: true } });
    for (const s of [r.cp.statusGet(B2, bobs), list(B2)]) {
      assert.deepEqual(closed(s), { until, others_only: true });
    }
    for (const s of [r.cp.statusGet(A1, bobs), list(A1), theirs.at(-1) ?? {}]) {
      assert.deepEqual(closed(s), { until: null, others_only: true });
      assert.ok(!JSON.stringify(s).includes(until), JSON.stringify(s));
    }
    const told = theirs.length;
    report({ closed: { until: "2026-12-30T01:00:00.000Z", others_only: true } });
    assert.equal(theirs.length, told, "not told that the time changed");
    // For others too, as its owner says.
    report({ closed: { until, others_only: true, tell: true } });
    for (const s of [r.cp.statusGet(A1, bobs), list(A1), theirs.at(-1) ?? {}]) {
      assert.deepEqual(closed(s), { until, others_only: true });
    }
    for (const wrong of [null, "x", {}, { others_only: 1 }, [until]]) {
      report({ closed: wrong });
      assert.equal(closed(r.cp.statusGet(B2, bobs)), undefined, JSON.stringify(wrong));
    }
    report({ closed: { until: "soon", others_only: false } });
    assert.deepEqual(closed(r.cp.statusGet(B2, bobs)), { until: null, others_only: false });
  });

  // Fails if one that is not right has the whole report refused, is kept, or takes the other one
  // with it; or if they go when the device does, or come back to life for the next holder.
  it("not right: only that one dropped; the device gone: they stay; released: gone", (t) => {
    const { r, report } = seated(t);
    const now = () => saidOf(r.cp.statusGet(B2, bobs));
    for (const title of ["a\nb", "", "\u200d", "x\u202ey", "a".repeat(65), 7, null]) {
      report({ ...SAID, title });
      assert.deepEqual(now(), { about: SAID.about, about_by: "session" }, JSON.stringify(title));
    }
    report({ ...SAID, about: "字".repeat(501), title_by: "root" });
    assert.deepEqual(now(), { title: SAID.title }, "who wrote it, not known");
    report(SAID);
    r.cp.deviceLost("b1");
    assert.equal(r.cp.statusGet(B2, bobs).state, "unknown");
    assert.deepEqual(now(), SAID);
    assert.deepEqual(saidOf(r.cp.statusGet(A1, bobs)), {}, "still not a collaborator's");
    assert.equal(r.cp.statusGet(A1, bobs).lost, true, "but told why it is unknown");
    r.cp.nameUnregister(B1, { line: "team", kind: "seat", name: "bobs" });
    r.cp.nameRegister(B1, { line: "team", kind: "seat", name: "bobs" });
    assert.deepEqual(now(), {});
  });

  // Fails if a follower is sent (and so told of) a change of what it is not given: a
  // collaborator's follow must stay quiet when only the question's text changed, and still get a
  // change it is given; the user's own device gets both.
  it("follow: no event for a change the follower is not given", (t) => {
    const { r, report } = seated(t);
    report();
    const theirs: unknown[] = [];
    const own: unknown[] = [];
    const f1 = r.cp.statusFollow(A1, bobs, { status: (s) => theirs.push(s), end() {} });
    const f2 = r.cp.statusFollow(B2, bobs, { status: (s) => own.push(s), end() {} });
    report({ signals: { ...SIGNALS, question: { ...SIGNALS.question, text: "rm -rf /" } } });
    assert.equal(theirs.length, 0, "only the text changed: nothing for another user");
    assert.equal(own.length, 1, "the user's own device sees it");
    report({ state: "working", signals: { ...SIGNALS, question: null } });
    assert.equal(theirs.length, 1, "a change it is given");
    f1.close();
    f2.close();
  });

  // Fails if text that is not seen as it is gets through (Trojan Source: bidirectional overrides,
  // zero-width characters, line separators, a lone surrogate), in the signals, the attach
  // command or an account's label.
  it("unseen characters refused, not only control ones", (t) => {
    const { r, report } = seated(t);
    const q = SIGNALS.question;
    for (const ch of ["\u202e", "\u200b", "\u2028", "\ud800"]) {
      assert.equal(
        code(() => report({ signals: { ...SIGNALS, question: { ...q, text: `a${ch}b` } } })),
        "bad_request",
        `text ${JSON.stringify(ch)}`,
      );
      assert.equal(
        code(() => report({ attach_argv: ["claude", `--x${ch}`] })),
        "bad_request",
        `argv ${JSON.stringify(ch)}`,
      );
      assert.equal(
        code(() =>
          r.cp.accountReport(A1, {
            account_ref: "QWxpY2VBY2NvdW50UmVmMDE",
            host: "claude-code",
            account_label: `w${ch}`,
            quota: { state: "unknown", reason: "not_read" },
          }),
        ),
        "bad_request",
        `label ${JSON.stringify(ch)}`,
      );
    }
  });

  // Fails if a report whose signals, attach command or account does not fit is taken (shown on
  // other devices' terminals: a control character, too long, too many), or a status of it is
  // kept meanwhile.
  it("what does not fit: bad_request, nothing kept", (t) => {
    const { r, report } = seated(t);
    const q = SIGNALS.question;
    for (const over of [
      { signals: { ...SIGNALS, question: { ...q, text: "a\u001b[2Jb" } } },
      { signals: { ...SIGNALS, question: { ...q, text: "x".repeat(201) } } },
      { signals: { ...SIGNALS, question: { ...q, options: Array(33).fill("o") } } },
      { signals: { ...SIGNALS, quota_level: "full" } },
      { signals: { ...SIGNALS, context: { ...SIGNALS.context, used_percent: 101 } } },
      { attach_argv: Array(17).fill("a") },
      { attach_argv: ["claude", "x".repeat(513)] },
      { attach_argv: ["claude", "a\nb"] },
      { account_ref: "short" },
    ]) {
      assert.equal(
        code(() => report(over)),
        "bad_request",
        JSON.stringify(over).slice(0, 80),
      );
    }
    assert.equal(r.cp.statusGet(B2, bobs).state, "unknown", "nothing kept");
  });

  const QUOTA = {
    state: "known",
    windows: [{ group: null, name: "five_hour", used_percent: 85, resets_at: null }],
    level: "near",
    source: "status_line",
    observed_at: "2026-12-18T10:00:00.000Z",
  };
  const account = (n: number, over: Record<string, unknown> = {}) => ({
    account_ref: `QWxpY2VBY2NvdW50UmVm${String(n).padStart(3, "0")}`,
    host: "claude-code",
    account_label: "work",
    quota: QUOTA,
    ...over,
  });

  // Fails if account.list gives the user's other devices' accounts without their device's name,
  // gives the caller's own, another user's (a collaborator's), or a revoked device's; or a
  // device may report past 32 accounts, or one that does not fit.
  it("account.report and account.list: the user's other devices only", (t) => {
    const { r } = seated(t);
    r.cp.accountReport(A1, account(1));
    r.cp.accountReport(A1, account(1, { account_label: "work (alice)" }));
    r.cp.accountReport(B1, account(2));
    assert.deepEqual(r.cp.accountList(A2), [
      { ...account(1, { account_label: "work (alice)" }), device_name: "laptop" },
    ]);
    assert.deepEqual(r.cp.accountList(A1), [], "not the caller's own");
    assert.deepEqual(
      r.cp.accountList(B2).map((a) => a.account_ref),
      [account(2).account_ref],
      "bob's: not alice's",
    );
    for (const over of [
      { account_label: "a\u0007b" },
      { account_label: "x".repeat(65) },
      { quota: { ...QUOTA, windows: [{ ...QUOTA.windows[0], used_percent: 120 }] } },
      { quota: { state: "maybe" } },
      { account_ref: 7 },
      { host: "Not A Host" },
    ]) {
      assert.equal(
        code(() => r.cp.accountReport(A1, account(3, over))),
        "bad_request",
      );
    }
    for (let n = 10; n < 41; n++) r.cp.accountReport(A1, account(n));
    assert.equal(r.cp.accountList(A2).length, 32);
    assert.equal(
      code(() => r.cp.accountReport(A1, account(99))),
      "limit_reached",
    );
    // Its next ready forgets them (it reports each again): room for new ones.
    r.cp.accountsReady(A1);
    assert.deepEqual(r.cp.accountList(A2), []);
    r.cp.accountReport(A1, account(99));
    r.cp.accountReport(A1, account(1, { account_label: "again" }));
    r.cp.revokeDevice("a1");
    assert.deepEqual(r.cp.accountList(A2), [], "a revoked device's: gone");
  });
  // Fails if accounts.changed (5.11) is not told for an account reported anew or changed, a
  // device's accounts forgotten at its sync.ready, or its device revoked; or is told for a report
  // that changed only when its quota was read (observed_at), or one that is the same.
  it("accounts.changed: on a change, forgetting, revoking; not on observed_at alone", (t) => {
    const { r } = seated(t);
    const told: string[] = [];
    r.cp.onAccountsChanged((user, device) => told.push(`${user}/${device}`));
    r.cp.accountReport(A1, account(1));
    assert.deepEqual(told, ["alice/a1"], "reported anew");
    r.cp.accountReport(A1, account(1));
    r.cp.accountReport(
      A1,
      account(1, { quota: { ...QUOTA, observed_at: "2026-12-19T11:00:00.000Z" } }),
    );
    assert.deepEqual(told, ["alice/a1"], "the same, or only read again: not told");
    r.cp.accountReport(A1, account(1, { account_label: "personal" }));
    assert.equal(told.length, 2, "changed");
    r.cp.accountsReady(A1);
    assert.equal(told.at(-1), "alice/a1", "forgotten at sync.ready");
    r.cp.accountsReady(A1);
    assert.equal(told.length, 3, "nothing to forget: not told");
    r.cp.accountReport(A1, account(2));
    const before = told.length;
    r.cp.revokeDevice("a1");
    assert.equal(told.length, before + 1, "revoked");
    assert.equal(told.at(-1), "alice/a1");
  });
});

describe("device.lines.leave (5.10, 0035)", () => {
  // Fails if a device's leave, on its connection alone, does not take it off the line as a
  // confirmed device.lines does (its names released, lines.changed told), touches its other
  // lines or another device, refuses a line it is not on (a retry) instead of answering, or
  // takes a line that is not a name.
  it("off the line, names released, lines.changed; a retry answered", (t) => {
    const r = rig(t);
    team(r);
    r.cp.createLine("alice", { name: "ops", rules: JSON.stringify({ version: 1 }) });
    r.cp.setDeviceLines("a1", ["ops", "team"]);
    r.cp.setDeviceLines("a2", ["ops", "team"]);
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    r.events.length = 0;
    r.cp.deviceLinesLeave(A1, { line: "team" });
    assert.deepEqual(r.cp.linesOf("a1"), ["ops"]);
    assert.deepEqual(r.cp.linesOf("a2"), ["ops", "team"], "another device untouched");
    assert.deepEqual(
      r.events.filter(([d]) => d === "a1"),
      [["a1", { event: "lines.changed", lines: ["ops"] }]],
    );
    // dev is free: another device registers it.
    r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "dev" });
    r.events.length = 0;
    assert.doesNotThrow(() => r.cp.deviceLinesLeave(A1, { line: "team" }));
    assert.doesNotThrow(() => r.cp.deviceLinesLeave(A1, { line: "nowhere" }));
    assert.deepEqual(r.events, [], "nothing to do: nothing told");
    assert.equal(
      code(() => r.cp.deviceLinesLeave(A1, { line: "Not A Line" })),
      "bad_request",
    );
  });
});

describe("a line's name and description (5.10 line.describe, 0058)", () => {
  const SAID = { title: "Release team", about: "Ships the CLI." };
  /** team, alice's, with a second device of hers on it, and bob, a collaborator. */
  function shared(t: TestContext) {
    const r = rig(t);
    team(r, { version: 1 });
    bobJoins(r);
    const of = (c: typeof A1) => {
      const [s] = r.cp.syncPull(c, { lines: ["team"] }).snapshots;
      return { title: s?.title, about: s?.about, described: s?.described, version: s?.version };
    };
    return { r, of };
  }

  // Fails if the owner cannot set, change one of, or take away a line's name and description; if
  // every device of the line, a collaborator's too, is not given them; if a collaborator is told on
  // which device they were changed; or if the line's devices are not told of a change.
  it("set by the owner, given to all who take part", (t) => {
    const { r, of } = shared(t);
    const none = { title: null, about: null, described: null };
    const before = of(A1);
    assert.deepEqual({ ...before, version: undefined }, { ...none, version: undefined });
    const told: string[] = [];
    r.cp.onChange((line) => told.push(line));
    const set = r.cp.lineDescribe(A1, { line: "team", ...SAID });
    const device = r.cp.deviceInfo(A1.device)?.name;
    assert.deepEqual({ ...set, at: typeof set.at }, { ...SAID, by: device, at: "string" });
    assert.deepEqual(told, ["team"]);
    assert.notEqual(of(A1).version, before.version);
    assert.deepEqual(of(A1).described, { by: device, at: set.at });
    const bob = of(B1);
    assert.deepEqual([bob.title, bob.about], [SAID.title, SAID.about]);
    assert.deepEqual(bob.described, { by: null, at: set.at });
    r.cp.lineDescribe(A1, { line: "team", title: null });
    assert.deepEqual([of(B1).title, of(B1).about], [null, SAID.about]);
    r.cp.lineDescribe(A1, { line: "team", about: null });
    assert.notEqual(of(A1).described, null, "changed once: not as if never set");
  });

  // Fails if anyone but the owner's devices that take part can change or ask for them so; if one
  // part that is not right changes the other; or if the same again is a change.
  it("only the owner's; not right, or the same: nothing changed", (t) => {
    const { r, of } = shared(t);
    r.cp.lineDescribe(A1, { line: "team", ...SAID });
    const { version } = of(A1);
    const no = (c: typeof A1, p: object) =>
      code(() => r.cp.lineDescribe(c, { line: "team", ...p }));
    assert.equal(no(B1, { title: "Bob's" }), "not_allowed");
    assert.equal(no(B1, {}), "not_allowed");
    assert.equal(
      code(() => r.cp.lineDescribe(A1, { line: "nowhere", title: "x" })),
      "not_joined",
    );
    for (const about of ["a\nb", "", "\u200d", "字".repeat(501), 7]) {
      assert.equal(no(A1, { title: "New", about }), "bad_request", JSON.stringify(about));
    }
    r.cp.lineDescribe(A1, { line: "team", ...SAID });
    r.cp.lineDescribe(A1, { line: "team" });
    assert.deepEqual([of(A1).title, of(A1).version], [SAID.title, version]);
  });

  // Fails if a hub handing over takes a change: it would be lost (5.11).
  it("not while the hub is handed over", () => {
    assert.ok(FROZEN_OPS.has("line.describe"));
  });
});
