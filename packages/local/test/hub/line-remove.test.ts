import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ControlError } from "../../src/hub/control/errors.ts";
import { Proposals } from "../../src/hub/proposals/proposals.ts";
import { CONTROL_OPS } from "../../src/local/cloud-proposals.ts";
import { code, result, rig } from "./lan-rig.ts";

// line.remove and line.contents on a LAN hub (5.10, 5.11, decision 0047), over real connections.

const RULES = '{"version": 1}';

/** joseph's line `team`: box and spare on it, and maria, a collaborator, with other. */
async function team(t: Parameters<typeof rig>[0]) {
  const r = await rig(t);
  const db = r.reopen();
  const userOf = (id: string) =>
    (db.prepare("SELECT user FROM devices WHERE id = ?").get(id) as { user: string }).user;
  const { admin, spare, other } = r.members;
  const joseph = userOf(admin.device.id);
  const maria = userOf(other.device.id);
  const cp = r.cloud.controlPlane;
  cp.createLine(joseph, {
    name: "team",
    rules: JSON.stringify({
      version: 2,
      sources: { ci: { publish: ["t.ci.>"] } },
      devices: [{ match: ["ci"], device: spare.device.id }],
    }),
  });
  db.prepare(
    "INSERT INTO collaborators (line, user_id, prefix, added) VALUES ('team', ?, 'maria', 'now')",
  ).run(maria);
  for (const m of [admin, spare, other]) cp.setDeviceLines(m.device.id, ["team"]);
  cp.nameRegister(
    { device: spare.device.id, user: joseph },
    { line: "team", kind: "seat", name: "dev" },
  );
  cp.nameRegister(
    { device: spare.device.id, user: joseph },
    { line: "team", kind: "source", name: "ci" },
  );
  cp.nameRegister(
    { device: other.device.id, user: maria },
    { line: "team", kind: "seat", name: "maria-1" },
  );
  return { ...r, db, cp, joseph, maria };
}
/** The notices of a hello's reply. */
const noticesOf = (hello: Record<string, unknown>) =>
  (hello["notices"] as Record<string, unknown>[]).filter((n) => n["event"] === "line.removed");

describe("line.remove", () => {
  // Fails if the confirmation page is not given who and what goes, a confirmed removal leaves
  // the line, a device is not told its lines, or a notice does not reach each device of the
  // owner and the collaborator with that user's devices, and the device's name to its user only.
  it("confirmed: gone, everyone told", async (t) => {
    const r = await team(t);
    const { admin, spare, other } = r.members;
    const box = await r.connect(admin);
    const hers = await r.connect(other);
    const made = result(await r.submit(box, admin, "line.remove", { line: "team" }));
    const id = made["proposal_id"] as string;
    const content = result(await box.ask("proposal.show", { proposal_id: id }))["content"] as {
      params: Record<string, unknown>;
    };
    assert.deepEqual(content.params, {
      line: "team",
      devices_shown: [
        { device: admin.device.id, name: "box" },
        { device: spare.device.id, name: "spare" },
      ],
      collaborators_shown: [{ user: "lan:maria", name: "maria", prefix: "maria", devices: 1 }],
      names_released: [
        { name: "ci", kind: "source", device_name: "spare" },
        { name: "dev", kind: "seat", device_name: "spare" },
        { name: "maria-1", kind: "seat", device_name: null },
      ],
    });
    assert.equal(result(await r.decide(box, admin, id))["state"], "confirmed");
    for (const ch of [box, hers]) {
      const told = await ch.event((f) => f["event"] === "lines.changed");
      assert.deepEqual(told?.["lines"], []);
    }
    // spare was offline: its next hello has the notice.
    const later = await r.connectRaw(spare);
    const [own] = noticesOf(await later.hello());
    const { at, seq, version, ...rest } = own as Record<string, unknown>;
    assert.ok(typeof at === "number" && typeof seq === "number" && Number(version) > 1);
    assert.deepEqual(rest, {
      event: "line.removed",
      line: "team",
      proposal_id: id,
      by: "box",
      owner: true,
      devices: [admin.device.id, spare.device.id].sort(),
    });
    const again = await r.connectRaw(other);
    const [theirs] = noticesOf(await again.hello());
    assert.equal(theirs?.["owner"], false);
    assert.equal(theirs?.["by"], null);
    assert.deepEqual(theirs?.["devices"], [other.device.id]);
  });

  // Fails if someone not the owner may ask for it, no such line is told apart from another's,
  // or what the hub adds is taken from the device.
  it("the owner only; what is shown is the hub's to add", async (t) => {
    const r = await team(t);
    const { admin, other } = r.members;
    const box = await r.connect(admin);
    const hers = await r.connect(other);
    const ask = async (
      ch: typeof box,
      m: typeof admin,
      params: Record<string, unknown>,
    ): Promise<unknown> => code(await r.submit(ch, m, "line.remove", params));
    assert.equal(await ask(hers, other, { line: "team" }), "not_allowed");
    assert.equal(await ask(box, admin, { line: "none" }), "not_allowed");
    assert.equal(await ask(box, admin, { line: "team", devices_shown: [] }), "bad_request");
    assert.equal(await ask(box, admin, { line: "No Such" }), "bad_request");
  });

  // Fails if one can be made anywhere but on a device (a page of a hub's, which shows none of what
  // the command shows before it asks).
  it("from a device only", async (t) => {
    const r = await team(t);
    const proposals = new Proposals({ db: r.db, origin: "lan:x", control: r.cp });
    t.after(() => proposals.close());
    const make = (device: string | null) =>
      proposals.create(
        { kind: "line.remove", params: { line: "team" } },
        { user: r.joseph, device },
      );
    assert.throws(
      () => make(null),
      (e: unknown) => e instanceof ControlError && e.code === "not_allowed",
    );
    assert.equal(
      proposals.get(make(r.members.admin.device.id).proposal_id)?.content.kind,
      "line.remove",
    );
  });

  // Fails if the owner is told, before or as they confirm, what a collaborator's device is called
  // or which it is (6.2), rather than how many there are.
  it("a collaborator's devices: how many, never which", async (t) => {
    const r = await team(t);
    const { admin, other } = r.members;
    r.db.prepare("UPDATE devices SET name = 'marias-secret' WHERE id = ?").run(other.device.id);
    const box = await r.connect(admin);
    const made = result(await r.submit(box, admin, "line.remove", { line: "team" }));
    const id = made["proposal_id"] as string;
    for (const told of [
      result(await box.ask("line.contents", { line: "team" })),
      result(await box.ask("proposal.show", { proposal_id: id })),
    ]) {
      const text = JSON.stringify(told);
      assert.ok(text.includes("lan:maria"), text);
      assert.ok(!text.includes("marias-secret") && !text.includes(other.device.id), text);
    }
  });

  // Fails if one confirmed after a collaborator took part with one device more, or less, goes
  // through; or not when only which of their devices it is has changed.
  it("a collaborator's devices, by their number", async (t) => {
    const r = await team(t);
    const { admin, other } = r.members;
    const second = "S".repeat(43);
    r.cp.addDevice({ id: second, user: r.maria, name: "second" });
    const box = await r.connect(admin);
    const outcome = async (change: () => void) => {
      const made = result(await r.submit(box, admin, "line.remove", { line: "team" }));
      change();
      const done = result(await r.decide(box, admin, made["proposal_id"] as string));
      return [done["state"], done["reason"] ?? null];
    };
    const theirs = (a: string[], b: string[]) => {
      r.cp.setDeviceLines(other.device.id, a);
      r.cp.setDeviceLines(second, b);
    };
    assert.deepEqual(await outcome(() => theirs(["team"], ["team"])), ["failed", "lines_changed"]);
    assert.deepEqual(await outcome(() => theirs([], [])), ["failed", "lines_changed"]);
    theirs(["team"], []);
    assert.deepEqual(await outcome(() => theirs([], ["team"])), ["confirmed", null]);
  });

  // Fails if one confirmed after a device joined the line goes through (who confirmed did not
  // see that device), or changes anything.
  it("a device joined meanwhile: failed, lines_changed", async (t) => {
    const r = await team(t);
    const { admin, spare } = r.members;
    r.cp.setDeviceLines(spare.device.id, []);
    const box = await r.connect(admin);
    const made = result(await r.submit(box, admin, "line.remove", { line: "team" }));
    r.cp.setDeviceLines(spare.device.id, ["team"]);
    const done = result(await r.decide(box, admin, made["proposal_id"] as string));
    assert.deepEqual([done["state"], done["reason"]], ["failed", "lines_changed"]);
    assert.ok(r.cp.devicesOf("team").includes(spare.device.id));
  });

  // Fails if a proposal about the line alone still waits after it (or can be confirmed), or one
  // about another line is void with it.
  it("proposals about it alone are void", async (t) => {
    const r = await team(t);
    const { admin } = r.members;
    r.cp.createLine(r.joseph, { name: "side", rules: RULES });
    const box = await r.connect(admin);
    const submit = async (line: string) =>
      result(await r.submit(box, admin, "line.remove", { line }))["proposal_id"] as string;
    const [first, second, side] = [
      await submit("team"),
      await submit("team"),
      await submit("side"),
    ];
    const kicked = result(
      await r.submit(box, admin, "collaborator.remove", { line: "team", user: "lan:maria" }),
    )["proposal_id"] as string;
    assert.equal(result(await r.decide(box, admin, first))["state"], "confirmed");
    const state = (id: string) => ({
      ...r.db.prepare("SELECT state, reason FROM proposals WHERE id = ?").get(id),
    });
    assert.deepEqual(state(second), { state: "cancelled", reason: "superseded" });
    assert.deepEqual(state(kicked), { state: "cancelled", reason: "line_removed" });
    assert.deepEqual(state(side), { state: "pending", reason: null });
  });
});

describe("line.contents", () => {
  // Fails if the owner is not given each device with its names and whether it is connected, a
  // collaborator or no such line gets anything but not_allowed, or cloud.control does not
  // forward it.
  it("the owner sees what is on it; nobody else", async (t) => {
    const r = await team(t);
    const { admin, other } = r.members;
    const box = await r.connect(admin);
    const hers = await r.connect(other);
    assert.deepEqual(result(await box.ask("line.contents", { line: "team" })), {
      line: "team",
      devices: [
        { device_name: "box", connected: true, seats: [], sources: [] },
        { device_name: "spare", connected: false, seats: ["dev"], sources: ["ci"] },
      ],
      collaborators: [
        {
          user: "lan:maria",
          name: "maria",
          prefix: "maria",
          devices: 1,
          seats: ["maria-1"],
          sources: [],
        },
      ],
      queued: 0,
    });
    assert.equal(code(await hers.ask("line.contents", { line: "team" })), "not_allowed");
    assert.equal(code(await box.ask("line.contents", { line: "none" })), "not_allowed");
    assert.equal(code(await box.ask("line.contents", { line: 3 })), "bad_request");
    assert.ok(CONTROL_OPS.includes("line.contents"));
  });
});
