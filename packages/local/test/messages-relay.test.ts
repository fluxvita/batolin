import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import type { CloudHandler, Link, LinkParams } from "../src/cloud/cloud-link.ts";
import { deviceKey } from "../src/device-key.ts";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { type Store, storeFaults } from "../src/local/store/store.ts";
import {
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  until,
  writeFileSync,
} from "./helpers.ts";
import { code, GH, ok } from "./world.ts";

// msg.publish on a line on the cloud, as localParts wires it (5.3 "谁决定一条消息投给谁", 5.10
// msg.send, 4.14 as of !233): a seat held here is delivered to here; another seat and a Thread
// go to the relay (a Thread also to the subscribers here while it cannot be reached); what the
// relay answers is told to the sender.

const ORIGIN = "https://batolin.example.com";
const OTHER = "B".repeat(43);

async function serve(
  t: TestContext,
  answer: () => Record<string, unknown>,
  declared: Record<string, unknown>[] = [],
) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats: declared }), {
    mode: 0o600,
  });
  const key = deviceKey(sb.home);
  writeCloudFile(sb.home, { origin: ORIGIN, device_id: key.thumbprint, device_name: "box" });
  const sent: Record<string, unknown>[] = [];
  const link = {
    state: "connected",
    start() {},
    stop() {},
    wake() {},
    connectNow() {},
    request: async (op: string, p: Record<string, unknown> = {}) => {
      if (op === "name.register") return { id: "1", ok: true, result: { holder: 1 } };
      if (op === "msg.send") {
        sent.push(p["envelope"] as Record<string, unknown>);
        return { id: "1", ok: true, result: answer() };
      }
      return { id: "1", ok: true, result: {} };
    },
    skew: () => null,
  };
  let handlers: readonly CloudHandler[] | null = null;
  const makeLink = (p: LinkParams): Link => {
    handlers = p.handlers ?? [];
    return link as unknown as Link;
  };
  let parts: ReturnType<typeof localParts> | null = null;
  const local = inProcessWithStore(t, sb, (store) => {
    parts = localParts(sb.paths, store, () => {}, undefined, makeLink);
    return {
      ...parts,
      snapshots: new ProcessSnapshots({ read: async () => "" }),
      envReader: async () => null,
    };
  });
  await local.start(identity(sb.home));
  await until(() => handlers !== null, 10_000);
  const store = local.store as Store;
  store.cloudLines.setJoined(["ops"]);
  const pull = (
    subscriptions: { seat: string; subject: string }[] = [],
    rules: Record<string, unknown> = { version: 1 },
  ) =>
    store.cloudLines.put({
      line: "ops",
      version: 1,
      retention_days: 14,
      rulesText: JSON.stringify(rules),
      rulesProblem: null,
      names: [
        { kind: "seat", name: "far", device: OTHER, holder: 1 },
        { kind: "seat", name: "dev", device: key.thumbprint, holder: 1 },
        { kind: "seat", name: "dev2", device: key.thumbprint, holder: 1 },
        { kind: "seat", name: "ghost", device: key.thumbprint, holder: 1 },
        { kind: "source", name: "gh", device: key.thumbprint, holder: 1 },
      ],
      subscriptions: subscriptions.map((s) => ({ ...s, fallback: false, static: false })),
    });
  pull();
  // Step 6 of this connection (sync.ready, which MR4b sends): the outbox may send from now on.
  await (parts as unknown as ReturnType<typeof localParts>).outbox.ready();
  const conns: RawConn[] = [];
  t.after(() => {
    for (const c of conns) c.close();
  });
  const op = await sb.raw();
  conns.push(op);
  await op.hello({ line: "ops" });
  /** A seat on ops, registered here, connected as itself. */
  const seat = async (name: string) => {
    const r = ok(await op.request("seat.register", { name }));
    const c = await sb.raw();
    conns.push(c);
    await c.hello({ credential: r["credential"] });
    return c;
  };
  return {
    home: sb.home,
    local,
    store,
    sent,
    link,
    pull,
    seat,
    /** A connection with these hello fields. */
    raw: async (fields: Record<string, unknown>) => {
      const c = await sb.raw();
      conns.push(c);
      await c.hello(fields);
      return c;
    },
    outbox: (parts as unknown as ReturnType<typeof localParts>).outbox,
  };
}

const ACCEPTED = { accepted: true };

describe("msg.publish on a line on the cloud", () => {
  // Fails if a source is told nobody subscribes when a seat on another device does (its record
  // here or none), or somebody does when it is only a seat gone from here; or if a notice for a
  // seat another device holds is queued here because a record of that name was left here.
  it("a seat held elsewhere: its subscription counts, its notices are not queued here", async (t) => {
    const s = await serve(t, () => ACCEPTED);
    const rules = { version: 1, sources: GH, seats: [{ match: ["dev", "dev2", "far"] }] };
    // A source from before the line was joined: none registers on one on the cloud (5.10).
    s.store.cloudLines.setJoined([]);
    mkdirSync(join(s.home, "lines", "ops"), { mode: 0o700 });
    writeFileSync(join(s.home, "lines", "ops", "rules.json"), JSON.stringify(rules), {
      mode: 0o600,
    });
    const op = await s.raw({ line: "ops" });
    const r = ok(await op.request("source.register", { name: "gh" }));
    s.store.cloudLines.setJoined(["ops"]);
    s.pull([], rules);
    const gh = await s.raw({ credential: r["credential"] });
    const asked = async () => ok(await gh.request("sub.exists", { subject: "t.gh.a.b" }))["exists"];
    assert.equal(await asked(), false);
    s.pull([{ seat: "ghost", subject: "t.gh.>" }], rules);
    assert.equal(await asked(), false, "held here, with no seat here: gone");
    s.pull([{ seat: "far", subject: "t.gh.>" }], rules);
    assert.equal(await asked(), true, "no record here");
    s.store.cloudLines.setJoined([]);
    s.store.identities.newInstance("ops", "far", "operator", DEFAULT_SEAT_CAPABILITIES, {
      host: null,
      sessionId: null,
      hostPid: null,
      hostStart: null,
    });
    s.store.cloudLines.setJoined(["ops"]);
    const both = [
      { seat: "far", subject: "t.gh.>" },
      { seat: "far", subject: "$sys.seat.dev2" },
      { seat: "dev", subject: "$sys.seat.dev2" },
    ];
    s.pull(both, rules);
    await s.seat("dev");
    assert.equal(await asked(), true, "an old record here");
    s.local.messages?.sendSeatState({ line: "ops", seat: "dev2", state: "idle", launcher: null });
    const queued = (seat: string) => s.store.messaging.queueOf("ops", seat, ["queued"]).length;
    assert.equal(queued("dev"), 1, "held here: told");
    assert.equal(queued("far"), 0, "held elsewhere: not from here");
  });

  // Fails if a seat declared here whose name another device holds is not in local.status's
  // declared_elsewhere, or one held here is.
  it("declared here, held elsewhere: local.status says so", async (t) => {
    const seat = (name: string) => ({
      line: "ops",
      name,
      kind: "claude-code",
      run: "manual",
      start: { argv: ["claude"], cwd: "/tmp" },
    });
    const s = await serve(t, () => ACCEPTED, [seat("far"), seat("dev")]);
    const op = await s.raw({ line: "ops" });
    const r = ok(await op.request("local.status", {}));
    assert.deepEqual(r["declared_elsewhere"], [{ line: "ops", seat: "far", device_name: null }]);
  });

  // Fails if a name on no device, under a prefix another device holds (5.10 sync.pull holds,
  // name.hold), is not handed to the relay (it registers it there); the prefix alone, or a name
  // under no prefix, is anything but unknown_name; or such a name is taken while offline.
  it("a name under a held prefix: the relay; offline: offline", async (t) => {
    const s = await serve(t, () => ACCEPTED);
    const dev = await s.seat("dev");
    s.store.cloudLines.put({
      line: "ops",
      version: 2,
      retention_days: 14,
      rulesText: JSON.stringify({ version: 1 }),
      rulesProblem: null,
      names: [
        { kind: "seat", name: "far", device: OTHER, holder: 1 },
        {
          kind: "seat",
          name: "dev",
          device: (s.store.cloudLines.get("ops")?.names ?? [])[1]?.device as string,
          holder: 1,
        },
      ],
      subscriptions: [],
      holds: [{ prefix: "wk", device: OTHER }],
    });
    const held = ok(await dev.request("msg.publish", { subject: "seat.wk001", body: "x" }));
    assert.equal(held["relayed"], true);
    for (const name of ["wk", "zz001"]) {
      assert.equal(
        code(await dev.request("msg.publish", { subject: `seat.${name}`, body: "x" })),
        "unknown_name",
        name,
      );
    }
    s.link.state = "offline";
    assert.equal(
      code(await dev.request("msg.publish", { subject: "seat.wk002", body: "x" })),
      "offline",
    );
  });

  // Fails if a seat held here is not delivered to here (and not relayed), a seat on another
  // device is not handed to the relay (or delivered here), or a name on no device is not
  // unknown_name.
  it("a seat held here: here; another device's: the relay; none: unknown_name", async (t) => {
    const s = await serve(t, () => ACCEPTED);
    const dev = await s.seat("dev");
    await s.seat("dev2");
    const local = ok(await dev.request("msg.publish", { subject: "seat.dev2", body: "x" }));
    assert.equal(local["relayed"], false);
    assert.deepEqual(
      (local["deliveries"] as { seat: string }[]).map((d) => d.seat),
      ["dev2"],
    );
    const far = ok(await dev.request("msg.publish", { subject: "seat.far", body: "y" }));
    assert.equal(far["relayed"], true);
    assert.deepEqual(far["deliveries"], []);
    await until(() => s.sent.length === 1, 10_000);
    assert.equal(s.sent[0]?.["id"], far["id"]);
    assert.equal(s.sent[0]?.["subject"], "seat.far");
    await until(() => s.store.cloudLines.outbox().length === 0, 10_000);
    assert.equal(
      code(await dev.request("msg.publish", { subject: "seat.nobody", body: "z" })),
      "unknown_name",
    );
    // A name this device holds there but has no seat for here: unknown_name, not the relay.
    assert.equal(
      code(await dev.request("msg.publish", { subject: "seat.ghost", body: "g" })),
      "unknown_name",
    );
    // A seat here by the name of another device's (registered here before the line was
    // joined): the relay's, not here.
    s.store.cloudLines.setJoined([]);
    s.store.identities.newInstance("ops", "far", "operator", DEFAULT_SEAT_CAPABILITIES, {
      host: null,
      sessionId: null,
      hostPid: null,
      hostStart: null,
    });
    s.store.cloudLines.setJoined(["ops"]);
    s.pull();
    const theirs = ok(await dev.request("msg.publish", { subject: "seat.far", body: "w" }));
    assert.equal(theirs["relayed"], true);
    assert.deepEqual(theirs["deliveries"], []);
  });

  // Fails if, before envelope version 2 (0042) is spoken with the hub, a person's message is taken on
  // a line shared with other computers, for a seat of this one too, or a seat's answer to a person;
  // if any of it is sent, or it is not said why. A seat's own message goes on as before.
  it("a person's message, and an answer to one: refused here, and said why", async (t) => {
    const s = await serve(t, () => ({ accepted: true }));
    const dev = await s.seat("dev");
    await s.seat("dev2");
    const op = await s.raw({ line: "ops" });
    for (const [conn, subject] of [
      [op, "seat.dev"],
      [op, "seat.far"],
      [dev, "person.local"],
      [dev, "person.lan_3aalice"],
    ] as const) {
      const r = await conn.request("msg.publish", { subject, body: "x" });
      assert.equal(code(r), "not_allowed", subject);
      assert.match(JSON.stringify(r), /shared with other computers/, subject);
    }
    ok(await dev.request("msg.publish", { subject: "seat.dev2", body: "x" }));
    assert.deepEqual(s.sent, []);
  });

  // Fails if a Thread is delivered here while connected (the relay decides, 5.3), or is not
  // delivered to the subscribers here while the relay cannot be reached (still kept for it).
  it("a Thread: the relay's; offline, also the subscribers here", async (t) => {
    const s = await serve(t, () => ACCEPTED);
    const dev = await s.seat("dev");
    await s.seat("dev2");
    s.pull([{ seat: "dev2", subject: "t.a.>" }]);
    const online = ok(await dev.request("msg.publish", { subject: "t.a.b", body: "x" }));
    assert.deepEqual(
      { relayed: online["relayed"], deliveries: online["deliveries"] },
      { relayed: true, deliveries: [] },
    );
    await until(() => s.sent.length === 1, 10_000);
    s.link.state = "offline";
    const offline = ok(await dev.request("msg.publish", { subject: "t.a.c", body: "y" }));
    assert.equal(offline["relayed"], true);
    assert.deepEqual(
      (offline["deliveries"] as { seat: string }[]).map((d) => d.seat),
      ["dev2"],
    );
    assert.deepEqual(
      s.store.cloudLines.outbox().map((i) => i.messageId),
      [offline["id"]],
      "kept for the relay",
    );
    assert.notEqual(
      s.store.cloudLines.delivered(offline["id"] as string, "dev2"),
      null,
      "recorded by (id, seat): the relay sending it back does not deliver it again",
    );
    // Every recipient here and full: queue_full (4.10); with one on another device too, it is
    // accepted for the relay, the full one reported limited.
    s.pull([{ seat: "dev2", subject: "t.a.>" }], { version: 1, limits: { queue_messages: 1 } });
    assert.equal(
      code(await dev.request("msg.publish", { subject: "t.a.d", body: "z" })),
      "queue_full",
    );
    s.pull(
      [
        { seat: "dev2", subject: "t.a.>" },
        { seat: "far", subject: "t.a.>" },
      ],
      { version: 1, limits: { queue_messages: 1 } },
    );
    const full = ok(await dev.request("msg.publish", { subject: "t.a.e", body: "w" }));
    assert.equal(full["relayed"], true);
    assert.deepEqual(
      (full["deliveries"] as { seat: string; mode: unknown }[]).map((d) => [d.seat, d.mode]),
      [["dev2", null]],
    );
  });

  // Fails if, offline, a Thread is routed by the subscriptions of the seats here alone: a
  // fallback here then takes what a normal subscriber on another device should have (the relay
  // would not give it to the fallback), and a seat here whose name is another device's there
  // (moved, 5.4) gets it as well.
  it("offline: routed by the whole table; only the seats held here delivered to", async (t) => {
    const s = await serve(t, () => ACCEPTED);
    const dev = await s.seat("dev");
    await s.seat("dev2");
    // A seat here by the name "far", which the cloud says is another device's.
    s.store.cloudLines.setJoined([]);
    s.store.identities.newInstance("ops", "far", "operator", DEFAULT_SEAT_CAPABILITIES, {
      host: null,
      sessionId: null,
      hostPid: null,
      hostStart: null,
    });
    s.store.cloudLines.setJoined(["ops"]);
    s.pull([{ seat: "far", subject: "t.a.>" }]);
    s.store.cloudLines.put({
      line: "ops",
      version: 2,
      retention_days: 14,
      rulesText: JSON.stringify({ version: 1 }),
      rulesProblem: null,
      names: s.store.cloudLines.get("ops")?.names ?? [],
      subscriptions: [
        { seat: "far", subject: "t.a.>", fallback: false, static: false },
        { seat: "dev2", subject: "t.>", fallback: true, static: false },
      ],
    });
    s.link.state = "offline";
    const r = ok(await dev.request("msg.publish", { subject: "t.a.c", body: "x" }));
    assert.equal(r["relayed"], true);
    assert.deepEqual(r["deliveries"], [], "far's normal subscription keeps dev2's fallback out");
    assert.deepEqual(
      s.store.messaging.deliveriesOf(r["id"] as string).map((d) => d.seat),
      [],
      "nor to the far here: not held here",
    );
  });

  // Fails if a Thread delivered here while offline, then refused by the relay, is told as not
  // delivered at all (it reached the subscribers here); or messages put out for a cloud left
  // (cloud.json gone) are dropped without telling their sender.
  it("delivered here, then refused: told so; dropped with the cache: told", async (t) => {
    const s = await serve(t, () => ({ accepted: false, reason: "not allowed!" }));
    const dev = await s.seat("dev");
    await s.seat("dev2");
    s.pull([{ seat: "dev2", subject: "t.a.>" }]);
    s.link.state = "offline";
    const r = ok(await dev.request("msg.publish", { subject: "t.a.b", body: "x" }));
    s.link.state = "connected";
    const notices = () =>
      s.store.messaging
        .deliveriesIn("ops", ["queued"])
        .filter((d) => d.seat === "dev" && d.subject === "$sys.notice.dev")
        .map((d) => s.store.getMessage(d.messageId)?.body ?? "");
    await s.outbox.send();
    await until(() => notices().length === 1, 10_000);
    assert.match(
      notices()[0] ?? "",
      /delivered to the subscribers here, but the relay refused it \(unknown\)/,
    );
    assert.ok(
      s.store
        .events()
        .some(
          (e) =>
            e.type === "rejected" && e.message_id === r["id"] && /unknown/.test(e.reason ?? ""),
        ),
      "a reason of no fixed syntax is unknown",
    );
    // Out for the relay, then the cache forgotten (this device left the cloud): told so, not
    // as a refusal; one delivered here too says so.
    s.link.state = "offline";
    const kept = ok(await dev.request("msg.publish", { subject: "seat.far", body: "y" }));
    const thread = ok(await dev.request("msg.publish", { subject: "t.a.z", body: "z" }));
    s.store.cloudLines.clear();
    await until(() => notices().length === 3, 10_000);
    assert.match(
      notices()[1] ?? "",
      new RegExp(`message ${kept["id"]} was not sent: this device left the cloud`),
    );
    // A not_sent run log entry, left_cloud (4.14 as of !247): not a refusal by the relay.
    const entry = s.store
      .events()
      .find((e) => e.message_id === kept["id"] && e.type !== "accepted");
    assert.deepEqual([entry?.type, entry?.reason], ["not_sent", "left_cloud"]);
    assert.match(
      notices()[2] ?? "",
      new RegExp(
        `message ${thread["id"]} was delivered to the subscribers here, but not sent to other devices`,
      ),
    );
  });

  // Fails if a message waiting for the relay when this device no longer takes part in its line
  // (a leave, 0035) is dropped without its sender told, told it left the cloud, or recorded as
  // left_cloud rather than left_line.
  it("its line left: told so, left_line", async (t) => {
    const s = await serve(t, () => ({ accepted: true }));
    const dev = await s.seat("dev");
    s.link.state = "offline";
    const r = ok(await dev.request("msg.publish", { subject: "seat.far", body: "y" }));
    s.store.cloudLines.setJoined([]);
    const notices = () =>
      s.store.messaging
        .deliveriesIn("ops", ["queued"])
        .filter((d) => d.seat === "dev" && d.subject === "$sys.notice.dev")
        .map((d) => s.store.getMessage(d.messageId)?.body ?? "");
    await until(() => notices().length === 1, 10_000);
    assert.match(
      notices()[0] ?? "",
      new RegExp(`message ${r["id"]} was not sent: this device no longer takes part in line ops`),
    );
    const entry = s.store.events().find((e) => e.message_id === r["id"] && e.type === "not_sent");
    assert.equal(entry?.reason, "left_line");
  });

  // Fails if a message is put out for the relay outside the transaction that accepts it (a
  // failure in between leaves one without the other); or a duplicate of a source's message
  // says it was relayed (nothing new was).
  it("out for the relay with its acceptance only; a duplicate: not relayed", async (t) => {
    const s = await serve(t, () => ACCEPTED);
    const dev = await s.seat("dev");
    storeFaults.midAccept = () => {
      throw new Error("crash");
    };
    try {
      assert.equal(
        code(await dev.request("msg.publish", { subject: "seat.far", body: "x" })),
        "internal",
      );
    } finally {
      storeFaults.midAccept = null;
    }
    assert.deepEqual(s.store.cloudLines.outbox(), []);
    s.pull([], { version: 1, sources: { gh: { publish: ["t.gh.>"] } } });
    const { credential } = s.store.identities.issueCredential("source", "ops", "gh");
    const gh = await s.raw({ credential });
    const p = { subject: "t.gh.a", body: "y", dedup_key: "k1" };
    assert.equal(ok(await gh.request("msg.publish", p))["relayed"], true);
    const again = ok(await gh.request("msg.publish", p));
    assert.deepEqual([again["duplicate"], again["relayed"]], [true, false]);
  });

  // Fails if what the relay answers is not told to the sending seat: refused for good
  // (message_rejected, and a rejected run log entry), or some recipients' queues full (limited).
  it("refused, limited: told to the sender", async (t) => {
    let answer: Record<string, unknown> = { accepted: false, reason: "queue_full" };
    const s = await serve(t, () => answer);
    const dev = await s.seat("dev");
    const sentId = ok(await dev.request("msg.publish", { subject: "seat.far", body: "x" }))["id"];
    const notices = () =>
      s.store.messaging
        .deliveriesIn("ops", ["queued"])
        .filter((d) => d.seat === "dev" && d.subject === "$sys.notice.dev")
        .map((d) => s.store.getMessage(d.messageId)?.body ?? "");
    await until(() => notices().length === 1, 10_000);
    assert.match(notices()[0] ?? "", new RegExp(`message ${sentId} was refused \\(queue_full\\)`));
    assert.ok(
      s.store
        .events()
        .some(
          (e) =>
            e.type === "rejected" && e.message_id === sentId && /queue_full/.test(e.reason ?? ""),
        ),
    );
    answer = { accepted: true, limited: ["far"] };
    const second = ok(await dev.request("msg.publish", { subject: "t.x.y", body: "y" }))["id"];
    await until(() => notices().length === 2, 10_000);
    assert.match(notices()[1] ?? "", new RegExp(`message ${second} was not queued for far`));
    const limited = s.store.events().filter((e) => e.type === "limited" && e.message_id === second);
    assert.deepEqual(
      limited.map((e) => [e.seat, e.limited_by]),
      [["far", "relay_queue"]],
    );
    // Past the line's retention before the relay took it: told (expired).
    answer = { accepted: true };
    const old = ok(await dev.request("msg.publish", { subject: "t.x.z", body: "z" }))["id"];
    const m = s.store.getMessage(old as string);
    assert.ok(m);
    s.local.messages?.relayOutcome({ kind: "expired", message: m });
    await until(() => notices().length === 3, 10_000);
    assert.match(notices()[2] ?? "", new RegExp(`message ${old} expired before it was delivered`));
  });
});
