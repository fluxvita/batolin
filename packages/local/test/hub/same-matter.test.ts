// Proposals that wait while the same is done by another (5.10 "superseded", #1021): answered with "not
// now" they stay for 15 minutes, and confirmed after all would do it once more.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addLanUser } from "../../src/hub/lan/accounts.ts";
import { PROPOSAL_KINDS, SAME_OBJECT } from "../../src/hub/proposals/proposals.ts";
import { result } from "./lan-rig.ts";
import { type Hub, hub, RULES } from "./people.ts";

type Side = Awaited<ReturnType<Hub["device"]>>;
type Asked = Record<string, unknown>;
const TEAM = { line: "team", user: "lan:alice" };
const DONE = { state: "cancelled", reason: "superseded" };
const WAITS = { state: "pending" };

async function people(t: Parameters<typeof hub>[0]) {
  // Not on the hub's own computer, as it sees them.
  const h = await hub(t, { peerAddress: "192.168.1.20" });
  addLanUser(h.db, "alice");
  const alice = await h.device(h.user("alice"), "laptop");
  const id = (asked: Asked) => result(asked)["proposal_id"] as string;
  const state = async (by: Side, asked: Asked) =>
    result(await by.ch.ask("proposal.get", { proposal_id: id(asked) }));
  const there = () =>
    (h.db.prepare("SELECT line FROM collaborators ORDER BY line").all() as { line: string }[]).map(
      (r) => r.line,
    );
  const invited = () => h.done(h.admin, "invite.create", h.invite({ open: undefined }));
  const joins = async () => {
    await invited();
    await h.done(alice, "invite.accept", { line: "team", join: true });
  };
  const waiting = async (by: Side) =>
    (result(await by.ch.ask("proposal.list")) as unknown as { proposal_id: string }[]).map(
      (p) => p.proposal_id,
    );
  /** cora, let in by a pairing code after she was invited: what opens to her waits for the owner. */
  const cora = async () => {
    const code = await h.added("cora");
    const invite = h.invite({ prefix: "cora-", bind: "lan:cora" });
    await h.done(h.admin, "invite.create", invite);
    const side = await (await h.pair(code, "coras")).side();
    const accept = () => h.done(side, "invite.accept", { line: "team", join: true });
    return { side, accept, on: { line: "team", user: "lan:cora" }, invite };
  };
  return { ...h, alice, id, state, there, invited, joins, waiting, cora };
}

describe("a proposal that waits while the same is done by another", () => {
  // Fails if a removal answered with "not now" takes somebody off once more, who was taken off by
  // another since, or left, was invited back and is there again.
  for (const how of ["taken off", "gone by herself"])
    it(`${how}, invited back: the old removal takes nobody off again`, async (t) => {
      const h = await people(t);
      await h.joins();
      const left = await h.ask(h.admin, "collaborator.remove", TEAM);
      await h.done(how === "taken off" ? h.admin : h.alice, "collaborator.remove", TEAM);
      assert.deepEqual(h.there(), []);
      assert.deepEqual(await h.state(h.admin, left), DONE);
      await h.joins();
      assert.notEqual((await h.decide(h.admin, left))["ok"], true);
      assert.deepEqual(h.there(), ["team"]);
    });

  // Fails if one of a kind is not void once another of it, for the same, is carried out; or if one for
  // something else is; or if whoever asked for it is not told, or it still counts as waiting.
  const cases: Record<
    string,
    (h: Awaited<ReturnType<typeof people>>) => Promise<{
      by: Side;
      same: object;
      other?: object;
    }>
  > = {
    "invite.create": async (h) => {
      addLanUser(h.db, "bob");
      const to = (name: string) =>
        h.invite({ open: undefined, prefix: `${name}-`, bind: `lan:${name}` });
      return { by: h.admin, same: to("alice"), other: to("bob") };
    },
    "invite.open": async (h) => {
      const cora = await h.cora();
      await cora.accept();
      return { by: h.admin, same: cora.on };
    },
    "invite.revoke": async (h) => {
      await h.invited();
      return { by: h.admin, same: TEAM };
    },
    "invite.accept": async (h) => {
      await h.invited();
      return { by: h.alice, same: { line: "team", join: true } };
    },
    "user.add": async (h) => ({ by: h.admin, same: { name: "bob" }, other: { name: "ann" } }),
    "user.reset": async (h) => {
      const bob = addLanUser(h.db, "bob");
      await h.device(bob, "bobs");
      return { by: h.admin, same: { name: "alice" }, other: { name: "bob" } };
    },
    "user.remove": async (h) => {
      addLanUser(h.db, "bob");
      return { by: h.admin, same: { name: "alice" }, other: { name: "bob" } };
    },
    "device.revoke": async (h) => {
      const [a, b] = [
        await h.device(h.user("alice"), "old"),
        await h.device(h.user("alice"), "older"),
      ];
      return {
        by: h.alice,
        same: { device: a.m.device.id },
        other: { device: b.m.device.id },
      };
    },
    "line.remove": async (h) => {
      await h.done(h.admin, "line.create", { name: "docs", rules: RULES });
      return { by: h.admin, same: { line: "team" }, other: { line: "docs" } };
    },
  };
  for (const [kind, set] of Object.entries(cases))
    it(kind, async (t) => {
      const h = await people(t);
      const { by, same, other } = await set(h);
      const waits = await h.ask(by, kind, same);
      const elsewhere = other === undefined ? null : await h.ask(by, kind, other);
      const second = await h.ask(by, kind, same);
      assert.equal(result(await h.decide(by, second))["state"], "confirmed");
      assert.deepEqual(await h.state(by, waits), DONE);
      const told = await by.ch.event(
        (f) => f["event"] === "proposal.decided" && f["proposal_id"] === h.id(waits),
      );
      assert.deepEqual([told?.["state"], told?.["reason"]], ["cancelled", "superseded"]);
      const list = await h.waiting(by);
      assert.ok(!list.includes(h.id(waits)));
      if (elsewhere === null) return;
      assert.deepEqual(await h.state(by, elsewhere), WAITS, "for something else");
      assert.ok(list.includes(h.id(elsewhere)));
    });

  // Fails if "for a new one, run this again" is no longer so.
  for (const [kind, code] of [
    ["user.add", "pair_code"],
    ["user.reset", "reset_code"],
  ] as const)
    it(`${kind}: asked again, it gives a code`, async (t) => {
      const h = await people(t);
      const params = { name: kind === "user.add" ? "bob" : "alice" };
      const waits = await h.ask(h.admin, kind, params);
      const first = await h.done(h.admin, kind, params);
      assert.deepEqual(await h.state(h.admin, waits), DONE);
      const again = await h.done(h.admin, kind, params);
      assert.equal(typeof again[code], "string");
      assert.notEqual(again[code], first[code]);
    });

  // Fails if a kind is looked at by what it is not done to; device.approve and user.admit are as the
  // hub makes them, of a join, and only their rows are looked at (user.admit:
  // admitting.test.ts; device.admit: own-computer.test.ts).
  it("each kind that has an object is tried above", () => {
    const made = ["device.approve", "user.admit", "device.admit"];
    const tried = [...Object.keys(cases), "collaborator.remove", ...made].sort();
    assert.deepEqual(PROPOSAL_KINDS.filter((k) => SAME_OBJECT[k] !== null).sort(), tried);
    assert.deepEqual(SAME_OBJECT["device.approve"], ["device"]);
    assert.deepEqual(SAME_OBJECT["user.admit"], ["invite"]);
    assert.deepEqual(SAME_OBJECT["device.admit"], ["invite"]);
  });
});

describe("what stays", () => {
  // Fails if one that fails takes the others with it: nothing was done.
  it("one that could not be carried out: the others wait on", async (t) => {
    const h = await people(t);
    await h.invited();
    const [waits, fails] = [
      await h.ask(h.alice, "invite.accept", { line: "team", join: true }),
      await h.ask(h.alice, "invite.accept", { line: "team", join: true }),
    ];
    result(await h.alice.ch.ask("invite.decline", { line: "team" }));
    assert.match(JSON.stringify(await h.decide(h.alice, fails)), /invite_invalid/);
    assert.deepEqual(await h.state(h.alice, waits), WAITS);
    const told = h.alice.ch.unasked.filter((f) => f["proposal_id"] === h.id(waits));
    assert.deepEqual(told, [], "nor is anything said of them");
  });

  // Fails if two changes of one line's rules, or of one device's lines, are taken for the same.
  it("two that may differ: each is judged by itself", async (t) => {
    const h = await people(t);
    const rules = (names: string[]) => ({
      ...{ line: "team", base: h.base() },
      rules: JSON.stringify({ version: 1, names }),
    });
    const [one, two] = [
      await h.ask(h.admin, "line.rules", rules(["dev"])),
      await h.ask(h.admin, "line.rules", rules(["ops"])),
    ];
    result(await h.decide(h.admin, one));
    assert.deepEqual(await h.state(h.admin, two), WAITS);
    assert.match(JSON.stringify(await h.decide(h.admin, two)), /rules_changed/);
  });

  // Fails if somebody off a line leaves behind what is to open seats to them, or an invitation that
  // may bring them back goes with them; or what is of another line or person does.
  it("off a line: what opens seats to them goes, an invitation and others' stay", async (t) => {
    const h = await people(t);
    const cora = await h.cora();
    const again = await h.ask(h.admin, "invite.create", { ...cora.invite, open: undefined });
    await cora.accept();
    const open = await h.ask(h.admin, "invite.open", cora.on);
    const alice = await h.ask(h.admin, "invite.create", h.invite({ open: undefined }));
    await h.done(cora.side, "collaborator.remove", cora.on);
    assert.deepEqual(await h.state(h.admin, open), {
      ...{ state: "cancelled", reason: "collaborator_gone" },
    });
    for (const p of [again, alice]) assert.deepEqual(await h.state(h.admin, p), WAITS);
  });
});
