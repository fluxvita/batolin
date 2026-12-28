// Which hub a line's names are asked of, with two registrations (decision 0043, #529): the first
// part of what is gone by line. Nothing here is to be had by a person yet: there is one
// registration at most.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Hubs } from "../src/local/hubs.ts";
import { assertNotRoot } from "./helpers.ts";
import { twoHubs } from "./two-hubs.ts";

assertNotRoot();

const settled = () => new Promise((r) => setTimeout(r, 20));

describe("one registration", () => {
  // Fails if anything stands between the parts there are and who uses them: what one hub does must
  // not depend on what several need.
  it("the parts themselves are given out, and it is asked of any line", (t) => {
    const w = twoHubs(t, [], { only: "first" });
    const { cloudNames, declaredSeats, existingSeats, declaredHolds } = w.a.parts;
    assert.equal(w.hubs.cloudNames, cloudNames);
    assert.equal(w.hubs.declaredSeats, declaredSeats);
    assert.equal(w.hubs.existingSeats, existingSeats);
    assert.equal(w.hubs.declaredHolds, declaredHolds);
    assert.equal(w.hubs.on("nowhere")?.hub, "");
    assert.equal(w.hubs.deviceIdOn("nowhere"), w.a.device);
  });
});

describe("two registrations", () => {
  // Fails if a name is looked for, or registered, at the hub its line is not on; or by this
  // device's id at the other.
  it("a line's names: its own hub's", async (t) => {
    const w = twoHubs(t);
    w.joined(w.a, "alpha", { dev: w.a.device, theirs: w.b.device });
    w.joined(w.b, "beta", { ops: w.b.device });
    const { cloudNames: names } = w.hubs;
    assert.deepEqual(
      [names.holds("alpha", "seat", "dev"), names.holds("beta", "seat", "ops")],
      [true, true],
    );
    // The other registration's id is another device's here.
    assert.equal(names.holds("alpha", "seat", "theirs"), false);
    assert.equal(names.named("alpha", "seat", "theirs"), true);
    assert.deepEqual(
      [w.hubs.deviceIdOn("alpha"), w.hubs.deviceIdOn("beta")],
      [w.a.device, w.b.device],
    );
    w.a.answer = () => ({ ok: true, result: { holder: 3 } });
    w.b.answer = () => ({ ok: true, result: { holder: 9 } });
    assert.equal(await names.register("beta", "seat", "new"), 9);
    assert.equal(names.holderOf("beta", "seat", "new"), 9);
    await names.unregister("alpha", "seat", "dev");
    assert.deepEqual(
      [w.a.asked, w.b.asked],
      [["name.unregister alpha/dev"], ["name.register beta/new"]],
    );
    assert.equal(names.holds("alpha", "seat", "dev"), false);
  });

  // Fails if one hub away keeps the other's from being asked, or answers for it.
  it("one is away: its lines alone", async (t) => {
    const w = twoHubs(t);
    w.joined(w.a, "alpha");
    w.joined(w.b, "beta");
    w.a.up = false;
    w.a.answer = () => {
      throw new Error("not to be asked");
    };
    assert.equal(await w.hubs.cloudNames.register("beta", "seat", "dev"), 1);
    assert.deepEqual(w.a.asked, []);
  });

  // Fails if a line on no hub is answered for by the first, or a request about it goes to any.
  it("a line on none: not taken part in; nobody is asked", async (t) => {
    const w = twoHubs(t, [{ line: "own", name: "dev" }]);
    w.joined(w.a, "alpha", { dev: w.a.device });
    const { cloudNames: names, declaredSeats, existingSeats, declaredHolds } = w.hubs;
    assert.equal(w.hubs.on("own"), null);
    assert.equal(w.hubs.deviceIdOn("own"), null);
    assert.deepEqual(
      [names.isJoined("own"), names.holds("own", "seat", "dev"), names.named("own", "seat", "dev")],
      [false, false, false],
    );
    assert.equal(names.holderOf("own", "seat", "dev"), null);
    assert.deepEqual(
      [declaredSeats.notRegistered("own", "dev"), declaredSeats.lastError("own", "dev")],
      [false, null],
    );
    assert.deepEqual(
      [existingSeats.pending("own", "dev"), existingSeats.source("own", "gh")],
      [false, null],
    );
    assert.deepEqual(declaredHolds.state("own", "dev"), { hold: "pending", problem: null });
    for (const ask of [names.register, names.unregister])
      await assert.rejects(ask("own", "seat", "dev"), { code: "not_joined" });
    assert.deepEqual([w.a.asked, w.b.asked], [[], []]);
    assert.equal(await names.locks.run("own", "dev", async () => "ran"), "ran");
  });

  // Fails if a line left and not told of yet (0035) is of no hub, or of the first: the one it was
  // on would never hear that it was left.
  it("left, its hub not told yet: still that hub's", (t) => {
    const w = twoHubs(t);
    w.joined(w.b, "beta");
    w.b.parts.leaving.add("beta");
    w.store.cloudLines.of("second").setJoined([]);
    assert.equal(w.hubs.on("beta")?.hub, "second");
    w.b.parts.leaving.remove("beta");
    assert.equal(w.hubs.on("beta"), null);
  });

  // Fails if there is a lock for each hub, or one for the lines on none: a line that joins, or goes
  // to another hub, while a name of it is being claimed would have that hub register it meanwhile.
  it("one thing at a time with a name, wherever its line goes meanwhile", async (t) => {
    const w = twoHubs(t);
    const order: string[] = [];
    const held = (said: string) => {
      let go = () => {};
      const gate = new Promise<void>((r) => {
        go = r;
      });
      const done = w.hubs.cloudNames.locks.run("alpha", "dev", async () => {
        order.push(`${said} begins`);
        await gate;
        order.push(`${said} ends`);
      });
      return { go, done };
    };
    /** What a hub's own parts do with the name (DeclaredSeats, ExistingSeats). */
    const its = (h: typeof w.a, said: string) =>
      h.parts.cloudNames.locks.run("alpha", "dev", async () => void order.push(said));

    const claim = held("on none");
    w.joined(w.a, "alpha");
    const first = its(w.a, "the first's");
    await settled();
    assert.deepEqual(order, ["on none begins"]);
    claim.go();
    await Promise.all([claim.done, first]);

    const again = held("on the first");
    w.store.cloudLines.of("").setJoined([]);
    w.joined(w.b, "alpha");
    const second = its(w.b, "the second's");
    await settled();
    assert.equal(order.at(-1), "on the first begins");
    again.go();
    await Promise.all([again.done, second]);
    assert.deepEqual(order, [
      ...["on none begins", "on none ends", "the first's"],
      ...["on the first begins", "on the first ends", "the second's"],
    ]);
  });

  // Fails if what is put into each reaches one alone: it would be silent, for nothing is thrown.
  it("the declared seats and what is put into each: both", async (t) => {
    const w = twoHubs(t);
    w.joined(w.a, "alpha");
    w.joined(w.b, "beta");
    for (const h of [w.a, w.b])
      h.answer = () => ({
        ok: false,
        error: { code: "not_allowed", message: `no, says ${h.hub}` },
      });
    const told: string[] = [];
    w.hubs.each((h) => {
      h.declaredSeats.retrying = (line, seat, code) =>
        told.push(`${h.hub}:${line}/${seat} ${code}`);
    });
    await settled();
    // Declared after the pulls, which have each hub's seats registered by themselves.
    w.config.seats.push({ line: "alpha", name: "dev" }, { line: "beta", name: "ops" });
    assert.deepEqual([w.a.asked, w.b.asked], [[], []]);
    await w.hubs.declaredSeats.reconcile();
    assert.deepEqual(
      [w.a.asked, w.b.asked],
      [["name.register alpha/dev"], ["name.register beta/ops"]],
    );
    assert.deepEqual(told.sort(), [":alpha/dev not_allowed", "second:beta/ops not_allowed"]);
    assert.equal(w.hubs.declaredSeats.lastError("beta", "ops")?.code, "not_allowed");
    assert.equal(w.hubs.declaredSeats.notRegistered("alpha", "dev"), true);
  });

  // Fails if a callback can be set where nobody would hear of it (what is given out has no such
  // field): checked as the types are.
  it("nothing can be put into what is given out", (t) => {
    const { hubs } = twoHubs(t);
    // @ts-expect-error: into each registration's, by `each`
    hubs.declaredSeats.retrying = () => {};
    // @ts-expect-error: likewise
    hubs.existingSeats.letGo = async () => {};
    assert.ok(hubs instanceof Hubs);
  });
});
