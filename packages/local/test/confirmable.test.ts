import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lanCloudChecks, waitingProposals } from "../src/cli/doctor-lan.ts";
import { Confirmable } from "../src/cloud/confirmable.ts";

// The proposals waiting for this device's confirmation (4.13 "等这台设备确认的提案"): asked of
// the hub at each connection and on proposals.changed, those past their expiry dropped here;
// what status and doctor say of them.

const settle = () => new Promise((r) => setImmediate(r));

/** A Confirmable whose proposal.list is answered by `answer`; its asks counted. */
function make(o: { lan?: boolean; answer?: () => Promise<Record<string, unknown>> } = {}) {
  let clock = 1_000_000;
  let asked = 0;
  let answer =
    o.answer ??
    (async () => ({
      ok: true,
      result: [
        { proposal_id: "a", may_confirm: true, expires_at: clock + 60_000 },
        { proposal_id: "b", may_confirm: true, expires_at: clock + 120_000 },
        // Listed to be rejected only (a staged hand-over's administrator): not counted.
        { proposal_id: "c", may_confirm: false, expires_at: clock + 60_000 },
      ],
    }));
  const c = new Confirmable({
    request: async (op) => {
      assert.equal(op, "proposal.list");
      asked++;
      return answer();
    },
    lan: () => o.lan ?? true,
    log: () => {},
    now: () => clock,
  });
  return {
    c,
    asked: () => asked,
    advance: (ms: number) => {
      clock += ms;
    },
    answerWith: (f: () => Promise<Record<string, unknown>>) => {
      answer = f;
    },
  };
}

describe("cloud.confirmable (4.13)", () => {
  // Fails if it is known before the hub is asked, not asked once connected, counts a proposal
  // the device may only reject, keeps one past its expiry, or stays known once disconnected.
  it("asked once connected; may_confirm only; expired dropped; unknown offline", async () => {
    const m = make();
    assert.equal(m.c.count(), null, "not asked yet");
    m.c.state("connected");
    await settle();
    assert.equal(m.asked(), 1);
    assert.equal(m.c.count(), 2);
    m.advance(60_000);
    assert.equal(m.c.count(), 1, "the first expired");
    m.advance(60_000);
    assert.equal(m.c.count(), 0);
    m.c.state("offline");
    assert.equal(m.c.count(), null, "not connected: not known");
  });

  // Fails if one just decided here is counted until the hub says that something changed, which may be
  // a second later; is counted again by an answer the hub gave before; or if one that waits for
  // another confirmation, which this account may give, is taken for done.
  it("decided here: not counted from then on, whatever an earlier answer has", async () => {
    const m = make();
    m.c.state("connected");
    await settle();
    m.c.decided("a", "confirmed");
    assert.equal(m.c.count(), 1, "at once");
    await settle();
    assert.equal(m.asked(), 2, "and asked again");
    assert.equal(m.c.count(), 1, "an answer that has it still");
    m.c.decided("b", "pending");
    assert.equal(m.c.count(), 1, "its other confirmation is to come");
    m.answerWith(async () => ({ ok: true, result: [] }));
    m.c.event({ event: "proposals.changed" });
    await settle();
    await settle();
    assert.equal(m.c.count(), 0);
  });

  // Fails if proposals.changed does not ask again (or is taken as some other event's), asks
  // made meanwhile are not merged into one after the one out, an answer arriving after a
  // disconnection is taken, or one wanted meanwhile is asked while disconnected.
  it("proposals.changed asks again; one at a time; an answer after offline dropped", async () => {
    const m = make();
    assert.equal(m.c.event({ event: "lines.changed" }), false, "not its event");
    assert.equal(m.c.event({ event: "proposals.changed" }), true);
    await settle();
    assert.equal(m.asked(), 1);
    let release: (v: Record<string, unknown>) => void = () => {};
    m.answerWith(
      () =>
        new Promise((r) => {
          release = r;
        }),
    );
    m.c.event({ event: "proposals.changed" });
    m.c.event({ event: "proposals.changed" });
    m.c.event({ event: "proposals.changed" });
    await settle();
    assert.equal(m.asked(), 2, "one out");
    release({ ok: true, result: [] });
    await settle();
    await settle();
    assert.equal(m.asked(), 3, "the three wanted meanwhile: one more, after it");
    // That one out, disconnected, answered after: dropped, nothing more asked offline.
    m.c.event({ event: "proposals.changed" });
    m.c.state("offline");
    release({ ok: true, result: [{ may_confirm: true, expires_at: 9e15 }] });
    await settle();
    await settle();
    assert.equal(m.c.count(), null, "the answer that came after offline: dropped");
    assert.equal(m.asked(), 3, "and none asked after it while offline");
    // Connected again: asked afresh.
    m.c.state("connected");
    await settle();
    assert.equal(m.asked(), 4);
    release({ ok: true, result: [] });
    await settle();
    assert.equal(m.c.count(), 0);
  });

  // Fails if it is known off a LAN hub, or an error or a refusal is taken for none waiting.
  it("not a LAN hub, an error, a refusal: not known", async () => {
    const off = make({ lan: false });
    off.c.state("connected");
    await settle();
    assert.equal(off.asked(), 0);
    assert.equal(off.c.count(), null);
    for (const answer of [
      async () => {
        throw new Error("offline");
      },
      async () => ({ ok: false, error: { code: "not_allowed" } }),
    ]) {
      const m = make({ answer });
      m.c.state("connected");
      await settle();
      assert.equal(m.c.count(), null);
    }
  });
});

describe("what status and doctor say of them (4.13)", () => {
  // Fails if none, an unknown count or not a count is said, or the line is not 4.13's.
  it("the line; doctor's warning; nothing for none or unknown", () => {
    assert.equal(
      waitingProposals("en", 2),
      "2 proposals wait for this device's confirmation: batolin confirm",
    );
    assert.equal(
      waitingProposals("en", 1),
      "1 proposal waits for this device's confirmation: batolin confirm",
    );
    for (const none of [0, null, undefined, -1, 1.5, "3"]) {
      assert.equal(waitingProposals("en", none), null, String(none));
    }
    const lan = { state: "connected", mode: "lan", origin: "https://127.0.0.1:7443" };
    const found = lanCloudChecks("en", { ...lan, confirmable: 2 }, Date.now());
    assert.deepEqual(
      found.map((f) => [f.level, f.code]),
      [["warning", "proposals_waiting"]],
    );
    assert.match(
      found[0]?.message ?? "",
      /^2 proposals wait .*: batolin confirm \(a proposal expires/,
    );
    assert.deepEqual(lanCloudChecks("en", { ...lan, confirmable: 0 }, Date.now()), []);
    assert.deepEqual(lanCloudChecks("en", { ...lan, confirmable: null }, Date.now()), []);
  });
});
