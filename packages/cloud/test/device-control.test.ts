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
import { fakeTimers } from "@fluxvita/batolin/test/hub/fake-timers.ts";
import { WebSocket } from "ws";
import { openStores } from "../src/storage.ts";

// The control channel on a device connection (5.10 "控制通道"): its requests answered by the
// control plane (errors as error replies), the events sent to a connected device, and
// status.follow as a stream: the current value after the reply, each change, its end, and
// stream.close.

const NOW = Date.parse("2026-12-05T10:00:00.000Z");
const USERS: Record<string, string> = { a1: "alice", a2: "alice", b1: "bob" };

const authenticate: Authenticate = async (req) => {
  const device = (req.headersDistinct["authorization"]?.[0] ?? "").slice(5);
  return { ok: true, device, user: USERS[device] ?? "nobody", expiresAt: NOW + 3600_000 };
};

/** A control plane on fresh stores (alice's a1, a2 on line team) behind a device server. */
async function rig(
  t: TestContext,
  o: { sendBufferLimit?: number; streamEvents?: number; followsPerConnection?: number } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "bl-devctl-"));
  const stores = openStores(dir);
  let devices: DeviceServer | null = null;
  const cp = new ControlPlane({
    db: stores.control,
    now: () => NOW,
    log: () => {},
    toDevice: (d, e) => devices?.deliver(d, e),
  });
  cp.addUser("alice");
  cp.addUser("bob");
  cp.addDevice({ id: "a1", user: "alice", name: "laptop" });
  cp.addDevice({ id: "a2", user: "alice", name: "desktop" });
  cp.addDevice({ id: "b1", user: "bob", name: "bobs" });
  cp.createLine("alice", { name: "team", rules: '{"version": 1}' });
  cp.setDeviceLines("a1", ["team"]);
  cp.setDeviceLines("a2", ["team"]);
  devices = new DeviceServer({
    authenticate,
    control: cp,
    channel: cp,
    now: () => NOW,
    timers: fakeTimers().timers,
    ...o,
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
  /** Makes `user` a collaborator of `line`, as an accepted invitation does (6.1). */
  const addCollaborator = (line: string, user: string, prefix: string) => {
    stores.control
      .prepare("INSERT INTO user_ids (user_id, stable, name) VALUES (?, ?, NULL)")
      .run(user, `corp:${user}`);
    stores.control
      .prepare("INSERT INTO collaborators (line, user_id, prefix, added) VALUES (?, ?, ?, ?)")
      .run(line, user, prefix, NOW);
  };
  return { cp, port, addCollaborator };
}

type Rig = Awaited<ReturnType<typeof rig>>;
type Frame = Record<string, unknown>;

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A device connected and past hello: requests with replies, and the frames that came. */
async function connect(r: Rig, device: string, info: Frame = { version: "0.1.0" }) {
  const ws = new WebSocket(`ws://127.0.0.1:${r.port}/v1/device`, {
    headers: { authorization: `DPoP ${device}` },
  });
  const got: Frame[] = [];
  ws.on("message", (data) => got.push(JSON.parse(String(data)) as Frame));
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  ws.send(JSON.stringify({ op: "hello", v: 1, device: info, queue: null }));
  const until = async (pred: () => boolean) => {
    for (let i = 0; i < 200 && !pred(); i++) await tick(5);
  };
  await until(() => got.length > 0);
  got.shift();
  let n = 0;
  return {
    ws,
    got,
    until,
    /** Sends a request and waits for its reply. */
    async ask(op: string, params: Frame = {}): Promise<Frame> {
      const id = `r${++n}`;
      ws.send(JSON.stringify({ id, op, ...params }));
      await until(() => got.some((f) => f["id"] === id));
      return got.find((f) => f["id"] === id) as Frame;
    },
    events: (name: string) => got.filter((f) => f["event"] === name),
  };
}

const stateOf = (f: Frame | undefined) => (f?.["status"] as { state?: string } | undefined)?.state;
const codeOf = (f: Frame) => (f["error"] as { code?: string } | undefined)?.code;

describe("the rules versions a device reads (5.10 hello rules_versions)", () => {
  // Fails if the rules_versions of a device's hello do not reach sync.pull: a device that says
  // nothing (or [1]) must get version 2 rules at version 1, one that reads 2 at version 2.
  it("sync.pull gives the rules at a version the device reads", async (t) => {
    const r = await rig(t);
    r.cp.createLine("alice", { name: "two", rules: '{"version": 2, "names": ["dev"]}' });
    r.cp.setDeviceLines("a1", ["team", "two"]);
    r.cp.setDeviceLines("a2", ["team", "two"]);
    const versionOf = async (c: Awaited<ReturnType<typeof connect>>) => {
      const pulled = (await c.ask("sync.pull", { lines: ["two"] }))["result"] as {
        snapshots: { rules: { version: number } }[];
      };
      return pulled.snapshots[0]?.rules.version;
    };
    assert.equal(await versionOf(await connect(r, "a1")), 1, "nothing said: version 1");
    assert.equal(
      await versionOf(await connect(r, "a2", { version: "0.1.0", rules_versions: [1, 2] })),
      2,
    );
  });

  // Fails if the versions in the hello do not reach a collaborator's view, or the owner's rules on a
  // line with collaborators: an earlier device would get version 4 (0042), which it cannot read, and
  // keep the rules it had.
  it("on a line with a collaborator: 4 to who reads it, 3 without people to who does not", async (t) => {
    const r = await rig(t);
    const rules = JSON.stringify({ version: 4, limits: { seat_hour: 9, person_seat_hour: 5 } });
    r.cp.createLine("alice", { name: "ours", rules });
    r.addCollaborator("ours", "bob", "b-");
    for (const d of ["a1", "b1"]) r.cp.setDeviceLines(d, ["ours"]);
    const all = { version: "0.3.0", rules_versions: [1, 2, 3, 4] };
    const some = { version: "0.2.3", rules_versions: [1, 2, 3] };
    for (const [device, view] of [
      ["a1", "owner"],
      ["b1", "collaborator"],
    ] as const) {
      for (const [info, version, limits] of [
        [all, 4, { seat_hour: 9, person_seat_hour: 5 }],
        [some, 3, { seat_hour: 9 }],
      ] as const) {
        const c = await connect(r, device, info);
        const pulled = (await c.ask("sync.pull", { lines: ["ours"] }))["result"] as {
          snapshots: { view: string; rules: { version: number; limits: object } }[];
        };
        const got = pulled.snapshots[0];
        assert.deepEqual(
          [got?.view, got?.rules.version, got?.rules.limits],
          [view, version, limits],
        );
      }
    }
  });
});

describe("the control channel's requests (5.10)", () => {
  // Fails if a request is not answered by the control plane with its result, an error it
  // throws is not an error reply with its code, or a request without an id, with lines not
  // an array, or of an unknown op is not refused.
  it("names, subscriptions, sync.pull; errors as replies", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    const reg = await a1.ask("name.register", { line: "team", kind: "seat", name: "dev" });
    assert.deepEqual(reg, { id: "r1", ok: true, result: { holder: 1 } });
    const sub = await a1.ask("sub.add", { line: "team", seat: "dev", subject: "t.a.>" });
    assert.deepEqual(sub["result"], {
      seat: "dev",
      subject: "t.a.>",
      fallback: false,
      static: false,
    });
    const pulled = (await a1.ask("sync.pull"))["result"] as { snapshots: { names: unknown[] }[] };
    assert.equal(pulled.snapshots[0]?.names.length, 1);
    assert.deepEqual(
      (await a1.ask("sub.remove", { line: "team", seat: "dev", subject: "t.a.>" }))["result"],
      {},
    );
    const after = (await a1.ask("sync.pull"))["result"] as {
      snapshots: { subscriptions: unknown[] }[];
    };
    assert.deepEqual(after.snapshots[0]?.subscriptions, [], "removed");
    assert.deepEqual(
      (await a1.ask("name.unregister", { line: "team", kind: "seat", name: "dev" }))["result"],
      {},
    );
    assert.deepEqual((await a1.ask("sync.ready"))["result"], {});
    const errs: [string, Frame, string][] = [
      ["name.register", { line: "nowhere", kind: "seat", name: "x" }, "not_joined"],
      ["name.unregister", { line: "team", kind: "seat", name: "x" }, "not_owner"],
      ["name.register", { line: "team", kind: "pet", name: "x" }, "bad_request"],
      ["sync.pull", { lines: "team" }, "bad_request"],
      ["sync.pull", { lines: [1] }, "bad_request"],
      ["sync.pull", { next: 5 }, "bad_request"],
      ["status.get", { line: "team", seat: "nobody" }, "not_found"],
      ["stream.close", { stream: "none" }, "bad_request"],
      ["nothing.here", {}, "unknown_op"],
      ["line.create", {}, "not_allowed"],
      ["msg.publish", {}, "not_allowed"],
      ["hello", {}, "bad_request"],
    ];
    for (const [op, params, code] of errs) {
      const reply = await a1.ask(op, params);
      assert.equal(reply["ok"], false, op);
      assert.equal(codeOf(reply), code, `${op} ${JSON.stringify(params)}`);
    }
    a1.ws.send(JSON.stringify({ id: "", op: "sync.pull" }));
    await a1.until(() => a1.got.some((f) => f["id"] === null && f["ok"] === false));
    assert.equal(codeOf(a1.got.find((f) => f["id"] === null) as Frame), "bad_request");
  });

  // Fails if an event for a connected device is not sent to it (without a stream), or one
  // for a device not connected fails anything.
  it("events: sent to a connected device", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    const a2 = await connect(r, "a2");
    a2.ws.close();
    await tick(20);
    await a1.ask("name.register", { line: "team", kind: "seat", name: "dev" });
    await a1.until(() => a1.events("sync.changed").length > 0);
    const [changed] = a1.events("sync.changed");
    assert.deepEqual(changed, {
      event: "sync.changed",
      line: "team",
      version: r.cp.snapshot("team")?.version,
    });
  });
});

describe("status.follow as a stream (5.10)", () => {
  // Fails if a follow does not answer, then give the current value, then each change; or does
  // not end (unknown, then end with released) when the seat goes; or goes on after
  // stream.close or after its connection is gone.
  it("the current value after the reply; each change; end; stream.close", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    const a2 = await connect(r, "a2");
    await a1.ask("name.register", { line: "team", kind: "seat", name: "dev" });
    const report = { line: "team", seat: "dev", state: "working", since: "2026-12-05T09:00:00Z" };
    const opened = await a2.ask("status.follow", { line: "team", seat: "dev" });
    // The same id again while it is open, by any request: refused (id null, 4.14), and the
    // stream is not given its first value again.
    a2.ws.send(JSON.stringify({ id: "r1", op: "status.follow", line: "team", seat: "dev" }));
    a2.ws.send(JSON.stringify({ id: "r1", op: "sync.ready" }));
    await a2.until(() => a2.got.filter((f) => f["id"] === null && f["ok"] === false).length > 1);
    assert.deepEqual(
      a2.got.filter((f) => f["id"] === null).map((f) => codeOf(f)),
      ["bad_request", "bad_request"],
    );
    assert.deepEqual(opened, { id: "r1", ok: true, result: {} });
    await a2.until(() => a2.events("state").length > 0);
    const replyAt = a2.got.indexOf(opened);
    const firstAt = a2.got.findIndex((f) => f["event"] === "state");
    assert.ok(firstAt > replyAt, "the value after the reply");
    assert.equal(stateOf(a2.events("state")[0]), "unknown");
    assert.equal(a2.events("state")[0]?.["stream"], "r1");
    await a1.ask("status.report", report);
    await a2.until(() => a2.events("state").length > 1);
    assert.equal(stateOf(a2.events("state")[1]), "working");
    // A second follow, closed: nothing more on it.
    await a2.ask("status.follow", { line: "team", seat: "dev" });
    assert.deepEqual((await a2.ask("stream.close", { stream: "r2" }))["result"], {});
    await a1.ask("status.report", { ...report, state: "idle" });
    await a2.until(() => a2.events("state").filter((e) => e["stream"] === "r1").length > 2);
    assert.equal(
      a2.events("state").filter((e) => e["stream"] === "r2").length,
      1,
      "closed: just its first",
    );
    await a1.ask("name.unregister", { line: "team", kind: "seat", name: "dev" });
    await a2.until(() => a2.events("end").length > 0);
    assert.deepEqual(a2.events("end"), [{ event: "end", stream: "r1", reason: "released" }]);
    const last = a2
      .events("state")
      .filter((e) => e["stream"] === "r1")
      .at(-1);
    assert.equal(stateOf(last), "unknown", "unknown before the end");
    assert.equal(
      codeOf(await a2.ask("stream.close", { stream: "r1" })),
      "bad_request",
      "ended: gone",
    );
  });

  // Fails if a follow outlives its connection (the control plane would go on telling it).
  it("its connection gone: the follow closes", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    const a2 = await connect(r, "a2");
    await a1.ask("name.register", { line: "team", kind: "seat", name: "dev" });
    let closed = 0;
    const follow = r.cp.statusFollow.bind(r.cp);
    r.cp.statusFollow = (c, p, l) => {
      const f = follow(c, p, l);
      return {
        status: f.status,
        close() {
          closed++;
          f.close();
        },
      };
    };
    await a2.ask("status.follow", { line: "team", seat: "dev" });
    assert.equal(closed, 0);
    a2.ws.close();
    await tick(30);
    assert.equal(closed, 1);
  });

  // Fails if a follower that does not read can make the cloud hold its stream events without
  // bound in bytes (the count bound lifted here): it is dropped as any reader too far behind.
  it("a follower not reading: dropped, its buffer bounded", async (t) => {
    const r = await rig(t, {
      sendBufferLimit: 1024,
      streamEvents: 1_000_000,
      followsPerConnection: 1000,
    });
    const a1 = await connect(r, "a1");
    const a2 = await connect(r, "a2");
    await a1.ask("name.register", { line: "team", kind: "seat", name: "dev" });
    for (let i = 0; i < 60; i++) await a2.ask("status.follow", { line: "team", seat: "dev" });
    const closed = new Promise<void>((resolve) => a2.ws.on("close", () => resolve()));
    (a2.ws as unknown as { _socket: { pause(): void } })._socket.pause();
    // About 12 MB of events: well past what a loopback socket's kernel buffers take.
    for (let i = 0; i < 400; i++) {
      await a1.ask("status.report", {
        line: "team",
        seat: "dev",
        state: i % 2 === 0 ? "working" : "idle",
        since: "2026-12-05T09:00:00Z",
        waiting_for: "w".repeat(256),
      });
    }
    (a2.ws as unknown as { _socket: { resume(): void } })._socket.resume();
    await closed;
  });

  // Fails if a connection may hold more follows open than the limit (5.10: limit_reached), or
  // one closed (or a connection gone) does not give its place back.
  it("at most so many follows per connection", async (t) => {
    const r = await rig(t, { followsPerConnection: 3 });
    const a1 = await connect(r, "a1");
    const a2 = await connect(r, "a2");
    await a1.ask("name.register", { line: "team", kind: "seat", name: "dev" });
    const follow = () => a2.ask("status.follow", { line: "team", seat: "dev" });
    for (let i = 0; i < 3; i++) assert.equal((await follow())["ok"], true);
    assert.equal(codeOf(await follow()), "limit_reached");
    await a2.ask("stream.close", { stream: "r1" });
    assert.equal((await follow())["ok"], true, "one closed: room again");
    a2.ws.close();
    await tick(20);
    const again = await connect(r, "a2");
    for (let i = 0; i < 3; i++) {
      assert.equal((await again.ask("status.follow", { line: "team", seat: "dev" }))["ok"], true);
    }
  });
});

describe("who the caller is (5.10)", () => {
  // Fails if a request's parameters can say which device it comes from (the connection's
  // device is the caller).
  it("not taken from the parameters", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    const a2 = await connect(r, "a2");
    await a1.ask("name.register", { line: "team", kind: "seat", name: "dev" });
    const reply = await a2.ask("name.unregister", {
      line: "team",
      kind: "seat",
      name: "dev",
      device: "a1",
      user: "alice",
    });
    assert.equal(codeOf(reply), "not_owner");
  });
});

describe("account.report and account.list through the control channel (5.10, 0033)", () => {
  // Fails if account.report and account.list are not served on the control channel, or a
  // device's sync.ready does not forget what it reported before (it reports each again: an
  // account taken out would otherwise be listed on, and hold one of its 32).
  it("served; forgotten at the device's next sync.ready", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    const a2 = await connect(r, "a2");
    const quota = { state: "unknown", reason: "not_read" };
    const report = await a1.ask("account.report", {
      account_ref: "QWxpY2VBY2NvdW50UmVmMDE",
      host: "claude-code",
      account_label: "work",
      quota,
    });
    assert.equal(report["ok"], true, JSON.stringify(report));
    const listed = (await a2.ask("account.list"))["result"] as { account_label: string }[];
    assert.deepEqual(
      listed.map((a) => a.account_label),
      ["work"],
    );
    assert.deepEqual((await a1.ask("sync.ready"))["result"], {});
    assert.deepEqual((await a2.ask("account.list"))["result"], [], "forgotten at a1's ready");
  });
});

describe("device.lines.leave through the control channel (5.10, 0035)", () => {
  // Fails if device.lines.leave is not served on the control channel (no proposal, no
  // confirmation), or the device is still on the line after it.
  it("served: the device is off the line", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    assert.deepEqual((await a1.ask("device.lines.leave", { line: "team" }))["result"], {});
    const pulled = await a1.ask("sync.pull", { lines: ["team"] });
    assert.equal((pulled["error"] as Record<string, unknown>)?.["code"], "not_joined");
  });
});
