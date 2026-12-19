// The channel between the dsh adapter and batolin's dsh plugin (adapters/dsh/plugin-channel.ts),
// with fake plugins connecting over a real unix socket in a temporary directory.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { PluginChannel, type PluginEvent, sessionKey } from "../src/adapters/dsh/plugin-channel.ts";

const S1 = "session-0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";
const S2 = "session-7c6b5a49-3e2d-4f10-8a9b-c8d7e6f5a4b3";

async function until(pred: () => boolean, ms = 2000) {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 2));
  }
}

async function channel(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "bl-plg-"));
  const path = join(dir, "dsh-plugin.sock");
  // A stale file where the socket goes: replaced.
  writeFileSync(path, "stale");
  const events: PluginEvent[] = [];
  let changes = 0;
  const logs: string[] = [];
  const ch = new PluginChannel({
    path,
    version: "0.3.0",
    log: (l) => logs.push(l),
    onSessions: () => {
      changes += 1;
    },
    onEvent: (e) => events.push(e),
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

test("the socket is the owner's only, and a stale file in its place is replaced", async (t) => {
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
