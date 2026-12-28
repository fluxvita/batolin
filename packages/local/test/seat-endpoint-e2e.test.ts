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
  /** A launch of a seat with its endpoint; `started` binds its instance. */
  const launch = (name = "coder") => {
    const issued = identities.issueLaunchCredential("default", name, null);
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

// Fails if a sandboxed seat cannot ask to be told when what it handed over is finished (4.14,
// `notify`), or cannot read what it is told.
test("a message sent with notify: taken, and its sender told how it ended", async (t) => {
  const r = await rig(t);
  const l = r.launch();
  l.started();
  const conn = await r.dial(l.path);
  await conn.helloReply();
  const sent = ok(
    await conn.request("msg.publish", { subject: "seat.dev", body: "x", notify: true }),
  );
  assert.equal(sent["notify"], true);
  const { credential } = r.store.identities.issueCredential("seat", "default", "dev");
  const dev = await r.sb.raw();
  t.after(() => dev.close());
  await dev.helloReply({ credential });
  ok(await dev.request("msg.get", { message_id: sent["id"] }));
  let seq = 0;
  for (const state of ["idle", "working", "idle"]) {
    ok(await dev.request("seat.report", { seq: ++seq, state }));
  }
  const told = async () =>
    JSON.stringify(ok(await conn.request("msg.recent", { subject: "$sys.notice.coder" })));
  await until(async () => (await told()).includes("seat dev has finished the turn"));
  assert.ok((await told()).includes(String(sent["id"])));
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
  const FEW = [
    ...["line", "seat", "state", "since", "instance", "device_name", "reply_blocked"],
    ...["title", "about"],
  ];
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
  // Also when its endpoint goes in the same breath, as the launcher does it.
  // Another launch's, which waits too, goes on waiting.
  const third = r.launch();
  const fourth = r.launch("dev");
  const answered = (await r.dial(third.path)).helloReply();
  const waits = (await r.dial(fourth.path)).helloReply();
  await until(() => r.local.callers.heldHellos() === 2);
  r.store.identities.failLaunch(third.launch, "timeout");
  r.local.seatEndpoints.stop(third.launch);
  assert.equal(((await answered)["error"] as { code: string }).code, "not_allowed");
  fourth.started("s-4");
  assert.equal(((await waits)["caller"] as { name: string }).name, "dev");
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

// Fails if a server a person set up in a host's own configuration, which the host then starts for
// batolin's seats too, sends as such a seat on the common endpoint: past what decides whether the
// seat may send at all (4.2, decisions 0044 and 0056).
test("a seat with its own way: a program that calls for an agent comes in by no other", async (t) => {
  for (const [seat, permission_mode] of [
    ["coder", "look"],
    ["free", "open"],
  ] as const) {
    const sb = new Sandbox(t);
    const start = { argv: ["x"], cwd: sb.home, prompt: "p", permission_mode };
    const seats = [{ line: "default", name: seat, kind: "x", run: "always", start }];
    writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats }), {
      mode: 0o600,
    });
    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await local.start(identity(sb.home));
    const conn = await sb.raw();
    t.after(() => conn.close());
    const adapter = {
      ...testDeclaration("x"),
      ...{ permission_modes: ["look", "open"], seat_socket_modes: ["look"] },
    };
    const client = { kind: "adapter", version: "0" };
    assert.equal((await conn.helloReply({ client, adapter }))["ok"], true);
    ok(await conn.request("adapter.attach"));
    const { launch } = await conn.next((f) => f["event"] === "launch");
    // Its session's process is this one, so what connects from here is in that session.
    const capabilities = { push: ["turn"], confirms: false };
    const its = { launch, session_id: "s-1", pid: process.pid, capabilities };
    ok(await conn.request("adapter.started", its));
    const listed = { session_id: "s-1", pid: process.pid, name: null, status: null, state: null };
    const sessions = [{ ...listed, host_env: {} }];
    ok(await conn.request("adapter.sessions", { sessions, listed: [{}] }));
    const from = async (client: object) => {
      const c = await sb.raw();
      t.after(() => c.close());
      return c.helloReply({ client, pid: process.pid });
    };
    const command = await from({ kind: "cli" });
    assert.equal((command["caller"] as { name?: string }).name, seat);
    const server = await from({ kind: "mcp", agent: true });
    // Whether an endpoint was opened for it or not: on another system none is.
    if (seat === "coder") {
      assert.equal((server["error"] as { code: string }).code, "not_allowed");
      assert.match((server["error"] as { message: string }).message, /a way of its own/);
    } else assert.equal((server["caller"] as { name?: string }).name, seat);
  }
});

// Fails if the declaration, the launch and the endpoint do not come together: the session of a seat
// batolin starts reaches it on the path the launch gave, the same at a later batch; and if somebody
// joins the line, it still can. On another system than macOS none is opened (4.11).
//
// Fails if, once they have left, the seat still cannot (#989), is not told, or can before it is known
// that they have: another hub in the place of the one before says nothing of it until its list of
// lines has come; or if what is sent on the line meanwhile goes to whoever is on it afterwards.
test("a seat batolin starts: its launch's endpoint, but while others are on the line", async (t) => {
  const sb = new Sandbox(t);
  const start = { argv: ["x"], cwd: sb.home, prompt: "p", permission_mode: "look" };
  writeFileSync(
    join(sb.home, "config.json"),
    JSON.stringify({
      version: 1,
      seats: [
        { line: "default", name: "coder", kind: "x", run: "always", start },
        {
          ...{ line: "default", name: "free", kind: "x", run: "always" },
          start: { ...start, permission_mode: "open" },
        },
      ],
    }),
    { mode: 0o600 },
  );
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const conn = await sb.raw();
  t.after(() => conn.close());
  const modes = { permission_modes: ["look", "open"], seat_socket_modes: ["look"] };
  const declaration = {
    ...testDeclaration("x", { instances: "per_batch", session_start_hint: false }),
    ...modes,
  };
  const client = { kind: "adapter", version: "0" };
  assert.equal((await conn.helloReply({ client, adapter: declaration }))["ok"], true);
  ok(await conn.request("adapter.attach"));
  await conn.next((f) => f["event"] === "instances");
  const launched = (seat: string) =>
    conn.next((f) => f["event"] === "launch" && f["seat"] === seat);
  const launch = (await launched("coder")) as unknown as {
    launch: string;
    seat_socket: string | null;
    reply_blocked: string | null;
    start: { env: Record<string, string> };
  };
  if (process.platform !== "darwin") {
    assert.deepEqual([launch.seat_socket, launch.reply_blocked], [null, "platform"]);
    return;
  }
  // One without a sandbox: nothing of an endpoint.
  const free = await launched("free");
  assert.equal("seat_socket" in free, false);
  const path = launch.seat_socket as string;
  assert.equal(launch.reply_blocked, null);
  assert.equal(launch.start.env["BATOLIN_SOCKET"], path);
  ok(
    await conn.request("adapter.started", {
      ...{ launch: launch.launch, session_id: "s-1", pid: null },
      capabilities: { push: ["turn"], confirms: false },
    }),
  );
  ok(
    await conn.request("adapter.started", {
      ...{ launch: free["launch"], session_id: "s-2", pid: null },
      capabilities: { push: ["turn"], confirms: false },
    }),
  );
  // What each is told as it is told its seat (4.6): only the one in a sandbox, what that reaches.
  const person = await sb.raw();
  t.after(() => person.close());
  await person.helloReply();
  const toldOf = async (seat: string) => {
    const queued = ok(await person.request("queue.list", { seat })) as unknown as {
      message: { body: string };
    }[];
    return queued.map((q) => q.message.body).find((b) => b.startsWith("this session is now seat"));
  };
  assert.match((await toldOf("coder")) ?? "", /nothing else on the network: .* in your reply\.\n$/);
  assert.match((await toldOf("free")) ?? "", /^this session is now seat free .*batolin guide\n$/);
  const session = await RawConn.open(path);
  t.after(() => session.close());
  assert.equal(((await session.helloReply())["caller"] as { name: string }).name, "coder");
  const store = local.store as Store;
  const instance = store.identities.seat("default", "coder")?.instance?.instance as string;
  const batch = () => local.launcher?.perBatchLaunch("default", "coder", instance);
  assert.equal(batch()?.seat_socket, path);

  // What the adapter, which starts the batches, was told last: not only what would be told.
  const told = async () => {
    const e = await conn.next((f) => f["event"] === "instances");
    const [i] = e["instances"] as {
      launch?: { seat_socket: string | null; reply_blocked: string | null };
    }[];
    return [i?.launch?.seat_socket, i?.launch?.reply_blocked];
  };
  const pulled = (collaborators: { user: string; name: string; prefix: string }[]) =>
    store.cloudLines.put({
      ...{ line: "default", version: 1, retention_days: 14, rulesProblem: null },
      ...{ rulesText: JSON.stringify({ version: 1 }), names: [], subscriptions: [] },
      ...{ view: "owner" as const, owner: "corp:alice", collaborators },
    });
  // Shared with one's own other computer: nothing said, and an endpoint again.
  store.cloudLines.setJoined(["default"]);
  await until(() => session.closed && !existsSync(path));
  assert.equal(local.launcher?.replyBlocked("default", "coder", instance), "line_pending");
  assert.deepEqual(await told(), [null, "line_pending"]);
  pulled([]);
  const now = batch()?.seat_socket as string;
  assert.ok(existsSync(now) && now !== path);
  assert.deepEqual(await told(), [now, null]);
  assert.deepEqual(
    store.events().filter((e) => e.reason === "reply_blocked"),
    [],
  );
  const later = await RawConn.open(now);
  t.after(() => later.close());
  assert.equal(((await later.helloReply())["caller"] as { name: string }).name, "coder");
  pulled([{ user: "corp:bob", name: "Bob", prefix: "b-" }]);
  await until(() => later.closed && !existsSync(now));
  assert.deepEqual(await told(), [null, "collaborators"]);
  assert.deepEqual([batch()?.seat_socket, batch()?.reply_blocked], [null, "collaborators"]);
  assert.equal(local.launcher?.replyBlocked("default", "coder", instance), "collaborators");
  // Said to the session, and recorded; not who joined, nor how it is allowed again.
  const events = store.events().filter((e) => e.reason === "reply_blocked");
  assert.deepEqual(
    events.map((e) => [e.type, e.line, e.seat, e.message]),
    [["degraded", "default", "coder", "collaborators"]],
  );
  const notices = async (begins: string) => {
    const queued = ok(await person.request("queue.list", { seat: "coder" })) as unknown as {
      message: { body: string };
      mode: string;
    }[];
    return queued.filter((q) => q.message.body.startsWith(begins));
  };
  const [closed, ...more] = await notices("other people");
  assert.equal(more.length, 0);
  assert.match(
    closed?.message.body ?? "",
    /^other people take part in line default now\. .*try batolin reply once; if it fails, you still cannot: say it in your answer here\.\n$/,
  );
  assert.doesNotMatch(closed?.message.body ?? "", /bob|batolin_socket|corp:/i);

  // Bob has left: from the next batch on it answers again, is told so, and that is in the run log.
  pulled([]);
  const [back, blocked] = await told();
  assert.equal(blocked, null);
  assert.equal(batch()?.seat_socket, back);
  // A batch that ran on through all of it has the way it was begun with, which is gone.
  assert.ok(back !== now && !existsSync(now));
  assert.equal(local.launcher?.replyBlocked("default", "coder", instance), null);
  const third = await RawConn.open(back as string);
  t.after(() => third.close());
  assert.equal(((await third.helloReply())["caller"] as { name: string }).name, "coder");
  const reopened = () => store.events().filter((e) => e.type === "reply_reopened");
  assert.deepEqual(
    reopened().map((e) => [e.line, e.seat]),
    [["default", "coder"]],
  );
  const [open, ...others] = await notices("nobody else");
  assert.equal(others.length, 0);
  assert.match(open?.message.body ?? "", /from now on your batolin commands work again/);
  assert.notEqual(open?.mode, "now", "no batch of its own for it");
  assert.notEqual(open?.mode, "turn");

  // Bob is back, and this computer goes to another hub, which has not said which lines it has here.
  const bob = [{ user: "corp:bob", name: "Bob", prefix: "b-" }];
  pulled(bob);
  await until(() => third.closed);
  assert.deepEqual(await told(), [null, "collaborators"]);
  store.cloudLines.claim("https://b.example", "dev-1");
  store.cloudLines.setSelfUser("corp:alice");
  assert.equal(local.launcher?.replyBlocked("default", "coder", instance), "collaborators");
  // What is sent on the line now stays on this computer, whoever is on it next.
  const { id } = ok(
    await person.request("msg.publish", { subject: "seat.coder", body: "meanwhile" }),
  ) as { id: string };
  // One left here without the hub's word says nothing of the others.
  store.cloudLines.setJoined([]);
  assert.equal(local.launcher?.replyBlocked("default", "coder", instance), "collaborators");
  store.cloudLines.listHeard();
  assert.equal((await told())[1], null, "it is this computer's alone");
  assert.equal(reopened().length, 2);
  store.cloudLines.setJoined(["default"]);
  pulled(bob);
  assert.ok(store.getMessage(id) !== null);
  assert.deepEqual(store.cloudLines.outbox(), []);
  assert.equal(local.launcher?.replyBlocked("default", "coder", instance), "collaborators");
});

// Fails if another seat's state is had one message at a time, or is marked as read by the refusal;
// or a notice to the seat itself, or a message to it, is not.
test("msg.get: of batolin's own subjects, the notices to the seat only", async (t) => {
  const r = await rig(t);
  const l = r.launch();
  l.started();
  const conn = await r.dial(l.path);
  await conn.helloReply();
  const message = (id: string, subject: string) => {
    const from = { kind: "system" as const };
    r.store.accept(
      {
        ...{ id, line: "default", ts: "2026-12-24T00:00:00.000Z", subject, from, origin: "system" },
        ...{ deliver: "now", reply_to: null, refs: [], body: "said\n", sig: null },
      },
      [{ seat: "coder", sender: "system", bytes: 5, ceiling: "passive" }],
    );
    return id;
  };
  const state = message("01MAJY00000000000000000001", "$sys.seat.dev");
  const notice = message("01MAJY00000000000000000002", "$sys.notice.coder");
  for (const as of ["object", "text"]) {
    assert.equal(code(await conn.request("msg.get", { message_id: state, as })), "not_allowed");
  }
  assert.notEqual(r.store.messaging.delivery(state, "coder")?.stage, "confirmed");
  ok(await conn.request("msg.get", { message_id: notice }));
  // On batolin's own endpoint it is as before.
  const plain = await r.sb.raw();
  t.after(() => plain.close());
  await plain.helloReply({ credential: l.credential });
  ok(await plain.request("msg.get", { message_id: state }));
});
