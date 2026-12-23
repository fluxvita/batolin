// A sandboxed seat's own endpoint on a real local process (4.14, decision 0044): who a connection
// there is, and what it is let do.

import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import {
  identity,
  inProcessWithStore,
  RawConn,
  Sandbox,
  testDeclaration,
  until,
  writeFileSync,
} from "./helpers.ts";
import { code, ok } from "./world.ts";

const PUSH = { push: ["turn" as const], take: [], confirms: false };

async function rig(t: TestContext) {
  const sb = new Sandbox(t);
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1 }), { mode: 0o600 });
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  const { identities } = store;
  const seat = (name: string) =>
    identities.newInstance("default", name, "operator", PUSH, {
      ...{ host: null, sessionId: null, hostPid: null, hostStart: null },
    });
  for (const name of ["dev", "coder"]) seat(name);
  /** A launch of coder with its endpoint; `started` binds its instance. */
  const launch = () => {
    const issued = identities.issueLaunchCredential("default", "coder", null);
    const r = local.seatEndpoints.start(issued.launch);
    assert.ok("path" in r, JSON.stringify(r));
    const started = (sessionId = "s-1") =>
      identities.bindStarted(issued.launch, { host: "codex", sessionId, pid: null });
    return { ...issued, path: r.path, started };
  };
  const dial = async (path: string) => {
    const conn = await RawConn.open(path);
    t.after(() => conn.close());
    return conn;
  };
  return { sb, local, store, launch, dial };
}

// Fails if a connection there is anyone but its seat's instance, by whatever it says: nothing, an
// operator's pid, another session's marker; or its own credential is refused.
test("whoever connects is the seat, whatever it says of itself", async (t) => {
  const r = await rig(t);
  const l = r.launch();
  l.started();
  for (const hello of [
    {},
    { pid: process.pid },
    { pid: 1, session_hint: { host: "claude-code", session_id: "other" } },
    { credential: l.credential },
    { line: "default" },
  ]) {
    const conn = await r.dial(l.path);
    const reply = await conn.helloReply(hello);
    const { kind, name, line } = reply["caller"] as Record<string, string>;
    assert.deepEqual([kind, name, line], ["seat", "coder", "default"], JSON.stringify(hello));
  }
});

// Fails if it is let pass as something else: an adapter, on another line, with another's credential
// or a made-up one.
test("one that says it is something else is refused, and its connection ended", async (t) => {
  const r = await rig(t);
  const l = r.launch();
  l.started();
  const other = r.store.identities.issueCredential("seat", "default", "dev").credential;
  for (const hello of [
    // One that batolin's endpoint would take.
    { client: { kind: "adapter", version: "0" }, adapter: testDeclaration("x") },
    { line: "elsewhere" },
    { credential: other },
    { credential: "bt1.made-up" },
  ]) {
    const conn = await r.dial(l.path);
    const reply = await conn.helloReply(hello);
    const e = (reply["error"] as { code: string } | undefined)?.code;
    assert.equal(e, "not_allowed", JSON.stringify([hello, reply]));
    await until(() => conn.closed);
  }
});

// Fails if a request that is not on the list reaches its handler, with a caller that could make
// it on batolin's endpoint; or one that is does not.
test("only what is on the list", async (t) => {
  const r = await rig(t);
  const l = r.launch();
  l.started();
  const conn = await r.dial(l.path);
  await conn.helloReply();
  const add = { line: "default", name: "x", host: "claude-code", cwd: "/tmp" };
  for (const [op, params] of [
    ["seat.add", add],
    ["line.init", { line: "mine" }],
    ["line.use", { line: "default" }],
    ["local.stop", {}],
    ["local.status", {}],
    ["log.query", {}],
    ["log.follow", {}],
    ["seat.start", { seat: "dev" }],
    ["no.such", {}],
    ["msg.publish", { subject: "seat.dev", body: "x", urgent: true }],
    ["queue.list", { seat: "dev" }],
    ["stream.close", { stream: "nothing" }],
  ] as const) {
    assert.equal(code(await conn.request(op, params)), "not_allowed", op);
  }
  ok(await conn.request("msg.publish", { subject: "seat.dev", body: "hello", mark: "done" }));
  const person = await r.sb.raw();
  t.after(() => person.close());
  await person.helloReply();
  const queued = ok(await person.request("queue.list", { seat: "dev" })) as unknown as {
    message: { body: string; from: { kind: string; name: string } };
  }[];
  assert.deepEqual(
    queued.map((q) => [q.message.from.kind, q.message.from.name, q.message.body]),
    [["seat", "coder", "hello"]],
  );
  ok(await conn.request("queue.list", {}));
});

// Fails if another seat's state comes with more than the few keys, asked for or followed.
test("others' states: the few keys, asked for and followed", async (t) => {
  const r = await rig(t);
  const l = r.launch();
  l.started();
  const conn = await r.dial(l.path);
  await conn.helloReply();
  const all = (await conn.request("status.get", {}))["result"] as Record<string, unknown>[];
  const of = (name: string) => Object.keys(all.find((o) => o["seat"] === name) ?? {});
  const FEW = ["line", "seat", "state", "since", "device_name", "reply_blocked"];
  assert.ok(of("dev").length >= 4 && of("dev").every((k) => FEW.includes(k)), of("dev").join());
  assert.ok(of("coder").includes("undelivered"), of("coder").join());
  conn.write(`${JSON.stringify({ id: "f", op: "status.follow", seats: ["dev"] })}\n`);
  const event = await conn.next((f) => f["event"] === "state");
  const keys = Object.keys(event["status"] as object);
  assert.ok(keys.length >= 4 && keys.every((k) => FEW.includes(k)), keys.join());
  assert.deepEqual(ok(await conn.request("stream.close", { stream: "f" })), {});
});

// Fails if a command run before the session is known is refused, or answered as someone else; or,
// the launch failing, is left waiting or let in.
test("a hello before the launch has started waits for it", async (t) => {
  const r = await rig(t);
  const first = r.launch();
  const conn = await r.dial(first.path);
  const early = conn.helloReply();
  await until(() => r.local.callers.heldHellos() === 1);
  first.started();
  assert.equal(((await early)["caller"] as { name: string }).name, "coder");
  const second = r.launch();
  const other = await r.dial(second.path);
  const refused = other.helloReply();
  await until(() => r.local.callers.heldHellos() === 1);
  r.store.identities.failLaunch(second.launch, "failed");
  assert.equal(((await refused)["error"] as { code: string }).code, "not_allowed");
});

// Fails if what an ended or replaced instance left behind can still speak for the seat.
test("not for an instance that is over", async (t) => {
  const r = await rig(t);
  const l = r.launch();
  l.started();
  const again = r.launch();
  again.started("s-2");
  const old = await r.dial(l.path);
  assert.equal(((await old.helloReply())["error"] as { code: string }).code, "not_allowed");
  const current = await r.dial(again.path);
  assert.equal(((await current.helloReply())["caller"] as { name: string }).name, "coder");
});

// Fails if the sockets outlive the local process, or an earlier one's are left at the next start.
test("gone with the local process", async (t) => {
  const r = await rig(t);
  const { path } = r.launch();
  assert.ok(existsSync(path));
  r.local.stop();
  await until(() => !existsSync(path));
  assert.deepEqual(readdirSync(join(r.sb.home, "s")), []);
});
