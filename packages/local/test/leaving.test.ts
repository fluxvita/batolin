import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { LEAVING_FILE, LeavingLines } from "../src/cloud/leaving.ts";
import { CloudSync, type SyncPort } from "../src/cloud/sync.ts";
import { cloudLeaveHandlers } from "../src/local/cloud-leave.ts";
import { proposalHandlers } from "../src/local/cloud-proposals.ts";
import type { Conn, RequestContext } from "../src/local/connections.ts";
import { Store } from "../src/local/store/store.ts";
import { soleHub } from "./by-line.ts";
import { removeTree } from "./helpers.ts";

// Leaving a line on the cloud without the hub (4.13 `device lines remove`, 5.10
// device.lines.leave; decision record 0035): recorded in leaving.json, left here at once, the hub
// told first at each connection; until it has the leave, what it says of the line does not take
// the device back.

function home(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-leaving-")));
  t.after(() => removeTree(dir));
  return dir;
}

function open(t: TestContext): Store {
  const store = Store.open(join(home(t), "local.db"));
  t.after(() => store.close());
  return store;
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

const RULES = { version: 1 };

/** A hub answering sync.pull with an empty line, and device.lines.leave as `leave` says. */
class Hub implements SyncPort {
  ops: string[] = [];
  leave: "ok" | "refused" | "offline" = "ok";
  async request(op: string, params: Record<string, unknown> = {}) {
    this.ops.push(op === "sync.pull" ? `pull:${(params["lines"] as string[])[0]}` : op);
    if (op === "device.lines.leave") {
      if (this.leave === "offline") throw new Error("offline");
      return this.leave === "ok"
        ? { id: "x", ok: true, result: {} }
        : { id: "x", ok: false, error: { code: "internal", message: "no" } };
    }
    const [line] = params["lines"] as [string];
    return {
      id: "x",
      ok: true,
      result: {
        snapshots: [
          { line, version: 1, retention_days: 14, rules: RULES, names: [], subscriptions: [] },
        ],
      },
    };
  }
}

describe("leaving.json (0035)", () => {
  // Fails if a line being left is not kept across a restart (a new LeavingLines on the file), is
  // kept once the hub has it, or is sent for another device (after reset-key, or joined anew).
  it("kept across restarts; gone once the hub has it; this device's only", async (t) => {
    const dir = home(t);
    const a = new LeavingLines(
      dir,
      () => {},
      () => "dev-a",
    );
    a.add("team");
    a.add("ops");
    assert.deepEqual(
      new LeavingLines(
        dir,
        () => {},
        () => "dev-a",
      ).lines(),
      ["ops", "team"],
    );
    assert.deepEqual(JSON.parse(readFileSync(join(dir, LEAVING_FILE), "utf8")), {
      version: 1,
      device_id: "dev-a",
      lines: ["ops", "team"],
    });
    const other = new LeavingLines(
      dir,
      () => {},
      () => "dev-b",
    );
    assert.deepEqual(other.lines(), [], "another device's leaves");
    const asked = new Hub();
    await other.send(asked);
    assert.deepEqual(asked.ops, [], "none sent for the new device");
    assert.deepEqual(
      new LeavingLines(
        dir,
        () => {},
        () => null,
      ).lines(),
      [],
      "not joined",
    );
    const hub = new Hub();
    hub.leave = "refused";
    await a.send(hub);
    assert.deepEqual(a.lines(), ["ops", "team"], "refused: kept, tried again next time");
    hub.leave = "offline";
    hub.ops = [];
    await a.send(hub);
    assert.deepEqual(hub.ops, ["device.lines.leave"], "offline: stops at the first");
    hub.leave = "ok";
    await a.send(hub);
    assert.deepEqual(
      new LeavingLines(
        dir,
        () => {},
        () => "dev-a",
      ).lines(),
      [],
    );
    a.add("x");
    a.clear();
    assert.deepEqual(
      new LeavingLines(
        dir,
        () => {},
        () => "dev-a",
      ).lines(),
      [],
      "cleared (revoked)",
    );
  });

  // Fails if a file that cannot be read is taken as no leaves without saying so (a leave not
  // told yet silently given up), a new leave overwrites it, or fixing it is not seen.
  it("unreadable: said, nothing recorded over it, read again once fixed", (t) => {
    const dir = home(t);
    const logged: string[] = [];
    const l = new LeavingLines(
      dir,
      (x) => logged.push(x),
      () => "dev-a",
    );
    writeFileSync(join(dir, LEAVING_FILE), "not json", { mode: 0o600 });
    assert.deepEqual(l.lines(), []);
    assert.match(l.problem() ?? "", /JSON/);
    assert.equal(logged.length, 1, "said once");
    assert.throws(() => l.add("team"), /leaving\.json cannot be read/);
    assert.equal(readFileSync(join(dir, LEAVING_FILE), "utf8"), "not json", "not overwritten");
    writeFileSync(join(dir, LEAVING_FILE), '{"version":1,"device_id":"dev-a","lines":["team"]}');
    assert.equal(l.problem(), null);
    assert.deepEqual(l.lines(), ["team"]);
  });
});

describe("leaving.json with this device's id not known now", () => {
  // Fails if, cloud.json's id not readable now, the leaves recorded seem gone without a word
  // (lines() empty, problem() null), a leave is recorded without an id, the refusal does not say
  // why, or the leaves do not come back once the id can be read again.
  it("said, nothing recorded, the leaves back once it is known", (t) => {
    const dir = home(t);
    let id: string | null = "dev-a";
    const l = new LeavingLines(
      dir,
      () => {},
      () => id,
    );
    l.add("team");
    id = null;
    assert.deepEqual(l.lines(), []);
    assert.match(
      l.problem() ?? "",
      /leaves in leaving\.json \(team\) wait: this device's id cannot be read from cloud\.json/,
    );
    assert.throws(() => l.add("ops"), /cannot be read from cloud\.json/);
    id = "dev-a";
    assert.equal(l.problem(), null);
    assert.deepEqual(l.lines(), ["team"]);
    // No leaves recorded and no id: nothing to say, but no leave can be recorded.
    const empty = new LeavingLines(
      home(t),
      () => {},
      () => null,
    );
    assert.equal(empty.problem(), null);
    assert.throws(() => empty.add("team"), /id cannot be read from cloud\.json now .*not recorded/);
  });

  // Fails if cloud.leave, the leave not recordable, answers anything but internal with the reason
  // (it used to say only that this device had not joined a hub).
  it("cloud.leave: internal, with why", async (t) => {
    const leaving = new LeavingLines(
      home(t),
      () => {},
      () => null,
    );
    const [, handler] = cloudLeaveHandlers({
      leaving,
      isJoined: () => true,
      leave: async () => false,
      ...{ isRefused: () => false, take: () => false, told: () => {} },
    })[0] as [string, (ctx: RequestContext) => unknown];
    const r = await Promise.resolve()
      .then(() =>
        handler({
          conn: {} as Conn,
          caller: { kind: "operator", line: "default" },
          request: { id: "l", op: "cloud.leave", frame: { line: "team" } },
        } as unknown as RequestContext),
      )
      .then(
        () => null,
        (e: { code?: string; message?: string }) => e,
      );
    assert.equal(r?.code, "internal");
    assert.match(r?.message ?? "", /cannot be read from cloud\.json now.*batolin doctor/);
  });
});

describe("CloudSync and a line being left (0035)", () => {
  function rig(t: TestContext) {
    const store = open(t);
    const dir = home(t);
    const leaving = new LeavingLines(
      dir,
      () => {},
      () => "dev-a",
    );
    const sync = new CloudSync({ lines: store.cloudLines, leaving, log: () => {} });
    return { dir, store, leaving, sync, cache: store.cloudLines };
  }

  // Fails if, the hub taking the leave at the next hello whose lines still name the line (they
  // were written before it had it), the device takes part in it again (the security review's
  // first finding: the main case of 0035).
  it("the hub away, then taking the leave: hello's lines naming it do not take it back", async (t) => {
    const r = rig(t);
    const hub = new Hub();
    await r.sync.connected(hub, { lines: ["team", "ops"] });
    r.sync.disconnected();
    r.leaving.add("team");
    await r.sync.leave("team");
    await r.sync.connected(hub, { lines: ["team", "ops"] });
    assert.deepEqual(r.leaving.lines(), [], "the hub has it");
    assert.deepEqual(r.cache.joined(), ["ops"]);
    assert.ok(!hub.ops.slice(hub.ops.lastIndexOf("device.lines.leave")).includes("pull:team"));
    // The hub's next word is without it; one with it again is a new joining (taken).
    r.sync.event({ event: "lines.changed", lines: ["ops", "team"] });
    await settle();
    assert.deepEqual(r.cache.joined(), ["ops", "team"]);
  });

  // Fails if, leaving.json unreadable, the hub's hello takes the device into a line it does not
  // take part in here (it may be one being left), or one it does is dropped.
  it("leaving.json unreadable: no line newly taken part in; the others kept", async (t) => {
    const r = rig(t);
    const hub = new Hub();
    // Taking part in ops from before; leaving.json unreadable when this process starts.
    r.cache.setJoined(["ops"]);
    writeFileSync(join(r.dir, LEAVING_FILE), "not json", { mode: 0o600 });
    await r.sync.connected(hub, { lines: ["team", "ops"] });
    assert.deepEqual(r.cache.joined(), ["ops"]);
    writeFileSync(join(r.dir, LEAVING_FILE), '{"version":1,"device_id":"dev-a","lines":[]}');
    await r.sync.connected(hub, { lines: ["team", "ops"] });
    assert.deepEqual(r.cache.joined(), ["ops", "team"], "fixed: taken part in");
  });

  // Fails if messages waiting in the outbox for a line left here are still sent to the relay
  // (the hub may not have the leave yet), or their senders are not told.
  it("left here: the line's outbox goes unsent, its senders told", async (t) => {
    const r = rig(t);
    await r.sync.connected(new Hub(), { lines: ["team", "ops"] });
    r.sync.disconnected();
    const ts = new Date(0).toISOString();
    r.cache.outboxAdd("01ARZ3NDEKTSV4RRFFQ69G5FAV", "team", ts);
    r.cache.outboxAdd("01ARZ3NDEKTSV4RRFFQ69G5FAW", "ops", ts);
    const told: string[] = [];
    const whys: string[] = [];
    r.cache.onOutboxDropped((ids, why) => {
      told.push(...ids);
      whys.push(why);
    });
    r.leaving.add("team");
    await r.sync.leave("team");
    assert.deepEqual(
      r.cache.outbox().map((i) => i.messageId),
      ["01ARZ3NDEKTSV4RRFFQ69G5FAW"],
    );
    assert.deepEqual(told, ["01ARZ3NDEKTSV4RRFFQ69G5FAV"]);
    assert.deepEqual(whys, ["left_line"], "left_line, not left_cloud");
  });

  // Fails if a message out for the relay when its line is left is dropped (and its sender told it
  // was not sent) before the relay's answer, which may well be that it was taken.
  it("left here: one out for the relay stays for its answer", async (t) => {
    const r = rig(t);
    await r.sync.connected(new Hub(), { lines: ["team"] });
    const ts = new Date(0).toISOString();
    r.cache.outboxAdd("01ARZ3NDEKTSV4RRFFQ69G5FAV", "team", ts);
    r.cache.outboxAdd("01ARZ3NDEKTSV4RRFFQ69G5FAW", "team", ts);
    r.cache.sending = (id) => id === "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const told: string[] = [];
    r.cache.onOutboxDropped((ids) => told.push(...ids));
    r.sync.disconnected();
    r.leaving.add("team");
    await r.sync.leave("team");
    assert.deepEqual(
      r.cache.outbox().map((i) => i.messageId),
      ["01ARZ3NDEKTSV4RRFFQ69G5FAV"],
    );
    assert.deepEqual(told, ["01ARZ3NDEKTSV4RRFFQ69G5FAW"]);
  });

  // Fails if leaving does not take the line out here at once (its cache gone), the hub is not
  // told when connected, or the record stays once it has it.
  it("left here at once; the hub told when connected; the record goes", async (t) => {
    const r = rig(t);
    const hub = new Hub();
    await r.sync.connected(hub, { lines: ["team", "ops"] });
    assert.deepEqual(r.cache.joined(), ["ops", "team"]);
    r.leaving.add("team");
    assert.equal(await r.sync.leave("team"), true);
    assert.deepEqual(r.cache.joined(), ["ops"]);
    assert.equal(r.cache.get("team"), null, "its cache gone");
    assert.ok(hub.ops.includes("device.lines.leave"));
    assert.deepEqual(r.leaving.lines(), []);
  });

  // Fails if, the hub away, the line is not left here, or the hub's hello or lines.changed still
  // naming it (it does not have the leave yet) takes the device back to it; or the leave is not
  // sent first at the next hello, before any pull.
  it("the hub away: left here; its hello and lines.changed do not take it back; sent first", async (t) => {
    const r = rig(t);
    const hub = new Hub();
    await r.sync.connected(hub, { lines: ["team"] });
    r.sync.disconnected();
    r.leaving.add("team");
    assert.equal(await r.sync.leave("team"), false, "not told: no connection");
    assert.deepEqual(r.cache.joined(), []);
    hub.leave = "refused";
    hub.ops = [];
    await r.sync.connected(hub, { lines: ["team", "ops"] });
    assert.deepEqual(hub.ops[0], "device.lines.leave", "sent before anything else");
    assert.deepEqual(r.cache.joined(), ["ops"], "the hub still names it: not taken back");
    r.sync.event({ event: "lines.changed", lines: ["team", "ops"] });
    await settle();
    assert.deepEqual(r.cache.joined(), ["ops"]);
    assert.ok(!hub.ops.includes("pull:team"), "never pulled");
    assert.deepEqual(r.leaving.lines(), ["team"], "refused: still waiting");
  });
});

describe("cloud.leave (4.14, 0035)", () => {
  const call = (
    handler: (ctx: RequestContext) => unknown,
    caller: Record<string, unknown>,
    line: unknown,
  ) =>
    Promise.resolve()
      .then(() =>
        handler({
          conn: {} as Conn,
          caller,
          request: { id: "l", op: "cloud.leave", frame: { line } },
        } as unknown as RequestContext),
      )
      .then(
        (r) => ({ ok: r as Record<string, unknown> }),
        (e: { code?: string }) => ({ code: e.code }),
      );

  // Fails if anyone but an operator may make the device leave, a line it does not take part in
  // is anything but not_joined, the line is not recorded before it is left, or leaving it again
  // (a retry) is refused.
  it("operators only; recorded first; not_joined; a retry answered", async (t) => {
    const leaving = new LeavingLines(
      home(t),
      () => {},
      () => "dev-a",
    );
    const left: string[] = [];
    const [, handler] = cloudLeaveHandlers({
      leaving,
      isJoined: (line) => line === "team" && !leaving.has(line),
      ...{ isRefused: () => false, take: () => false, told: () => {} },
      leave: async (line) => {
        assert.ok(leaving.has(line), "recorded before it is left");
        left.push(line);
        return false;
      },
    })[0] as [string, (ctx: RequestContext) => unknown];
    const op = { kind: "operator", line: "default" };
    assert.deepEqual(await call(handler, { kind: "seat", line: "default", name: "a" }, "team"), {
      code: "not_allowed",
    });
    assert.deepEqual(await call(handler, op, "elsewhere"), { code: "not_joined" });
    assert.deepEqual(await call(handler, op, "Bad Name"), { code: "bad_request" });
    assert.deepEqual(await call(handler, op, "team"), { ok: { line: "team", told: false } });
    assert.deepEqual(await call(handler, op, "team"), { ok: { line: "team", told: false } });
    assert.deepEqual(left, ["team", "team"]);
  });
});

// Fails if a device.lines proposal taking the device back into a line it is leaving is sent
// before the hub has the leave (it would be confirmed against lines the hub still lists), or
// one keeping a line it is not adding is refused.
it("cloud.propose: not back into a line being left", async (t) => {
  const handler = proposalHandlers({
    ...soleHub(home(t), null),
    leaving: (line) => line === "team",
  }).find(([op]) => op === "cloud.propose")?.[1];
  assert.ok(handler);
  const propose = (params: Record<string, unknown>) =>
    Promise.resolve()
      .then(() =>
        handler({
          conn: {} as Conn,
          caller: { kind: "operator", line: "default" },
          request: { id: "p", op: "cloud.propose", frame: { kind: "device.lines", params } },
        } as unknown as RequestContext),
      )
      .then(
        () => "sent",
        (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`,
      );
  assert.match(
    await propose({ device: "d", lines: ["ops", "team"], base: ["ops"] }),
    /^bad_request: this device is leaving team/,
  );
  // In base too: still refused (the check is not on what base leaves out).
  assert.match(
    await propose({ device: "d", lines: ["ops", "team"], base: ["ops", "team"] }),
    /^bad_request: this device is leaving team/,
  );
  // Not adding team: past this check (refused later only for having no cloud here).
  assert.doesNotMatch(
    await propose({ device: "d", lines: ["ops", "web"], base: ["ops"] }),
    /leaving/,
  );
});
