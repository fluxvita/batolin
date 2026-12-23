import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { connectAdapter } from "../src/adapters/claude-code/wire.ts";
import { DshAdapter } from "../src/adapters/dsh/adapter.ts";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  Sandbox,
  until,
  writeFileSync,
} from "./helpers.ts";
import { ok } from "./world.ts";

assertNotRoot();

// The dsh adapter against a real local process, for a session a person opened (4.11 "dsh"): what
// becomes of its messages while dsh is closed. The plugin is played; no dsh and no ~/.dsh.

const TUI = "d22d5137-3018-4e1f-a8de-8febb1874966";

async function rig(t: TestContext) {
  const sb = new Sandbox(t);
  const dir = mkdtempSync(join(tmpdir(), "bl-dshe-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dshHome = join(dir, "home");
  mkdirSync(join(dshHome, "sessions", "-w-", TUI), { recursive: true });
  const sock = join(dir, "p.sock");
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  writeFileSync(join(sb.home, "lines/default/rules.json"), JSON.stringify({ version: 1 }), {
    mode: 0o600,
  });
  writeFileSync(
    join(sb.home, "config.json"),
    JSON.stringify({ version: 1, adapters: { dsh: { env: {} } } }),
    { mode: 0o600 },
  );
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  /** An adapter up and its first list in; the way to stop it. */
  const start = async () => {
    const adapter = new DshAdapter({
      connect: (hello) => connectAdapter(hello, { home: sb.home }),
      version: "0.0.0",
      pid: process.pid,
      log: () => {},
      env: { DSH_HOME: dshHome, HOME: "/nonexistent" },
      pluginSocket: sock,
      scanIntervalMs: 20,
    });
    const running = adapter.run();
    let up = true;
    const stop = async () => {
      if (!up) return;
      up = false;
      adapter.stop();
      await running;
      await until(() => local.adapters?.online("dsh") !== true);
    };
    t.after(stop);
    await until(() => local.adapters?.hasList("dsh") === true);
    return stop;
  };
  /** dsh open: its plugin connected, the session reported. `answer` false: it never answers. */
  const open = (answer = true) => {
    const texts: string[] = [];
    let closed = false;
    let socket: ReturnType<typeof connect> | null = null;
    const dial = () => {
      if (closed) return;
      const s = connect(sock);
      socket = s;
      let buf = "";
      s.setEncoding("utf8");
      const send = (m: object) => s.write(`${JSON.stringify(m)}\n`);
      s.on("connect", () => send({ type: "hello", version: "0.0.0", dsh_home: dshHome }));
      s.on("data", (d: string) => {
        buf += d;
        for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
          const m = JSON.parse(buf.slice(0, nl)) as Record<string, unknown>;
          buf = buf.slice(nl + 1);
          if (m["type"] === "hello") {
            const session = { session_id: TUI, title: "default:review", status: "idle" };
            send({ type: "sessions", sessions: [session] });
          } else if (m["type"] === "deliver") {
            texts.push(m["text"] as string);
            if (answer) send({ type: "delivered", delivery_id: m["delivery_id"], ok: true });
          }
        }
      });
      // As the plugin: tried again until the adapter listens.
      s.on("error", () => {});
      s.on("close", () => setTimeout(dial, 10).unref());
    };
    dial();
    const close = () => {
      closed = true;
      socket?.destroy();
    };
    t.after(close);
    return { texts, close };
  };
  store.identities.newInstance(
    "default",
    "orch",
    "operator",
    { push: [], take: [], confirms: false },
    { host: null, sessionId: null, hostPid: null, hostStart: null },
  );
  const { credential } = store.identities.issueCredential("seat", "default", "orch");
  const orch = await sb.raw();
  t.after(() => orch.close());
  await orch.helloReply({ credential });
  const send = async (body: string, deliver = "turn") =>
    ok(await orch.request("msg.publish", { subject: "seat.review", body, deliver }))[
      "id"
    ] as string;
  const stage = (id: string) => store.messaging.delivery(id, "review")?.stage;
  const push = () =>
    store.identities.seat("default", "review")?.instance?.capabilities.push ?? null;
  const failures = (id: string) => store.messaging.delivery(id, "review")?.attempts;
  return { start, open, send, stage, push, failures };
}

const times = (texts: string[], body: string) =>
  texts
    .join("\n")
    .split("\n")
    .filter((l) => l === body).length;
const settle = () => new Promise((r) => setTimeout(r, 150));

// Fails if a message sent while dsh is closed is given up, leaves the local process's queue (an
// adapter restarted, as by an upgrade, would lose it), or does not arrive, once, on reopening.
test("dsh closed, the adapter restarted: messages wait in the queue, then arrive once", async (t) => {
  const r = await rig(t);
  const stop = await r.start();
  const first = r.open();
  await until(() => r.push()?.length === 2);
  const zero = await r.send("zero");
  await until(() => r.stage(zero) === "confirmed");
  first.close();
  await until(() => r.push()?.length === 0);
  const one = await r.send("one");
  const two = await r.send("two", "now");
  await settle();
  assert.deepEqual([r.stage(one), r.stage(two)], ["queued", "queued"]);
  await stop();
  await r.start();
  await settle();
  assert.deepEqual(r.push(), [], "still nothing to send through");
  assert.deepEqual([r.stage(one), r.stage(two)], ["queued", "queued"]);
  const second = r.open();
  await until(() => r.stage(one) === "confirmed" && r.stage(two) === "confirmed");
  await settle();
  assert.deepEqual([times(second.texts, "one"), times(second.texts, "two")], [1, 1]);
});

// Fails if dsh closed while no adapter ran (it last reported the session could be sent to)
// makes a message be given up: tried once, it must go back to the queue and stay there.
test("dsh closed while the adapter was down: back to the queue, not given up", async (t) => {
  const r = await rig(t);
  const stop = await r.start();
  const first = r.open();
  await until(() => r.push()?.length === 2);
  await stop();
  first.close();
  await r.start();
  const one = await r.send("one");
  await until(() => r.push()?.length === 0);
  await settle();
  assert.equal(r.stage(one), "queued");
  const second = r.open();
  await until(() => r.stage(one) === "confirmed");
  assert.equal(times(second.texts, "one"), 1);
});

// Fails if a batch given to the plugin that went without an answer (it may be in the session) is
// sent a second time, or is not unconfirmed once the adapter is gone (4.14); or if the next
// message does not go.
test("dsh closed before it answered: unconfirmed, not sent twice; the next one goes", async (t) => {
  const r = await rig(t);
  const stop = await r.start();
  const first = r.open(false);
  await until(() => r.push()?.length === 2);
  const one = await r.send("one");
  await until(() => first.texts.length === 1);
  first.close();
  await until(() => r.push()?.length === 0);
  const two = await r.send("two");
  const second = r.open();
  await until(() => r.stage(two) === "confirmed");
  await settle();
  assert.deepEqual([times(second.texts, "one"), times(second.texts, "two")], [0, 1]);
  assert.deepEqual([r.stage(one), r.failures(one)], ["handed", 0]);
  await stop();
  assert.equal(r.stage(one), "unconfirmed");
});
