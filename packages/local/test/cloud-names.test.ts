import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { ConnectionLost } from "../src/cloud/connection.ts";
import { CloudNames } from "../src/cloud/names.ts";
import { localParts } from "../src/local/process.ts";
import { Store } from "../src/local/store/store.ts";
import { byLine } from "./by-line.ts";
import {
  identity,
  inProcessWithStore,
  removeTree,
  Sandbox,
  until,
  writeFileSync,
} from "./helpers.ts";

// Names on the lines taken part in on the cloud (5.0, 5.10 name.register): which this device
// holds (by the cache, and answers not yet pulled), and registering one; seat.register and
// source.register on such a line.

const ME = "A".repeat(43);
const OTHER = "B".repeat(43);

function open(t: TestContext): Store {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "blnames-")));
  t.after(() => removeTree(dir));
  const store = Store.open(join(dir, "local.db"));
  t.after(() => store.close());
  return store;
}

/** A snapshot of `line` with these names. */
function snapshot(line: string, version: number, names: [string, string][]) {
  return {
    line,
    version,
    retention_days: 14,
    rulesText: JSON.stringify({ version: 1 }),
    rulesProblem: null,
    names: names.map(([name, device]) => ({ kind: "seat" as const, name, device, holder: 1 })),
    subscriptions: [],
  };
}

/** A pulled snapshot of `line` with these names (a pull begun now). */
function pulled(store: Store, line: string, version: number, names: [string, string][]) {
  store.cloudLines.put(snapshot(line, version, names));
}

function rig(t: TestContext, answer: (params: Record<string, unknown>) => unknown) {
  const store = open(t);
  store.cloudLines.setJoined(["ops"]);
  const sent: Record<string, unknown>[] = [];
  const names = new CloudNames({
    lines: store.cloudLines,
    deviceId: () => ME,
    request: async (_op, params) => {
      sent.push(params);
      const a = answer(params);
      if (a instanceof Error) throw a;
      return a as Record<string, unknown>;
    },
  });
  return { store, names, sent };
}

describe("which names this device holds", () => {
  // Fails if holding is not read from the cache's names of this device (another device's, or
  // another kind, counted), or an answer not yet pulled is not counted until the next pull.
  it("by the cache; an answer counted until the line is pulled again", async (t) => {
    const r = rig(t, () => ({ id: "1", ok: true, result: { holder: 1 } }));
    pulled(r.store, "ops", 1, [
      ["mine", ME],
      ["theirs", OTHER],
    ]);
    assert.equal(r.names.holds("ops", "seat", "mine"), true);
    assert.equal(r.names.holds("ops", "seat", "theirs"), false);
    assert.equal(r.names.holds("ops", "source", "mine"), false);
    assert.equal(r.names.holds("dev", "seat", "mine"), false, "a line not taken part in");
    await r.names.register("ops", "seat", "new");
    assert.equal(r.names.holds("ops", "seat", "new"), true, "answered, not pulled yet");
    pulled(r.store, "ops", 2, [["mine", ME]]);
    assert.equal(r.names.holds("ops", "seat", "new"), false, "the pull is what holds now");
  });
});

describe("answers kept until a pull begun after them lands", () => {
  // Fails if a pull begun before name.register was answered, landing after it, drops the
  // answer (its snapshot may not show the name), or one begun after it does not.
  it("registered: a late pull begun before does not drop it", async (t) => {
    const r = rig(t, () => ({ id: "1", ok: true, result: { holder: 1 } }));
    pulled(r.store, "ops", 1, []);
    const early = r.store.cloudLines.beginPull();
    await r.names.register("ops", "seat", "new");
    r.store.cloudLines.put(snapshot("ops", 2, []), early);
    assert.equal(r.names.holds("ops", "seat", "new"), true, "the late pull does not show it yet");
    pulled(r.store, "ops", 3, []);
    assert.equal(r.names.holds("ops", "seat", "new"), false, "a pull begun after decides");
  });

  // Likewise for name.unregister: the name is not held while only an earlier pull shows it.
  it("unregistered: a late pull begun before does not bring it back", async (t) => {
    const r = rig(t, () => ({ id: "1", ok: true }));
    pulled(r.store, "ops", 1, [["w-1", ME]]);
    const early = r.store.cloudLines.beginPull();
    await r.names.unregister("ops", "seat", "w-1");
    r.store.cloudLines.put(snapshot("ops", 2, [["w-1", ME]]), early);
    assert.equal(r.names.holds("ops", "seat", "w-1"), false);
    pulled(r.store, "ops", 3, [["w-1", ME]]);
    assert.equal(r.names.holds("ops", "seat", "w-1"), true, "a pull begun after decides");
  });

  // Fails if a name unregistered and then registered again still counts as released.
  it("unregistered, then registered again: held", async (t) => {
    const r = rig(t, () => ({ id: "1", ok: true, result: { holder: 2 } }));
    pulled(r.store, "ops", 1, [["w-1", ME]]);
    await r.names.unregister("ops", "seat", "w-1");
    assert.equal(r.names.holds("ops", "seat", "w-1"), false);
    await r.names.register("ops", "seat", "w-1");
    assert.equal(r.names.holds("ops", "seat", "w-1"), true);
  });
});

describe("the holder", () => {
  // Fails if holderOf is not name.register's answer until a pull begun after it lands (a late
  // pull begun before does not replace it), then the cache's; or is not null for a name this
  // device does not hold.
  it("answered, then the cache's; null when not held", async (t) => {
    const r = rig(t, () => ({ id: "1", ok: true, result: { holder: 9 } }));
    pulled(r.store, "ops", 1, [
      ["mine", ME],
      ["theirs", OTHER],
    ]);
    assert.equal(r.names.holderOf("ops", "seat", "mine"), 1);
    assert.equal(r.names.holderOf("ops", "seat", "theirs"), null);
    assert.equal(r.names.holderOf("ops", "seat", "nobody"), null);
    const early = r.store.cloudLines.beginPull();
    await r.names.register("ops", "seat", "new");
    r.store.cloudLines.put(snapshot("ops", 2, [["mine", ME]]), early);
    assert.equal(r.names.holderOf("ops", "seat", "new"), 9);
    r.store.cloudLines.put({
      ...snapshot("ops", 3, []),
      names: [{ kind: "seat", name: "new", device: ME, holder: 4 }],
    });
    assert.equal(r.names.holderOf("ops", "seat", "new"), 4, "the pull decides");
    await r.names.unregister("ops", "seat", "new");
    assert.equal(r.names.holderOf("ops", "seat", "new"), null, "unregistered: not held");
  });
});

describe("named", () => {
  // Fails if a name is not counted as on the line when it is (held here, or another device's
  // in the cache), or is when this device unregistered it and no pull has said since.
  it("held here, or another device's; not one unregistered here", async (t) => {
    const r = rig(t, () => ({ id: "1", ok: true, result: { holder: 1 } }));
    pulled(r.store, "ops", 1, [
      ["mine", ME],
      ["theirs", OTHER],
    ]);
    assert.equal(r.names.named("ops", "seat", "mine"), true);
    assert.equal(r.names.named("ops", "seat", "theirs"), true);
    assert.equal(r.names.named("ops", "seat", "nobody"), false);
    await r.names.register("ops", "seat", "new");
    assert.equal(r.names.named("ops", "seat", "new"), true, "answered, not pulled yet");
    await r.names.unregister("ops", "seat", "mine");
    assert.equal(r.names.named("ops", "seat", "mine"), false, "unregistered here");
  });
});

describe("registering", () => {
  // Fails if the cloud's device name reaches a message unclean (control or bidi characters,
  // any length), or the cloud's own code is lost when folded into internal.
  it("the device named cleanly; the cloud's code kept", async (t) => {
    const r = rig(t, () => ({
      ok: false,
      error: { code: "name_taken", message: "", device: `de\u0007sk\u202e${"x".repeat(100)}` },
    }));
    await assert.rejects(r.names.register("ops", "seat", "w-1"), (err: ProtocolError) => {
      assert.equal(err.extra["device"], `desk${"x".repeat(60)}`);
      assert.ok(!err.message.includes("\u0007") && !err.message.includes("\u202e"));
      return true;
    });
    const j = rig(t, () => ({ ok: false, error: { code: "not_joined", message: "" } }));
    await assert.rejects(j.names.register("ops", "seat", "w-1"), (err: ProtocolError) => {
      assert.equal(err.code, "internal");
      assert.equal(err.extra["cloud_code"], "not_joined");
      return true;
    });
  });

  // Fails if an answer kept for one device counts for another (cloud.json naming another).
  it("an answer is this device's alone", async (t) => {
    const store = open(t);
    store.cloudLines.setJoined(["ops"]);
    let device = ME;
    const names = new CloudNames({
      lines: store.cloudLines,
      deviceId: () => device,
      request: async () => ({ id: "1", ok: true, result: { holder: 1 } }),
    });
    await names.register("ops", "seat", "w-1");
    assert.equal(names.holds("ops", "seat", "w-1"), true);
    device = OTHER;
    assert.equal(names.holds("ops", "seat", "w-1"), false);
  });

  // Fails if name.register is not sent as 5.10 says, or its holder not returned.
  it("sent with line, kind and name; the holder returned", async (t) => {
    const r = rig(t, () => ({ id: "1", ok: true, result: { holder: 3 } }));
    assert.equal(await r.names.register("ops", "seat", "w-1"), 3);
    assert.deepEqual(r.sent, [{ line: "ops", kind: "seat", name: "w-1" }]);
    // Holders count from 1 (5.0): 0 is no holder.
    const zero = rig(t, () => ({ id: "1", ok: true, result: { holder: 0 } }));
    await assert.rejects(zero.names.register("ops", "seat", "w-1"), { code: "internal" });
  });

  // Fails if any answer is turned into another code than 5.0 and 4.14 call for.
  it("offline, name_taken (the device named for the same user), not_allowed, internal", async (t) => {
    const cases: [string, unknown, string, RegExp | null, unknown][] = [
      ["no connection", new ConnectionLost("gone"), "offline", /needs the cloud/, undefined],
      [
        "taken, same user",
        { ok: false, error: { code: "name_taken", message: "", device: "desk" } },
        "name_taken",
        /by your device desk/,
        "desk",
      ],
      [
        "taken, another user",
        { ok: false, error: { code: "name_taken", message: "" } },
        "name_taken",
        /is taken on line ops$/,
        undefined,
      ],
      [
        "not allowed",
        { ok: false, error: { code: "not_allowed", message: "no" } },
        "not_allowed",
        /no/,
        undefined,
      ],
      [
        "not joined",
        { ok: false, error: { code: "not_joined", message: "" } },
        "internal",
        /not_joined/,
        undefined,
      ],
      ["no holder", { ok: true, result: {} }, "internal", /no holder/, undefined],
    ];
    for (const [what, answer, code, message, device] of cases) {
      const r = rig(t, () => answer);
      await assert.rejects(r.names.register("ops", "seat", "w-1"), (err: unknown) => {
        assert.ok(err instanceof ProtocolError, what);
        assert.equal(err.code, code, what);
        if (message !== null) assert.match(err.message, message, what);
        assert.equal(err.extra["device"], device, what);
        return true;
      });
      assert.equal(r.names.holds("ops", "seat", "w-1"), false, `${what}: not held`);
    }
  });
});

// Fails if offline from the connection loses whether the request was sent.
it("offline keeps whether name.register went out", async (t) => {
  const r = rig(t, () => new ProtocolError("offline", "no reply in time", { sent: true }));
  await assert.rejects(r.names.register("ops", "seat", "w-1"), (err: ProtocolError) => {
    assert.equal(err.code, "offline");
    assert.equal(err.extra["sent"], true);
    return true;
  });
});

describe("unregistering", () => {
  // Fails if name.unregister is not sent as 5.10 says, a name no longer this device's
  // (not_owner) is not taken as done, or the other answers are not turned into offline and
  // internal; or an answer kept for the name still counts after it is unregistered.
  it("sent; not_owner is done; offline and internal", async (t) => {
    const ok = rig(t, () => ({ id: "1", ok: true, result: { holder: 1 } }));
    await ok.names.register("ops", "seat", "w-1");
    const sent: Record<string, unknown>[] = [];
    const names = new CloudNames({
      lines: ok.store.cloudLines,
      deviceId: () => ME,
      request: async (op, params) => {
        sent.push({ op, ...params });
        return { id: "2", ok: true };
      },
    });
    await names.unregister("ops", "seat", "w-1");
    assert.deepEqual(sent, [{ op: "name.unregister", line: "ops", kind: "seat", name: "w-1" }]);
    const cases: [unknown, string | null][] = [
      [{ ok: false, error: { code: "not_owner", message: "" } }, null],
      [new ProtocolError("offline", "gone", { sent: true }), "offline"],
      [{ ok: false, error: { code: "not_joined", message: "" } }, "internal"],
    ];
    for (const [answer, code] of cases) {
      const r = rig(t, () => answer);
      const done = r.names.unregister("ops", "seat", "w-1");
      if (code === null) await done;
      else await assert.rejects(done, { code });
    }
    // The cloud's own code is kept (for the registration event's reason).
    const j = rig(t, () => ({ ok: false, error: { code: "not_joined", message: "" } }));
    await assert.rejects(j.names.unregister("ops", "seat", "w-1"), {
      extra: { cloud_code: "not_joined" },
    });
  });

  // Fails if a name the cache shows as this device's still counts as held once unregistered
  // (a seat.register right after would skip the cloud), or after a pull that shows it again.
  it("unregistered: not held, whatever the cache still says, until the next pull", async (t) => {
    const r = rig(t, () => ({ id: "1", ok: true }));
    pulled(r.store, "ops", 1, [["w-1", ME]]);
    assert.equal(r.names.holds("ops", "seat", "w-1"), true);
    await r.names.unregister("ops", "seat", "w-1");
    assert.equal(r.names.holds("ops", "seat", "w-1"), false);
    pulled(r.store, "ops", 2, [["w-1", ME]]);
    assert.equal(r.names.holds("ops", "seat", "w-1"), true, "the pull decides again");
  });

  // Fails if a name registered and then unregistered still counts as held before a pull.
  it("unregistered: no longer held", async (t) => {
    let op = "";
    const store = open(t);
    store.cloudLines.setJoined(["ops"]);
    const names = new CloudNames({
      lines: store.cloudLines,
      deviceId: () => ME,
      request: async (o) => {
        op = o;
        return { id: "1", ok: true, result: { holder: 1 } };
      },
    });
    await names.register("ops", "seat", "w-1");
    assert.equal(names.holds("ops", "seat", "w-1"), true);
    await names.unregister("ops", "seat", "w-1");
    assert.equal(op, "name.unregister");
    assert.equal(names.holds("ops", "seat", "w-1"), false);
  });
});

describe("seat.register and source.register on a line on the cloud", () => {
  /**
   * A local process with line ops taken part in, its rules pulled (`rules`, the defaults by
   * default). With `request`, names go to it as this device (ME); without, there is no
   * cloud.json: not connected.
   */
  async function serve(
    t: TestContext,
    o: {
      request?: (op: string, p: Record<string, unknown>) => Promise<Record<string, unknown>>;
      rules?: unknown;
      names?: [string, string, number?][];
    } = {},
  ) {
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
    let store!: Store;
    let names: CloudNames | null = null;
    const local = inProcessWithStore(t, sb, (s) => {
      store = s;
      const parts = localParts(sb.paths, s, () => {});
      const request = o.request;
      if (request === undefined) return parts;
      names = new CloudNames({ lines: s.cloudLines, deviceId: () => ME, request });
      return { ...parts, cloudNames: byLine(names, s.cloudLines, () => ME) };
    });
    await local.start(identity(sb.home));
    store.cloudLines.setJoined(["ops"]);
    store.cloudLines.put({
      line: "ops",
      version: 1,
      retention_days: 14,
      rulesText: JSON.stringify(o.rules ?? { version: 1 }),
      rulesProblem: null,
      names: (o.names ?? []).map(([name, device, holder]) => ({
        kind: "seat",
        name,
        device,
        holder: holder ?? 1,
      })),
      subscriptions: [],
    });
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello({ line: "ops" });
    const plain = await sb.raw();
    t.after(() => plain.close());
    await plain.hello();
    return { conn, plain, sb, store, names: names as CloudNames | null };
  }
  const code = (r: Record<string, unknown>) =>
    (r["error"] as Record<string, unknown> | undefined)?.["code"];

  // Fails if a new seat on a line on the cloud is registered here without the control plane
  // (offline must refuse, not queue), or a line not on the cloud stops registering locally.
  it("seat.register offline: offline; another line: as before", async (t) => {
    const { conn, plain } = await serve(t);
    assert.equal(code(await conn.request("seat.register", { name: "w-1" })), "offline");
    assert.equal((await plain.request("seat.register", { name: "w-1" }))["ok"], true);
  });

  // Fails if a source registers on a line on the cloud (5.10: name.register of kind source is
  // not_allowed until `devices` is defined), even one its cached rules list.
  it("source.register: not_allowed, the source listed or not", async (t) => {
    const { conn } = await serve(t, {
      rules: { version: 1, sources: { gh: { publish: ["t.gh.>"] } } },
    });
    const r = await conn.request("source.register", { name: "gh" });
    assert.equal(code(r), "not_allowed");
    assert.match(
      String((r["error"] as Record<string, unknown>)["message"]),
      /line ops is on the cloud/,
    );
  });

  // Fails if a new instance on a line on the cloud does not carry the control plane's holder
  // (4.14 from, as of !227): the one name.register answered, or the cache's for a name already
  // this device's; or a line only here does not stay at 1.
  it("instances carry the cloud's holder; a line only here, 1", async (t) => {
    const { conn, plain } = await serve(t, {
      names: [["w-1", ME, 3]],
      request: async () => ({ id: "1", ok: true, result: { holder: 7 } }),
    });
    const instance = async (c: typeof conn, name: string) => {
      const r = await c.request("seat.register", { name });
      assert.equal(r["ok"], true, JSON.stringify(r));
      return (r["result"] as { instance: string }).instance;
    };
    assert.match(await instance(conn, "w-2"), /^7\.\d+$/, "name.register's holder");
    assert.match(await instance(conn, "w-1"), /^3\.\d+$/, "the cache's");
    assert.match(await instance(plain, "w-3"), /^1\.\d+$/, "a line only here");
  });

  // Fails if, once the name is registered again with a higher holder (5.0), a new instance does
  // not carry it; or an instance made before changes its name.
  it("registered again: new instances carry the new holder", async (t) => {
    let holder = 2;
    const { conn, names } = await serve(t, {
      request: async (op) =>
        op === "name.register" ? { id: "1", ok: true, result: { holder } } : { id: "2", ok: true },
    });
    const first = await conn.request("seat.register", { name: "w-1" });
    const before = (first["result"] as { instance: string }).instance;
    assert.match(before, /^2\./);
    await (names as CloudNames).unregister("ops", "seat", "w-1");
    holder = 5;
    await (names as CloudNames).register("ops", "seat", "w-1");
    assert.equal((names as CloudNames).holderOf("ops", "seat", "w-1"), 5);
    const again = await conn.request("seat.register", { name: "w-1" });
    assert.match((again["result"] as { instance: string }).instance, /^5\./);
  });

  // Fails if the state object of a seat whose name was registered again on the cloud (holder 2)
  // does not name its instance with that holder: status.report sends that instance, and the
  // cloud refuses one whose holder is not the current one (5.10).
  it("registered again (holder 2): the state object's instance starts with 2.", async (t) => {
    let holder = 1;
    const { conn, names } = await serve(t, {
      request: async (op) =>
        op === "name.register" ? { id: "1", ok: true, result: { holder } } : { id: "2", ok: true },
    });
    const instanceIn = async () => {
      const r = await conn.request("status.get", { seat: "w-1" });
      assert.equal(r["ok"], true, JSON.stringify(r));
      return (r["result"] as { instance: string | null }[])[0]?.instance ?? null;
    };
    await conn.request("seat.register", { name: "w-1" });
    assert.match((await instanceIn()) ?? "", /^1\./);
    await (names as CloudNames).unregister("ops", "seat", "w-1");
    holder = 2;
    await (names as CloudNames).register("ops", "seat", "w-1");
    await conn.request("seat.register", { name: "w-1" });
    assert.match((await instanceIn()) ?? "", /^2\./);
  });

  // Fails if, on a line on the cloud, a seat whose name this device does not hold there gets an
  // instance (seat.register past the cloud, a credential's next instance): 4.14 as of !234.
  it("no instance for a name not held on the cloud", async (t) => {
    const { conn, store, names, sb } = await serve(t, {
      names: [["w-1", ME, 1]],
      request: async () => ({ id: "1", ok: true, result: { holder: 1 } }),
    });
    const r = await conn.request("seat.register", { name: "w-1" });
    const credential = (r["result"] as { credential: string }).credential;
    // Its connection closes: no host session, the instance exits; the next hello with the
    // credential starts it over, while the name is this device's.
    const seat = await sb.raw();
    assert.equal((await seat.helloReply({ credential }))["ok"], true);
    seat.close();
    await until(() => store.identities.seat("ops", "w-1")?.instance?.ended != null);
    await (names as CloudNames).unregister("ops", "seat", "w-1");
    const again = await sb.raw();
    t.after(() => again.close());
    assert.equal(code(await again.helloReply({ credential })), "not_registered");
    assert.notEqual(store.identities.seat("ops", "w-1")?.instance?.ended, null, "none made");
  });

  // Fails if seat.register makes an instance when the name turns out not to be this device's
  // on the cloud (released meanwhile): not_registered, no seat written.
  it("seat.register, the name not held after all: not_registered, nothing written", async (t) => {
    const { conn, store } = await serve(t, {
      request: async () => ({ id: "1", ok: true, result: { holder: 1 } }),
    });
    store.identities.holderOf = () => null;
    const r = await conn.request("seat.register", { name: "w-9" });
    assert.equal(code(r), "not_registered");
    assert.equal(store.identities.seat("ops", "w-9"), null);
  });

  // Fails if a live instance whose holder is no longer the control plane's (registered again,
  // 4.14 as of !234) is kept, or one is ended for a name the cache does not show (not pulled).
  it("a live instance with a stale holder ends; the cache not showing the name: kept", async (t) => {
    const { conn, store, sb } = await serve(t, {
      names: [
        ["w-1", ME, 1],
        ["w-2", ME, 1],
      ],
      request: async () => ({ id: "1", ok: true, result: { holder: 1 } }),
    });
    const r = await conn.request("seat.register", { name: "w-1" });
    assert.equal(r["ok"], true, JSON.stringify(r));
    const credential = (r["result"] as { credential: string }).credential;
    const seat = await sb.raw();
    t.after(() => seat.close());
    assert.equal((await seat.helloReply({ credential }))["ok"], true);
    // A message handed to it, not finished: unconfirmed once the instance ends.
    const r2 = await conn.request("seat.register", { name: "w-2" });
    const w2 = await sb.raw();
    t.after(() => w2.close());
    await w2.helloReply({ credential: (r2["result"] as { credential: string }).credential });
    const sent = await w2.request("msg.publish", { subject: "seat.w-1", body: "hi" });
    const id = (sent["result"] as { id: string }).id;
    store.messaging.setStage(id, "w-1", "handed");
    const instance = () => store.identities.seat("ops", "w-1")?.instance;
    assert.match(instance()?.instance ?? "", /^1\./);
    const put = (names: { name: string; holder: number }[]) =>
      store.cloudLines.put({
        line: "ops",
        version: 2,
        retention_days: 14,
        rulesText: JSON.stringify({ version: 1 }),
        rulesProblem: null,
        names: names.map((n) => ({ kind: "seat", device: ME, ...n })),
        subscriptions: [],
      });
    put([]);
    assert.equal(instance()?.ended, null, "not shown: left alone");
    put([{ name: "w-1", holder: 1 }]);
    assert.equal(instance()?.ended, null, "the same holder");
    put([
      { name: "w-1", holder: 2 },
      { name: "w-2", holder: 1 },
    ]);
    assert.notEqual(instance()?.ended, null, "ended");
    assert.equal(code(await seat.next((f) => f["id"] === null, 3000)), "caller_changed");
    assert.equal(store.messaging.delivery(id, "w-1")?.stage, "unconfirmed");
    const ended = store
      .events()
      .filter((e) => e.type === "state" && e.seat === "w-1" && /holder/.test(e.reason ?? ""));
    assert.equal(ended.length, 1, "once");
    assert.match(ended[0]?.reason ?? "", /holder 1 is not the control plane's 2/);
  });

  // Fails if a name this device already holds is refused offline (5.0: what is registered
  // goes on by the cache), or the cloud is asked about it.
  it("a name already this device's: registered offline, the cloud not asked", async (t) => {
    let asked = 0;
    const { conn } = await serve(t, {
      names: [["w-1", ME]],
      request: async () => {
        asked++;
        throw new ProtocolError("offline", "not connected", { sent: false });
      },
    });
    assert.equal((await conn.request("seat.register", { name: "w-1" }))["ok"], true);
    assert.equal(asked, 0);
    assert.equal(code(await conn.request("seat.register", { name: "w-2" })), "offline");
    assert.equal(asked, 1);
  });

  // Fails if what changed while the cloud answered is not judged again: here config.json comes
  // to declare the name (a declared seat is not registered by seat.register, 4.14).
  it("judged again after the cloud's answer", async (t) => {
    let home = "";
    const { conn, sb } = await serve(t, {
      request: async () => {
        writeFileSync(
          join(home, "config.json"),
          JSON.stringify({
            version: 1,
            seats: [
              {
                line: "ops",
                name: "w-1",
                kind: "claude-code",
                run: "always",
                start: { argv: ["claude"], cwd: "/srv" },
              },
            ],
          }),
          { mode: 0o600 },
        );
        return { id: "1", ok: true, result: { holder: 1 } };
      },
    });
    home = sb.home;
    const r = await conn.request("seat.register", { name: "w-1" });
    assert.equal(code(r), "not_allowed");
    assert.match(String((r["error"] as Record<string, unknown>)["message"]), /declared/);
  });

  // Fails if seat.register does not take the name lock the declared seats and seat.unregister
  // share (CloudNames.locks): while another holds it, the registration waits.
  it("seat.register waits for the shared name lock", async (t) => {
    const { conn, names } = await serve(t, {
      request: async () => ({ id: "1", ok: true, result: { holder: 1 } }),
    });
    let release!: () => void;
    const holding = names?.locks.run("ops", "w-1", () => new Promise<void>((r) => (release = r)));
    let done = false;
    const registering = conn.request("seat.register", { name: "w-1" }).then((r) => {
      done = true;
      return r;
    });
    for (let i = 0; i < 20; i++) await new Promise((x) => setImmediate(x));
    assert.equal(done, false, "waiting for the lock");
    release();
    await holding;
    assert.equal((await registering)["ok"], true);
  });

  // Fails if two seat.register of one name run at once (both judged before the cloud answered,
  // both told they succeeded): the second waits, then is judged afresh, and the cloud is not
  // asked again for a name it has just given this device.
  it("one name at a time: the second waits for the first", async (t) => {
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    let asked = 0;
    const { conn } = await serve(t, {
      request: async () => {
        asked++;
        await held;
        return { id: "1", ok: true, result: { holder: 1 } };
      },
    });
    const first = conn.request("seat.register", { name: "w-1" });
    const second = conn.request("seat.register", { name: "w-1" });
    let secondDone = false;
    void second.then(() => {
      secondDone = true;
    });
    for (let i = 0; i < 20; i++) await new Promise((x) => setImmediate(x));
    assert.equal(asked, 1);
    assert.equal(secondDone, false, "waiting for the first");
    release();
    assert.equal((await first)["ok"], true);
    await second;
    assert.equal(asked, 1, "held now: not asked again");
  });
});
