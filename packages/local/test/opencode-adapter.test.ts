// The OpenCode adapter (adapters/opencode/adapter.ts, decision 0027) on an in-memory link, its
// batches run against a fake agent that speaks ACP. No real host is ever run.

import assert from "node:assert/strict";
import { existsSync, utimesSync } from "node:fs";
import { dirname } from "node:path";
import { type TestContext, test } from "node:test";
import { runBatch } from "../src/adapters/acp/batch.ts";
import type { AdapterLink } from "../src/adapters/claude-code/link.ts";
import type { LaunchEvent } from "../src/adapters/claude-code/types.ts";
import {
  errorClass,
  isRetry,
  OpenCodeAdapter,
  PREPARE_MS,
  READS_ONLY,
} from "../src/adapters/opencode/adapter.ts";
import { declaration } from "../src/adapters/opencode/declaration.ts";
import type { Seat } from "../src/adapters/opencode/prepare.ts";
import { TOOL_MS, toolReady } from "../src/adapters/opencode/tool-ready.ts";
import { validateConfig } from "../src/protocol/config.ts";
import { fakeAcp, type Message, type Scenario } from "./fake-acp.ts";
import { until, writeFileSync } from "./helpers.ts";

interface Named {
  name: string;
  args: string[];
  env: unknown[];
}
/** The servers named to the host in a message of batolin's. */
const servers = (m: Message | undefined) => (m?.params?.["mcpServers"] ?? []) as Named[];

async function rig(t: TestContext, scenario: Scenario = {}, refuses: string | null = null) {
  /** What a batch is prepared to run in, where that is not the seat's mode. */
  let ready: Seat["mode"] | null = null;
  const f = fakeAcp(t, scenario);
  /** Whether OpenCode has the tool in time. */
  let tool = () => {};
  /** What throws: before the host is started, or once its turn is over. */
  const throws = { before: false, after: false };
  const sent: { op: string; params: Record<string, unknown> }[] = [];
  const logs: string[] = [];
  const seats: Seat[] = [];
  let closed: () => void = () => {};
  const link: AdapterLink = {
    request: async (op, params) => {
      sent.push({ op, params });
      return op === "adapter.started" ? { instance: "1.1" } : {};
    },
    attach: async (onEvent) => {
      await onEvent({ event: "instances", instances: [], scan: [{}] });
    },
    closed: new Promise((resolve) => {
      closed = resolve;
    }),
    close: () => closed(),
  };
  const adapter = new OpenCodeAdapter({
    connect: () => Promise.resolve(link),
    ...{ version: "0.0.0", pid: 1, log: (l: string) => logs.push(l), scanIntervalMs: 3_600_000 },
    prepare: async (seat) => {
      seats.push(seat);
      const env = { ...seat.env, PREPARED: "1", MARK: "prepared" };
      return refuses ?? { env, mode: ready ?? seat.mode, notes: ["a note"] };
    },
    toolReady: () => {
      if (throws.before) throw new Error("no space left");
      return { file: "/t/listed", wait: async () => tool(), done: () => {} };
    },
    // The fake in place of the program; what it is run with is the adapter's.
    run: async (o) => {
      const r = await runBatch({
        ...o,
        exe: f.exe,
        args: [...f.args.slice(0, 2), ...(o.args ?? [])],
      });
      if (throws.after) throw new Error("lost at the end");
      return r;
    },
  });
  const running = adapter.run();
  await until(() => sent.some((s) => s.op === "adapter.sessions"));
  sent.length = 0;
  t.after(async () => {
    adapter.stop();
    await running;
  });
  const ops = (op: string) => sent.filter((s) => s.op === op).map((s) => s.params);
  const launch = (
    start: Partial<LaunchEvent["start"]> = {},
    more: Partial<LaunchEvent> = { seat_socket: "/run/seat.sock" },
  ) =>
    adapter.onEvent({
      event: "launch",
      ...{ launch: "L1", line: "default", seat: "review", resume: null, first_launch: "L1" },
      start: {
        ...{ argv: ["opencode"], cwd: f.dir, permission_mode: null, prompt: "begin" },
        env: { PATH: process.env["PATH"] ?? "", BATOLIN_SOCKET: "/run/batolin.sock" },
        ...start,
      },
      ...more,
    });
  const deliver = (id: string) =>
    adapter.onEvent({
      event: "deliver",
      ...{ line: "default", seat: "review", instance: "1.1", pid: 0, mode: "turn", ids: [id] },
      ...{ session_id: String(ops("adapter.started")[0]?.["session_id"]), text: `batch ${id}` },
    });
  const ends = () =>
    ops("seat.report")
      .map((p) => p["observed"] as Record<string, unknown>)
      .filter((o) => o["turn"] === "end")
      .map((o) => o["error"] ?? null);
  /** What was noted, each time it changed. */
  const noted = () =>
    ops("seat.report")
      .map((p) => (p["observed"] as Record<string, unknown>)["host_note"] ?? null)
      .filter((n, i, all) => i === 0 || n !== all[i - 1]);
  const prepares = (mode: Seat["mode"] | null) => (ready = mode);
  const withoutTool = () => {
    tool = () => {
      throw new Error("no tool in time");
    };
  };
  const with_ = { withoutTool, throws };
  return { f, adapter, logs, seats, ops, launch, deliver, ends, noted, prepares, ...with_ };
}

test("the declaration: what a seat may be, and nothing that was not measured", () => {
  const d = declaration();
  assert.deepEqual(d.permission_modes, ["read-only", "edit", "full"]);
  assert.equal(d.default_permission_mode, "read-only");
  assert.deepEqual(d.session_permission_modes, ["read-only"]);
  assert.deepEqual(d.skip_permission_modes, ["full"]);
  assert.deepEqual([d.seat_socket_modes, d.seat_socket_for], [d.permission_modes, "tool"]);
  assert.deepEqual(
    [d.accounts, d.default_account, d.instances],
    ["single", undefined, "per_batch"],
  );
  assert.deepEqual([d.open_command, d.host_tags, d.transcript], [null, [], undefined]);
  // Where its own installer puts it, which a process not started from a shell has not on its PATH.
  assert.deepEqual(d.install_dirs, ["~/.opencode/bin"]);
  // It has no sandbox: none is claimed.
  assert.equal(d.sandbox_write_modes, undefined);
  assert.deepEqual(d.guarded_write_modes, ["edit"]);
});

test("a launch, and the next batch in the same session, each with batolin's tool", async (t) => {
  const r = await rig(t);
  await r.launch();
  const [started] = r.ops("adapter.started");
  assert.match(String(started?.["session_id"]), /^ses_/);
  await r.deliver("m1");
  await until(() => r.ends().length === 2);
  assert.deepEqual(
    r.f.turns().map((x) => [x.before, x.text]),
    [
      ["", "begin"],
      ["begin|", "batch m1"],
    ],
  );
  const opened = r.f.sent().filter((m) => /^session\/(new|resume)$/.test(m.method ?? ""));
  assert.equal(opened.length, 2);
  for (const m of opened) {
    const [server, ...others] = servers(m);
    assert.deepEqual([server?.name, others], ["batolin", []]);
    assert.deepEqual(server?.args.slice(1), [
      ...["mcp", "--host", "opencode", "--listed", "/t/listed", "--seat-socket", "/run/seat.sock"],
    ]);
    // What it is told by its environment, the host might keep, and hands on.
    assert.deepEqual(server?.env, []);
  }
  assert.deepEqual(
    r.f.starts().map((s) => [s.argv, s.mark]),
    [
      [["acp"], "prepared"],
      [["acp"], "prepared"],
    ],
  );
  assert.deepEqual(
    r.seats.map((s) => s.mode),
    ["read-only", "read-only"],
  );
  assert.ok(r.seats.every((s) => !("BATOLIN_SOCKET" in s.env)));
  assert.deepEqual(r.ends(), [null, null]);
  assert.ok(r.logs.some((l) => l.endsWith(": a note")));
});

test("a seat with no way to batolin: its tool is told why", async (t) => {
  const r = await rig(t);
  await r.launch({}, { seat_socket: null, reply_blocked: "collaborators" });
  const made = r.f.sent().find((m) => m.method === "session/new");
  const [server] = servers(made);
  assert.deepEqual(server?.args.slice(1), [
    ...["mcp", "--host", "opencode", "--listed", "/t/listed"],
    ...["--no-seat-socket", "other people take part in its line"],
  ]);
});

test("what cannot be made sure of is not started", async (t) => {
  const r = await rig(t, {}, "a policy goes before batolin's rules");
  await r.launch();
  const [failed] = r.ops("adapter.failed");
  assert.deepEqual(
    [failed?.["code"], failed?.["reason"]],
    [...["bad_start", "a policy goes before batolin's rules"]],
  );
  assert.deepEqual(r.f.starts(), []);
});

test("a start that would change what the seat may do: refused, and why", async (t) => {
  const r = await rig(t);
  for (const [start, why] of [
    [{ argv: ["opencode", "--auto"] }, /opencode alone/],
    [{ argv: [] }, /empty/],
    [{ permission_mode: "yolo" }, /one of read-only, edit, full/],
    [{ env: { OPENCODE_CONFIG_CONTENT: "{}" } }, /OPENCODE_CONFIG_CONTENT/],
  ] as const) {
    await r.launch(start as Partial<LaunchEvent["start"]>);
    const failed = r.ops("adapter.failed").at(-1);
    assert.equal(failed?.["code"], "bad_start");
    assert.match(String(failed?.["reason"]), why);
  }
  assert.deepEqual(r.f.starts(), []);
});

test("a turn that fails: its class, and the batch is not sent again", async (t) => {
  const r = await rig(t);
  await r.launch();
  const answer = (code: number, errorName?: string) =>
    r.f.set({
      error: { method: "session/prompt", code, message: "no", data: { errorName } },
    });
  answer(-32000);
  await r.deliver("m1");
  await until(() => r.ends().length === 2);
  answer(-32603, "provider.rate-limit");
  await r.deliver("m2");
  await until(() => r.ends().length === 3);
  assert.deepEqual(r.ends(), [null, "account", "transient"]);
  assert.deepEqual(r.ops("inbox.ack"), []);
});

test("a session that is gone: the batch did not get in, and is said to be failed", async (t) => {
  const r = await rig(t);
  await r.launch();
  r.f.set({ error: { method: "session/resume", code: -32602, message: "session not found" } });
  await r.deliver("m1");
  await until(() => r.ops("inbox.ack").length === 1);
  const [ack] = r.ops("inbox.ack");
  assert.deepEqual(
    [ack?.["ids"], ack?.["stage"], ack?.["reason"]],
    [["m1"], "failed", "bad_resume"],
  );
});

test("the seat's model, and its mode, go to what is prepared", async (t) => {
  const r = await rig(t);
  await r.launch({ permission_mode: "full", options: { model: "a/b" }, prompt: " " });
  assert.deepEqual(
    r.seats.map((s) => [s.mode, s.model]),
    [["full", "a/b"]],
  );
  assert.match(r.f.turns()[0]?.text ?? "", /^You are a batolin seat\. .*guide.*AGENTS\.md/);
});

test("how an error is sorted, and what asks again", () => {
  const of = (code: number, data: unknown = {}) => errorClass({ code, data });
  assert.equal(of(-32003), "quota");
  assert.equal(of(-32603, { errorName: "provider.transport" }), "transient");
  for (const data of [null, "x", {}, { errorName: "other" }])
    assert.equal(of(-32603, data), "unknown");
  assert.ok(isRetry({ sessionUpdate: "session_info_update", _meta: { "opencode/retry": {} } }));
  assert.ok(!isRetry({ sessionUpdate: "session_info_update", _meta: {} }));
  assert.ok(!isRetry({ sessionUpdate: "tool_call" }));
});

// Fails if a resume that an error of the adapter's own broke off leaves its session as running:
// every later one would be refused as still_running, until the adapter starts anew; or if the
// error stays here, and the seat stopped with nothing said (adapter-wire.test.ts).
test("a resume that throws goes to the link, and can be tried again; where a session works", async (t) => {
  const r = await rig(t);
  await r.launch();
  await r.adapter.scanOnce();
  const listed = (r.ops("adapter.sessions").at(-1)?.["sessions"] ?? []) as { cwd?: string }[];
  assert.equal(listed[0]?.cwd, r.f.dir);
  const id = String(r.ops("adapter.started")[0]?.["session_id"]);
  await until(() => r.ends().length > 0);
  const broken = { prompt: null } as unknown as Partial<LaunchEvent["start"]>;
  const again = { resume: id, launch: "L2", seat_socket: "/run/seat.sock" };
  await assert.rejects(r.launch(broken, again), TypeError);
  await r.launch({}, again);
  assert.deepEqual(r.ops("adapter.failed"), []);
  assert.equal(r.ops("adapter.started").length, 2);
});

// Fails if a seat that is to change files and only reads for now is not said to a person and to its
// session, in every such batch; if that is forgotten between batches, or stays once it is over.
test("a directory too large to be checked in time: said to both, until a batch it is not", async (t) => {
  const r = await rig(t);
  r.prepares("read-only");
  await r.launch({ permission_mode: "edit" });
  await until(() => r.ends().length === 1);
  await r.deliver("m1");
  await until(() => r.ends().length === 2);
  assert.deepEqual(
    r.f.turns().map((x) => x.text),
    [`${READS_ONLY}\n\nbegin`, `${READS_ONLY}\n\nbatch m1`],
  );
  const note = "read_only_for_now";
  assert.deepEqual(r.noted(), [note]);
  r.prepares(null);
  await r.deliver("m2");
  await until(() => r.ends().length === 3);
  assert.equal(r.f.turns().at(-1)?.text, "batch m2");
  assert.deepEqual(r.noted(), [note, null]);
});

// Fails if a person is not told that the model's service does not answer, or is told so still once
// it does or the turn is over; or it takes the place of what holds for longer.
test("the model's service asked again: noted while it is so", async (t) => {
  const update = { sessionUpdate: "session_info_update", _meta: { "opencode/retry": {} } };
  const said = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "x" } };
  const paced = [
    { after: 50, update },
    { after: 50, update: said },
    { after: 50, update },
  ];
  const r = await rig(t, { paced });
  await r.launch();
  await until(() => r.ends().length === 1);
  assert.deepEqual(r.noted(), [null, "retrying", null, "retrying", null]);
  r.prepares("read-only");
  await r.deliver("m1");
  await until(() => r.ends().length === 2);
  assert.equal(r.noted().at(-1), null, "a seat declared so is not for now");
});

// Fails if a session is sent a message before it has batolin's tool, by which alone it can answer:
// it would do the work, and nobody would hear of it; or if the message is then lost.
test("no tool in time: nothing is sent, and it is said to have failed", async (t) => {
  const r = await rig(t);
  r.withoutTool();
  await r.launch();
  const [failed] = r.ops("adapter.failed");
  assert.deepEqual([failed?.["code"], failed?.["reason"]], ["not_started", "no tool in time"]);
  assert.deepEqual([r.ops("adapter.started"), r.f.turns()], [[], []]);
});

// Fails if a seat whose directory is not there is said to have an OpenCode that does not work, or
// if OpenCode is asked anything there first.
test("its directory is not there: said, before OpenCode is asked anything", async (t) => {
  const r = await rig(t);
  const cwd = "/nowhere/of/these/tests";
  await r.launch({ cwd });
  const [failed] = r.ops("adapter.failed");
  assert.deepEqual(
    [failed?.["code"], failed?.["reason"]],
    ["not_started", `its directory ${cwd} does not exist`],
  );
  // Asked there, a real OpenCode fails first, with a reason that is not the one.
  assert.deepEqual(r.seats, [], "nothing asked of it");
});

// Fails if a seat whose program, given by its path, is not there is not said to lack it, by that
// path, or if it is said of one that is.
test("its program is not there: said, by the path it was given", async (t) => {
  const r = await rig(t);
  const reasons = () => r.ops("adapter.failed").map((f) => [f["code"], f["reason"]]);
  const exe = "/nowhere/of/these/tests/opencode";
  await r.launch({ argv: [exe] });
  assert.deepEqual(reasons(), [["not_started", `its program ${exe} is not there`]]);
  assert.deepEqual(r.seats, [], "nothing asked of it");
  await r.launch({ argv: [process.execPath] });
  assert.equal(reasons().length, 1);
});

// Fails if what a message's batch throws ends the adapter, and every other seat's turn with it; if
// the message is not told to have failed, so that it is not sent again; or if one that had got into
// the session is, and its work done twice.
test("a batch that throws: failed before its message is in the session, not after", async (t) => {
  const r = await rig(t);
  await r.launch();
  const acks = () => r.ops("inbox.ack").map((p) => [p["ids"], p["stage"], p["reason"]]);
  r.throws.before = true;
  await r.deliver("m1");
  await until(() => acks().length === 1);
  assert.deepEqual(acks(), [[["m1"], "failed", "not_started"]]);
  assert.match(r.logs.join("\n"), /not_started \(no space left\)/);
  assert.equal(r.f.turns().length, 1, "only the launch's");

  // The next one goes in, and then its batch throws.
  r.throws.before = false;
  r.throws.after = true;
  await r.deliver("m2");
  await until(() => r.ends().length === 2);
  assert.deepEqual(r.ends(), [null, "unknown"]);
  assert.equal(acks().length, 1, "it is not to be sent again");
  assert.equal(r.f.turns().at(-1)?.text, "batch m2");

  r.throws.after = false;
  await r.deliver("m3");
  await until(() => r.ends().length === 3);
  assert.equal(r.ends().at(-1), null);
});

test("the tool waited for: until it says so, no longer than given, and no more once stopped", async () => {
  const going = new AbortController().signal;
  const there = toolReady(5_000);
  let ready = false;
  const waiting = there.wait(going).then(() => (ready = true));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(ready, false);
  writeFileSync(there.file, "");
  await waiting;
  there.done();
  assert.equal(existsSync(dirname(there.file)), false, "nothing is left of it");
  const never = toolReady(100);
  await assert.rejects(never.wait(going), /did not have batolin's tool within 0\.1 s/);
  await assert.rejects(never.wait(AbortSignal.abort()));
  never.done();
  // Made only after OpenCode has given up, and seen late here: the session does not have it.
  const late = toolReady(50);
  writeFileSync(late.file, "");
  utimesSync(late.file, new Date(), new Date(Date.now() + 10_000));
  await assert.rejects(late.wait(going), /did not have batolin's tool/);
  late.done();
  // Over with the batch, it is not looked for any more.
  const over = toolReady(60_000);
  const left = over.wait(going);
  over.done();
  await assert.rejects(left);
});

// Fails if what is done before the first message can take as long as the local process waits for a
// launch; or if the tool is waited for as long as OpenCode does (more than 25 s, seen on 2.6.7).
test("the time before a first message: less than a launch is given", () => {
  const limit = validateConfig('{"version":1}').config?.launcher.launch_timeout_seconds ?? 0;
  assert.ok(PREPARE_MS + TOOL_MS + 10_000 < limit * 1_000);
  assert.ok(TOOL_MS <= 25_000);
});
