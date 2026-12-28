import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { CloudNames } from "../src/cloud/names.ts";
import { CloudSubs } from "../src/cloud/subscriptions.ts";
import type { CachedSubscription } from "../src/local/store/cloud-lines.ts";
import type { Store } from "../src/local/store/store.ts";
import { byLine, oneHub } from "./by-line.ts";
import { code, GH, ok, world } from "./world.ts";

// sub.add, sub.remove, sub.list and routing on a line on the cloud (5.0, 5.10): through the
// control plane's table; a change refused at step 4 recorded and noticed (4.6, 4.14 as of !223,
// !225).

const ME = "A".repeat(43);
const OTHER = "B".repeat(43);
type World = Awaited<ReturnType<typeof world>>;

/** A world whose default line is on the cloud, pulled with `subscriptions` and `rules`. */
async function joined(
  t: TestContext,
  answer: (op: string, p: Record<string, unknown>) => Record<string, unknown>,
  subscriptions: CachedSubscription[] = [],
  rules: Record<string, unknown> = { version: 1, sources: GH },
  o: { cloudNames?: boolean; others?: string[]; empty?: string[] } = {},
) {
  const sent: { op: string; params: Record<string, unknown> }[] = [];
  let store: Store | null = null;
  let device = ME;
  const lines = new Proxy(
    {},
    {
      get: (_o, prop) => {
        const real = (store as Store).cloudLines as unknown as Record<string | symbol, unknown>;
        const v = real[prop];
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(real) : v;
      },
    },
  );
  const subs = new CloudSubs({
    lines: lines as never,
    deviceId: () => device,
    request: async (op, params) => {
      sent.push({ op, params });
      return answer(op, params);
    },
    log: () => {},
  });
  const names = new CloudNames({
    lines: lines as never,
    deviceId: () => device,
    request: async () => OK,
  });
  const hubs = oneHub({ cloudSubs: subs }, lines as never);
  const w = await world(t, rules, {
    ...{ hubs, cloudSubs: hubs.cloudSubs },
    ...(o.cloudNames === true ? { cloudNames: byLine(names, lines as never, () => device) } : {}),
  });
  store = w.store;
  const join = () => {
    w.store.cloudLines.setJoined(["default"]);
    w.store.cloudLines.put({
      line: "default",
      version: 1,
      retention_days: 14,
      rulesText: JSON.stringify(rules),
      rulesProblem: null,
      names: [
        { kind: "seat", name: "dev", device: ME, holder: 1 },
        ...(o.empty ?? []).map((name) => ({ kind: "seat" as const, name, device: ME, holder: 1 })),
        ...(o.others ?? []).map((name) => ({
          kind: "seat" as const,
          name,
          device: OTHER,
          holder: 1,
        })),
      ],
      subscriptions,
    });
  };
  join();
  /** cloud.json names another device from now on (another hub joined). */
  const become = (id: string) => {
    device = id;
  };
  return { w, sent, subs, join, become };
}

const OK = { id: "1", ok: true };

describe("subscriptions on a line on the cloud", () => {
  // Fails if sub.add is not sent to the control plane (the local table used instead), the
  // subscription is not listed and routed by at once, or sub.remove does not go the same way.
  it("sub.add and sub.remove through the control plane; routed by at once", async (t) => {
    const { w, sent } = await joined(t, () => OK);
    const dev = await w.seat("dev");
    const gh = await w.source("gh");
    assert.deepEqual(ok(await dev.request("sub.add", { subject: "t.gh.>" })), {
      seat: "dev",
      subject: "t.gh.>",
      fallback: false,
      static: false,
    });
    assert.deepEqual(
      sent.map((s) => s.op),
      ["sub.add"],
    );
    assert.deepEqual(w.store.messaging.subscriptions("default"), [], "not the local table");
    assert.deepEqual(ok(await dev.request("sub.list", {})), [
      { seat: "dev", subject: "t.gh.>", fallback: false, static: false },
    ]);
    const r = ok(await gh.request("msg.publish", { subject: "t.gh.a", body: "x", dedup_key: "1" }));
    assert.deepEqual(
      (r["deliveries"] as { seat: string }[]).map((d) => d.seat),
      ["dev"],
    );
    ok(await dev.request("sub.remove", { subject: "t.gh.>" }));
    assert.deepEqual(
      sent.map((s) => s.op),
      ["sub.add", "sub.remove"],
    );
    assert.deepEqual(ok(await dev.request("sub.list", {})), []);
  });

  // Fails if a static subscription the control plane marks is not reported as static, can be
  // removed, or added with another fallback, or the cloud is asked about it at all.
  it("a static one (as the control plane marks it): kept as the rules have it", async (t) => {
    const statics = [{ seat: "dev", subject: "t.gh.>", fallback: false, static: true }];
    const { w, sent } = await joined(t, () => OK, statics);
    const dev = await w.seat("dev");
    assert.equal(ok(await dev.request("sub.add", { subject: "t.gh.>" }))["static"], true);
    assert.equal(
      code(await dev.request("sub.add", { subject: "t.gh.>", fallback: true })),
      "not_allowed",
    );
    assert.equal(code(await dev.request("sub.remove", { subject: "t.gh.>" })), "not_allowed");
    assert.deepEqual(sent, []);
    assert.deepEqual(ok(await dev.request("sub.list", {})), statics);
  });

  // Fails if the cloud's refusal of a change made at once is not the caller's error.
  it("refused by the cloud at once: the caller's error", async (t) => {
    const { w } = await joined(t, () => ({ ok: false, error: { code: "not_owner", message: "" } }));
    const dev = await w.seat("dev");
    assert.equal(code(await dev.request("sub.add", { subject: "t.gh.>" })), "not_allowed");
    assert.deepEqual(ok(await dev.request("sub.list", {})), []);
  });

  // Fails if a queued change refused at step 4 is not recorded as a `subscription` run log
  // event (action, subject, the cloud's code) and noticed to the seat (subscription_rejected),
  // or a code of no fixed syntax gets into either.
  it("refused at step 4: a subscription event and a notice", async (t) => {
    const { w, subs } = await joined(t, () => ({
      ok: false,
      error: { code: "not_allowed", message: "" },
    }));
    w.store.cloudLines.enqueue("default", {
      action: "add",
      seat: "dev",
      subject: "t.gh.>",
      fallback: false,
    });
    await subs.flush();
    const events = w.store.events().filter((e) => e.type === "subscription");
    assert.equal(events.length, 1);
    assert.deepEqual(
      {
        seat: events[0]?.seat,
        subject: events[0]?.subject,
        action: events[0]?.action,
        reason: events[0]?.reason,
      },
      { seat: "dev", subject: "t.gh.>", action: "add", reason: "not_allowed" },
    );
    const notices = w.store.messaging
      .deliveriesIn("default", ["queued"])
      .filter((d) => d.subject === "$sys.notice.dev");
    assert.equal(notices.length, 1);
    const body = w.store.getMessage(notices[0]?.messageId as string)?.body ?? "";
    assert.match(body, /refused to subscribe seat dev to t\.gh\.> \(not_allowed\)/);
    w.local.messages?.subscriptionRefused(
      "default",
      { action: "remove", seat: "dev", subject: "t.gh.>", fallback: false },
      "Weird Code!",
    );
    assert.equal(w.store.events().filter((e) => e.type === "subscription")[1]?.reason, "unknown");
  });

  // Fails if a sub.remove whose subject is no pattern (or too long) is queued on a line on the
  // cloud: kept across restarts, its frame too large for the cloud, it would stop step 4 at
  // every connection.
  it("sub.remove of what is no pattern: bad_request, nothing queued", async (t) => {
    const { w, sent } = await joined(t, () => {
      throw new ProtocolError("offline", "gone", { sent: false });
    });
    const dev = await w.seat("dev");
    for (const subject of ["Not A Pattern", `t.${"x".repeat(1100)}`]) {
      assert.equal(code(await dev.request("sub.remove", { subject })), "bad_request");
    }
    assert.deepEqual(w.store.cloudLines.queued(), []);
    assert.deepEqual(sent, []);
  });

  // Fails if a sub.add the cloud answers as static is reported to the seat as dynamic.
  it("sub.add the cloud answers as static: static", async (t) => {
    const { w } = await joined(t, () => ({ id: "1", ok: true, result: { static: true } }));
    const dev = await w.seat("dev");
    assert.equal(ok(await dev.request("sub.add", { subject: "t.gh.>" }))["static"], true);
  });

  // Fails if the rules sync of a line on the cloud keeps the local table in step with the
  // cloud's rules (static rows copied in, dynamic ones deleted): that table is not the line's.
  it("the rules sync leaves the local table alone", async (t) => {
    const rules = { version: 1, sources: GH, subscriptions: [{ seat: "dev", subject: "t.gh.>" }] };
    const { w } = await joined(t, () => OK, [], rules);
    w.store.messaging.putSubscription("default", "dev", "t.x.>", false);
    const dev = await w.seat("dev");
    ok(await dev.request("sub.list", {}));
    assert.deepEqual(
      w.store.messaging.subscriptions("default").map((x) => [x.subject, x.static]),
      [["t.x.>", false]],
    );
  });

  // Fails if seat.unregister leaves the seat's queued subscription changes to be sent for a
  // name that is gone.
  it("seat.unregister: its queued changes go", async (t) => {
    const { w } = await joined(t, () => OK);
    await w.seat("dev");
    w.store.cloudLines.enqueue("default", {
      action: "add",
      seat: "dev",
      subject: "t.gh.>",
      fallback: false,
    });
    const op = await w.open();
    ok(await op.request("seat.unregister", { seat: "dev" }));
    assert.deepEqual(w.store.cloudLines.queued(), []);
  });
});

describe("subscriptions a rule change on the cloud removed (5.10 line.rules)", () => {
  // Fails if a seat of this device whose dynamic subscription a pull no longer has, and the new
  // rules no longer allow, is not told (subscription_removed); or one is told whose subscription
  // went by its own sub.remove (still allowed), or that is another device's seat.
  it("told when the new rules no longer allow it; not for an unsubscribe or another device", async (t) => {
    const sub = (seat: string, subject: string): CachedSubscription => ({
      seat,
      subject,
      fallback: false,
      static: false,
    });
    const { w } = await joined(
      t,
      () => OK,
      [
        sub("dev", "t.x.a"),
        sub("dev", "t.y.b"),
        sub("w-9", "t.x.c"),
        // From the rules (static): the control plane's to keep, never a dynamic one removed.
        { ...sub("dev", "t.x.s"), static: true },
      ],
      { version: 1 },
      { cloudNames: true },
    );
    const tightened = {
      version: 1,
      seats: [{ match: ["dev", "w-9"], subscribe: { deny: ["t.x.>"] } }],
    };
    w.store.cloudLines.put({
      line: "default",
      version: 2,
      retention_days: 14,
      rulesText: JSON.stringify(tightened),
      rulesProblem: null,
      names: [
        { kind: "seat", name: "dev", device: ME, holder: 1 },
        { kind: "seat", name: "w-9", device: "B".repeat(43), holder: 1 },
      ],
      subscriptions: [],
    });
    const bodies = w.store.messaging
      .deliveriesIn("default", ["queued"])
      .filter((d) => d.subject.startsWith("$sys.notice."))
      .map((d) => `${d.seat}: ${w.store.getMessage(d.messageId)?.body ?? ""}`);
    assert.deepEqual(bodies, [
      "dev: the rules no longer allow seat dev to subscribe to t.x.a; the subscription was removed\n",
    ]);
  });
});

describe("a line on the hub left: its subscriptions (4.13 device lines remove)", () => {
  // Fails if a seat here has to subscribe again once the line is only here (left, another hub
  // joined, the hub forgotten): what it had there, changes still queued included, is in the local
  // table; or if one the local rules do not allow stays, or goes without the seat being told; or
  // if another device's comes along (an old seat here by its name too), or the hub's rules' own;
  // of a seat here whose name is not in yet, what is queued does. Nor one of a name with no seat
  // here: a later seat by that name would have it.
  for (const [how, leave] of [
    ["left", (w: World, _become: (id: string) => void) => void w.store.cloudLines.setJoined([])],
    [
      "another hub",
      (w: World, become: (id: string) => void) => {
        become("C".repeat(43));
        w.store.cloudLines.claim("https://192.0.2.8:7443", "C".repeat(43));
      },
    ],
    ["forgotten", (w: World) => w.store.cloudLines.clear()],
  ] as const) {
    it(`kept here: ${how}`, async (t) => {
      const sub = (seat: string, subject: string, more: Partial<CachedSubscription> = {}) => ({
        ...{ seat, subject, fallback: false, static: false },
        ...more,
      });
      const { w, subs, join, become } = await joined(
        t,
        () => {
          throw new ProtocolError("offline", "gone", { sent: false });
        },
        [
          sub("dev", "t.a.x", { fallback: true }),
          sub("dev", "t.no.x"),
          sub("dev", "t.gone.x"),
          sub("w-9", "t.a.x"),
          sub("gone", "t.a.x"),
          sub("dev", "t.s.x", { static: true }),
        ],
        { version: 1, seats: [{ match: ["dev"], subscribe: { deny: ["t.no.>"] } }] },
        { cloudNames: true, others: ["w-9"], empty: ["gone"] },
      );
      const dev = await w.seat("dev");
      // In step with its own rules before it is joined, and with no others while it is.
      w.store.cloudLines.setJoined([]);
      await w.seat("w-9");
      await w.seat("new");
      w.store.cloudLines.claim("https://192.0.2.7:7443", ME);
      ok(await dev.request("sub.list", {}));
      for (const x of w.store.messaging.subscriptions("default")) {
        w.store.messaging.removeSubscription("default", x.seat, x.subject);
      }
      const before = w.store.messaging.deliveriesIn("default", ["queued"]).length;
      join();
      const queue = (action: "add" | "remove", subject: string, seat = "dev") =>
        subs.change("default", { action, seat, subject, fallback: false });
      assert.equal(await queue("add", "t.new.x"), "queued");
      assert.equal(await queue("remove", "t.gone.x"), "queued");
      assert.equal(await queue("add", "t.a.y", "new"), "queued");
      leave(w, become);
      assert.deepEqual(w.store.messaging.subscriptions("default"), [
        sub("dev", "t.a.x", { fallback: true }),
        sub("dev", "t.new.x"),
        sub("new", "t.a.y"),
      ]);
      const told = w.store.messaging
        .deliveriesIn("default", ["queued"])
        .slice(before)
        .map((d) => `${d.seat}: ${w.store.getMessage(d.messageId)?.body ?? ""}`)
        .filter((b) => /subscription was removed/.test(b));
      assert.equal(told.length, 1, told.join());
      assert.match(told[0] ?? "", /^dev: .* subscribe to t\.no\.x;/);
    });
  }
});
