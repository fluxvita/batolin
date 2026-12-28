import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CloudSubs } from "../src/cloud/subscriptions.ts";
import { launcherView } from "../src/launcher/view.ts";
import type { SeatStateNotice } from "../src/local/messages.ts";
import type { Store } from "../src/local/store/store.ts";
import { oneHub } from "./by-line.ts";
import { ok, world } from "./world.ts";

// What Messages offers the parts that follow seats on other devices (4.7, 5.10): a subscriber
// of $sys.seat.<a remote seat> first gets its current value, and a word whenever the
// subscriptions a line works by may have changed.

describe("$sys.seat of seats on other devices", () => {
  // Fails if a subscription matching a remote seat does not first get its current value, or
  // one that cannot be had (null, or a failure) is given anyway or takes the subscription back.
  it("their current value first, when it can be had; the subscription stands", async (t) => {
    const w = await world(t, {
      version: 1,
      seats: [{ match: ["dev"], subscribe: { allow: ["$sys.seat.>"] } }],
    });
    const dev = await w.seat("dev");
    const messages = w.local.messages;
    assert.ok(messages?.seatStates);
    const notice = (seat: string): SeatStateNotice => ({
      line: "default",
      seat,
      state: "idle",
      launcher: null,
    });
    messages.seatStates = {
      ...messages.seatStates,
      remoteSeats: () => ["far", "gone", "broken"],
      remoteCurrent: async (_line, seat) => {
        if (seat === "broken") throw new Error("offline");
        return seat === "far" ? notice("far") : null;
      },
    };
    ok(await dev.request("sub.add", { subject: "$sys.seat.>" }));
    const got = w.store.messaging
      .deliveriesIn("default", ["queued"])
      .filter((d) => d.seat === "dev" && d.subject.startsWith("$sys.seat."))
      .map((d) => d.subject);
    assert.deepEqual(
      got.filter((s) => s !== "$sys.seat.dev"),
      ["$sys.seat.far"],
    );
    assert.equal(
      w.store.messaging.subscription("default", "dev", "$sys.seat.>")?.fallback,
      false,
      "the subscription stands",
    );
  });
});

describe("onSubscriptionsChanged", () => {
  // Fails if sub.add, sub.remove (of one there) or a rules change of the static subscriptions
  // does not tell, or a sub.remove of nothing does.
  it("a line only here: sub.add, sub.remove, the rules", async (t) => {
    const w = await world(t);
    const told: string[] = [];
    (w.local.messages as NonNullable<typeof w.local.messages>).onSubscriptionsChanged = (line) =>
      told.push(line);
    const dev = await w.seat("dev");
    ok(await dev.request("sub.list", {}));
    told.length = 0;
    ok(await dev.request("sub.add", { subject: "t.a.>" }));
    assert.deepEqual(told, ["default"]);
    ok(await dev.request("sub.remove", { subject: "t.b.>" }));
    assert.deepEqual(told, ["default"], "nothing removed: not told");
    ok(await dev.request("sub.remove", { subject: "t.a.>" }));
    assert.deepEqual(told, ["default", "default"]);
    w.writeRules({ version: 1, subscriptions: [{ seat: "dev", subject: "t.s.>" }] });
    ok(await dev.request("sub.list", {}));
    assert.deepEqual(told, ["default", "default", "default"]);
  });

  // Fails if, on a line on the cloud, a change the control plane answered, one queued, or a
  // pull of the line does not tell.
  it("a line on the cloud: answered, queued, pulled", async (t) => {
    let store: Store | null = null;
    let up = true;
    const subs = new CloudSubs({
      lines: new Proxy(
        {},
        {
          get: (_o, prop) => {
            const real = (store as Store).cloudLines as unknown as Record<string | symbol, unknown>;
            const v = real[prop];
            return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(real) : v;
          },
        },
      ) as never,
      deviceId: () => "A".repeat(43),
      request: async () => {
        if (!up) throw Object.assign(new Error("gone"), { code: "offline" });
        return { id: "1", ok: true, result: {} };
      },
      log: () => {},
    });
    const hubs = oneHub(
      { cloudSubs: subs },
      { hubOf: (l) => (store as Store).cloudLines.hubOf(l) },
    );
    const w = await world(t, { version: 1 }, { hubs, cloudSubs: hubs.cloudSubs });
    store = w.store;
    const pull = (version: number) =>
      w.store.cloudLines.put({
        line: "default",
        version,
        retention_days: 14,
        rulesText: JSON.stringify({ version: 1 }),
        rulesProblem: null,
        names: [{ kind: "seat", name: "dev", device: "A".repeat(43), holder: 1 }],
        subscriptions: [],
      });
    w.store.cloudLines.setJoined(["default"]);
    pull(1);
    const told: string[] = [];
    (w.local.messages as NonNullable<typeof w.local.messages>).onSubscriptionsChanged = (line) =>
      told.push(line);
    const dev = await w.seat("dev");
    ok(await dev.request("sub.add", { subject: "t.a.>" }));
    assert.ok(told.includes("default"), "answered");
    told.length = 0;
    pull(2);
    assert.deepEqual(told, ["default"], "pulled");
    told.length = 0;
    up = false;
    w.store.cloudLines.enqueue("default", {
      action: "add",
      seat: "dev",
      subject: "t.q.>",
      fallback: false,
    });
    ok(await dev.request("sub.add", { subject: "t.b.>" }));
    assert.deepEqual(told, ["default"], "queued");
  });
});

describe("$sys.seat when a seat fails host_untrusted", () => {
  // Fails if a subscriber of a seat that failed because the host was not trusted (its launcher
  // carrying the directory) gets no notice (the directory, free text, cannot be put in one), or
  // one with the directory in it (4.6).
  it("the notice says host_untrusted, without the directory", async (t) => {
    const w = await world(t, {
      version: 1,
      seats: [{ match: ["dev"], subscribe: { allow: ["$sys.seat.>"] } }],
    });
    const dev = await w.seat("dev");
    ok(await dev.request("sub.add", { subject: "$sys.seat.tester" }));
    const messages = w.local.messages;
    assert.ok(messages);
    messages.sendSeatState({
      line: "default",
      seat: "tester",
      state: "failed",
      launcher: launcherView({ code: "host_untrusted", cwd: "/home/alice/projects/app" }),
    });
    const d = w.store.messaging
      .deliveriesIn("default", ["queued"])
      .find((x) => x.seat === "dev" && x.subject === "$sys.seat.tester");
    assert.ok(d, "the notice reached the subscriber");
    const body = String(w.store.getMessage(d.messageId)?.body);
    assert.match(body, /host_untrusted/);
    assert.doesNotMatch(body, /\/home\/alice/);
  });
});
