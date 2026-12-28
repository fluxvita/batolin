import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { CloudNames } from "../src/cloud/names.ts";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import { DEFAULT_POLICY } from "../src/local/policy.ts";
import type { Store } from "../src/local/store/store.ts";
import { byLine } from "./by-line.ts";
import { code, GH, ok, world } from "./world.ts";

// seat.unregister (4.14, as of !208): who may, declared seats refused, what goes with the seat
// (credential, connections, instance, subscriptions, unfinished messages with an `expired`
// entry), the name free again; on a line on the cloud, name.unregister first, offline refused.

const ME = "A".repeat(43);

describe("seat.unregister", () => {
  // Fails if unregistering leaves the credential working or its connection open, the
  // subscriptions or the queued message, writes no expired entry with reason unregistered, or
  // the name is not free to register again.
  it("by the operator: credential, connection, subscriptions, queue go; the name is free", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev");
    const orch = await w.seat("orch");
    ok(await dev.request("sub.add", { subject: "t.x.y" }));
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "hi" }));
    assert.equal(w.store.messaging.queueOf("default", "dev", ["queued"]).length, 1);
    const seq = w.store.identities.seat("default", "dev")?.instance?.seq as number;
    const op = await w.open();
    ok(await op.request("seat.unregister", { seat: "dev" }));
    assert.equal(code(await dev.next((f) => f["id"] === null, 3000)), "caller_changed");
    assert.notEqual(w.store.identities.instance(seq)?.ended, null, "its instance ended");
    assert.equal(w.store.identities.seat("default", "dev"), null);
    assert.deepEqual(
      w.store.messaging.subscriptions("default").filter((s) => s.seat === "dev"),
      [],
    );
    assert.equal(w.store.messaging.queueOf("default", "dev", ["queued"]).length, 0);
    const expired = w.store.events().filter((e) => e.type === "expired" && e.seat === "dev");
    assert.equal(expired.length, 1);
    assert.equal(expired[0]?.reason, "unregistered");
    assert.equal(expired[0]?.subject, "seat.dev");
    ok(await op.request("seat.register", { name: "dev" }), "free to register again");
  });

  // Fails if a seat cannot unregister itself, or can unregister another; or an unclaimed
  // session can at all.
  it("a seat only itself; an unclaimed session not at all", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev");
    await w.seat("orch");
    const unclaimed = await w.open({ session_hint: { host: "claude-code", session_id: "u1" } });
    assert.equal(code(await unclaimed.request("seat.unregister", { seat: "orch" })), "not_allowed");
    assert.notEqual(w.store.identities.seat("default", "orch"), null);
    assert.equal(code(await dev.request("seat.unregister", { seat: "orch" })), "not_allowed");
    ok(await dev.request("seat.unregister", { seat: "dev" }));
    assert.equal(w.store.identities.seat("default", "dev"), null);
  });

  // Fails if the seat's credential still works after it is unregistered, or again once the
  // name is registered anew (it was the old seat's).
  it("its credential revoked, also after the name is registered again", async (t) => {
    const w = await world(t);
    await w.seat("dev");
    const { credential } = w.store.identities.issueCredential("seat", "default", "dev");
    const op = await w.open();
    ok(await op.request("seat.unregister", { seat: "dev" }));
    const again = async () => {
      const conn = await w.sb.raw();
      t.after(() => conn.close());
      return code(await conn.helloReply({ credential }));
    };
    assert.equal(await again(), "bad_credential");
    await w.seat("dev");
    assert.equal(await again(), "bad_credential", "the new seat's credentials are its own");
  });

  // Fails if a connection identified as the seat by its session (not by a credential) is not
  // told caller_changed.
  it("a connection identified by its session: caller_changed", async (t) => {
    const w = await world(t);
    w.store.identities.newInstance("default", "dev", "operator", DEFAULT_SEAT_CAPABILITIES, {
      host: "claude-code",
      sessionId: "s1",
      hostPid: null,
      hostStart: null,
    });
    const conn = await w.sb.raw();
    t.after(() => conn.close());
    const hello = await conn.helloReply({
      session_hint: { host: "claude-code", session_id: "s1" },
    });
    assert.equal((hello["caller"] as { kind: string; name: string }).name, "dev");
    const op = await w.open();
    ok(await op.request("seat.unregister", { seat: "dev" }));
    assert.equal(code(await conn.next((f) => f["id"] === null, 3000)), "caller_changed");
  });

  // Fails if any unfinished stage is left (or a confirmed one removed), each without its own
  // expired entry; or the seat's caps stay for a seat registered again by the name.
  it("every unfinished stage removed, each recorded; caps gone", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev");
    const orch = await w.seat("orch");
    ok(await dev.request("cap.set", { subject: "seat.dev", deliver: "passive" }));
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = ok(await orch.request("msg.publish", { subject: "seat.dev", body: `m${i}` }));
      ids.push(r["id"] as string);
    }
    const stages = ["handed", "unconfirmed", "failed", "confirmed"] as const;
    for (const [i, stage] of stages.entries()) {
      w.store.messaging.setStage(ids[i + 1] as string, "dev", stage);
    }
    const op = await w.open();
    ok(await op.request("seat.unregister", { seat: "dev" }));
    const expired = w.store.events().filter((e) => e.type === "expired" && e.seat === "dev");
    assert.deepEqual(expired.map((e) => e.message_id).sort(), ids.slice(0, 4).sort());
    assert.equal(w.store.messaging.delivery(ids[4] as string, "dev")?.stage, "confirmed");
    assert.deepEqual(w.store.messaging.caps("default", "dev"), []);
  });

  // Fails if a static subscription of the unregistered seat still takes messages (queued for
  // a name that is gone, then handed to a seat registered again by it), or keeps a fallback
  // subscriber from getting them; or the static subscription itself is deleted (it is the
  // rules', and holds again for a seat registered by the name).
  it("a static subscription counts for no one once the seat is gone", async (t) => {
    const w = await world(t, {
      version: 1,
      sources: GH,
      subscriptions: [{ seat: "dev", subject: "t.gh.>" }],
    });
    await w.seat("dev");
    const fb = await w.seat("fb");
    ok(await fb.request("sub.add", { subject: "t.gh.>", fallback: true }));
    const gh = await w.source("gh");
    const op = await w.open();
    ok(await op.request("seat.unregister", { seat: "dev" }));
    const statics = w.store.messaging.subscriptions("default").filter((s) => s.static);
    assert.deepEqual(
      statics.map((s) => s.seat),
      ["dev"],
      "the rules' own",
    );
    const r = ok(
      await gh.request("msg.publish", { subject: "t.gh.a.b", body: "x", dedup_key: "k1" }),
    );
    const to = (r["deliveries"] as { seat: string }[]).map((d) => d.seat);
    assert.deepEqual(to, ["fb"], "the fallback takes it");
    assert.equal(w.store.messaging.queueOf("default", "dev", ["queued"]).length, 0);
    await w.seat("dev");
    assert.equal(w.store.messaging.queueOf("default", "dev", ["queued"]).length, 0);
    const r2 = ok(
      await gh.request("msg.publish", { subject: "t.gh.a.c", body: "y", dedup_key: "k2" }),
    );
    assert.deepEqual(
      (r2["deliveries"] as { seat: string }[]).map((d) => d.seat),
      ["dev"],
      "registered again: the static subscription holds again",
    );
  });

  // Fails if a declared seat can be unregistered (it is removed from config.json instead), an
  // unknown one is not not_found, or a bad name is not bad_request.
  it("declared: not_allowed; unknown: not_found; bad name: bad_request", async (t) => {
    const w = await world(
      t,
      { version: 1 },
      { policy: { ...DEFAULT_POLICY, isDeclared: (_l, n) => n === "dev" } },
    );
    await w.seat("dev");
    const op = await w.open();
    assert.equal(code(await op.request("seat.unregister", { seat: "dev" })), "not_allowed");
    assert.equal(code(await op.request("seat.unregister", { seat: "nobody" })), "not_found");
    assert.equal(code(await op.request("seat.unregister", { seat: "Not A Name" })), "bad_request");
    assert.notEqual(w.store.identities.seat("default", "dev"), null);
  });
});

describe("seat.unregister on a line on the cloud", () => {
  /** A world whose default line is on the cloud, with dev this device's there. */
  async function joined(
    t: TestContext,
    answer: () => Record<string, unknown> | Error,
    isDeclared: (line: string, name: string) => boolean = () => false,
  ) {
    const sent: string[] = [];
    let store: Store | null = null;
    const lines = {
      isJoined: (line: string) => store?.cloudLines.isJoined(line) ?? false,
      hubOf: (line: string) => store?.cloudLines.hubOf(line) ?? null,
      get: (line: string) => store?.cloudLines.get(line) ?? null,
      lastPullBegun: () => store?.cloudLines.lastPullBegun() ?? 0,
      pulledSince: (line: string, mark: number) =>
        store?.cloudLines.pulledSince(line, mark) ?? false,
    };
    const names = new CloudNames({
      lines: lines as never,
      deviceId: () => ME,
      request: async (op) => {
        sent.push(op);
        const a = answer();
        if (a instanceof Error) throw a;
        return a;
      },
    });
    const w = await world(
      t,
      { version: 1 },
      { cloudNames: byLine(names, lines, () => ME), policy: { ...DEFAULT_POLICY, isDeclared } },
    );
    store = w.store;
    w.store.cloudLines.setJoined(["default"]);
    w.store.cloudLines.put({
      line: "default",
      version: 1,
      retention_days: 14,
      rulesText: JSON.stringify({ version: 1 }),
      rulesProblem: null,
      names: [{ kind: "seat", name: "dev", device: ME, holder: 1 }],
      subscriptions: [],
    });
    return { w, sent, names };
  }

  // Fails if the control plane is not asked to unregister a name this device holds before
  // anything is done here.
  it("name.unregister first, then here", async (t) => {
    const { w, sent } = await joined(t, () => ({ id: "1", ok: true }));
    await w.seat("dev");
    const op = await w.open();
    ok(await op.request("seat.unregister", { seat: "dev" }));
    assert.deepEqual(sent, ["name.unregister"]);
    assert.equal(w.store.identities.seat("default", "dev"), null);
  });

  // Fails if a seat the cloud has released stays here because config.json declared the name
  // while the cloud answered (the cloud and this device would disagree on who has it).
  it("released by the cloud: gone here too, even if declared meanwhile", async (t) => {
    let declared = false;
    const { w, sent } = await joined(
      t,
      () => {
        declared = true;
        return { id: "1", ok: true };
      },
      (_line, name) => declared && name === "dev",
    );
    await w.seat("dev");
    const op = await w.open();
    ok(await op.request("seat.unregister", { seat: "dev" }));
    assert.deepEqual(sent, ["name.unregister"]);
    assert.equal(w.store.identities.seat("default", "dev"), null);
  });

  // Fails if offline does not refuse with nothing done here (5.0: not unregistered here first,
  // nor queued).
  it("offline: refused, the seat untouched", async (t) => {
    const { w } = await joined(t, () => new ProtocolError("offline", "gone", { sent: false }));
    const dev = await w.seat("dev");
    const op = await w.open();
    assert.equal(code(await op.request("seat.unregister", { seat: "dev" })), "offline");
    assert.notEqual(w.store.identities.seat("default", "dev"), null);
    assert.equal((await dev.request("sub.list", {}))["ok"], true, "its connection goes on");
  });

  // Fails if seat.unregister does not wait for the name's lock (shared with seat.register and
  // the declared seats), or the name still counts as held after it (the cache is behind).
  it("under the name's shared lock; the name not held after", async (t) => {
    const { w, sent, names } = await joined(t, () => ({ id: "1", ok: true }));
    await w.seat("dev");
    const op = await w.open();
    let release!: () => void;
    const held = names.locks.run(
      "default",
      "dev",
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    const asked = op.request("seat.unregister", { seat: "dev" });
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(sent, [], "waiting for the lock");
    assert.notEqual(w.store.identities.seat("default", "dev"), null);
    release();
    await held;
    ok(await asked);
    assert.deepEqual(sent, ["name.unregister"]);
    assert.equal(names.holds("default", "seat", "dev"), false, "released, whatever the cache");
  });

  // Fails if a seat this device does not hold on the cloud (registered here before the line
  // was joined) makes the cloud be asked, instead of being unregistered here alone.
  it("a seat not held on the cloud: here alone", async (t) => {
    const { w, sent } = await joined(t, () => ({ id: "1", ok: true }));
    // Registered here before the line was joined (no instance is made after, 4.14 as of !234).
    const cached = w.store.cloudLines.get("default");
    w.store.cloudLines.setJoined([]);
    await w.seat("local-only");
    w.store.cloudLines.setJoined(["default"]);
    w.store.cloudLines.put({
      line: "default",
      version: 1,
      retention_days: 14,
      rulesText: JSON.stringify({ version: 1 }),
      rulesProblem: null,
      names: cached?.names ?? [],
      subscriptions: [],
    });
    const op = await w.open();
    ok(await op.request("seat.unregister", { seat: "local-only" }));
    assert.deepEqual(sent, []);
  });
});
