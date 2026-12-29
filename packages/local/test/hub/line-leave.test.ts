// A collaborator leaves a line with no passphrase and nobody confirming (5.10 `line.leave`, decision
// record 0063): the same as when they confirm it, and theirs alone to do.

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { FROZEN_OPS } from "../../src/hub/device/server.ts";
import { addLanUser } from "../../src/hub/lan/accounts.ts";
import { CONTROL_OPS } from "../../src/local/cloud-proposals.ts";
import { result } from "./lan-rig.ts";
import { hub } from "./people.ts";

type Row = Record<string, unknown>;
const TEAM = { line: "team", user: "lan:alice" };

/** team with alice on it, on two computers, and seats opened to her; and bob on it. */
async function team(t: TestContext) {
  // Not on the hub's own computer, as it sees them.
  const h = await hub(t, { peerAddress: "192.168.1.20" });
  const sides: Record<string, Awaited<ReturnType<typeof h.device>>> = {};
  for (const name of ["alice", "bob"]) {
    addLanUser(h.db, name);
    const side = await h.device(h.user(name), `${name}-laptop`);
    sides[name] = side;
    await h.done(h.admin, "invite.create", h.invite({ prefix: `${name}-`, bind: `lan:${name}` }));
    await h.done(side, "invite.accept", { line: "team", join: true });
  }
  const alice = sides["alice"] as (typeof sides)[string];
  const tower = await h.device(h.user("alice"), "alice-tower");
  await h.done(tower, "device.lines", { device: tower.m.device.id, lines: ["team"], base: [] });
  for (const o of await h.opening(h.admin)) {
    await h.done(h.admin, "invite.open", { line: "team", user: o["user"] });
  }
  const id = { [alice.m.device.id]: "laptop", [tower.m.device.id]: "tower" };
  const named = (text: string) =>
    Object.entries(id).reduce((s, [device, name]) => s.replaceAll(device, name), text);
  /** What the hub has of the line and has told of it, without what differs from run to run. */
  const there = () => {
    const all = (sql: string) => h.db.prepare(sql).all() as Row[];
    return {
      people: all(
        "SELECT a.name FROM collaborators c JOIN lan_accounts a USING (user_id) ORDER BY 1",
      ).map((r) => r["name"]),
      rules: h.rules(),
      devices: named(
        JSON.stringify(
          all("SELECT device, line FROM device_lines WHERE line = 'team'").map((r) => r),
        ),
      ).match(/laptop|tower/g),
      told: ["joseph", "alice", "bob"].map((n) =>
        [...h.told(n, "collaborator.left"), ...h.told(n, "collaborator.removed")].map(
          // When, and which of two devices comes first by its id, differ from run to run.
          ({ at, devices, ...e }) => ({
            ...(JSON.parse(named(JSON.stringify(e))) as Row),
            ...{ when: typeof at, devices: (devices as string[])?.map(named).toSorted() },
          }),
        ),
      ),
    };
  };
  return { ...h, alice, tower, bob: sides["bob"] as typeof alice, there };
}

describe("line.leave", () => {
  // Fails if leaving so does more or less than the person's own confirmed collaborator.remove: they
  // stay on the list or in the rules, one of their computers stays on the line, somebody is not
  // told, or another person's goes.
  it("the same as confirmed by them", async (t) => {
    const [now, confirmed] = [await team(t), await team(t)];
    assert.deepEqual(now.there(), confirmed.there());
    assert.deepEqual(now.there().people, ["alice", "bob"]);
    assert.deepEqual(now.there().devices?.toSorted(), ["laptop", "tower"]);
    assert.match(JSON.stringify(now.rules()), /lan:alice/);
    assert.deepEqual(result(await now.alice.ch.ask("line.leave", { line: "team" })), {});
    await confirmed.done(confirmed.alice, "collaborator.remove", TEAM);
    const after = now.there();
    assert.deepEqual(after, confirmed.there());
    assert.deepEqual([after.people, after.devices], [["bob"], null]);
    assert.doesNotMatch(JSON.stringify(after.rules), /lan:alice/);
    assert.match(JSON.stringify(after.rules), /lan:bob/);
    assert.deepEqual(
      after.told.map((all) => all.length),
      [1, 1, 0],
    );
  });

  // Fails if the owner of a line can leave it so: nobody would own it, and nobody could change it.
  it("the owner: refused, and it is as it was", async (t) => {
    const h = await team(t);
    const before = h.there();
    const no = await h.admin.ch.ask("line.leave", { line: "team" });
    assert.equal((no["error"] as Row)["code"], "not_allowed");
    assert.deepEqual(h.there(), before);
  });

  // Fails if somebody who is not on a line changes it, or is told that there is one of that name.
  it("not on it: as if there were none; a name that is not one", async (t) => {
    const h = await team(t);
    await h.done(h.admin, "line.create", { name: "secret", rules: '{"version": 1}' });
    const said = async (line: unknown) => (await h.alice.ch.ask("line.leave", { line }))["error"];
    const [there, none] = [await said("secret"), await said("nowhere")] as [Row, Row];
    assert.equal(there["code"], "not_found");
    assert.deepEqual(there, {
      ...none,
      message: String(none["message"]).replace("nowhere", "secret"),
    });
    for (const bad of ["Team!", 7, undefined]) {
      assert.equal(((await said(bad)) as Row)["code"], "bad_request");
    }
    result(await h.alice.ch.ask("line.leave", { line: "team" }));
    assert.equal(((await said("team")) as Row)["code"], "not_found", "left already");
  });

  // Fails if what waits about somebody who left is there still: confirmed later, it would take them
  // off once more after they were let in again, or open seats to somebody who is gone.
  it("what waited about it is void, and who asked for it is told", async (t) => {
    const h = await team(t);
    const waits = await h.ask(h.admin, "collaborator.remove", TEAM);
    const get = async () =>
      result(await h.admin.ch.ask("proposal.get", { proposal_id: result(waits)["proposal_id"] }));
    assert.deepEqual(await get(), { state: "pending" });
    result(await h.tower.ch.ask("line.leave", { line: "team" }));
    assert.deepEqual(await get(), { state: "cancelled", reason: "superseded" });
  });

  // Fails if a hub that hands over takes a leave the next hub would know nothing of, or a session is
  // let through to it: only cloud.control sends it on, which is an operator's.
  it("not while the hub hands over; and asked by a person alone", () => {
    assert.ok(FROZEN_OPS.has("line.leave"));
    assert.ok(CONTROL_OPS.includes("line.leave"));
  });
});
