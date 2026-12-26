// End to end (v1-scope step 3): a cloud, a user with a passkey, two devices joined by the
// device code flow, each running a whole local process (localParts, LocalProcess, its socket),
// and seats on both exchanging messages through the relay; the lines and their membership
// made by proposals the person confirms on the pages. Only the person's browser (the passkey
// is a fake authenticator) and the network between the pieces (loopback) are stood in for.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket, connect as tcpConnect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import type { CommandContext } from "@fluxvita/batolin/src/cli/command.ts";
import { deviceJoinCommand } from "@fluxvita/batolin/src/cli/commands/device-join.ts";
import { Client, RequestError } from "@fluxvita/batolin/src/client.ts";
import { type CloudLink, realLink } from "@fluxvita/batolin/src/cloud/cloud-link.ts";
import { pathsFor, prepareHome } from "@fluxvita/batolin/src/home.ts";
import { LocalProcess, localParts } from "@fluxvita/batolin/src/local/process.ts";
import { Store, type StoredMessage } from "@fluxvita/batolin/src/local/store/store.ts";
import { LocalLog } from "@fluxvita/batolin/src/log.ts";
import { encodeSegment } from "@fluxvita/batolin-protocol/subjects.ts";
import { SESSION_COOKIE } from "../src/web/http.ts";
import "./process-root.ts";
import { confirm, ORIGIN, rig } from "./proposal-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;
type Person = Awaited<ReturnType<Rig["user"]>>;

/** Waits until `ok()`, failing after `ms` with what was waited for. */
async function until(what: string, ok: () => boolean | Promise<boolean>, ms = 10_000) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`not so within ${ms} ms: ${what}`);
    await new Promise((x) => setTimeout(x, 20));
  }
}

/** The cloud's https address reached on its loopback port. */
function toCloud(port: number): typeof fetch {
  return (input, init) => fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${port}`), init);
}

/**
 * The device's network: a TCP relay on loopback to the cloud's port that can be cut (every
 * connection through it ends, new ones are refused) and restored, as a network going away
 * would leave the device: its cloud link and its cloud.json untouched, only unreachable.
 */
async function network(cloudPort: number, done: Cleanup) {
  let up = true;
  const open = new Set<Socket>();
  const server = createServer((inbound) => {
    if (!up) {
      inbound.destroy();
      return;
    }
    const outbound = tcpConnect(cloudPort, "127.0.0.1");
    for (const [s, other] of [
      [inbound, outbound],
      [outbound, inbound],
    ] as const) {
      open.add(s);
      s.on("error", () => other.destroy());
      s.on("close", () => {
        open.delete(s);
        other.destroy();
      });
      s.pipe(other);
    }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  done.add(
    () =>
      new Promise<void>((ok) => {
        for (const s of open) s.destroy();
        server.close(() => ok());
      }),
  );
  return {
    port: (server.address() as { port: number }).port,
    cut: () => {
      up = false;
      for (const s of open) s.destroy();
    },
    restore: () => {
      up = true;
    },
  };
}

/** What the test has to undo, in reverse order, whatever happened. */
class Cleanup {
  private readonly steps: (() => unknown)[] = [];
  add(step: () => unknown): void {
    this.steps.push(step);
  }
  async run(): Promise<void> {
    for (const step of this.steps.reverse()) {
      try {
        await step();
      } catch {
        // The next step still runs.
      }
    }
  }
}

/** A device: its data directory and a local process started in it, not joined yet. */
async function startDevice(r: Rig, done: Cleanup, tag: string) {
  const net = await network(r.cloud.port, done);
  const dir = mkdtempSync(join(tmpdir(), `bl-e2e-${tag}-`));
  done.add(() => rmSync(dir, { recursive: true, force: true }));
  const checked = prepareHome(join(dir, "h"), undefined, { socket: false });
  const home = checked.path;
  mkdirSync(join(home, "rules"), { mode: 0o700 });
  writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, seats: [] }), {
    mode: 0o600,
  });
  const paths = pathsFor(home);
  const store = Store.open(paths.store);
  const reach = toCloud(net.port);
  const parts = localParts(
    paths,
    store,
    () => {},
    undefined,
    (p) =>
      realLink(p, { connect: { host: "127.0.0.1", port: net.port, tls: false }, fetch: reach }),
  );
  const local = new LocalProcess(paths, new LocalLog(paths.log), parts, store);
  done.add(() => local.stop());
  await local.start(checked);
  const link = parts.cloud as CloudLink;
  /** A connection to this local process: an operator's, or a seat's by its credential. */
  const connect = async (o: { line?: string; credential?: string } = {}) => {
    const c = await Client.connect({ client: { kind: "test" }, home, autospawn: false, ...o });
    done.add(() => c.close());
    return c;
  };
  return { home, store, link, net, connect, id: "" };
}
type Device = Awaited<ReturnType<typeof startDevice>>;

/** The person's part of the device code flow: the user code entered at /device. */
async function enter(port: number, session: string, code: string): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}/device`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: `${SESSION_COOKIE}=${session}`,
      origin: ORIGIN,
    },
    body: new URLSearchParams({ user_code: code }),
    redirect: "manual",
  });
  const id = /^\/confirm\/([A-Za-z0-9_-]{22})$/.exec(res.headers.get("location") ?? "")?.[1];
  assert.ok(id, `no proposal: ${res.status}`);
  return id;
}

/**
 * `batolin device join` run against the device's local process (its local.status, over the
 * socket), the person approving on the pages with the passkey; the device's id once connected.
 */
async function joinDevice(r: Rig, person: Person, d: Device, name: string): Promise<string> {
  let approved: Promise<void> | null = null;
  const out: Record<string, unknown>[] = [];
  const input = new PassThrough();
  input.end();
  const ctx: CommandContext = {
    env: { BATOLIN_HOME: d.home },
    stdin: input,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    signal: new AbortController().signal,
    json: true,
    language: async () => "en",
    connect: () => Client.connect({ client: { kind: "test" }, home: d.home, autospawn: false }),
    emit: (result) => {
      const o = result as Record<string, unknown>;
      out.push(o);
      if (o["state"] === "pending") {
        approved = (async () => {
          const id = await enter(r.cloud.port, person.session, o["user_code"] as string);
          const done = await confirm(r.cloud, id, person.session, person.authenticator);
          assert.equal(done.status, 200);
        })();
      }
    },
    readStdin: async () => "",
  };
  const cmd = deviceJoinCommand({
    fetch: toCloud(r.cloud.port),
    now: r.clock,
    // The device code flow's polling interval passes on the cloud's clock, not in real time.
    sleep: async (ms) => {
      if (approved !== null) await approved;
      r.advance(ms);
    },
    statusPollMs: 50,
  });
  const code = await cmd.run(ctx, { values: { name }, positionals: [ORIGIN] });
  assert.equal(code, 0);
  const last = out.at(-1);
  assert.equal(last?.["state"], "connected", "join reports success once connected");
  return last?.["device_id"] as string;
}

/** A proposal submitted by the device (cloud.propose), confirmed by the person. */
async function propose(r: Rig, person: Person, op: Client, kind: string, params: unknown) {
  const made = (await op.request("cloud.propose", { kind, params })) as { proposal_id: string };
  const done = await confirm(r.cloud, made.proposal_id, person.session, person.authenticator);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const state = (await op.request("cloud.proposal", { proposal_id: made.proposal_id })) as {
    state: string;
  };
  assert.equal(state.state, "confirmed", `${kind} confirmed`);
}

/** The messages queued for `seat` on line ops on this device, oldest first. */
function inbox(d: Device, seat: string): StoredMessage[] {
  return d.store.messaging
    .queueOf("ops", seat, ["queued", "handed"])
    .map((x) => d.store.getMessage(x.messageId))
    .filter((m): m is StoredMessage => m !== null);
}
const bodies = (d: Device, seat: string, subject: string) =>
  inbox(d, seat)
    .filter((m) => m.subject === subject)
    .map((m) => String(m.body));

/** The relay's items still queued for a device. */
const relayItems = (r: Rig, device: string) =>
  Number(
    (
      r.cloud.stores.relay
        .prepare("SELECT count(*) AS n FROM items WHERE device = ?")
        .get(device) as { n: number }
    ).n,
  );
const relaySends = (r: Rig) =>
  Number(
    (r.cloud.stores.relay.prepare("SELECT count(*) AS n FROM sends").get() as { n: number }).n,
  );

/** A seat's state as status.get answers it on another device (through the cloud, 5.10). */
async function remoteState(op: Client, seat: string): Promise<string> {
  const got = (await op.request("status.get", { seat })) as { state: string }[];
  return got[0]?.state ?? "none";
}

// Fails if any of v1-scope step 3's acceptance items breaks with the real pieces together:
// joining by the device code flow, a line and its devices by confirmed proposals, seats on two
// devices exchanging messages and Threads through the relay, one device offline and back (its
// catch-up exactly once, its outbox sent, the remote seat unknown meanwhile), a send the rules
// refuse, and a refusal by the receiving device reaching the sender as message_rejected.
test("two devices end to end: join, line, seats, messages, offline and back, refusals", {
  timeout: 60_000,
}, async () => {
  const done = new Cleanup();
  const cwd = process.cwd();
  done.add(() => process.chdir(cwd));
  try {
    // The cloud: the device's connection gone past 300 ms counts as lost (a test's injection,
    // not a default), so the offline step need not wait out the real grace period.
    const r = await rig({ after: (fn) => done.add(fn) }, { graceMs: 300 });
    const person = await r.user("alice");

    // 1. Two devices join by the device code flow, approved with the passkey.
    const a = await startDevice(r, done, "a");
    const b = await startDevice(r, done, "b");
    a.id = await joinDevice(r, person, a, "laptop");
    b.id = await joinDevice(r, person, b, "desk");
    assert.notEqual(a.id, b.id);

    // 2. The line by line.create (its first rules: alice may not publish under t.e2e.deny),
    // and both devices in it by device.lines, each submitted by its device.
    const opA = await a.connect();
    const opB = await b.connect();
    const rules = {
      version: 1,
      seats: [{ match: ["alice"], publish: { deny: ["t.e2e.deny.>"] } }],
    };
    await propose(r, person, opA, "line.create", { name: "ops", rules: JSON.stringify(rules) });
    // A took part in ops by line.create's joining already: its own list, as it is.
    await propose(r, person, opA, "device.lines", { device: a.id, lines: ["ops"], base: ["ops"] });
    await propose(r, person, opB, "device.lines", { device: b.id, lines: ["ops"], base: [] });
    await until("both devices take part in ops", () =>
      [a, b].every((d) => d.store.cloudLines.joined().includes("ops")),
    );

    // 3. Seats: alice on A, bob and bob2 on B, registered by the operator (and so on the
    // cloud), then connected by their credentials; carol on B registered only (no instance:
    // stopped, a state A can tell from unknown).
    const opsA = await a.connect({ line: "ops" });
    const opsB = await b.connect({ line: "ops" });
    const register = async (d: Device, op: Client, name: string) => {
      const reg = (await op.request("seat.register", { name })) as { credential: string };
      return d.connect({ line: "ops", credential: reg.credential });
    };
    const alice = await register(a, opsA, "alice");
    const bob = await register(b, opsB, "bob");
    const bob2 = await register(b, opsB, "bob2");
    await opsB.request("seat.register", { name: "carol" });
    const names = (d: Device) => d.store.cloudLines.get("ops")?.names.map((n) => n.name) ?? [];
    await until("each device sees the other's seats", () =>
      [a, b].every((d) => ["alice", "bob", "bob2", "carol"].every((n) => names(d).includes(n))),
    );

    // 4. A message to a seat on the other device, and the reply.
    const sent = (await alice.request("msg.publish", {
      subject: "seat.bob",
      body: "hello bob",
    })) as { relayed: boolean };
    assert.equal(sent.relayed, true, "handed to the relay");
    await until("bob has alice's message", () => bodies(b, "bob", "seat.bob").length === 1);
    await bob.request("msg.publish", { subject: "seat.alice", body: "hello alice" });
    await until("alice has bob's reply", () =>
      bodies(a, "alice", "seat.alice").includes("hello alice"),
    );

    // 4a. The person on A writes to bob on B, and bob answers them (0042): bob is told it is from
    // their user, and the answer is there to read on both of the user's devices, waking no seat.
    const asked = (await opsA.request("msg.publish", {
      subject: "seat.bob",
      body: "is it green?",
    })) as { id: string; relayed: boolean };
    assert.equal(asked.relayed, true);
    await until("bob has the person's message", () =>
      bodies(b, "bob", "seat.bob").includes("is it green?"),
    );
    const { from } = b.store.getMessage(asked.id) as StoredMessage;
    assert.equal(from.kind, "person");
    const me = `person.${encodeSegment((from as { user: string }).user)}`;
    await bob.request("msg.publish", { subject: me, body: "it is", reply_to: asked.id });
    for (const [d, op] of [
      [a, opsA],
      [b, opsB],
    ] as const) {
      await until("the answer is there for the person", async () => {
        const got = (await op.request("msg.recent", { subject: me })) as {
          messages: { body: string; reply_to: string }[];
        };
        return got.messages.some((m) => m.body === "it is" && m.reply_to === asked.id);
      });
      await until("taken by the device", () => relayItems(r, d.id) === 0);
    }
    assert.equal(bodies(a, "alice", me).length, 0);

    // 5. A Thread: subscribed on B, published on A.
    await bob.request("sub.add", { subject: "t.e2e.>" });
    await bob2.request("sub.add", { subject: "t.e2e.>" });
    const subscribed = (d: Device, seat: string) =>
      d.store.cloudLines.get("ops")?.subscriptions.some((s) => s.seat === seat) ?? false;
    await until(
      "A's cache has B's subscriptions",
      () => subscribed(a, "bob") && subscribed(a, "bob2"),
    );
    const thread = (await alice.request("msg.publish", {
      subject: "t.e2e.x",
      body: "on the thread",
    })) as { relayed: boolean; deliveries: unknown[] };
    assert.equal(thread.relayed, true);
    assert.deepEqual(thread.deliveries, [], "no subscriber here");
    await until("both seats on B have the Thread's message", () =>
      ["bob", "bob2"].every((s) => bodies(b, s, "t.e2e.x").length === 1),
    );

    // 6. A send the rules refuse (alice may not publish under t.e2e.deny): refused on A,
    // nothing accepted there, nothing reaching the relay.
    const sendsBefore = relaySends(r);
    await assert.rejects(
      alice.request("msg.publish", { subject: "t.e2e.deny.x", body: "no" }),
      (err: unknown) => err instanceof RequestError && err.code === "not_allowed",
    );
    assert.equal(
      a.store.events().filter((e) => e.type === "accepted" && e.subject === "t.e2e.deny.x").length,
      0,
      "not accepted on A",
    );
    assert.equal(relaySends(r), sendsBefore, "nothing sent to the relay");
    assert.equal(
      a.store.events().filter((e) => e.type === "rejected" && e.subject === "t.e2e.deny.x").length,
      1,
      "the refusal recorded on A",
    );

    // 7. B offline. alice also subscribes to the Thread, so what bob publishes there while
    // offline has a subscriber beyond B.
    await alice.request("sub.add", { subject: "t.e2e.>" });
    await until("B's cache has alice's subscription", () => subscribed(b, "alice"));
    await until(
      "carol stopped, as A sees it",
      async () => (await remoteState(opsA, "carol")) === "stopped",
    );
    const mark = { a: a.store.events().length, b: b.store.events().length };
    b.net.cut();
    await until(
      "carol unknown on A once B's connection is past the grace period",
      async () => (await remoteState(opsA, "carol")) === "unknown",
    );
    for (const body of ["while away 1", "while away 2"]) {
      const s = (await alice.request("msg.publish", { subject: "seat.bob", body })) as {
        relayed: boolean;
      };
      assert.equal(s.relayed, true);
    }
    await until("the relay holds both for B", () => relayItems(r, b.id) === 2);
    await bob.request("msg.publish", { subject: "seat.alice", body: "from offline" });
    await bob.request("msg.publish", { subject: "t.e2e.z", body: "offline thread" });
    assert.deepEqual(bodies(b, "bob2", "t.e2e.z"), ["offline thread"], "bob2 has it here");
    assert.equal(b.store.cloudLines.outbox().length, 2, "both wait in B's outbox");
    assert.deepEqual(
      bodies(b, "bob", "seat.bob"),
      ["hello bob", "is it green?"],
      "nothing new while away",
    );

    // 8. B back: the catch-up arrives once, B's outbox goes out, the Thread message reaches
    // alice and not bob2 a second time; the relay's queues, B's outbox are empty after.
    // The network back; connecting at once (as `batolin device connect` or a network change
    // does) rather than waiting out the link's back-off.
    b.net.restore();
    b.link.connect();
    await until("bob has the catch-up", () => bodies(b, "bob", "seat.bob").length === 4);
    await until("alice has what bob sent while away", () =>
      bodies(a, "alice", "seat.alice").includes("from offline"),
    );
    await until(
      "alice has the offline Thread message",
      () => bodies(a, "alice", "t.e2e.z").length === 1,
    );
    await until(
      "the relay's queues are empty",
      () => relayItems(r, b.id) === 0 && relayItems(r, a.id) === 0,
    );
    await until("B's outbox is empty", () => b.store.cloudLines.outbox().length === 0);
    assert.deepEqual(bodies(b, "bob", "seat.bob"), [
      "hello bob",
      "is it green?",
      "while away 1",
      "while away 2",
    ]);
    assert.deepEqual(bodies(b, "bob2", "t.e2e.z"), ["offline thread"], "bob2 has it once");
    assert.deepEqual(bodies(a, "alice", "t.e2e.z"), ["offline thread"]);
    assert.notEqual(b.store.cloudLines.cursor(b.id), null, "B's relay cursor made durable");
    for (const [d, from] of [
      [a, mark.a],
      [b, mark.b],
    ] as const) {
      assert.deepEqual(
        d.store
          .events()
          .slice(from)
          .filter((e) => ["not_sent", "rejected", "expired", "limited"].includes(e.type)),
        [],
        "nothing lost or refused since B went offline",
      );
    }
    await until(
      "carol stopped on A again",
      async () => (await remoteState(opsA, "carol")) === "stopped",
    );

    // 9. A refusal by the receiving device. Injected: bob's record on B removed while the
    // cloud still has the name as B's (the device and the cloud out of step, as a restored
    // local.db would leave them). With the rules the same on both sides the relay already
    // drops what B's rules would refuse, so this is how B's own check is reached end to end.
    bob.close();
    assert.equal(b.store.identities.removeSeat("ops", "bob"), true);
    const lost = (await alice.request("msg.publish", {
      subject: "seat.bob",
      body: "to a seat B no longer has",
    })) as { id: string; relayed: boolean };
    assert.equal(lost.relayed, true);
    await until("A records bob's refusal", () =>
      a.store
        .events()
        .some((e) => e.type === "rejected" && e.message_id === lost.id && e.seat === "bob"),
    );
    const refused = a.store.events().find((e) => e.type === "rejected" && e.message_id === lost.id);
    assert.match(refused?.reason ?? "", /not_allowed/);
    // The message_rejected notice (4.6), as its template words it: the message, the seat, why.
    await until("alice is told, naming bob", () =>
      bodies(a, "alice", "$sys.notice.alice").some(
        (text) =>
          text.includes(lost.id) && text.includes("seat bob") && text.includes("not_allowed"),
      ),
    );
    await until("the relay's item is gone", () => relayItems(r, b.id) === 0);
  } finally {
    await done.run();
  }
});
