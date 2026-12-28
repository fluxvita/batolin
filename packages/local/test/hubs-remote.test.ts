// Which hub is asked of a line's seats on other computers, and told of the ones here, with two
// registrations (decision 0043, #529): a local process with two real sets of parts, their
// connections the test's.

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import { portsOf } from "./by-line.ts";
import { assertNotRoot, until } from "./helpers.ts";
import { hubsOver, type TestHub } from "./two-hubs.ts";
import { ok, world } from "./world.ts";

assertNotRoot();

const OTHER = "B".repeat(43);

/** Lines alpha on the first hub, beta on the second: dev here on each, far on another computer. */
async function serve(t: TestContext) {
  let two!: ReturnType<typeof hubsOver>;
  const w = await world(t, { version: 1 }, (store) => {
    two = hubsOver(t, store);
    return { ...portsOf(two.hubs), cloud: two.a.parts.cloud };
  });
  const { a, b, joined } = two;
  const none = { host: null, sessionId: null, hostPid: null, hostStart: null };
  for (const line of ["alpha", "beta"])
    w.store.identities.newInstance(line, "dev", "operator", DEFAULT_SEAT_CAPABILITIES, none);
  const hold = (prefix: string, device: string) => ({ prefix, device, max_names: 4 });
  // Spare is this computer's at each, and never was a seat here.
  joined(a, "alpha", { dev: a.device, spare: a.device, far: OTHER }, [
    hold("a-", a.device),
    hold("x-", OTHER),
  ]);
  joined(b, "beta", { dev: b.device, spare: b.device, far: OTHER }, [
    hold("b-", b.device),
    hold("y-", OTHER),
  ]);
  const each = [
    { h: a, other: b, line: "alpha" },
    { h: b, other: a, line: "beta" },
  ];
  /** What `h` was asked by `op`, as `<line>/<seat>`. */
  const asked = (h: TestHub, op: string) =>
    h.sent
      .filter((r) => r.op === op)
      .map((r) => `${String(r.params["line"])}/${String(r.params["seat"])}`);
  const dev = async (line: string) =>
    w.open({ credential: w.store.identities.issueCredential("seat", line, "dev").credential });
  return { ...w, ...two, each, asked, dev };
}

const STATE = (state: string) => ({
  ...{ state, since: "2026-12-28T00:00:00.000Z", instance: "2.1" },
  ...{ waiting_for: null, capabilities: null },
});

describe("other computers' seats with two registrations", () => {
  // Fails if a seat is asked of the hub its line is not on.
  it("status.get, seat.wait: of the line's own hub", async (t) => {
    const s = await serve(t);
    for (const { h, other, line } of s.each) {
      h.answer = () => ({ ok: false, error: { code: "not_found", message: `says ${line}'s hub` } });
      const before = other.sent.length;
      const op = await s.open({ line });
      for (const [ask, more] of [
        ["status.get", {}],
        ["seat.wait", { until: ["idle"] }],
      ] as const) {
        const r = await op.request(ask, { seat: "far", ...more });
        assert.match(JSON.stringify(r), new RegExp(`says ${line}'s hub`), ask);
      }
      assert.deepEqual(s.asked(h, "status.get"), [`${line}/far`]);
      // All of the line's: its hub's list.
      ok(await op.request("status.get", {}));
      const lists = h.sent.filter((r) => r.op === "status.list").map((r) => r.params["line"]);
      assert.deepEqual(lists, [line]);
      assert.equal(other.sent.length, before);
    }
  });

  // Fails if a line's names are told apart by this device's id at the other hub: a name of its own
  // would be followed there, and given, as another computer's.
  it("status.follow of a line: the others' seats, at its hub", async (t) => {
    const s = await serve(t);
    for (const { h, line } of s.each) {
      h.answer = () => ({ ok: true, result: {} });
      const op = await s.open({ line });
      ok(await op.request("status.follow", {}));
      const given: unknown[] = [];
      for (;;) {
        const f = await op.next();
        if (f["event"] === "synced") break;
        given.push((f["status"] as Record<string, unknown>)["seat"]);
      }
      assert.deepEqual(given, ["dev", "far"], line);
      await until(() => s.asked(h, "status.follow").length > 0);
      assert.deepEqual(s.asked(h, "status.follow"), [`${line}/far`]);
    }
  });

  // Fails likewise as a seat subscribes to every seat's state: this computer's own would be asked
  // of the hub, and told of twice.
  it("$sys.seat.*: the first states of the others' alone, of its hub", async (t) => {
    const s = await serve(t);
    for (const { h, line } of s.each) {
      h.answer = () => ({ ok: true, result: STATE("idle") });
      ok(await (await s.dev(line)).request("sub.add", { subject: "$sys.seat.*" }));
      assert.deepEqual(s.asked(h, "status.get"), [`${line}/far`]);
    }
  });

  // Fails if what one hub says of a seat subscribed to reaches nobody here.
  it("$sys.seat: a change either hub tells of is delivered", async (t) => {
    const s = await serve(t);
    for (const { h, line } of s.each) {
      h.answer = (op) =>
        op === "status.get" || op === "status.follow"
          ? { ok: true, result: STATE("idle") }
          : { ok: true, result: {} };
      ok(await (await s.dev(line)).request("sub.add", { subject: "$sys.seat.far" }));
      await until(() => s.asked(h, "status.follow").length > 0);
      const stream = h.sent.find((r) => r.op === "status.follow")?.id;
      const got = () => s.store.messaging.queueOf(line, "dev", ["queued"]).length;
      await new Promise((r) => setTimeout(r, 50));
      const before = got();
      for (const state of ["idle", "working", "stopped"])
        h.tell({ event: "state", stream, status: STATE(state) });
      await until(() => got() > before);
      // And is what a new follower is given first.
      assert.equal(s.hubs.remote.follows.latest(line, "far")?.state, "stopped");
    }
  });

  // Fails if a seat here is reported to the other hub, or to neither: its line's other computers
  // would not know of it.
  it("the seats here: each reported to its line's hub", async (t) => {
    const s = await serve(t);
    for (const { h } of s.each) h.answer = () => ({ ok: true, result: {} });
    for (const { h, line } of s.each) {
      await h.parts.statusReporter.ready();
      await h.parts.statusReporter.settled();
      assert.deepEqual(s.asked(h, "status.report"), [`${line}/dev`]);
    }
    // And a change of it after that: its session connects.
    for (const { h, line } of s.each) {
      await s.dev(line);
      await until(() => s.asked(h, "status.report").length > 1);
      assert.deepEqual(new Set(s.asked(h, "status.report")), new Set([`${line}/dev`]));
    }
  });

  // Fails if local.status leaves out what the second hub says, or takes this computer's own prefix
  // there for another's.
  it("local.status: the accounts and prefixes of both", async (t) => {
    const s = await serve(t);
    for (const { h, line } of s.each) {
      const account = {
        ...{ account_ref: "a".repeat(32), host: "claude-code", account_label: "w" },
        ...{ device_name: `${line}-box`, quota: { state: "unknown", reason: "not_read" } },
      };
      h.answer = (op) => ({ ok: true, result: op === "account.list" ? [account] : {} });
      await h.parts.accountLink.ready();
      h.parts.remote.notices.dropped = () => [{ line, seat: "over" }];
    }
    const r = ok(await (await s.open()).request("local.status", {}));
    const names = (r["remote_accounts"] as { device_name: string }[]).map((x) => x.device_name);
    assert.deepEqual(names.sort(), ["alpha-box", "beta-box"]);
    assert.deepEqual((r["cloud"] as Record<string, unknown>)["remote_follow_dropped"], [
      { line: "alpha", seat: "over" },
      { line: "beta", seat: "over" },
    ]);
    assert.deepEqual(r["remote_wildcard_seats"], [
      { line: "alpha", prefix: "x-" },
      { line: "beta", prefix: "y-" },
    ]);
  });

  // Fails if the page goes on showing the accounts of before when the second hub says they changed.
  it("accounts changed at either: told, until it is no longer listened to", async (t) => {
    const s = await serve(t);
    let told = 0;
    const off = s.hubs.accountLink.onRemoteChanged(() => told++);
    for (const { h } of s.each) h.tell({ event: "accounts.changed" });
    assert.equal(told, 2);
    off();
    for (const { h } of s.each) h.tell({ event: "accounts.changed" });
    assert.equal(told, 2);
  });

  // Fails if a name the second hub registered for this computer (4.8) is not known for its own.
  it("a pull: the names and prefixes this computer has there", async (t) => {
    const s = await serve(t);
    const { wildcards } = s.local;
    assert.ok(wildcards);
    const adopted: unknown[] = [];
    wildcards.adopt = (...given) => void adopted.push(given);
    for (const { h, line } of s.each) {
      const holds = [
        { prefix: "w-", device: h.device, max_names: 4 },
        { prefix: "x-", device: OTHER, max_names: 4 },
      ];
      s.pulled(h, line, { "w-1": h.device, far: OTHER }, holds);
    }
    assert.deepEqual(adopted, [
      ["alpha", ["w-1"], ["w-"]],
      ["beta", ["w-1"], ["w-"]],
    ]);
  });

  // Fails if a line on no hub is asked of the first.
  it("a line on none: no others there, and nobody asked", async (t) => {
    const s = await serve(t);
    const { seats, follows, notices } = s.hubs.remote;
    const before = [s.a.sent.length, s.b.sent.length];
    assert.equal(seats.isRemote("own", "far"), false);
    assert.deepEqual(await seats.list("own"), []);
    assert.equal(follows.latest("own", "far"), null);
    assert.deepEqual(notices.dropped(), []);
    await assert.rejects(seats.get("own", "far"), { code: "not_joined" });
    const listener = { state: () => {}, end: () => {} } as never;
    await assert.rejects(follows.follow("own", "far", listener), { code: "not_joined" });
    assert.deepEqual([s.a.sent.length, s.b.sent.length], before);
  });
});
