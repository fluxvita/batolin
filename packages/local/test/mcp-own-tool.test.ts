// `batolin mcp` as a person sets it up in their host (4.13 "MCP 工具", 4.2, decision 0056): run by
// its command on a real local process, whose host's session is above it.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { type TestContext, test } from "node:test";
import { main } from "../src/cli/main.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import type { Store } from "../src/local/store/store.ts";
import { definition } from "../src/tool/tool.ts";
import {
  identity,
  inProcessWithStore,
  Sandbox,
  STAND_IN_PID,
  testDeclaration,
  until,
} from "./helpers.ts";
import { ok } from "./world.ts";

/** `batolin mcp`, and one call of its tool after another. */
function server(t: TestContext, env: NodeJS.ProcessEnv) {
  const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()];
  void main(["mcp"], { env, stdin, stdout, stderr });
  t.after(() => stdin.end());
  const waiting: ((a: { result?: unknown }) => void)[] = [];
  let rest = "";
  stdout.on("data", (d: Buffer) => {
    const lines = (rest + d.toString()).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) waiting.shift()?.(JSON.parse(line));
  });
  const request = async (method: string, params: object = {}) => {
    const answered = new Promise<{ result?: unknown }>((done) => void waiting.push(done));
    stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`);
    return (await answered).result;
  };
  const call = async (args: unknown) => {
    const r = (await request("tools/call", { name: "batolin", arguments: args })) as {
      content: { text: string }[];
      isError: boolean;
    };
    return { text: r.content[0]?.text ?? "", isError: r.isError };
  };
  return { request, call };
}

/** A line with a seat, and a host whose one session's process is this one, unless `none`. */
async function rig(t: TestContext, sessions: "one" | "none" = "one", ps?: () => Promise<string>) {
  let clock = 0;
  const sb = new Sandbox(t);
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1 }), { mode: 0o600 });
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    // Read anew each time.
    ...(ps === undefined
      ? {}
      : { snapshots: new ProcessSnapshots({ now: () => (clock += 5000), read: ps }) }),
  }));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  const push = { push: ["turn" as const], take: [], confirms: false };
  store.identities.newInstance("default", "dev", "operator", push, {
    ...{ host: null, sessionId: null, hostPid: null, hostStart: null },
  });
  const adapter = await sb.raw();
  t.after(() => adapter.close());
  const client = { kind: "adapter", version: "0" };
  const able = { push: ["turn" as const], take: [], confirms: false };
  const declaration = testDeclaration("x", { default_capabilities: able });
  await adapter.helloReply({ client, adapter: declaration });
  ok(await adapter.request("adapter.attach"));
  const one = { session_id: "s-1", pid: process.pid, name: null, status: "idle", state: null };
  // Another session of its, in a process of its own, is seat `held` by its name.
  const other = { ...one, session_id: "s-2", pid: STAND_IN_PID, name: "default:held" };
  const all = sessions === "one" ? [one, other] : [];
  const listed = all.map((s) => ({ ...s, host_env: {} }));
  ok(await adapter.request("adapter.sessions", { sessions: listed, listed: [{}] }));
  if (sessions === "one") {
    const claim = {
      line: "default",
      seat: "held",
      session_id: "s-2",
      pid: STAND_IN_PID,
      host_env: {},
    };
    const capabilities = { push: able.push, confirms: false };
    ok(await adapter.request("adapter.claim", { ...claim, capabilities }));
  }
  // What an outer seat's session leaves in the environment, and none of it counts.
  const env = {
    ...{ BATOLIN_HOME: sb.home, BATOLIN_SOCKET: "/nowhere/b.sock", BATOLIN_SEAT: "default:dev" },
    ...{ BATOLIN_CREDENTIAL: "not-one", CLAUDE_CODE_SESSION_ID: "s-9" },
  };
  return { sb, store, env, s: server(t, env) };
}

test("the tool has join and leave, and says when", async (t) => {
  const { s } = await rig(t);
  const { tools } = (await s.request("tools/list")) as { tools: unknown[] };
  assert.deepEqual(tools, [definition(true)]);
  const { text } = await s.call({ action: "guide" });
  assert.match(text, /\n {2}action: join, seat: <line>:<name> /);
  assert.match(text, /\n {2}action: join, seat: <name> /);
  assert.match(text, /What they did not say you choose, and do not ask/);
  assert.doesNotMatch(text, /batolin started this session|^ +batolin [a-z]+ [<-]/m);
});

// Fails if a session that is no seat is taken for one, or is not told what it may do about it; or
// a session once joined is not the seat at the next call.
test("no seat yet, joined, sending, and gone again", async (t) => {
  const { s, store } = await rig(t);
  for (const args of [
    { action: "send", to: "dev", text: "x" },
    { action: "reply", id: "ABCD", text: "x" },
    { action: "get", id: "ABCD" },
  ]) {
    const { text, isError } = await s.call(args);
    assert.equal(isError, true);
    assert.match(
      text,
      /^Not done: this session is no seat yet\..* with a short name you choose yourself where they gave none\.$/,
    );
  }
  const before = await s.call({ action: "status" });
  assert.deepEqual([before.isError, before.text.includes("no seat yet")], [false, true]);
  assert.match(before.text, /^dev +seat /m);

  const none = await s.call({ action: "join", seat: "teem:me" });
  assert.equal(none.isError, true);
  assert.match(none.text, /there is no line teem .*new_line: true, if your user wants a new one$/);
  assert.match((await s.call({ action: "join", seat: "dev" })).text, /choose another name/);

  const joined = await s.call({ action: "join", seat: "default:me" });
  assert.equal(joined.isError, false, joined.text);
  assert.match(
    joined.text,
    /^this session is now seat me on line default\nother seats .*: dev, held\n/,
  );
  assert.match(joined.text, /\nhow to work with batolin: action: guide$/);
  assert.match((await s.call({ action: "send", to: "dev", text: "hi" })).text, /^Sent to dev/);
  assert.equal(store.identities.seat("default", "me")?.instance?.sessionId, "s-1");
  assert.match((await s.call({ action: "status" })).text, /^This session is seat me on line def/);

  assert.match((await s.call({ action: "leave" })).text, /^this session left default:me, /);
  assert.match((await s.call({ action: "send", to: "dev", text: "x" })).text, /no seat yet/);
  assert.match((await s.call({ action: "leave" })).text, /is no seat, and waits for none$/);

  const waits = await s.call({ action: "join", seat: "default:held" });
  assert.match(
    waits.text,
    /^default:held is another session's now.* To wait no more: action: leave$/s,
  );
  assert.match((await s.call({ action: "leave" })).text, /no longer waits for default:held$/);
});

// Fails if a server with no session above it is the operator, or is told to join: nobody knows
// which session that would make a seat.
test("no session known above it: nothing is sent, joined or left", async (t) => {
  const { s, store } = await rig(t, "none");
  for (const args of [
    { action: "send", to: "dev", text: "x" },
    { action: "join", seat: "default:me" },
    { action: "leave" },
  ]) {
    const { text, isError } = await s.call(args);
    assert.equal(isError, true);
    assert.match(
      text,
      /^Not done, and it cannot be from this program now: .*which of its sessions called.* Do not try again/,
    );
  }
  assert.equal(store.identities.seat("default", "me"), null);
  const { text, isError } = await s.call({ action: "status" });
  assert.equal(isError, false);
  assert.match(
    text,
    /^batolin cannot tell which session of this program called, so from here you can only look/,
  );
  assert.equal((await s.call({ action: "guide" })).isError, false);
});

// Fails if a computer too busy to list its processes for a moment has a seat's session told that it
// is no seat, and to join; or that nothing can ever be sent from here.
test("which session it is cannot be told this time: said so, and to try again", async (t) => {
  let busy = false;
  const { s, store } = await rig(t, "one", async () => {
    if (busy) throw new Error("ps timed out");
    return `${process.pid} 1 ${process.geteuid?.()} Wed 25 Nov 15:46:35 2026 x x`;
  });
  assert.match((await s.call({ action: "join", seat: "default:me" })).text, /now seat me/);
  busy = true;
  for (const args of [{ action: "send", to: "dev", text: "x" }, { action: "leave" }]) {
    const { text, isError } = await s.call(args);
    assert.equal(isError, true);
    assert.match(text, /^Not done: .*just now which session called\. Try once more in a moment/);
  }
  const { text } = await s.call({ action: "status" });
  assert.match(text, /^batolin cannot tell just now which session called; ask again/);
  assert.doesNotMatch(text, /no seat yet|join/);
  assert.equal(store.identities.seat("default", "me")?.instance?.sessionId, "s-1");
  busy = false;
  assert.match((await s.call({ action: "send", to: "dev", text: "x" })).text, /^Sent to dev/);
});

// Fails if an older batolin, which passes `client.agent` over, is given a pid: with that it may
// take the server for the operator, and hand it the notices meant for a person.
test("an older batolin: asked once without a pid, and no more", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-older-"));
  const hellos: Record<string, unknown>[] = [];
  const older = createServer((socket) => {
    socket.on("error", () => {});
    socket.on("data", (d) => {
      for (const line of d.toString().trim().split("\n")) hellos.push(JSON.parse(line));
      const limits = { frame: 1 << 20, body: 1 << 20, batch: 1 << 20 };
      const caller = { kind: "unclaimed", line: "default" };
      socket.write(`${JSON.stringify({ id: null, ok: true, v: 1, caller, limits })}\n`);
    });
  });
  await new Promise<void>((done) => older.listen(join(dir, "batolin.sock"), done));
  t.after(() => {
    older.close();
    rmSync(dir, { recursive: true });
  });
  const s = server(t, { BATOLIN_HOME: dir });
  const { text, isError } = await s.call({ action: "send", to: "dev", text: "x" });
  assert.equal(isError, true);
  assert.match(
    text,
    /older than this tool, .*nothing was done\. Ask your user to run batolin start$/,
  );
  await until(() => hellos.length > 0);
  assert.equal(hellos.length, 1);
  const { client, ...more } = hellos[0] as { client: { agent?: boolean } };
  assert.equal(client.agent, true);
  assert.deepEqual(Object.keys(more).sort(), ["op", "v"]);
});
