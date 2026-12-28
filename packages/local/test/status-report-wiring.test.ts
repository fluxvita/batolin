import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import type { CloudHandler, Link, LinkParams } from "../src/cloud/cloud-link.ts";
import type { StatusReporter } from "../src/cloud/status-link.ts";
import { deviceKey } from "../src/device-key.ts";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import type { SeatSignals } from "../src/local/signals.ts";
import type { Store } from "../src/local/store/store.ts";
import { firstOf, partsByLine } from "./by-line.ts";
import { identity, inProcessWithStore, Sandbox, until, writeFileSync } from "./helpers.ts";
import { world } from "./world.ts";

// The status reporter as the local process wires it (localParts and the Status of LocalProcess,
// 5.10 status.report): step 6 (a ready hook, called here as sync.ready would) reports the seats
// held here from the local process's state objects, and a change of one is reported after it.

const ORIGIN = "https://cloud.example.test";

// Fails if the local process does not hand its state objects to the reporter (step 6 reports
// nothing), or a seat's change is not told to it (no report after the first), or a report does
// not go on the cloud link with 5.10's fields, the signals among them at a change of state too:
// the other computers would lose sight of them at every turn.
it("localParts: step 6 and a change reported on the cloud link", async (t) => {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats: [] }), {
    mode: 0o600,
  });
  const me = deviceKey(sb.home).thumbprint;
  writeCloudFile(sb.home, { origin: ORIGIN, device_id: me, device_name: "box" });
  const reports: Record<string, unknown>[] = [];
  let linked = false;
  let handlers: readonly CloudHandler[] = [];
  const makeLink = (p: LinkParams): Link => {
    linked = true;
    handlers = p.handlers ?? [];
    return {
      state: "connected",
      start() {},
      stop() {},
      wake() {},
      connectNow() {},
      request: async (op: string, params: Record<string, unknown> = {}) => {
        if (op === "status.report") reports.push(params);
        return { id: "1", ok: true, result: {} };
      },
      skew: () => null,
    } as unknown as Link;
  };
  let parts: ReturnType<typeof localParts> | null = null;
  const local = inProcessWithStore(t, sb, (store) => {
    parts = localParts(sb.paths, store, () => {}, undefined, makeLink);
    return {
      ...partsByLine(parts, store),
      snapshots: new ProcessSnapshots({ read: async () => "" }),
      envReader: async () => null,
    };
  });
  await local.start(identity(sb.home));
  await until(() => linked, 10_000);
  const store = local.store as Store;
  // ops on the cloud, its seat w-1 held here.
  store.cloudLines.setJoined(["ops"]);
  store.cloudLines.put({
    line: "ops",
    version: 1,
    retention_days: 30,
    rulesText: JSON.stringify({ version: 1 }),
    rulesProblem: null,
    // Registered again once: the control plane's holder is 2 (4.14, !227).
    names: [{ kind: "seat", name: "w-1", device: me, holder: 2 }],
    subscriptions: [],
  });
  store.identities.newInstance("ops", "w-1", "operator", DEFAULT_SEAT_CAPABILITIES, {
    host: null,
    sessionId: null,
    hostPid: null,
    hostStart: null,
  });
  const reporter = firstOf((parts as unknown as ReturnType<typeof localParts>).hubs).statusReporter;
  await reporter.ready();
  assert.equal(reports.length, 1, "step 6: the seat held here");
  // local.status's cloud lists the remote seats past the follow cap (none here, !237).
  const op = await sb.raw();
  t.after(() => op.close());
  await op.hello();
  const ls = await op.request("local.status", {});
  assert.deepEqual(
    ((ls["result"] as Record<string, unknown>)["cloud"] as Record<string, unknown>)[
      "remote_follow_dropped"
    ],
    [],
  );
  assert.deepEqual(Object.keys(reports[0] ?? {}).sort(), [
    "capabilities",
    "instance",
    "line",
    "seat",
    "signals",
    "since",
    "state",
    "waiting_for",
  ]);
  assert.deepEqual([reports[0]?.["line"], reports[0]?.["seat"]], ["ops", "w-1"]);
  // The instance carries the control plane's holder, as the cloud requires (5.10 status.report).
  assert.match(String(reports[0]?.["instance"]), /^2\.\d+$/);
  const before = reports[0]?.["state"];
  // The seat connects: its state changes, and that is reported.
  const { credential } = store.identities.issueCredential("seat", "ops", "w-1");
  const conn = await sb.raw();
  t.after(() => conn.close());
  assert.equal((await conn.helloReply({ credential, line: "ops" }))["ok"], true);
  await until(() => reports.length >= 2, 10_000);
  assert.notEqual(reports.at(-1)?.["state"], before);
  // Its signals changing with the state as it was is reported (4.14), and the hub keeps the last
  // report alone: one of a state carries them too.
  const context_window = { used_percentage: 42, context_window_size: 200_000 };
  let seq = Date.now();
  const has42 = () => {
    const signals = reports.at(-1)?.["signals"] as SeatSignals | undefined;
    return signals?.context.state === "known" && signals.context.used_percent === 42;
  };
  for (const told of [{ observed: { context_window } }, { state: "working" }]) {
    const n = reports.length;
    assert.equal((await conn.request("seat.report", { seq: ++seq, ...told }))["ok"], true);
    await until(() => reports.length > n, 10_000);
    assert.ok(has42(), JSON.stringify(told));
  }
  assert.equal(reports.at(-1)?.["state"], "working");
  // The connection leaves connected (the link's handlers hear it): nothing more is reported.
  for (const h of handlers) h.state?.("offline");
  const sent = reports.length;
  conn.close();
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(reports.length, sent, "not reported while not ready");
});

// Fails if the status reporter failing (its changed throwing) holds back the local followers
// and waiters of a seat.
it("the reporter failing: followers and waiters as before", async (t) => {
  const failing = {
    changed() {
      throw new Error("the reporter broke");
    },
    useStatus() {},
  } as unknown as StatusReporter;
  const w = await world(t, { version: 1 }, { statusReporter: failing });
  const op = await w.sb.raw();
  t.after(() => op.close());
  await op.hello();
  w.store.identities.newInstance("default", "dev", "operator", DEFAULT_SEAT_CAPABILITIES, {
    host: null,
    sessionId: null,
    hostPid: null,
    hostStart: null,
  });
  const opened = await op.request("status.follow", { seats: ["dev"] });
  assert.equal(opened["ok"], true, JSON.stringify(opened));
  const first = await op.next((f) => f["stream"] === opened["id"] && f["event"] === "state");
  const before = (first["status"] as Record<string, unknown>)["state"];
  const waiting = op.request("seat.wait", { seat: "dev", until: ["working"] });
  // The seat connects (a seat without a host session lives while it has a connection).
  const { credential } = w.store.identities.issueCredential("seat", "default", "dev");
  const seatConn = await w.sb.raw();
  t.after(() => seatConn.close());
  assert.equal((await seatConn.helloReply({ credential }))["ok"], true);
  // It reports its own state (4.14 seat.report): working.
  const reported = await seatConn.request("seat.report", { seq: Date.now(), state: "working" });
  assert.equal(reported["ok"], true, JSON.stringify(reported));
  const next = await op.next(
    (f) =>
      f["stream"] === opened["id"] &&
      f["event"] === "state" &&
      (f["status"] as Record<string, unknown>)["state"] === "working",
  );
  assert.notEqual(
    (next["status"] as Record<string, unknown>)["state"],
    before,
    "the follower heard",
  );
  const met = await waiting;
  assert.equal(met["ok"], true, `the waiter heard: ${JSON.stringify(met)}`);
});

// Fails if localParts does not hang the reporter on the cache's pulls: a seat made here while
// connected, before the cache has its name (as seat.register does: the control plane answers,
// the seat is made, the pull comes after), is never reported to the cloud.
it("localParts: a seat first held here after a pull is reported then", async (t) => {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats: [] }), {
    mode: 0o600,
  });
  const me = deviceKey(sb.home).thumbprint;
  writeCloudFile(sb.home, { origin: ORIGIN, device_id: me, device_name: "box" });
  const reports: Record<string, unknown>[] = [];
  let linked = false;
  const makeLink = (): Link => {
    linked = true;
    return {
      state: "connected",
      start() {},
      stop() {},
      wake() {},
      connectNow() {},
      request: async (op: string, params: Record<string, unknown> = {}) => {
        if (op === "status.report") reports.push(params);
        // The control plane takes the name (5.0); the cache learns it at the next pull.
        if (op === "name.register") return { id: "1", ok: true, result: { holder: 1 } };
        return { id: "1", ok: true, result: {} };
      },
      skew: () => null,
    } as unknown as Link;
  };
  let parts: ReturnType<typeof localParts> | null = null;
  const local = inProcessWithStore(t, sb, (store) => {
    parts = localParts(sb.paths, store, () => {}, undefined, makeLink);
    return {
      ...partsByLine(parts, store),
      snapshots: new ProcessSnapshots({ read: async () => "" }),
      envReader: async () => null,
    };
  });
  await local.start(identity(sb.home));
  await until(() => linked, 10_000);
  const store = local.store as Store;
  const pulled = (names: { kind: "seat"; name: string; device: string; holder: number }[]) =>
    store.cloudLines.put({
      line: "ops",
      version: names.length + 1,
      retention_days: 30,
      rulesText: JSON.stringify({ version: 1 }),
      rulesProblem: null,
      names,
      subscriptions: [],
    });
  store.cloudLines.setJoined(["ops"]);
  pulled([]);
  const reporter = firstOf((parts as unknown as ReturnType<typeof localParts>).hubs).statusReporter;
  await reporter.ready();
  assert.equal(reports.length, 0, "no seat held here yet");
  // seat.register: the control plane answers, the seat is made here, its change told before
  // the cache has the name, so not reported.
  const op = await sb.raw();
  t.after(() => op.close());
  assert.equal((await op.helloReply({ line: "ops" }))["ok"], true);
  const reg = await op.request("seat.register", { name: "w-1" });
  assert.equal(reg["ok"], true, JSON.stringify(reg));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(reports.length, 0, "not held here by the cache yet");
  // The pull brings the name: reported then.
  pulled([{ kind: "seat", name: "w-1", device: me, holder: 1 }]);
  await until(() => reports.length === 1, 10_000);
  assert.deepEqual([reports[0]?.["line"], reports[0]?.["seat"]], ["ops", "w-1"]);
});

// Fails if an account's quota level changing reaches only the seats that reported signals of their
// own, or only those whose state changes too: the others' followers here, and other devices, would
// go on showing the old level (4.7 `quota_level`).
it("localParts: an account's quota level changes: every seat in it is told and reported", async (t) => {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  const [work, home] = ["work", "home"].map((n) => {
    mkdirSync(join(sb.home, n), { mode: 0o700 });
    return join(sb.home, n);
  }) as [string, string];
  const scan = [work, home].map((d) => ({ CLAUDE_CONFIG_DIR: d }));
  writeFileSync(
    join(sb.home, "config.json"),
    JSON.stringify({ version: 1, seats: [], adapters: { "claude-code": { scan } } }),
    { mode: 0o600 },
  );
  const me = deviceKey(sb.home).thumbprint;
  writeCloudFile(sb.home, { origin: ORIGIN, device_id: me, device_name: "box" });
  const reports: Record<string, unknown>[] = [];
  let linked = false;
  const makeLink = (): Link => {
    linked = true;
    return {
      state: "connected",
      start() {},
      stop() {},
      wake() {},
      connectNow() {},
      request: async (op: string, params: Record<string, unknown> = {}) => {
        if (op === "status.report") reports.push(params);
        return { id: "1", ok: true, result: {} };
      },
      skew: () => null,
    } as unknown as Link;
  };
  let parts: ReturnType<typeof localParts> | null = null;
  const local = inProcessWithStore(t, sb, (store) => {
    parts = localParts(sb.paths, store, () => {}, undefined, makeLink);
    return {
      ...partsByLine(parts, store),
      snapshots: new ProcessSnapshots({ read: async () => "" }),
      envReader: async () => null,
    };
  });
  await local.start(identity(sb.home));
  await until(() => linked, 10_000);
  const store = local.store as Store;
  const seats = ["w-1", "w-2", "other"];
  store.cloudLines.setJoined(["ops"]);
  store.cloudLines.put({
    ...{ line: "ops", version: 1, retention_days: 30, subscriptions: [] },
    ...{ rulesText: JSON.stringify({ version: 1 }), rulesProblem: null },
    names: seats.map((name) => ({ kind: "seat" as const, name, device: me, holder: 1 })),
  });
  for (const name of seats) {
    const i = store.identities.newInstance("ops", name, "operator", DEFAULT_SEAT_CAPABILITIES, {
      ...{ host: "claude-code", sessionId: `s-${name}`, hostPid: null, hostStart: null },
    });
    store.identities.setHost(i.seq, {
      hostEnv: { CLAUDE_CONFIG_DIR: name === "other" ? home : work },
    });
  }
  const wired = parts as unknown as ReturnType<typeof localParts>;
  await firstOf(wired.hubs).statusReporter.ready();
  const op = await sb.raw();
  t.after(() => op.close());
  assert.equal((await op.helloReply({ line: "ops" }))["ok"], true);
  const opened = await op.request("status.follow", {});
  type Shown = { seat: string; account_ref: string; signals: { quota_level: string } };
  const event = async () => {
    const f = await op.next((x) => x["stream"] === opened["id"]);
    return f["event"] === "state" ? (f["status"] as Shown) : null;
  };
  // "other" is told of w-1's state by messages: those are for its state only.
  const { credential } = store.identities.issueCredential("seat", "ops", "other");
  const watcher = await sb.raw();
  t.after(() => watcher.close());
  assert.equal((await watcher.helloReply({ credential, line: "ops" }))["ok"], true);
  assert.equal((await watcher.request("sub.add", { subject: "$sys.seat.w-1" }))["ok"], true);
  const notices = () => store.messaging.queueOf("ops", "other", ["queued", "handed"]).length;
  const noticed = notices();
  let ref = "";
  for (let s = await event(); s !== null; s = await event()) {
    if (s.seat === "w-1") ref = s.account_ref;
  }
  assert.ok(ref, "its account is taken in");
  const level = (seat: string) => {
    const last = reports.filter((r) => r["seat"] === seat).at(-1);
    return (last?.["signals"] as Shown["signals"] | undefined)?.quota_level;
  };
  for (const [quota, want] of [
    [{ state: "limited", source: "test" }, "at"],
    [{ state: "unknown", reason: "reset" }, "unknown"],
  ] as const) {
    local.signals?.adapterQuota(ref, quota);
    const told = [await event(), await event()];
    assert.deepEqual(told.map((s) => [s?.seat, s?.signals.quota_level]).sort(), [
      ["w-1", want],
      ["w-2", want],
    ]);
    // Each at once: the second does not wait for SIGNALS_EVENT_MS, as other signals would.
    await until(() => level("w-1") === want && level("w-2") === want, 10_000);
  }
  assert.equal(level("other"), "unknown", "not in that account");
  assert.equal(notices(), noticed, "no message of it, which would cost a session its tokens");
});
