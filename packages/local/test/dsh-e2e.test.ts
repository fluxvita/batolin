import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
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
import { code, ok } from "./world.ts";

assertNotRoot();

// The dsh adapter against a real local process, for a session a person opened (4.11 "dsh"): what
// becomes of its messages while dsh is closed. The plugin is played; no dsh and no ~/.dsh.

const TUI = "d22d5137-3018-4e1f-a8de-8febb1874966";

async function rig(t: TestContext, seats: (dir: string) => object[] = () => []) {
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
    JSON.stringify({ version: 1, adapters: { dsh: { env: {} } }, seats: seats(dir) }),
    { mode: 0o600 },
  );
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  /** An adapter up and its first list in; the way to stop it. */
  const start = async (answerMs = 30_000) => {
    const adapter = new DshAdapter({
      connect: (hello) => connectAdapter(hello, { home: sb.home }),
      version: "0.0.0",
      pid: process.pid,
      log: () => {},
      env: { DSH_HOME: dshHome, HOME: "/nonexistent" },
      pluginSocket: sock,
      pluginAnswerMs: answerMs,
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
    const shown: unknown[] = [];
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
            shown.push(m["shown"]);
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
    return { texts, shown, close };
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
  /** What a sender waiting for the seat to be done with `id` is told. */
  const waited = async (id: string) => {
    const w = { seat: "review", until: ["idle"], after: id, timeout_ms: 5000 };
    return code(await orch.request("seat.wait", w));
  };
  const instance = () => store.identities.seat("default", "review")?.instance?.instance;
  const log = () => store.events();
  /** The line a command run by the process `pid` gets when it names none, and how. */
  const lineOf = async (pid: number) => {
    const conn = await sb.raw();
    const reply = await conn.helloReply({ pid });
    conn.close();
    return `${String(reply["line"])} (${String(reply["line_from"])})`;
  };
  /** Who a command run by the process `pid` is, to the local process. */
  const caller = async (pid: number) => {
    const conn = await sb.raw();
    const reply = await conn.helloReply({ pid });
    conn.close();
    return (reply["caller"] as { kind: string } | undefined)?.kind;
  };
  /**
   * A front end no declaration knows: a real process, named node, with the plugin in it and a
   * command running below. `close` cuts the plugin's connection for good; the process stays.
   * `title`: it has a session of this title, which it reports.
   */
  const frontEnd = async (home = dshHome, title = "") => {
    const file = join(dir, "front-end.cjs");
    writeFileSync(
      file,
      `const { connect } = require("node:net");
const { spawn } = require("node:child_process");
let s = null, closed = false;
const dial = () => {
  if (closed) return;
  s = connect(${JSON.stringify(sock)});
  s.on("connect", () => s.write(JSON.stringify({ type: "hello", version: "0.0.0", dsh_home: process.argv[2], pid: process.pid }) + "\\n"));
  s.on("error", () => {});
  s.on("close", () => setTimeout(dial, 10));
  s.once("data", () => {
    if (process.argv[3]) s.write(JSON.stringify({ type: "sessions", sessions: [{ session_id: ${JSON.stringify(TUI)}, title: process.argv[3], status: "idle" }] }) + "\\n");
  });
};
dial();
process.stdin.once("data", () => { closed = true; s.destroy(); console.log("closed"); });
spawn("/bin/sh", ["-c", "echo $$; read x"], { stdio: ["pipe", "inherit", "inherit"] });
`,
    );
    const child: ChildProcess = spawn(process.execPath, [file, home, title], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    t.after(() => child.kill("SIGKILL"));
    const line = () =>
      new Promise<string>((res) =>
        child.stdout?.once("data", (d: Buffer) => res(String(d).trim())),
      );
    const command = Number(await line());
    const close = async () => {
      const said = line();
      child.stdin?.write("x");
      assert.equal(await said, "closed");
    };
    return { command, close };
  };
  return {
    data: sb.home,
    start,
    open,
    send,
    stage,
    push,
    failures,
    waited,
    instance,
    log,
    caller,
    lineOf,
    frontEnd,
  };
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
  await until(() => r.push()?.length === 3);
  const zero = await r.send("zero");
  await until(() => r.stage(zero) === "confirmed");
  // What the person is shown comes through as the local process made it (4.14 `shown`).
  // With it may come the notice of which seat the session is: passive, along with what wakes it.
  assert.equal(first.shown.length, 1);
  const { sender, text } = first.shown[0] as { sender: string; text: string };
  assert.match(sender, /^orch(, system)?$/);
  assert.match(text, /^(From orch\n {2})?zero/);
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
  await until(() => r.push()?.length === 3);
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
// sent a second time, its sender is left waiting, or it keeps its place among the batches not
// finished: after 8 of them (MAX_PENDING_BATCHES) nothing more would go to the seat.
test("dsh closed before it answered, 9 times: unconfirmed at once; the next still goes", async (t) => {
  const r = await rig(t);
  await r.start();
  for (let i = 1; i <= 9; i++) {
    const dsh = r.open(false);
    await until(() => r.push()?.length === 3);
    const id = await r.send(`lost ${i}`);
    const told = r.waited(id);
    await until(() => dsh.texts.length === 1);
    assert.equal(times(dsh.texts, `lost ${i}`), 1);
    dsh.close();
    assert.equal(await told, "delivery_unconfirmed");
    await until(() => r.push()?.length === 0);
    assert.deepEqual([r.stage(id), r.failures(id)], ["unconfirmed", 0]);
  }
  // Written to the run log, with the instance it was given to and the adapter's class.
  // Its own messages': a notice that went along with one is unconfirmed as well.
  const logged = r
    .log()
    .filter((e) => e.type === "unconfirmed" && e.subject?.startsWith("seat.") === true);
  assert.equal(logged.length, 9);
  const { ts: _ts, message_id: _id, ...entry } = logged[0] as unknown as Record<string, unknown>;
  assert.deepEqual(entry, {
    type: "unconfirmed",
    line: "default",
    seat: "review",
    subject: "seat.review",
    reason: "plugin_gone",
    instance: r.instance(),
  });
  const last = await r.send("the tenth");
  const dsh = r.open();
  await until(() => r.stage(last) === "confirmed");
  await settle();
  assert.equal(times(dsh.texts, "the tenth"), 1);
  assert.doesNotMatch(dsh.texts.join("\n"), /lost/);
});

// Fails if the same happens of a plugin that is there and never answers.
test("a plugin that never answers, 9 times: unconfirmed; the next still goes", async (t) => {
  const r = await rig(t);
  await r.start(20);
  const mute = r.open(false);
  await until(() => r.push()?.length === 3);
  for (let i = 1; i <= 9; i++) {
    const id = await r.send(`lost ${i}`);
    assert.equal(await r.waited(id), "delivery_unconfirmed");
    assert.deepEqual([r.stage(id), r.failures(id)], ["unconfirmed", 0]);
  }
  await r.send("the tenth");
  await until(() => times(mute.texts, "the tenth") === 1);
  assert.equal(times(mute.texts, "lost 1"), 1, "each once");
});

// The two halves of 4.14 `session_processes` were written apart, each with its own idea of the
// shape: this runs what the real adapter sends into the real local process, from a real process.
// Fails if a command under a front end nobody declared is the operator's once the plugin in it
// connected; or again while the plugin is away, or a new adapter has not heard of it.
test("a command in an undeclared front end is a session's, also in the gaps", async (t) => {
  const r = await rig(t);
  const f = await r.frontEnd();
  assert.equal(await r.caller(f.command), "operator", "nothing tells of it yet");
  const stop = await r.start();
  const isSession = async () => {
    for (let i = 0; i < 200 && (await r.caller(f.command)) !== "unclaimed"; i++) await settle();
    return r.caller(f.command);
  };
  assert.equal(await isSession(), "unclaimed");
  await f.close();
  await settle();
  assert.equal(await r.caller(f.command), "unclaimed", "the plugin away");
  await stop();
  assert.equal(await r.caller(f.command), "unclaimed", "the adapter away");
  await r.start();
  await settle();
  assert.equal(await r.caller(f.command), "unclaimed", "a new adapter, not told of it");
});

// Fails if the sessions the real adapter tells of a process do not pick the line of a command in
// it that names none (4.14 hello `line`), or it is taken for the seat it only shares it with.
test("a command that names no line: that of the seat in its dsh process", async (t) => {
  const r = await rig(t);
  await r.start();
  const f = await r.frontEnd(undefined, "team:dev");
  for (let i = 0; i < 100 && (await r.lineOf(f.command)) !== "team (process)"; i++) await settle();
  assert.equal(await r.lineOf(f.command), "team (process)");
  assert.equal(await r.caller(f.command), "unclaimed");
});

// Fails if the same command is the operator's when the plugin is refused: its DSH_HOME is not
// taken in, and batolin leaves its sessions alone, but they are sessions.
test("a front end whose plugin is refused: its commands are a session's all the same", async (t) => {
  const r = await rig(t);
  await r.start();
  const f = await r.frontEnd("/not/taken/in");
  for (let i = 0; i < 50 && (await r.caller(f.command)) !== "unclaimed"; i++) await settle();
  assert.equal(await r.caller(f.command), "unclaimed");
});

// Fails if the local process starts a seat whose sandbox writes with what its session can write
// on PATH: the program run here writes down the one it got (4.11).
test("a seat batolin starts: PATH without its working directory", async (t) => {
  // On Linux this test's data directory is in /tmp, which such a seat could write (4.8).
  if (`${realpathSync(tmpdir())}/`.startsWith(`${realpathSync("/tmp")}/`)) {
    return t.skip("the data directory would be in /tmp: such a seat is not started");
  }
  let got = "";
  const r = await rig(t, (dir) => {
    got = join(dir, "got");
    const exe = join(dir, "dsh-here");
    writeFileSync(
      exe,
      `#!/bin/sh\nprintf %s "$PATH" > '${got}.new'; /bin/mv '${got}.new' '${got}'\n`,
    );
    chmodSync(exe, 0o755);
    mkdirSync(join(dir, "work/bin"), { recursive: true });
    const start = {
      argv: [exe],
      cwd: join(dir, "work"),
      prompt: "p",
      env: { TMPDIR: "/nonexistent", PATH: `:bin:${join(dir, "work/bin")}:/usr/bin:/bin` },
      options: { provider: "p", model: "m" },
    };
    return [{ line: "default", name: "made", kind: "dsh", run: "always", start }];
  });
  await r.start();
  await until(() => existsSync(got));
  // batolin is not on what is left: its fixed entry, last.
  assert.equal(readFileSync(got, "utf8"), `/usr/bin:/bin:${join(r.data, "bin")}`);
});
