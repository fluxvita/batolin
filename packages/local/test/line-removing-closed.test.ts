import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sessionsRig } from "./sessions-rig.ts";
import { code, ok, world } from "./world.ts";

// While a line is being removed from this device nothing new comes to it (4.13 "清掉什么", step 1):
// no message, no subscription, no seat, no source. Refused with not_allowed, saying why.

const RULES = { version: 1, sources: { ci: { publish: ["t.ci.>"] } } };

describe("a line being removed", () => {
  // Fails if any of these still goes through on it, or is refused without saying why.
  it("no message, subscription, seat or source", async (t) => {
    const w = await world(t, RULES);
    const dev = await w.seat("dev");
    const ci = await w.source("ci");
    const op = await w.open();
    const session = await w.open({ session_hint: { host: "claude-code", session_id: "s1" } });
    w.store.lineRemovals.begin("default", null);
    const refused = async (what: string, reply: Promise<Record<string, unknown>>) => {
      const r = await reply;
      assert.equal(code(r), "not_allowed", `${what}: ${JSON.stringify(r)}`);
      assert.match(
        JSON.stringify(r),
        /the line default is being removed from this computer/,
        `${what}: ${JSON.stringify(r)}`,
      );
    };
    await refused(
      "a seat's message",
      dev.request("msg.publish", { subject: "seat.dev", body: "x" }),
    );
    await refused(
      "a source's",
      ci.request("msg.publish", { subject: "t.ci.x", body: "x", dedup_key: "k" }),
    );
    await refused("a subscription", dev.request("sub.add", { subject: "t.x.y" }));
    await refused("a seat", op.request("seat.register", { name: "qa" }));
    await refused("a session's seat", session.request("seat.register", { name: "qa" }));
    await refused("a source", op.request("source.register", { name: "ci" }));
    assert.equal(w.store.identities.seat("default", "qa"), null);
    assert.equal(w.store.counts().messages, 0);
  });

  // Fails if a session named for a seat on it is still taken for that seat (by its adapter, which
  // is another way in than registering).
  it("no seat by a session's name either", async (t) => {
    const s = await sessionsRig(t);
    s.store.lineRemovals.begin("team", null);
    const { a, b, c } = s.sessions;
    await s.list({ ...a, name: "team:dev" }, b, c);
    assert.equal(code(await s.claim("a", 200, "dev")), "not_allowed");
    assert.equal(s.store.identities.seat("team", "dev"), null);
  });

  // Fails if another line is closed with it.
  it("another line goes on", async (t) => {
    const w = await world(t, RULES);
    const dev = await w.seat("dev");
    w.store.lineRemovals.begin("other", null);
    ok(await dev.request("msg.publish", { subject: "seat.dev", body: "x" }));
    ok(await dev.request("sub.add", { subject: "t.x.y" }));
    ok(await (await w.open()).request("seat.register", { name: "qa" }));
  });

  // Fails if what waited there already is dropped or changed by the closing itself: that is a
  // later step's, all at once.
  it("what waits stays until it is cleared", async (t) => {
    const w = await world(t, RULES);
    const dev = await w.seat("dev");
    ok(await (await w.seat("qa")).request("msg.publish", { subject: "seat.dev", body: "x" }));
    const waiting = () => w.store.messaging.counts("default", "dev").undelivered;
    assert.equal(waiting(), 1);
    w.store.lineRemovals.begin("default", null);
    code(await dev.request("sub.add", { subject: "t.x.y" }));
    assert.equal(waiting(), 1);
  });
});
