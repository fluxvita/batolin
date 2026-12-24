// seat.listen (4.11 "在开着的窗口里等", 4.14, decision 0050) through a local process: a
// conversation of agy that waits in its window for its messages. The adapter and the hook are raw
// connections, the processes a made-up table.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { batolinAllowed } from "../src/adapters/antigravity/allowed.ts";
import { declaration as agy, runsHeadless } from "../src/adapters/antigravity/declaration.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import type { Store } from "../src/local/store/store.ts";
import { identity, inProcessWithStore, type RawConn, Sandbox } from "./helpers.ts";
import { code, ok } from "./world.ts";

const ID = "26075eb0-94a3-4a35-a047-88b4b6918d12";
const SUB = "1fa04653-9d5a-435c-894a-3675445dc581";
const EUID = process.geteuid?.() ?? 0;
type Frame = Record<string, unknown>;

async function rig(t: TestContext, o: { takeInMs?: number } = {}) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines", "team"), { recursive: true, mode: 0o700 });
  const config = { version: 1, adapters: { antigravity: { enabled: true } } };
  writeFileSync(join(sb.home, "config.json"), JSON.stringify(config), { mode: 0o600 });
  const state = { clock: 0, start: "Wed Dec 23 10:00:00 2026", allowed: false };
  const row = (pid: number, ppid: number, comm: string, args: string, start = state.start) =>
    `${pid} ${ppid} ${EUID} ${start} ${comm} ${args}`;
  const table = () =>
    [
      row(200, 1, "agy", "/Users/alice/.local/bin/agy"),
      row(300, 200, "node", "node batolin"),
      row(210, 1, "agy", `/Users/alice/.local/bin/agy --print= --conversation=${ID}`),
      row(310, 210, "node", "node batolin"),
      row(process.pid, 1, "zsh", "-zsh"),
    ].join("\n");
  const snapshots = new ProcessSnapshots({
    now: () => {
      state.clock += 5000;
      return state.clock;
    },
    read: async () => table(),
  });
  const up = async () => {
    const local = inProcessWithStore(t, sb, (store) => ({
      ...localParts(sb.paths, store, () => {}),
      ...{ snapshots, gather: { idle: 0, busy: 0 }, takeInMs: o.takeInMs ?? 10_000 },
      batolinAllowed: () => state.allowed,
    }));
    await local.start(identity(sb.home));
    return local;
  };
  let local = await up();
  const conns: RawConn[] = [];
  t.after(() => {
    for (const c of conns) c.close();
  });
  const open = async (fields: Frame) => {
    const conn = await sb.raw();
    conns.push(conn);
    const reply = await conn.helloReply(fields);
    assert.equal(reply["ok"], true, JSON.stringify(reply));
    return conn;
  };
  const session = { session_id: ID, pid: null, name: null, status: "IDLE", state: null };
  const a = { conn: null as unknown as RawConn };
  const list = async () =>
    ok(
      await a.conn.request("adapter.sessions", {
        listed: [{}],
        sessions: [{ ...session, host_env: {} }],
      }),
    );
  const attach = async () => {
    a.conn = await open({ client: { kind: "adapter", version: "1" }, adapter: agy() });
    ok(await a.conn.request("adapter.attach"));
    await list();
  };
  await attach();
  /** From inside the agy above `pid`, of the conversation its marker says. */
  const inside = (pid: number, id = ID, kind = "cli") =>
    open({
      ...{ pid, session_hint: { host: "antigravity", session_id: id } },
      client: { kind, version: "1" },
    });
  const instance = () => (local.store as Store).identities.seat("team", "dev")?.instance;
  let seq = Date.now();
  /** The host's own word: a turn runs, only something in the background is left, or nothing. */
  const host = async (is: "working" | "background" | "idle") => {
    const observed = {
      host_status: is === "idle" ? "idle" : "busy",
      host_state: is === "working" ? "working" : "idle",
    };
    ok(
      await a.conn.request("seat.report", {
        ...{ line: "team", seat: "dev", instance: instance()?.instance, seq: ++seq, observed },
      }),
    );
  };
  /** The window's hook at a turn's start: what it takes; and at its end. */
  const turn = async (pid = 300) => {
    const hook = await inside(pid, ID, "hook");
    const capabilities = { take: ["passive"] };
    ok(
      await hook.request("seat.report", { seq: ++seq, observed: { turn: "start" }, capabilities }),
    );
    const r = ok(await hook.request("inbox.take", { at: "turn_start" })) as { batches: Frame[] };
    return r.batches.map((b) => [b["mode"], String(b["text"]).match(/^m\d$/gm)?.join() ?? ""]);
  };
  const ended = async (background: number) => {
    const hook = await inside(300, ID, "hook");
    const observed = { turn: "end", background_tasks: background };
    ok(await hook.request("seat.report", { seq: ++seq, observed }));
  };
  const person = await open({ line: "team" });
  const { credential } = ok(await person.request("seat.register", { name: "orch" }));
  const orch = { conn: await open({ credential }) };
  const send = async (body: string, deliver?: string) =>
    ok(
      await orch.conn.request("msg.publish", {
        ...{ subject: "seat.dev", body, ...(deliver === undefined ? {} : { deliver }) },
      }),
    );
  /** A command that waits: its connection, and what it was answered. */
  const listen = async (pid = 300, id = ID) => {
    const conn = await inside(pid, id);
    const reply = await conn.request("seat.listen");
    const woken = (ms = 2000) =>
      conn
        .next((f) => f["event"] === "listen", ms)
        .then(
          (f) => f["reason"],
          () => null,
        );
    return { conn, reply, woken };
  };
  /** What the adapter is given to run in a turn of its own. */
  const pushed = (ms = 300) =>
    a.conn
      .next((f) => f["event"] === "deliver", ms)
      .then(
        (f) =>
          String((f["batch"] as Frame | undefined)?.["text"] ?? f["text"])
            .match(/^m\d$/gm)
            ?.join(),
        () => null,
      );
  // Its hook has said which conversation the window runs; it joins, and a turn goes by.
  await inside(300, ID, "hook");
  ok(await (await inside(300)).request("session.join", { line: "team", name: "dev" }));
  await turn();
  await host("idle");
  await ended(0);
  return {
    ...{ state, inside, host, turn, ended, send, listen, pushed, instance },
    stateOf: () => local.states?.view("team", "dev")?.state,
    restart: async () => {
      await local.stop();
      local = await up();
      await attach();
      orch.conn = await open({ credential });
    },
  };
}

describe("a conversation that waits in its window (4.11)", () => {
  // Fails if a message does not end the wait, or its text comes with it; if it goes to the adapter
  // as well, or the turn that starts in the window is not given it, once; or if a person's leave
  // to run batolin's commands is not passed on as it is.
  it("woken there, and the message taken there", async (t) => {
    const s = await rig(t);
    for (const allowed of [false, true]) {
      s.state.allowed = allowed;
      const l = await s.listen();
      assert.deepEqual(ok(l.reply), { allowed });
      await s.send("m1");
      assert.equal(await l.woken(), "messages");
      assert.equal(l.conn.pendingFrames() <= 1, true, "nothing but the stream's end");
      assert.equal(await s.pushed(), null);
      assert.deepEqual(await s.turn(), [["turn", "m1"]]);
      assert.deepEqual(await s.turn(), [], "once");
      assert.equal(await s.pushed(), null);
      await s.ended(0);
    }
  });

  // Fails if what nobody takes in the window in time is not sent as without it, or is sent twice.
  it("not taken in time: in a turn of the adapter's own", async (t) => {
    const s = await rig(t, { takeInMs: 150 });
    const l = await s.listen();
    await s.send("m1");
    assert.equal(await l.woken(), "messages");
    assert.equal(await s.pushed(2000), "m1");
    assert.deepEqual(await s.turn(210 + 100), [], "nothing left for that turn's own hook");
    assert.equal(await s.pushed(), null);
  });

  // Fails if a window is woken, or another process started, while a turn runs in it; if its own
  // wait, still in the background at the turn's end, counts as work; or if work the host reports
  // is taken for idle when nothing waits.
  it("in a turn: once that has ended, its own wait no work", async (t) => {
    const s = await rig(t);
    await s.turn();
    await s.host("working");
    const l = await s.listen();
    await s.send("m1");
    assert.equal(await l.woken(200), null, "not during the turn");
    assert.equal(await s.pushed(50), null);
    await s.host("background");
    await s.ended(1);
    assert.equal(await l.woken(), "messages");
    assert.deepEqual(await s.turn(), [["turn", "m1"]]);
    await s.host("background");
    await s.ended(1);
    assert.equal(s.stateOf(), "working", "something else, with nothing waiting");
  });

  // Fails if the state goes back to busy when the command goes, on what was reported before.
  it("its command gone after the turn: idle still", async (t) => {
    const s = await rig(t);
    await s.turn();
    const l = await s.listen();
    await s.host("background");
    await s.ended(1);
    assert.equal(s.stateOf(), "idle");
    l.conn.close();
    await new Promise((r) => setTimeout(r, 50));
    await s.host("background");
    assert.equal(s.stateOf(), "idle");
  });

  // Fails if a passive message ends the wait, or does not go along with one that does.
  it("passive: no reason to wake; goes along", async (t) => {
    const s = await rig(t);
    const l = await s.listen();
    await s.send("m1", "passive");
    assert.equal(await l.woken(200), null);
    await s.send("m2");
    assert.equal(await l.woken(), "messages");
    assert.deepEqual(await s.turn(), [
      ["turn", "m2"],
      ["passive", "m1"],
    ]);
  });

  // Fails if `off`, or leaving the seat, leaves the command waiting or the conversation waiting in
  // its window: what comes next goes the adapter's way, at once.
  it("off: the wait ends, the adapter's way again", async (t) => {
    const s = await rig(t);
    const l = await s.listen();
    const other = await s.inside(300);
    assert.deepEqual(ok(await other.request("seat.listen", { off: true })), { off: true });
    assert.equal(await l.woken(), "off");
    await s.send("m1");
    assert.equal(await s.pushed(2000), "m1");
    await s.turn();
    await s.ended(0);
    const again = await s.listen();
    ok(await (await s.inside(300)).request("session.leave"));
    assert.equal(await again.woken(), "off");
  });

  // Fails if one waits that may not: a second of the conversation's, a subagent's, one of an agy
  // without a window, one whose window no hook has named, or no seat at all.
  it("who may not", async (t) => {
    const s = await rig(t);
    ok((await s.listen()).reply);
    assert.equal(code((await s.listen()).reply), "taken");
    assert.equal(code((await s.listen(300, SUB)).reply), "not_allowed", "a subagent");
    await s.inside(310, ID, "hook");
    const headless = (await s.listen(310)).reply;
    assert.equal(code(headless), "not_allowed");
    assert.match(String((headless["error"] as Frame)["message"]), /without a window/);
    const bad = await (await s.inside(300)).request("seat.listen", { off: "yes" });
    assert.equal(code(bad), "bad_request");
  });

  // Fails if, batolin started again, the command that connects anew is refused because no hook has
  // spoken since; or if another process that has the window's pid by now is taken for it.
  it("batolin started again: the same window, no hook needed", async (t) => {
    const s = await rig(t);
    ok((await s.listen()).reply);
    await s.restart();
    const l = await s.listen();
    assert.equal(l.reply["ok"], true, JSON.stringify(l.reply));
    await s.host("background");
    await s.send("m1");
    assert.equal(await l.woken(), "messages");
    await s.restart();
    s.state.start = "Wed Dec 23 13:07:09 2026";
    assert.equal(code((await s.listen()).reply), "not_allowed");
  });
});

// Fails if any rule but the two that allow batolin counts, a file that is not there or broken
// does, or one denied is taken for allowed by its text alone.
it("whether a person allows batolin's commands: settings.json's allow list alone", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-agy-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "settings.json");
  assert.equal(batolinAllowed(path), false, "none there");
  const says = (settings: unknown) => {
    writeFileSync(path, typeof settings === "string" ? settings : JSON.stringify(settings));
    return batolinAllowed(path);
  };
  assert.equal(says({ permissions: { allow: ["command(git)", "command(batolin)"] } }), true);
  assert.equal(says({ permissions: { allow: ["unsandboxed(batolin)"] } }), true);
  for (const no of [
    { permissions: { allow: ["command(batolinx)", "command(git)"], deny: ["command(batolin)"] } },
    ...[{ permissions: { allow: "command(batolin)" } }, {}, null, "{ broken", "[]"],
  ]) {
    assert.equal(says(no), false, JSON.stringify(no));
  }
  assert.equal(batolinAllowed(dir), false, "a directory");
});

// Fails if an agy without a window is taken for one with, or `-i` and a window's options for none.
it("an agy without a window, by its command line", () => {
  for (const args of ["agy --print= --x", "agy -p hi", "agy --print hi", "agy --prompt=hi"]) {
    assert.equal(runsHeadless(args), true, args);
  }
  for (const args of ["agy", "agy --conversation=x", "agy -i hi", "agy --prompt-interactive hi"]) {
    assert.equal(runsHeadless(args), false, args);
  }
});
