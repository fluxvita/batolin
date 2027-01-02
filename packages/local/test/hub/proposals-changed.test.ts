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
    // Pass a closure so DeviceServer reads global Date.now() dynamically once mock.timers enables.
    const r = await rig(t, { now: () => Date.now() });
    const { admin, spare, other } = r.members;
    const a = await r.connect(admin);
    const s = await r.connect(spare);
    const o = await r.connect(other);
    const realNow = Date.now;
    const realSetTimeout = globalThis.setTimeout;
    const waitUntil = async (pred: () => boolean, msg: string, ms = 5_000) => {
      const end = realNow() + ms;
      while (!pred()) {
        if (realNow() >= end) assert.fail(msg);
        await new Promise((resolve) => realSetTimeout(resolve, 10));
      }
    };
    // Hold Date and setTimeout so a pause cannot expire the 1 s merge window before we check.
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: realNow() });
    try {
      // joseph's device.revoke of spare: joseph's to confirm.
      const first = result(await r.submit(a, admin, "device.revoke", { device_name: "spare" }));
      await waitUntil(
        () => changed(a) === 1 && changed(s) === 1,
        "initial proposals.changed did not arrive",
      );
      // Two more changes within the second: merged into one, after it.
      result(await r.submit(a, admin, "device.revoke", { device_name: "box" }));
      assert.deepEqual(result(await r.decide(a, admin, first["proposal_id"] as string, "reject")), {
        state: "rejected",
      });
      assert.equal(changed(a), 1, "within the second: not yet");
      t.mock.timers.tick(PROPOSALS_CHANGED_MIN_MS - 1);
      await new Promise((resolve) => realSetTimeout(resolve, 20));
      assert.equal(changed(a), 1, "not before 1 s");
      assert.equal(changed(s), 1, "not before 1 s");
      t.mock.timers.tick(1);
      await waitUntil(
        () => changed(a) === 2 && changed(s) === 2,
        "merged proposals.changed did not arrive",
      );
      assert.equal(changed(o), 0, "maria's device: none of hers");
      assert.equal(PROPOSALS_CHANGED_MIN_MS, 1000);
    } finally {
      t.mock.timers.reset();
    }
  });
});
