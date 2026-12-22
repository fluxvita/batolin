import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import type { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { deviceSchemaOf, recordDeviceSchema } from "../../src/hub/lan/device-schemas.ts";
import {
  type HubSchema,
  hubSchema,
  mismatch,
  parseHubSchema,
} from "../../src/hub/lan/hub-schema.ts";
import { hubAcceptHandlers } from "../../src/local/hub-accept.ts";
import { VERSION } from "../../src/version.ts";
import { Sandbox } from "../helpers.ts";
import { code, result, rig } from "./lan-rig.ts";

// Decision 0040: a LAN hub is handed over only between equal hub storage versions, checked
// before anything freezes, refused as schema_mismatch naming whose batolin to upgrade.

const S = (core: number, lan: number, relay: number): HubSchema => ({ core, lan, relay });
const side = (name: string, schema: HubSchema | null) => ({
  device_name: name,
  version: "x",
  hub_schema: schema,
});

describe("hub storage versions compared (0040)", () => {
  // Fails if equal versions are a mismatch, or who upgrades is not: the side no number of which is
  // greater, the side not reported, both when each is greater somewhere; or both not reported is
  // checked.
  it("who upgrades", () => {
    assert.equal(mismatch(side("box", S(3, 6, 5)), side("laptop", S(3, 6, 5))), null);
    assert.deepEqual(mismatch(side("box", S(3, 5, 5)), side("laptop", S(3, 6, 5)))?.upgrade, [
      "box",
    ]);
    assert.deepEqual(mismatch(side("box", S(3, 6, 5)), side("laptop", S(2, 6, 5)))?.upgrade, [
      "laptop",
    ]);
    assert.deepEqual(mismatch(side("box", S(4, 5, 5)), side("laptop", S(3, 6, 5)))?.upgrade, [
      "box",
      "laptop",
    ]);
    assert.deepEqual(mismatch(side("box", S(3, 6, 5)), side("laptop", null))?.upgrade, ["laptop"]);
    assert.deepEqual(mismatch(side("box", null), side("laptop", S(3, 6, 5)))?.upgrade, ["box"]);
    assert.equal(mismatch(side("box", null), side("laptop", null)), null);
  });

  // Fails if a reported version not of the form {core, lan, relay} of non-negative integers is
  // taken, or one of that form is not.
  it("a reported version read", () => {
    assert.deepEqual(parseHubSchema({ core: 1, lan: 0, relay: 2 }), S(1, 0, 2));
    assert.equal(parseHubSchema(undefined), null);
    for (const bad of [{ core: 1, lan: 0 }, { core: -1, lan: 0, relay: 0 }, "1.2.3", [1, 2, 3]]) {
      assert.equal(parseHubSchema(bad), "bad", JSON.stringify(bad));
    }
    assert.equal(parseHubSchema({ core: 1, lan: 0, relay: 2, extra: 1 }), "bad");
  });
});

describe("a LAN hub's hand-over between hub storage versions (0040, 5.11)", () => {
  // Fails if a device's hello does not record what it says, the hub's reply does not give the
  // hub's own (`hub`), or a hello with a malformed hub_schema is taken.
  it("hello: recorded, the hub's own given; a malformed one refused", async (t) => {
    const r = await rig(t);
    // Not recorded before: what the hello says is what is recorded.
    r.reopen().prepare("DELETE FROM lan_device_schemas").run();
    const ch = await r.connectRaw(r.members.spare);
    const reply = await ch.hello();
    assert.equal(reply["ok"], true, JSON.stringify(reply));
    assert.deepEqual(reply["hub"], {
      device_name: null,
      version: VERSION,
      hub_schema: hubSchema(),
    });
    assert.deepEqual(deviceSchemaOf(r.reopen(), r.members.spare.device.id), {
      version: "0.2.0",
      hub_schema: hubSchema(),
    });
    const bad = await r.connectRaw(r.members.other);
    const said = await new Promise<Record<string, unknown>>((resolve) => {
      (
        bad as unknown as { waiting: Map<string, (f: Record<string, unknown>) => void> }
      ).waiting.set("hello", resolve);
      (bad as unknown as { ws: { send(s: string): void } }).ws.send(
        JSON.stringify({
          op: "hello",
          v: 1,
          device: { version: "0.2.0", hub_schema: { core: "14" } },
          queue: null,
        }),
      );
    });
    assert.equal((said["error"] as { code?: string } | undefined)?.code, "bad_request");
  });

  // Fails if a hand-over to a device whose last hello said another hub storage version, or none,
  // is proposed at all (check 1), or does not name the device to upgrade with both sides'
  // versions; or one between equal versions is refused.
  it("proposed: only between equal versions; the one to upgrade named", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const db = r.reopen();
    const other = r.members.other.device.id;
    const own = hubSchema();
    const propose = () => r.submit(admin, r.members.admin, "hub.handover", { device: other });
    recordDeviceSchema(db, other, "0.1.9", { ...own, lan: own.lan - 1 }, 1);
    const older = await propose();
    assert.equal(code(older), "schema_mismatch");
    const details = (older["error"] as { details: Record<string, unknown> }).details;
    assert.deepEqual(details["upgrade"], ["other"]);
    assert.deepEqual(details["target"], {
      device_name: "other",
      version: "0.1.9",
      hub_schema: { ...own, lan: own.lan - 1 },
    });
    assert.deepEqual((details["hub"] as Record<string, unknown>)["hub_schema"], own);
    assert.match(
      String((older["error"] as { message: string }).message),
      /upgrade batolin on other/,
    );
    db.prepare("DELETE FROM lan_device_schemas WHERE device = ?").run(other);
    const unsaid = await propose();
    assert.equal(code(unsaid), "schema_mismatch");
    assert.deepEqual(
      (unsaid["error"] as { details: { upgrade: string[] } }).details.upgrade,
      ["other"],
      "a target that never said: it upgrades",
    );
    recordDeviceSchema(db, other, "9.9.9", { ...own, core: own.core + 1 }, 1);
    const newer = await propose();
    assert.equal(code(newer), "schema_mismatch");
    assert.deepEqual((newer["error"] as { details: { upgrade: string[] } }).details.upgrade, [
      "the hub's device",
    ]);
    recordDeviceSchema(db, other, "0.2.0", own, 1);
    assert.equal(typeof result(await propose())["proposal_id"], "string");
  });

  // Fails if the target's second confirmation is taken while its version differs now from the
  // hub's (check 3: it changed after the proposal), or the proposal is then failed rather than
  // left pending, or the hub freezes; or, the versions equal again, it cannot be confirmed.
  it("the second confirmation: refused while they differ, the proposal left pending", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const target = await r.connect(r.members.other);
    const db = r.reopen();
    const other = r.members.other.device.id;
    const id = result(await r.submit(admin, r.members.admin, "hub.handover", { device: other }))[
      "proposal_id"
    ] as string;
    assert.equal(result(await r.decide(admin, r.members.admin, id))["state"], "pending");
    const own = hubSchema();
    recordDeviceSchema(db, other, "0.2.9", { ...own, relay: own.relay + 1 }, 2);
    assert.equal(code(await r.decide(target, r.members.other, id)), "schema_mismatch");
    const state = db.prepare("SELECT state FROM proposals WHERE id = ?").get(id) as {
      state: string;
    };
    assert.equal(state.state, "pending");
    const moving = db.prepare("SELECT state FROM lan_handovers WHERE proposal_id = ?").get(id) as {
      state: string;
    };
    assert.equal(moving.state, "staged", "not frozen");
    recordDeviceSchema(db, other, "0.2.0", own, 3);
    assert.deepEqual(result(await r.decide(target, r.members.other, id)), { state: "confirmed" });
  });
});

describe("hub accept's check before the second confirmation (0040, check 2)", () => {
  /** hub.accept {check: true} on a local process whose hub said `said` in its hello reply. */
  async function check(t: TestContext, said: unknown) {
    const sb = new Sandbox(t);
    const [, handler] = hubAcceptHandlers({
      home: sb.home,
      hub: {
        request: async () => ({}),
        openStream: async () => ({ close: () => {} }),
        hubOfHello: () => said,
      },
    })[0] as [string, (c: unknown) => Promise<unknown>];
    try {
      return await handler({
        caller: { kind: "operator" },
        request: { frame: { check: true, proposal_id: "P".repeat(22) } },
      });
    } catch (e) {
      return e;
    }
  }
  const hub = (schema: unknown) => ({ device_name: "box", version: "0.2.0", hub_schema: schema });

  // Fails if the second confirmation may go ahead against a hub whose storage version differs,
  // or that did not say one (a batolin from before 0040: it upgrades); or without a reply to
  // compare with (offline, not blamed on the hub); or is stopped between equal versions.
  it("equal: on; different, or the hub silent: schema_mismatch; no reply yet: offline", async (t) => {
    assert.deepEqual(await check(t, hub(hubSchema())), { under_way: null });
    const own = hubSchema();
    const older = (await check(t, hub({ ...own, core: own.core - 1 }))) as ProtocolError;
    assert.equal(older.code, "schema_mismatch");
    assert.deepEqual((older.extra["details"] as { upgrade: string[] }).upgrade, ["box"]);
    const silent = (await check(t, undefined)) as ProtocolError;
    assert.equal(silent.code, "schema_mismatch");
    assert.deepEqual((silent.extra["details"] as { upgrade: string[] }).upgrade, [
      "the hub's device",
    ]);
    const none = (await check(t, null)) as ProtocolError;
    assert.equal(none.code, "offline");
  });
});
