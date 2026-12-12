import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { ControlPlane } from "@fluxvita/batolin/src/hub/control/plane.ts";
import type { Authenticate } from "@fluxvita/batolin/src/hub/device/handshake.ts";
import { DeviceServer } from "@fluxvita/batolin/src/hub/device/server.ts";
import { type Downlink, Relay } from "@fluxvita/batolin/src/hub/relay/relay.ts";
import { ulid } from "@fluxvita/batolin/src/ulid.ts";
import { fakeTimers } from "@fluxvita/batolin/test/hub/fake-timers.ts";
import { WebSocket } from "ws";
import { openStores } from "../src/storage.ts";

// The relay on a device connection (5.10 "中继队列"): msg.send answered by the relay, the
// queue pushed from sync.ready on with its position, msg.ack and a reconnect at that
// position, msg.reject telling the sender, and the connection ended when the relay ends it
// (replaced, revoked).

const NOW = Date.parse("2026-12-05T10:00:00.000Z");

const authenticate: Authenticate = async (req) => {
  const device = (req.headersDistinct["authorization"]?.[0] ?? "").slice(5);
  return { ok: true, device, user: "alice", expiresAt: NOW + 3600_000 };
};

/** alice's a1 (seat dev) and a2 (seat ops) on line team, a relay, a device server. */
async function rig(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "bl-devrelay-"));
  const stores = openStores(dir);
  let devices: DeviceServer | null = null;
  const cp = new ControlPlane({
    db: stores.control,
    now: () => NOW,
    log: () => {},
    toDevice: (d, e) => devices?.deliver(d, e),
  });
  const relay = new Relay({ db: stores.relay, view: cp, now: () => NOW, log: () => {} });
  let connectFails = false;
  /** Every link the relay gave the connection layer, in order. */
  const links: Downlink[] = [];
  cp.addUser("alice");
  cp.addDevice({ id: "a1", user: "alice", name: "laptop" });
  cp.addDevice({ id: "a2", user: "alice", name: "desktop" });
  cp.createLine("alice", { name: "team", rules: '{"version": 1}' });
  cp.setDeviceLines("a1", ["team"]);
  cp.setDeviceLines("a2", ["team"]);
  cp.nameRegister({ device: "a1", user: "alice" }, { line: "team", kind: "seat", name: "dev" });
  cp.nameRegister({ device: "a2", user: "alice" }, { line: "team", kind: "seat", name: "ops" });
  devices = new DeviceServer({
    authenticate,
    control: cp,
    channel: cp,
    relay: {
      send: (c, e) => relay.send(c, e),
      connect: (d, at, sink) => {
        if (connectFails) {
          connectFails = false;
          throw new Error("database is locked");
        }
        const link = relay.connect(d, at, sink);
        links.push(link);
        return link;
      },
      ready: (l) => relay.ready(l),
      ack: (l, at) => relay.ack(l, at),
      reject: (l, p) => relay.reject(l, p),
      disconnect: (l) => relay.disconnect(l),
    },
    now: () => NOW,
    timers: fakeTimers().timers,
    log: () => {},
  });
  const http = createServer((_req, res) => res.end());
  devices.attach(http);
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const port = (http.address() as AddressInfo).port;
  t.after(async () => {
    devices?.close();
    http.closeAllConnections();
    await new Promise((resolve) => http.close(resolve));
    stores.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const pending = (device: string) =>
    stores.relay
      .prepare("SELECT seq, pushed_version FROM items WHERE device = ? ORDER BY seq")
      .all(device)
      .map((row) => ({ ...(row as { seq: number; pushed_version: number | null }) }));
  return {
    cp,
    relay,
    port,
    pending,
    links,
    /** The relay's next connect throws (the database busy). */
    failConnect: () => {
      connectFails = true;
    },
  };
}

type Rig = Awaited<ReturnType<typeof rig>>;
type Frame = Record<string, unknown>;

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function connect(r: Rig, device: string, queue: unknown = null) {
  const ws = new WebSocket(`ws://127.0.0.1:${r.port}/v1/device`, {
    headers: { authorization: `DPoP ${device}` },
  });
  const got: Frame[] = [];
  const closed = new Promise<number>((resolve) => ws.on("close", (code) => resolve(code)));
  ws.on("message", (data) => got.push(JSON.parse(String(data)) as Frame));
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  ws.send(JSON.stringify({ op: "hello", v: 1, device: { version: "0.1.0" }, queue }));
  const until = async (pred: () => boolean) => {
    for (let i = 0; i < 200 && !pred(); i++) await tick(5);
  };
  await until(() => got.length > 0);
  if (got[0]?.["ok"] === true) got.shift();
  let n = 0;
  return {
    ws,
    got,
    closed,
    until,
    async ask(op: string, params: Frame = {}): Promise<Frame> {
      const id = `${device}.${++n}`;
      ws.send(JSON.stringify({ id, op, ...params }));
      await until(() => got.some((f) => f["id"] === id));
      return got.find((f) => f["id"] === id) as Frame;
    },
    events: (name: string) => got.filter((f) => f["event"] === name),
  };
}

const envelope = (over: Frame = {}) => ({
  id: ulid(NOW),
  line: "team",
  ts: "2026-12-05T09:59:00.000Z",
  subject: "seat.ops",
  from: { kind: "seat", name: "dev", instance: "1.1" },
  origin: "session",
  deliver: "now",
  reply_to: null,
  refs: [],
  body: "hello",
  sig: null,
  ...over,
});

describe("the queue on a connection (5.10)", () => {
  // Fails if msg.send is not answered as the relay decides, the queue is pushed before
  // sync.ready or not after it, msg.ack does not remove what it covers, or a reconnect at the
  // acked position brings it again.
  it("msg.send; pushed from sync.ready; msg.ack; a reconnect goes on after it", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    const a2 = await connect(r, "a2");
    const env = envelope();
    assert.deepEqual((await a1.ask("msg.send", { envelope: env }))["result"], { accepted: true });
    assert.equal(
      ((await a1.ask("msg.send", { envelope: { ...env, id: "nope" } }))["result"] as Frame)[
        "reason"
      ],
      "bad_request",
    );
    await tick(20);
    assert.deepEqual(a2.events("msg.deliver"), [], "not before sync.ready");
    await a2.ask("sync.ready");
    await a2.until(() => a2.events("msg.deliver").length > 0);
    const [deliver] = a2.events("msg.deliver");
    assert.deepEqual(deliver?.["to"], ["ops"]);
    assert.deepEqual((deliver?.["envelope"] as Frame | undefined)?.["id"], env.id);
    const queue = deliver?.["queue"] as { id: string; seq: number };
    assert.equal(queue.seq, 1);
    assert.deepEqual((await a2.ask("msg.ack", { queue }))["result"], {});
    assert.deepEqual(r.pending("a2"), [], "acked: gone");
    for (const bad of [
      {},
      { queue: { id: queue.id } },
      { queue: { id: 1, seq: 1 } },
      { queue: { id: queue.id, seq: -1 } },
    ]) {
      const reply = await a2.ask("msg.ack", bad);
      assert.equal((reply["error"] as { code: string }).code, "bad_request", JSON.stringify(bad));
    }
    a2.ws.close();
    await a2.closed;
    await tick(20);
    // Gone: the relay pushes nothing on its connection (nothing marked as pushed for it).
    await a1.ask("msg.send", { envelope: envelope() });
    assert.deepEqual(r.pending("a2"), [{ seq: 2, pushed_version: null }]);
    const again = await connect(r, "a2", queue);
    await again.ask("sync.ready");
    await again.until(() => again.events("msg.deliver").length > 0);
    assert.deepEqual(
      again.events("msg.deliver").map((e) => (e["queue"] as { seq: number }).seq),
      [2],
      "after what it acked",
    );
    assert.equal(
      (again.events("msg.deliver")[0]?.["queue"] as { id?: string } | undefined)?.id,
      queue.id,
      "the same queue: the position hello brought was taken",
    );
  });

  // Fails if msg.reject does not tell the sender (msg.rejected on its connection).
  it("msg.reject: the sender told", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    await a1.ask("sync.ready");
    const a2 = await connect(r, "a2");
    const env = envelope();
    await a1.ask("msg.send", { envelope: env });
    const reply = await a2.ask("msg.reject", { message_id: env.id, seat: "ops", reason: "full" });
    assert.deepEqual(reply["result"], {});
    await a1.until(() => a1.events("msg.rejected").length > 0);
    assert.deepEqual(
      { ...a1.events("msg.rejected")[0], queue: null },
      { event: "msg.rejected", queue: null, message_id: env.id, seat: "ops", reason: "full" },
    );
  });
});

describe("ended by the relay (5.10)", () => {
  // Fails if a revoked device's connection is not ended with revoked (and 1008), or a
  // replaced connection is told so more than once.
  it("revoked: ended; replaced: told once", async (t) => {
    const r = await rig(t);
    const older = await connect(r, "a2");
    const newer = await connect(r, "a2");
    assert.equal(await older.closed, 1008);
    assert.deepEqual(
      older.got.map((f) => (f["error"] as { code: string } | undefined)?.code),
      ["replaced"],
    );
    r.cp.revokeDevice("a2");
    assert.equal(await newer.closed, 1008);
    assert.equal((newer.got.at(-1)?.["error"] as { code: string } | undefined)?.code, "revoked");
  });
});

describe("the relay failing, and a replaced connection (5.10)", () => {
  // Fails if the relay throwing as a device's queue is connected at hello takes the process down
  // or the device over: only the new connection ends; the older stays the device's.
  it("connect throws: only the new connection ends", async (t) => {
    const r = await rig(t);
    const older = await connect(r, "a2");
    r.failConnect();
    const newer = await connect(r, "a2");
    assert.equal(await newer.closed, 1008);
    const code = (newer.got.at(-1)?.["error"] as { code?: string } | undefined)?.code;
    assert.equal(code, "internal");
    assert.equal(older.ws.readyState, WebSocket.OPEN, "the older is still open");
    await older.ask("sync.ready");
    const a1 = await connect(r, "a1");
    await a1.ask("msg.send", { envelope: envelope() });
    await older.until(() => older.events("msg.deliver").length > 0);
    assert.equal(older.events("msg.deliver").length, 1, "and still the device's queue");
  });

  // Fails if msg.ack or msg.reject on a connection replaced by a newer one act (5.10: what
  // arrives on a replaced connection is dropped), or msg.send takes its sender from the
  // parameters.
  it("a replaced connection's ack and reject: nothing; the sender is the connection's", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    await a1.ask("sync.ready");
    const older = await connect(r, "a2");
    await older.ask("sync.ready");
    const env = envelope();
    await a1.ask("msg.send", { envelope: env, device: "a2" });
    await older.until(() => older.events("msg.deliver").length > 0);
    const queue = older.events("msg.deliver")[0]?.["queue"];
    // A newer connection takes over (from the start of a new queue id, so that it acks
    // nothing itself); the older's frames still go out before it sees its end.
    const newer = await connect(r, "a2");
    older.ws.send(JSON.stringify({ id: "x1", op: "msg.ack", queue }));
    older.ws.send(
      JSON.stringify({ id: "x2", op: "msg.reject", message_id: env.id, seat: "ops", reason: "x" }),
    );
    await tick(50);
    assert.equal(r.pending("a2").length, 1, "the older's ack: dropped");
    assert.deepEqual(a1.events("msg.rejected"), [], "the older's reject: dropped");
    assert.ok(newer);
  });
});

describe("a replaced connection's link (5.10)", () => {
  // Fails if the relay takes an ack or a reject through the link of a connection that was
  // replaced (what the connection layer drops on its side, the relay refuses on its own).
  it("the older link: its ack and reject do nothing", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    await a1.ask("sync.ready");
    const older = await connect(r, "a2");
    await older.ask("sync.ready");
    const env = envelope();
    await a1.ask("msg.send", { envelope: env });
    await older.until(() => older.events("msg.deliver").length > 0);
    const queue = older.events("msg.deliver")[0]?.["queue"] as { id: string; seq: number };
    const olderLink = r.links.at(-1) as Downlink;
    // The newer resumes the same queue (from 0: it acks nothing) and is pushed the item, so that
    // only the link tells the older's ack from one of its own.
    const newer = await connect(r, "a2", { id: queue.id, seq: 0 });
    await newer.ask("sync.ready");
    await newer.until(() => newer.events("msg.deliver").length > 0);
    assert.equal(newer.events("msg.deliver").length, 1, "the newer has the queue");
    r.relay.ack(olderLink, queue);
    assert.equal(r.relay.reject(olderLink, { message_id: env.id, seat: "ops", reason: "x" }), null);
    await tick(20);
    assert.equal(r.pending("a2").length, 1, "the older link's ack: nothing");
    assert.deepEqual(a1.events("msg.rejected"), [], "the older link's reject: nothing");
  });
});
