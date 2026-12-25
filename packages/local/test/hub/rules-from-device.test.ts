import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { code, result, rig } from "./lan-rig.ts";

// line.rules on a LAN hub from a device whose hello says which rules versions it reads (4.15, 5.10):
// one that was given the rules in force without some part does not change them.

describe("line.rules by a device that does not read the rules in force", () => {
  // Fails if the versions of the hello do not reach the check: an old device's rules would take out,
  // unseen, what it was not given; or a device that reads them all could not change them.
  it("refused by its hello, and taken from one that reads them", async (t) => {
    const r = await rig(t);
    const db = r.reopen();
    const me = r.members.admin;
    const { user } = db.prepare("SELECT user FROM devices WHERE id = ?").get(me.device.id) as {
      user: string;
    };
    const rules = { version: 4, limits: { person_seat_hour: 5 } };
    r.cloud.controlPlane.createLine(user, { name: "team", rules: JSON.stringify(rules) });
    r.cloud.controlPlane.setDeviceLines(me.device.id, ["team"]);
    const push = async (rules_versions: number[]) => {
      const ch = await r.connectRaw(me);
      assert.equal((await ch.hello({ rules_versions }))["ok"], true);
      const pulled = result(await ch.ask("sync.pull", { lines: ["team"] }));
      const [snapshot] = pulled["snapshots"] as { rules_version: string; rules: object }[];
      return r.submit(ch, me, "line.rules", {
        line: "team",
        base: snapshot?.rules_version,
        rules: JSON.stringify({ ...snapshot?.rules, names: ["dev"] }),
      });
    };
    assert.equal(code(await push([1, 2, 3])), "not_allowed");
    assert.ok(result(await push([1, 2, 3, 4]))["proposal_id"]);
  });
});
