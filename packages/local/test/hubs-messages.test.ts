// Which hub a line's messages and subscriptions go to, with two registrations (decision 0043,
// #529): a local process with two real sets of parts, their connections the test's.

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import { assertNotRoot, until } from "./helpers.ts";
import { hubsOver } from "./two-hubs.ts";
import { ok, world } from "./world.ts";

assertNotRoot();

const OTHER = "B".repeat(43);

/** Lines alpha on the first hub, beta on the second: dev here on each, far on another computer. */
async function serve(t: TestContext) {
  let two!: ReturnType<typeof hubsOver>;
  const w = await world(t, { version: 1 }, (store) => {
    two = hubsOver(t, store);
    const { hubs } = two;
    const { cloudNames, declaredSeats, existingSeats, declaredHolds, cloudSubs } = hubs;
    return {
      ...{ hubs, cloudNames, declaredSeats, existingSeats, declaredHolds, cloudSubs },
      cloud: two.a.parts.cloud,
    };
  });
  const { a, b, joined } = two;
  joined(a, "alpha", { dev: a.device, far: OTHER });
  joined(b, "beta", { dev: b.device, far: OTHER });
  // Step 6 of each connection: the outbox may send from now on.
  await Promise.all([a.parts.outbox.ready(), b.parts.outbox.ready()]);
  const dev = async (line: string) => {
    const caps = DEFAULT_SEAT_CAPABILITIES;
    const none = { host: null, sessionId: null, hostPid: null, hostStart: null };
    w.store.identities.newInstance(line, "dev", "operator", caps, none);
    return w.open({
      credential: w.store.identities.issueCredential("seat", line, "dev").credential,
    });
  };
  /** The bodies this hub was given to pass on. */
  const passed = (h: typeof a) =>
    h.sent
      .filter((r) => r.op === "msg.send")
      .map((r) => (r.params["envelope"] as Record<string, unknown>)["body"]);
  return { ...w, ...two, dev, passed };
}

describe("messages with two registrations", () => {
  // Fails if a message is given to the hub its line is not on, or its hub is not told to send.
  it("each line's go to its own hub", async (t) => {
    const s = await serve(t);
    for (const h of [s.a, s.b]) h.answer = () => ({ ok: true, result: { accepted: true } });
    const [alpha, beta] = [await s.dev("alpha"), await s.dev("beta")];
    ok(await beta.request("msg.publish", { subject: "seat.far", body: "for beta" }));
    await until(() => s.passed(s.b).length === 1);
    assert.deepEqual([s.passed(s.a), s.passed(s.b)], [[], ["for beta"]]);
    ok(await alpha.request("msg.publish", { subject: "seat.far", body: "for alpha" }));
    await until(() => s.passed(s.a).length === 1);
    assert.deepEqual([s.passed(s.a), s.passed(s.b)], [["for alpha"], ["for beta"]]);
  });

  // Fails if whether it is connected, or takes a person's messages, is asked of the first.
  it("connected, and what it takes: each by its line", async (t) => {
    const s = await serve(t);
    s.a.up = false;
    s.a.people = false;
    s.a.quotes = false;
    assert.deepEqual([s.hubs.connected("alpha"), s.hubs.connected("beta")], [false, true]);
    assert.deepEqual(
      [s.hubs.takes("alpha", "people"), s.hubs.takes("beta", "people")],
      [false, true],
    );
    assert.deepEqual(
      [s.hubs.takes("alpha", "parts"), s.hubs.takes("beta", "parts")],
      [false, true],
    );
    assert.equal(s.hubs.connected("own"), false);
    assert.equal(s.hubs.upstreamOn("own"), null);
  });

  // Fails if msg.publish asks the first hub what the line's own takes (process.ts gives Messages
  // the questions): refused where it would go, or given to a hub that throws it away.
  it("a person's message, and one with a file: as the line's hub takes them", async (t) => {
    const s = await serve(t);
    for (const h of [s.a, s.b]) s.store.cloudLines.of(h.hub).setSelfUser("corp:ann");
    const write = async (line: string, more = {}) =>
      (await s.open({ line })).request("msg.publish", { subject: "seat.far", body: "x", ...more });
    s.a.people = false;
    ok(await write("beta"));
    assert.match(JSON.stringify(await write("alpha")), /does not carry a person's messages yet/);

    s.a.people = true;
    s.a.quotes = false;
    const file = { parts: [{ kind: "file", name: "a", text: "x" }] };
    ok(await write("beta", file));
    assert.match(JSON.stringify(await write("alpha", file)), /does not carry quotes and files yet/);
  });

  // Fails if whether the hub is connected is the first's: away, what it takes is not known, and the
  // message is kept until it is back.
  it("one is away: kept for its line alone", async (t) => {
    const s = await serve(t);
    for (const h of [s.a, s.b]) {
      s.store.cloudLines.of(h.hub).setSelfUser("corp:ann");
      h.people = false;
    }
    const write = async (line: string) =>
      (await s.open({ line })).request("msg.publish", { subject: "seat.far", body: "x" });
    for (const [away, there] of [
      ["alpha", "beta"],
      ["beta", "alpha"],
    ] as const) {
      s.a.up = away !== "alpha";
      s.b.up = away !== "beta";
      ok(await write(away), `${away}: kept`);
      assert.match(JSON.stringify(await write(there)), /does not carry a person's messages yet/);
    }
  });

  // Fails if a person is told of the one hub what is so of the other.
  it("what a line is on, as a person is told: its own", async (t) => {
    const s = await serve(t);
    s.a.parts.cloud.upstream = () => "the cloud";
    s.b.parts.cloud.upstream = () => "the hub";
    for (const [line, up] of [
      ["alpha", "the cloud"],
      ["beta", "the hub"],
    ] as const) {
      const op = await s.open({ line });
      // Not told yet whose this computer is there.
      const r = await op.request("msg.publish", { subject: "seat.far", body: "x" });
      assert.match(JSON.stringify(r), new RegExp(`${up} has not said yet whose`), line);
    }
  });

  // Fails if only the first's outcomes reach who sent: the other's would be lost, unsaid.
  it("refused by either: its sender is told", async (t) => {
    const s = await serve(t);
    for (const h of [s.a, s.b])
      h.answer = () => ({ ok: true, result: { accepted: false, reason: "not_allowed" } });
    for (const line of ["alpha", "beta"]) {
      const dev = await s.dev(line);
      ok(await dev.request("msg.publish", { subject: "seat.far", body: "x" }));
      const told = () => s.store.messaging.queueOf(line, "dev", ["queued"]).length;
      await until(() => told() === 1);
    }
  });

  // Fails if what the second hub sends down has nobody to take it.
  it("what either sends down is taken by the same", async (t) => {
    const s = await serve(t);
    assert.ok(s.local.messages);
    assert.equal(s.a.parts.inbox.messages, s.local.messages);
    assert.equal(s.b.parts.inbox.messages, s.local.messages);
  });

  // Fails if a subscription is made at the other hub, or read from its table.
  it("subscriptions: at the line's own hub", async (t) => {
    const s = await serve(t);
    for (const h of [s.a, s.b]) h.answer = () => ({ ok: true, result: {} });
    const beta = await s.dev("beta");
    ok(await beta.request("sub.add", { subject: "t.x.>" }));
    const subs = (h: typeof s.a) => h.sent.filter((r) => r.op === "sub.add").length;
    assert.deepEqual([subs(s.a), subs(s.b)], [0, 1]);
    const table = (line: string) => s.hubs.cloudSubs.table(line).map((x) => x.subject);
    assert.deepEqual([table("alpha"), table("beta"), table("own")], [[], ["t.x.>"], []]);
    await assert.rejects(
      s.hubs.cloudSubs.change("own", { seat: "dev", subject: "t.x.>", action: "add" } as never),
      { code: "not_joined" },
    );
  });

  // Fails if what came along with a line joined, and its hub has not answered yet, is not known of:
  // a Thread published meanwhile would miss that seat, unsaid (5.0).
  it("subscribed and not reached there yet: by the line's own hub", async (t) => {
    const s = await serve(t);
    const its = s.store.cloudLines.of("second");
    its.enqueue("beta", { action: "add", seat: "dev", subject: "t.x.>", fallback: false });
    s.b.parts.cloudSubs.bring(["beta"]);
    const unreached = (line: string) =>
      s.hubs.cloudSubs.unreached(
        line,
        "t.x.a",
        () => false,
        () => true,
      );
    assert.deepEqual([unreached("alpha"), unreached("beta"), unreached("own")], [[], ["dev"], []]);
  });

  // Fails if a change of the second's table is told to nobody.
  it("a table changed at either is told", async (t) => {
    const s = await serve(t);
    for (const h of [s.a, s.b]) h.answer = () => ({ ok: true, result: {} });
    const told: string[] = [];
    assert.ok(s.local.messages);
    s.local.messages.onSubscriptionsChanged = (line) => told.push(line);
    for (const line of ["alpha", "beta"])
      ok(await (await s.dev(line)).request("sub.add", { subject: "t.y.>" }));
    assert.deepEqual([...new Set(told)].sort(), ["alpha", "beta"]);
  });
});
