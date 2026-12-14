import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PROPOSALS_CHANGED_MIN_MS } from "../../src/hub/device/server.ts";
import { type Channel, result, rig } from "./lan-rig.ts";

// proposals.changed (5.11, #258): a LAN hub tells the online devices of the accounts that may
// decide a proposal when it enters pending, leaves it, or its confirmer changes; at most once a
// second per device, more merged. Against a real hub on loopback, through lan-rig's devices.

const changed = (ch: Channel) =>
  ch.unasked.filter((f) => f["event"] === "proposals.changed").length;

describe("proposals.changed (5.11)", () => {
  // Fails if a proposal entering pending is not told to its confirmer's devices online (each of
  // them), is told to another account's device, or changes within a second are not merged into
  // one more, sent once the second is up.
  it("to the confirmer's devices online; at most once a second each", async (t) => {
    const r = await rig(t);
    const { admin, spare, other } = r.members;
    const a = await r.connect(admin);
    const s = await r.connect(spare);
    const o = await r.connect(other);
    // julian's device.revoke of spare: julian's to confirm.
    const first = result(await r.submit(a, admin, "device.revoke", { device_name: "spare" }));
    assert.ok(await a.event((f) => f["event"] === "proposals.changed"), "admin told");
    assert.ok(await s.event((f) => f["event"] === "proposals.changed"), "spare told");
    // Two more changes within the second: merged into one, after it.
    result(await r.submit(a, admin, "device.revoke", { device_name: "box" }));
    assert.deepEqual(result(await r.decide(a, admin, first["proposal_id"] as string, "reject")), {
      state: "rejected",
    });
    assert.equal(changed(a), 1, "within the second: not yet");
    await new Promise((resolve) => setTimeout(resolve, PROPOSALS_CHANGED_MIN_MS + 300));
    assert.equal(changed(a), 2, "merged into one, once the second was up");
    assert.equal(changed(s), 2);
    assert.equal(changed(o), 0, "maria's device: none of hers");
    assert.equal(PROPOSALS_CHANGED_MIN_MS, 1000);
  });
});
