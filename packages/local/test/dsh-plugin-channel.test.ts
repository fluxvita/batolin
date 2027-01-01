// The channel between the dsh adapter and batolin's dsh plugin (adapters/dsh/plugin-channel.ts),
// with fake plugins connecting over a real unix socket in a temporary directory.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import {
  type ChannelOptions,
  CONNECTIONS_MAX,
  PluginChannel,
  type PluginEvent,
  PUBLISH_IN_FLIGHT_MAX,
  SESSIONS_MAX,
  sessionKey,
} from "../src/adapters/dsh/plugin-channel.ts";
import { parseLstart } from "../src/local/process-start.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";

const S1 = "session-0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";
const S2 = "session-7c6b5a49-3e2d-4f10-8a9b-c8d7e6f5a4b3";

async function until(pred: () => boolean, ms = 2000) {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 2));
  }
}

async function channel(
  t: TestContext,
  onPublish?: ChannelOptions["onPublish"],
  snapshots?: ProcessSnapshots,
) {
  const dir = mkdtempSync(join(tmpdir(), "bl-plg-"));
  const path = join(dir, "dsh-plugin.sock");
  // A stale socket of this user where the socket goes (its adapter was killed): replaced.
  spawnSync(process.execPath, [
    "-e",
    `require("node:net").createServer().listen(${JSON.stringify(path)}, () => process.kill(process.pid, "SIGKILL"))`,
  ]);
  const events: PluginEvent[] = [];
  let changes = 0;
  const logs: string[] = [];
  const ch = new PluginChannel({
    path,
    version: "0.3.0",
    log: (l) => logs.push(l),
    isAccount: (h) => h !== "/not-taken-in",
    onSessions: () => {
      changes += 1;
    },
    onEvent: (e) => events.push(e),
    ...(onPublish === undefined ? {} : { onPublish }),
    ...(snapshots === undefined ? {} : { snapshots }),
  });
  await ch.listen();
  t.after(() => {
    ch.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { ch, path, events, logs, changes: () => changes };
}

/** A fake plugin: sends lines, records what it gets, answers deliveries as told. */
async function plugin(
  t: TestContext,
  path: string,
  answer: (m: Record<string, unknown>) => object | null = () => null,
) {
  const socket: Socket = connect(path);
  await new Promise<void>((r) => socket.once("connect", () => r()));
  t.after(() => socket.destroy());
  const got: Record<string, unknown>[] = [];
  let buf = "";
  socket.setEncoding("utf8");
  socket.on("data", (d: string) => {
    buf += d;
    for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
      const m = JSON.parse(buf.slice(0, nl)) as Record<string, unknown>;
      buf = buf.slice(nl + 1);
      got.push(m);
      const a = answer(m);
      if (a !== null) socket.write(`${JSON.stringify(a)}\n`);
    }
  });
  const send = (m: object) => socket.write(`${JSON.stringify(m)}\n`);
  return { socket, got, send };
}

test("the socket is the owner's only, and a stale socket of this user in its place is replaced", async (t) => {
  const { path } = await channel(t);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.ok(statSync(path).isSocket());
});

test("hello, then sessions keyed by DSH_HOME and id, from several processes", async (t) => {
  const { ch, path, changes } = await channel(t);
  const a = await plugin(t, path);
  const b = await plugin(t, path);
  a.send({ type: "hello", version: "0.3.1", dsh_home: "/h/a", profile: "web", pid: 11 });
  b.send({ type: "hello", version: "0.3.0", dsh_home: "/h/b", profile: "tui", pid: 12 });
  await until(() => a.got.length > 0 && b.got.length > 0);
  assert.deepEqual(a.got[0], { type: "hello", ok: true, version: "0.3.0" });
  a.send({
    type: "sessions",
    sessions: [{ session_id: S1, title: "default:review", status: "idle", cwd: "/w" }],
  });
  b.send({
    type: "sessions",
    sessions: [{ session_id: S1, title: null, status: "running", cwd: null }],
  });
  await until(() => ch.sessions().size === 2);
  assert.deepEqual(ch.sessions().get(sessionKey("/h/a", S1)), {
    dshHome: "/h/a",
    sessionId: S1,
    title: "default:review",
    status: "idle",
    cwd: "/w",
    tool: null,
  });
  assert.equal(ch.sessions().get(sessionKey("/h/b", S1))?.status, "running");
  assert.ok(changes() >= 2);
  // A process gone: its sessions go with it.
  b.socket.destroy();
  await until(() => ch.sessions().size === 1);
});

test("nothing before hello; another major version, or a hello without dsh_home, is refused", async (t) => {
  const { ch, path, logs } = await channel(t);
  const early = await plugin(t, path);
  early.send({ type: "sessions", sessions: [{ session_id: S1, title: "x", status: "idle" }] });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ch.sessions().size, 0, "sessions before hello are dropped");
  // Dropped, not refused: the connection stays and its hello is taken after.
  early.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: "web", pid: 3 });
  await until(() => early.got.length > 0);
  assert.equal(early.got[0]?.["ok"], true);
  const old = await plugin(t, path);
  old.send({ type: "hello", version: "1.0.0", dsh_home: "/h", profile: "web", pid: 1 });
  await until(() => old.got.length > 0);
  assert.equal(old.got[0]?.["ok"], false);
  assert.match(String(old.got[0]?.["error"]), /reinstall/);
  assert.ok(
    ch.refusals.some((r) => r.includes("1.0.0")),
    "kept for doctor",
  );
  assert.ok(logs.some((l) => l.includes("refused")));
  const bare = await plugin(t, path);
  bare.send({ type: "hello", version: "0.3.0" });
  await until(() => bare.got.length > 0);
  assert.equal(bare.got[0]?.["ok"], false);
});

test("ids not shaped as dsh's are dropped from the sessions and the events", async (t) => {
  const { ch, path, events } = await channel(t);
  const p = await plugin(t, path);
  p.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: "web", pid: 1 });
  p.send({
    type: "sessions",
    sessions: [
      { session_id: "../x", title: "default:a", status: "idle" },
      { session_id: S2, title: "default:b", status: "weird" },
    ],
  });
  p.send({ type: "turn/end", session_id: "../x", reason: "completed" });
  p.send({ type: "approval/asked", session_id: S2, tool: "write", call_id: "c1" });
  await until(() => events.length === 1);
  assert.deepEqual(
    [...ch.sessions().values()].map((s) => [s.sessionId, s.status]),
    [[S2, null]],
  );
  assert.deepEqual(events, [
    { type: "approval/asked", dshHome: "/h", sessionId: S2, tool: "write", callId: "c1" },
  ]);
});

test("deliver goes to the process serving the session and resolves with its answer", async (t) => {
  const { ch, path } = await channel(t);
  const p = await plugin(t, path, (m) =>
    m["type"] === "deliver" ? { type: "delivered", delivery_id: m["delivery_id"], ok: true } : null,
  );
  p.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: "web", pid: 1 });
  p.send({ type: "sessions", sessions: [{ session_id: S1, title: "default:a", status: "idle" }] });
  await until(() => ch.sessions().size === 1);
  assert.deepEqual(await ch.deliver("/h", S1, "turn", "the batch"), { ok: true, error: null });
  const d = p.got.find((m) => m["type"] === "deliver");
  assert.deepEqual(
    { ...d, delivery_id: "x" },
    {
      type: "deliver",
      session_id: S1,
      mode: "turn",
      text: "the batch",
      delivery_id: "x",
    },
  );
  assert.deepEqual(await ch.deliver("/h", S2, "now", "x"), { ok: false, error: "no_plugin" });
  assert.deepEqual(await ch.deliver("/other", S1, "now", "x"), { ok: false, error: "no_plugin" });
});

test("a plugin that answers not ok, or goes, fails the delivery", async (t) => {
  const { ch, path } = await channel(t);
  const p = await plugin(t, path, (m) =>
    m["type"] === "deliver"
      ? { type: "delivered", delivery_id: m["delivery_id"], ok: false, error: "flush failed" }
      : null,
  );
  p.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: "web", pid: 1 });
  p.send({ type: "sessions", sessions: [{ session_id: S1, title: "a", status: "idle" }] });
  await until(() => ch.sessions().size === 1);
  assert.deepEqual(await ch.deliver("/h", S1, "now", "x"), { ok: false, error: "flush failed" });
  const silent = await plugin(t, path);
  silent.send({ type: "hello", version: "0.3.0", dsh_home: "/s", profile: "web", pid: 2 });
  silent.send({ type: "sessions", sessions: [{ session_id: S2, title: "b", status: "idle" }] });
  await until(() => ch.sessions().size === 2);
  const pending = ch.deliver("/s", S2, "turn", "x");
  silent.socket.destroy();
  assert.deepEqual(await pending, { ok: false, error: "plugin_gone" });
});

// Fails if a plugin whose account is not taken in, or one connection too many, is answered (told
// ok: false, a plugin does not try again until its dsh starts again), is heard, or is said to
// doctor at each try.
test("not an account taken in, or too many: disconnected without an answer, said once", async (t) => {
  const { ch, path, logs } = await channel(t);
  const tried = async (dsh_home: string) => {
    const p = await plugin(t, path);
    const closed = new Promise<void>((r) => p.socket.once("close", () => r()));
    p.send({ type: "hello", version: "0.3.0", dsh_home, profile: "web", pid: 1 });
    await closed;
    assert.deepEqual(p.got, []);
  };
  for (let i = 0; i < 3; i++) await tried("/not-taken-in");
  assert.equal(ch.sessions().size, 0);
  assert.equal(ch.refusals.filter((r) => /not a dsh account taken in/.test(r)).length, 1);
  assert.equal(logs.filter((l) => /not a dsh account taken in/.test(l)).length, 1);
  ch.recheck();
  await tried("/not-taken-in");
  assert.equal(ch.refusals.length, 2, "said again once the accounts have changed");
  for (let i = 0; i < CONNECTIONS_MAX; i++) {
    const p = await plugin(t, path);
    p.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: "web", pid: 1 });
    await until(() => p.got.length > 0);
  }
  await tried("/h");
});

test("a session two processes report is held by the first; messages go to it alone", async (t) => {
  const { ch, path } = await channel(t);
  const answer = (who: string) => (m: Record<string, unknown>) =>
    m["type"] === "deliver"
      ? { type: "delivered", delivery_id: m["delivery_id"], ok: true, error: who }
      : null;
  const first = await plugin(t, path, answer("first"));
  const second = await plugin(t, path, answer("second"));
  first.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: "web", pid: 1 });
  second.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: "tui", pid: 2 });
  first.send({
    type: "sessions",
    sessions: [{ session_id: S1, title: "default:a", status: "idle" }],
  });
  await until(() => ch.sessions().size === 1);
  second.send({
    type: "sessions",
    sessions: [{ session_id: S1, title: "default:b", status: "running" }],
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ch.sessions().get(sessionKey("/h", S1))?.title, "default:a", "the first holds it");
  assert.equal((await ch.deliver("/h", S1, "turn", "x")).error, "first");
  assert.equal(second.got.filter((m) => m["type"] === "deliver").length, 0);
  // The first gone: the other one holds it now.
  first.socket.destroy();
  await until(() => ch.sessions().get(sessionKey("/h", S1))?.title === "default:b");
  assert.equal((await ch.deliver("/h", S1, "turn", "x")).error, "second");
});

test("limits: 16 plugins past hello, 256 sessions in one message", async (t) => {
  const { ch, path } = await channel(t);
  const ps = [];
  for (let i = 0; i < CONNECTIONS_MAX; i++) {
    const p = await plugin(t, path);
    p.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: `p${i}`, pid: i });
    await until(() => p.got.length > 0);
    ps.push(p);
  }
  const extra = await plugin(t, path);
  const over = new Promise<void>((r) => extra.socket.once("close", () => r()));
  extra.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: "x", pid: 99 });
  await over;
  assert.deepEqual(extra.got, [], "the 17th is disconnected at its hello, and may try again");
  const p = ps[0];
  assert.ok(p);
  const many = Array.from({ length: SESSIONS_MAX + 10 }, (_, i) => ({
    session_id: `session-0f8e2c1a-5b7d-4e3f-9a6c-${String(i).padStart(12, "0")}`,
    title: null,
    status: "idle",
  }));
  p.send({ type: "sessions", sessions: many });
  await until(() => ch.sessions().size > 0);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ch.sessions().size, SESSIONS_MAX);
});

// Fails if connections that never say hello can keep a plugin out: past WAITING_MAX of them,
// the oldest is closed and the new one kept, so a plugin can always come in and say hello.
test("silent connections: the oldest closed, a plugin still comes in", async (t) => {
  const { ch, path } = await channel(t);
  const silent = [];
  for (let i = 0; i < CONNECTIONS_MAX; i++) silent.push(await plugin(t, path));
  const real = await plugin(t, path);
  real.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: "web", pid: 1 });
  await until(() => real.got.length > 0);
  assert.equal(real.got[0]?.["ok"], true);
  real.send({ type: "sessions", sessions: [{ session_id: S1, title: "a", status: "idle" }] });
  await until(() => ch.sessions().size === 1);
  assert.ok(silent[0]?.socket.destroyed || silent[0]?.socket.readableEnded, "the oldest closed");
});

test("a path too long is not listened on; something else in its place is left alone", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-plg-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const long = new PluginChannel({
    path: join(dir, "x".repeat(120), "dsh-plugin.sock"),
    version: "0.3.0",
    log: () => {},
    isAccount: () => true,
  });
  await assert.rejects(long.listen(), /longer than 104 bytes/);
  const file = join(dir, "dsh-plugin.sock");
  writeFileSync(file, "not a socket");
  const ch = new PluginChannel({
    path: file,
    version: "0.3.0",
    log: () => {},
    isAccount: () => true,
  });
  await assert.rejects(ch.listen());
  assert.ok(statSync(file).isFile(), "left as it was");
});

// Fails if a connection that never says hello keeps its place (sixteen of them would keep the
// real plugin out).
test("no hello in time: closed", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-plg-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "dsh-plugin.sock");
  const ch = new PluginChannel({
    path,
    version: "0.3.0",
    log: () => {},
    isAccount: () => true,
    helloTimeoutMs: 50,
  });
  await ch.listen();
  t.after(() => ch.close());
  const silent = await plugin(t, path);
  await new Promise<void>((r) => {
    if (silent.socket.destroyed) r();
    else silent.socket.once("close", () => r());
  });
  assert.equal(silent.socket.destroyed, true);
});

// Fails if a connection that does not hold a session can report its approvals or turn ends
// (it could show the seat blocked, or clear a real approval).
test("events of a session only from the connection holding it", async (t) => {
  const { ch, path, events } = await channel(t);
  const holder = await plugin(t, path);
  const other = await plugin(t, path);
  holder.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: "web", pid: 1 });
  other.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: "tui", pid: 2 });
  holder.send({ type: "sessions", sessions: [{ session_id: S1, title: "a", status: "idle" }] });
  await until(() => ch.sessions().size === 1);
  other.send({ type: "sessions", sessions: [{ session_id: S1, title: "a", status: "idle" }] });
  other.send({ type: "approval/asked", session_id: S1, tool: "write", call_id: "x" });
  other.send({ type: "turn/end", session_id: S1, reason: "completed" });
  holder.send({ type: "approval/decided", session_id: S1, tool: "write", call_id: "c1" });
  await until(() => events.length > 0);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(events, [
    { type: "approval/decided", dshHome: "/h", sessionId: S1, tool: "write", callId: "c1" },
  ]);
});

// Fails if a plugin of an account taken out stays heard (its sessions still listed and reached).
test("recheck: the plugins of a DSH_HOME no longer taken in are closed", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-plg-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "dsh-plugin.sock");
  const accounts = new Set(["/h", "/k"]);
  const ch = new PluginChannel({
    path,
    version: "0.3.0",
    log: () => {},
    isAccount: (h) => accounts.has(h),
  });
  await ch.listen();
  t.after(() => ch.close());
  const gone = await plugin(t, path);
  const kept = await plugin(t, path);
  gone.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: "web", pid: 1 });
  kept.send({ type: "hello", version: "0.3.0", dsh_home: "/k", profile: "web", pid: 2 });
  gone.send({ type: "sessions", sessions: [{ session_id: S1, title: "a", status: "idle" }] });
  kept.send({ type: "sessions", sessions: [{ session_id: S2, title: "b", status: "idle" }] });
  await until(() => ch.sessions().size === 2);
  accounts.delete("/h");
  ch.recheck();
  await until(() => ch.sessions().size === 1);
  // The other end learns of it a moment later.
  await until(() => gone.socket.destroyed || gone.socket.readableEnded);
  assert.ok(ch.sessions().has(sessionKey("/k", S2)));
});

// --- publish (decision 0039) --------------------------------------------------------------------

// Fails if a connection that does not hold the session can publish for it, a publish is not
// handed to the adapter with the session and the arguments, its answer is not sent back as
// published, more than PUBLISH_IN_FLIGHT_MAX at once on one connection are taken, or a publish
// without a request id or with another action is taken.
test("publish: the holder only, answered as published; at most 8 in flight", async (t) => {
  const asked: unknown[] = [];
  const open: (() => void)[] = [];
  const { ch, path } = await channel(t, (p) => {
    asked.push(p);
    if (p.text === "hold") {
      return new Promise((resolve) =>
        open.push(() => resolve({ ok: true, id: "held", status: null })),
      );
    }
    return Promise.resolve({ ok: true, id: "01JABCDEFGHJKMNPQRSTVWXYZ0", status: null });
  });
  const holder = await plugin(t, path);
  holder.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: "web", pid: 1 });
  holder.send({
    type: "sessions",
    sessions: [{ session_id: S1, title: "default:a", status: "idle" }],
  });
  const other = await plugin(t, path);
  other.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: "tui", pid: 2 });
  other.send({
    type: "sessions",
    sessions: [{ session_id: S1, title: "default:a", status: "idle" }],
  });
  await until(() => ch.sessions().size === 1 && other.got.length > 0);
  const answer = async (
    p: ReturnType<typeof plugin> extends Promise<infer X> ? X : never,
    id: string,
  ) => {
    await until(() => p.got.some((m) => m["request_id"] === id));
    return p.got.find((m) => m["request_id"] === id) as Record<string, unknown>;
  };
  other.send({
    type: "publish",
    request_id: "x1",
    session_id: S1,
    action: "send",
    to: "b",
    text: "hi",
  });
  assert.deepEqual((await answer(other, "x1"))["error"], {
    code: "not_held",
    message: "this connection does not hold the session",
  });
  holder.send({
    type: "publish",
    request_id: "h1",
    session_id: S1,
    action: "send",
    to: "b",
    text: "hi",
    seat: "zz",
  });
  assert.deepEqual(await answer(holder, "h1"), {
    type: "published",
    request_id: "h1",
    ok: true,
    id: "01JABCDEFGHJKMNPQRSTVWXYZ0",
    status: null,
  });
  assert.deepEqual(asked, [
    {
      ...{ dshHome: "/h", sessionId: S1, action: "send", to: "b", id: null, text: "hi" },
      ...{ seat: "zz", newLine: false, urgent: false, notify: false, mark: null },
    },
  ]);
  holder.send({ type: "publish", request_id: "h2", session_id: S1, action: "wait", text: "x" });
  assert.equal(((await answer(holder, "h2"))["error"] as { code: string }).code, "bad_request");
  for (let i = 0; i < PUBLISH_IN_FLIGHT_MAX; i++) {
    holder.send({
      type: "publish",
      request_id: `w${i}`,
      session_id: S1,
      action: "send",
      to: "b",
      text: "hold",
    });
  }
  await until(() => open.length === PUBLISH_IN_FLIGHT_MAX);
  holder.send({
    type: "publish",
    request_id: "over",
    session_id: S1,
    action: "send",
    to: "b",
    text: "x",
  });
  assert.equal(((await answer(holder, "over"))["error"] as { code: string }).code, "busy");
  for (const f of open) f();
  await answer(holder, `w${PUBLISH_IN_FLIGHT_MAX - 1}`);
  holder.send({
    type: "publish",
    request_id: "after",
    session_id: S1,
    action: "send",
    to: "b",
    text: "x",
  });
  assert.equal((await answer(holder, "after"))["ok"], true, "room again once answered");
});

// Fails if a plugin's problem is not logged, the same text from one connection is logged again,
// or one connection may log more than 8 (a process posing as the plugin filling the log).
test("problem: logged once per text, at most 8 per connection", async (t) => {
  const { path, logs } = await channel(t);
  const p = await plugin(t, path);
  p.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: "tui", pid: 1 });
  await until(() => p.got.length > 0);
  p.send({ type: "problem", message: "the tool batolin is not registered: x" });
  p.send({ type: "problem", message: "the tool batolin is not registered: x" });
  for (let i = 0; i < 12; i++) p.send({ type: "problem", message: `other ${i}` });
  await until(() => logs.filter((l) => l.startsWith("dsh plugin (tui of /h)")).length >= 8);
  await new Promise((r) => setTimeout(r, 30));
  const said = logs.filter((l) => l.startsWith("dsh plugin (tui of /h)"));
  assert.equal(said.length, 8);
  assert.equal(said.filter((l) => l.endsWith("not registered: x")).length, 1);
});

// Fails if a plugin's process is reported with the start of whatever has its id at the time of
// the report, not of the process there when it connected (4.14 started_at): the receiver could
// not tell that the id is another process's by now.
test("a process's start is read once, when its plugin connects", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-plg-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "dsh-plugin.sock");
  let start = "Wed Dec 23 10:00:00 2026";
  let clock = 0;
  const row = () => `4242 1 ${process.geteuid?.()} ${start} node node /x/front-end.js`;
  const snapshots = new ProcessSnapshots({ now: () => (clock += 5000), read: async () => row() });
  const ch = new PluginChannel({
    path,
    version: "0.3.0",
    log: () => {},
    isAccount: () => true,
    snapshots,
  });
  await ch.listen();
  t.after(() => ch.close());
  const p = await plugin(t, path);
  p.send({ type: "hello", version: "0.3.0", dsh_home: "/h", profile: "web", pid: 4242 });
  await until(() => ch.processes().length === 1);
  const first = [{ pid: 4242, started_at: parseLstart(start) }];
  assert.deepEqual(ch.processes(), first);
  start = "Wed Dec 23 11:00:00 2026";
  assert.deepEqual(ch.processes(), first);
});

// Fails if a dsh that runs is not told of with the version its plugin has loaded: connected, or
// turned away for its version while its process runs; or if one that has gone still is.
test("the plugins loaded: each with its version and profile, until its dsh goes", async (t) => {
  // The process table is the test's: these three run dsh, until one is taken off it.
  const uid = process.geteuid?.() ?? 0;
  const running = new Set([11, 12, 13]);
  let clock = 0;
  const read = async () =>
    [...running]
      .map(
        (pid) =>
          `${pid} 1 ${uid} Wed Dec 23 10:00:00 2026 dsh node /x/node_modules/@deepseek-ai/dsh/lib/bin.js`,
      )
      .join("\n");
  // Each look is a new reading.
  const snapshots = new ProcessSnapshots({ now: () => (clock += 60_000), read });
  const { ch, path } = await channel(t, undefined, snapshots);
  const old = await plugin(t, path);
  old.send({ type: "hello", version: "0.2.1", dsh_home: "/h/a", profile: "web", pid: 11 });
  const now = await plugin(t, path);
  now.send({ type: "hello", version: "0.3.0", dsh_home: "/h/a", pid: 12 });
  const other = await plugin(t, path);
  other.send({ type: "hello", version: "1.0.0", dsh_home: "/h/b", profile: "tui", pid: 13 });
  await until(() => [old, now, other].every((p) => p.got.length > 0));
  const versions = () =>
    ch
      .plugins()
      .map((p) => p.version)
      .sort();
  const by = (a: { version: string }, b: { version: string }) => a.version.localeCompare(b.version);
  // Each with its process as the table has it, looked up after the plugin said its id.
  await until(() => ch.plugins().every((p) => p.pid !== null));
  const started_at = Date.parse("2026-12-23T10:00:00.000Z");
  assert.deepEqual(ch.plugins().sort(by), [
    { version: "0.2.1", profile: "web", home: "/h/a", refused: false, pid: 11, started_at },
    { version: "0.3.0", profile: null, home: "/h/a", refused: false, pid: 12, started_at },
    { version: "1.0.0", profile: "tui", home: "/h/b", refused: true, pid: 13, started_at },
  ]);
  // One that says the id of what is no dsh: told of, in no process.
  const liar = await plugin(t, path);
  liar.send({ type: "hello", version: "0.2.9", dsh_home: "/h/c", profile: "web", pid: 99 });
  await until(() => liar.got.length > 0);
  await ch.lookUnheard();
  const its = ch.plugins().find((p) => p.version === "0.2.9");
  assert.deepEqual([its?.pid, its?.started_at], [null, null]);
  liar.socket.destroy();
  await until(() => ch.plugins().length === 3);
  old.socket.destroy();
  await until(() => ch.plugins().length === 2);
  // Turned away, it is not connected either: told of as long as its process is there.
  await ch.lookUnheard();
  await ch.lookUnheard();
  assert.deepEqual(versions(), ["0.3.0", "1.0.0"]);
  running.delete(13);
  await ch.lookUnheard();
  assert.deepEqual(versions(), ["0.3.0"]);
});
