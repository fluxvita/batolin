import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addLanUser } from "../../src/hub/lan/accounts.ts";
import { CONTROL_OPS } from "../../src/local/cloud-proposals.ts";
import { result, rig } from "./lan-rig.ts";

// line.available (5.11, decision 0041): the lines a device's user may take part in, for btl
// start on a computer just joined.

describe("line.available", () => {
  // Fails if a user's own line, or one they work on, is not listed (the device takes part in
  // neither), another user's is, a parameter can name another user, or cloud.control does not
  // forward it.
  it("the caller's own and those worked on, never another's", async (t) => {
    const r = await rig(t);
    const db = r.reopen();
    const userOf = (id: string) =>
      (db.prepare("SELECT user FROM devices WHERE id = ?").get(id) as { user: string }).user;
    const julian = userOf(r.members.admin.device.id);
    const maria = userOf(r.members.other.device.id);
    const make = (owner: string, name: string) =>
      r.cloud.controlPlane.createLine(owner, { name, rules: '{"version": 1}' });
    make(julian, "team");
    make(julian, "alone");
    make(maria, "hers");
    const collaborate = (line: string, user: string) =>
      db
        .prepare("INSERT INTO collaborators (line, user_id, prefix, added) VALUES (?, ?, ?, 'now')")
        .run(line, user, `${line}-`);
    collaborate("team", maria);
    // A third user on maria's line: nothing of it is julian's to see.
    collaborate("hers", addLanUser(db, "ana"));
    const spare = await r.connect(r.members.spare);
    const other = await r.connect(r.members.other);
    assert.deepEqual(result(await spare.ask("line.available")), [
      { line: "alone", view: "owner" },
      { line: "team", view: "owner" },
    ]);
    const hers = [
      { line: "hers", view: "owner" },
      { line: "team", view: "collaborator", prefix: "team-" },
    ];
    assert.deepEqual(result(await other.ask("line.available")), hers);
    assert.deepEqual(result(await other.ask("line.available", { user: julian })), hers);
    assert.ok(CONTROL_OPS.includes("line.available"));
  });

  // Fails if a user with no line gets anything but an empty list.
  it("none: an empty list", async (t) => {
    const r = await rig(t);
    const spare = await r.connect(r.members.spare);
    assert.deepEqual(result(await spare.ask("line.available")), []);
  });
});
