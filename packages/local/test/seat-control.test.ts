// seat.start, seat.stop and seat.clear (4.8, 4.13, 4.14) and their commands: who may (operators
// only in v1: 4.13's tightening keeps a session from clearing failed in a loop and defeating the
// restart breaker), what each does to the launcher, and the seats they apply to. Against a local
// process run in-process as runLocalProcess wires it, with an adapter port that is online.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import { main } from "../src/cli/main.ts";
import type { AdapterPort, InstanceRef, LaunchEvent } from "../src/launcher/driver.ts";
import { BACKOFF } from "../src/launcher/plan.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import {
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  testDeclaration,
  writeFileSync,
} from "./helpers.ts";

const EUID = process.geteuid?.() ?? 0;
const OPS = ["seat.start", "seat.stop", "seat.clear"] as const;

const declared = (name: string, over: Record<string, unknown> = {}) => ({
  line: "default",
  name,
  kind: "claude-code",
  run: "always",
  restart: "permanent",
  start: { argv: ["claude"], cwd: "/srv" },
  ...over,
});

async function serve(t: TestContext) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  const write = (path: string, doc: unknown) =>
    writeFileSync(join(sb.home, path), JSON.stringify(doc), { mode: 0o600 });
  write("config.json", { version: 1, seats: [declared("dev")] });
  write("lines/default/rules.json", { version: 1, sources: { gh: { publish: ["t.gh.>"] } } });
  const launches: LaunchEvent[] = [];
  const stops: InstanceRef[] = [];
  const port: AdapterPort = {
    online: () => true,
    launch: (_kind, e) => launches.push(e),
    stop: (_kind, ref) => stops.push(ref),
  };
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}, port),
    // pid 400 belongs to another user: a hello naming it is an unclaimed session (4.2). This
    // process (the CLI's pid in the tests) has no host session above it: an operator.
    snapshots: new ProcessSnapshots({
      read: async () => `${process.pid} 1 ${EUID} y\n400 1 ${EUID + 1} x`,
    }),
  }));
  await local.start(identity(sb.home));
  const store = local.store;
  assert.ok(store);
  const conn = async (fields: Record<string, unknown> = {}) => {
    const c = await sb.raw();
    t.after(() => c.close());
    const r = await c.helloReply(fields);
    assert.equal(r["ok"], true, JSON.stringify(r));
    return c;
  };
  return { sb, local, store, launches, stops, conn };
}

const code = (r: Record<string, unknown>) =>
  (r["error"] as Record<string, unknown> | undefined)?.["code"];

/** The seat's launch has started: its instance runs, batolin's. */
function started(w: Awaited<ReturnType<typeof serve>>, session = "s-1") {
  const launch = w.launches.at(-1);
  assert.ok(launch, "a launch was sent");
  return w.local.launcher?.started({
    launch: launch.launch,
    host: "claude-code",
    session_id: session,
    pid: 4242,
  });
}

describe("who may (4.13)", () => {
  // Fails if a seat (no admin rights in v1), an unclaimed session, a source or an adapter can
  // start, stop or clear a seat: a session clearing failed in a loop defeats the breaker.
  it("seats, unclaimed sessions, sources and adapters are refused; operators are not", async (t) => {
    const w = await serve(t);
    const seat = w.store.identities;
    seat.newInstance(
      "default",
      "orch",
      "operator",
      { push: [], take: ["now"], confirms: false },
      {
        host: null,
        sessionId: null,
        hostPid: null,
        hostStart: null,
      },
    );
    const callers: [string, RawConn][] = [
      [
        "seat",
        await w.conn({ credential: seat.issueCredential("seat", "default", "orch").credential }),
      ],
      ["unclaimed session", await w.conn({ pid: 400 })],
      [
        "source",
        await w.conn({ credential: seat.issueCredential("source", "default", "gh").credential }),
      ],
      [
        "adapter",
        await w.conn({ client: { kind: "adapter" }, adapter: testDeclaration("claude-code") }),
      ],
    ];
    for (const [who, c] of callers) {
      for (const op of OPS) {
        assert.equal(code(await c.request(op, { seat: "dev" })), "not_allowed", `${who} ${op}`);
      }
    }
    assert.equal(w.store.launcher.seat("default", "dev").paused, false, "nothing was paused");
    const operator = await w.conn();
    for (const op of OPS)
      assert.equal((await operator.request(op, { seat: "dev" }))["ok"], true, op);
  });
});

describe("what each does", () => {
  // Fails if seat.stop does not stop batolin's instance and pause the seat, or seat.start does
  // not start it again at once and as no restart.
  it("seat.stop stops and pauses; seat.start starts it again, not as a restart", async (t) => {
    const w = await serve(t);
    const r = started(w);
    const operator = await w.conn();
    assert.deepEqual((await operator.request("seat.stop", { seat: "dev" }))["result"], {});
    assert.deepEqual(w.stops, [{ line: "default", seat: "dev", instance: r?.instance }]);
    w.local.launcher?.exited({ line: "default", seat: "dev", instance: r?.instance as string });
    assert.equal(w.launches.length, 1, "paused: not started again");
    assert.deepEqual(w.local.launcher?.view("default", "dev"), { code: "paused" });
    await operator.request("seat.start", { seat: "dev" });
    assert.equal(w.launches.length, 2, "started again at once");
    assert.equal(w.store.launcher.restarts("default", "dev", Date.now()).length, 0);
  });

  // Fails if a turn that a host error ended still blocks the seat, its reason shown, after seat.clear.
  it("seat.clear clears what the last turn ended in (4.16)", async (t) => {
    const w = await serve(t);
    const instance = started(w)?.instance as string;
    const adapter = await w.conn({
      client: { kind: "adapter" },
      adapter: testDeclaration("claude-code"),
    });
    const observed = { host_status: "idle", host_state: "idle", turn: "end", error: "account" };
    const report = { line: "default", seat: "dev", instance, seq: Date.now(), observed };
    const taken = await adapter.request("seat.report", report);
    assert.equal(taken["ok"], true, JSON.stringify(taken));
    const operator = await w.conn();
    const now = async () => {
      const r = await operator.request("status.get", { seat: "dev" });
      const [o] = r["result"] as Record<string, unknown>[];
      return [o?.["state"], (o?.["attention"] as { reason?: string } | null)?.reason ?? null];
    };
    assert.deepEqual(await now(), ["blocked", "account"]);
    await operator.request("seat.clear", { seat: "dev" });
    assert.deepEqual(await now(), ["idle", null]);
  });

  // Fails if seat.clear leaves failed or the restart history (one more crash would fail the seat
  // again at once), or the start after it counts as a restart (4.8).
  it("seat.clear clears failed and the restart history; the next start is no restart", async (t) => {
    const w = await serve(t);
    const r = started(w);
    w.local.launcher?.exited({ line: "default", seat: "dev", instance: r?.instance as string });
    const now = Date.now();
    w.store.launcher.updateSeat("default", "dev", {
      failed: { code: "too_many_restarts", restarts: 5, window_ms: BACKOFF.windowMs },
      lastExit: { at: now, abnormal: true },
    });
    for (let i = 1; i <= 5; i++) w.store.launcher.addRestart("default", "dev", now - i * 1000);
    w.local.launcher?.poke();
    const sent = w.launches.length;
    await (await w.conn()).request("seat.clear", { seat: "dev" });
    assert.equal(w.store.launcher.seat("default", "dev").failed, null);
    assert.equal(w.launches.length, sent + 1, "started at once: no backoff");
    assert.deepEqual(
      w.store.launcher.restarts("default", "dev", Date.now()),
      [],
      "and not a restart",
    );
  });
});

describe("seat.start with new_session (4.8, 4.14)", () => {
  /** The seat's session open elsewhere: its resume failed so. */
  async function waiting(t: TestContext) {
    const w = await serve(t);
    const r = started(w);
    const session = w.store.launcher.seat("default", "dev").lastSession?.session_id;
    assert.ok(session);
    // As the adapters' side does with an exit: the instance ended, then the launcher told.
    const live = w.store.identities.seat("default", "dev")?.instance;
    if (live != null) w.store.identities.endInstance(live.seq);
    w.local.launcher?.exited({ line: "default", seat: "dev", instance: r?.instance as string });
    w.local.launcher?.resumeSeat("default", "dev");
    const resume = w.launches.at(-1);
    assert.equal(resume?.resume, session);
    w.local.launcher?.failed({
      launch: resume?.launch as string,
      reason: "it runs",
      code: "still_running",
    });
    return { ...w, session };
  }

  // Fails if it resumes the last session after all, a seat may ask for it, a value that is no
  // boolean passes, or it is done to a seat whose instance is live.
  it("starts afresh; operators only; taken with a live instance", async (t) => {
    const w = await waiting(t);
    const operator = await w.conn();
    const ask = (c: RawConn, new_session: unknown) =>
      c.request("seat.start", { seat: "dev", new_session });
    assert.equal(code(await ask(operator, "yes")), "bad_request");
    w.store.identities.newInstance(
      "default",
      "orch",
      "operator",
      { push: [], take: ["now"], confirms: false },
      { host: null, sessionId: null, hostPid: null, hostStart: null },
    );
    const { credential } = w.store.identities.issueCredential("seat", "default", "orch");
    assert.equal(code(await ask(await w.conn({ credential }), true)), "not_allowed");
    const sent = w.launches.length;
    assert.equal((await ask(operator, true))["ok"], true);
    assert.equal(w.launches.length, sent + 1);
    assert.equal(w.launches.at(-1)?.resume, null);
    assert.equal(code(await ask(operator, true)), "taken", "its launch is out");
  });

  // Fails if status, seat show or doctor do not say which session, since when, when it is tried
  // again and the three ways out; or the command does it without a yes.
  it("what a person sees and runs", async (t) => {
    const w = await waiting(t);
    const env = { BATOLIN_HOME: w.sb.home, HOME: w.sb.home } as NodeJS.ProcessEnv;
    for (const argv of [["status"], ["seat", "show", "dev"], ["doctor"]]) {
      const said = (await cli(argv, env)).stdout;
      assert.match(
        said,
        new RegExp(`waiting since \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d for its session ${w.session}`),
        argv[0],
      );
      assert.match(
        said,
        /open elsewhere \(looked at again at \d{4}-\d\d-\d\d \d\d:\d\d\): close it there/,
      );
      assert.match(said, /batolin seat rebind/);
      assert.match(said, /batolin seat start dev --line default --new-session/);
    }
    const sent = w.launches.length;
    const asked = await cli(["seat", "start", "dev", "--new-session"], env);
    assert.equal(asked.exit, EXIT.usage);
    assert.match(asked.stderr, /needs --yes when not run in a terminal/);
    assert.equal(w.launches.length, sent);
    const done = await cli(["seat", "start", "dev", "--new-session", "--yes"], env);
    assert.equal(done.exit, EXIT.ok, done.stderr);
    assert.match(done.stdout, /in a new session/);
    assert.equal(w.launches.at(-1)?.resume, null);
    assert.equal((await cli(["seat", "start", "dev", "--yes"], env)).exit, EXIT.usage);
  });
});

describe("the seats they apply to", () => {
  // Fails if a seat the configuration does not declare (here one an operator registered) is
  // started, stopped or cleared, an unknown seat is not reported as such, or a bad name passes.
  it("only declared seats; others not_allowed, unknown not_found, bad names bad_request", async (t) => {
    const w = await serve(t);
    const operator = await w.conn();
    assert.equal((await operator.request("seat.register", { name: "mine" }))["ok"], true);
    for (const op of OPS) {
      assert.equal(code(await operator.request(op, { seat: "mine" })), "not_allowed", op);
      assert.equal(code(await operator.request(op, { seat: "nobody" })), "not_found", op);
      assert.equal(code(await operator.request(op, { seat: "Not A Name" })), "bad_request", op);
    }
  });
});

async function cli(argv: string[], env: NodeJS.ProcessEnv) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const out: string[] = [];
  const err: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const exit = await main(argv, { env, stdin: Readable.from([]), stdout, stderr });
  await new Promise((r) => setImmediate(r));
  return { exit, stdout: out.join(""), stderr: err.join("") };
}

describe("batolin seat start / stop / clear", () => {
  // Fails if a command does not send its request, prints the wrong text, or a refusal is not
  // exit 1 with its code.
  it("run the requests; a seat's refusal is exit 1", async (t) => {
    const w = await serve(t);
    started(w);
    const env = { BATOLIN_HOME: w.sb.home } as NodeJS.ProcessEnv;
    const stop = await cli(["seat", "stop", "dev"], env);
    assert.equal(stop.exit, EXIT.ok, stop.stderr);
    assert.match(stop.stdout, /^stopped dev: .*paused until batolin seat start\n$/);
    assert.equal(w.stops.length, 1);
    const start = await cli(["seat", "start", "dev", "--json"], env);
    assert.deepEqual([start.exit, JSON.parse(start.stdout)], [EXIT.ok, {}]);
    const clear = await cli(["seat", "clear", "dev"], env);
    assert.match(clear.stdout, /^cleared dev: failed, its failed start and its restart history/);
    w.store.identities.newInstance(
      "default",
      "orch",
      "operator",
      { push: [], take: ["now"], confirms: false },
      {
        host: null,
        sessionId: null,
        hostPid: null,
        hostStart: null,
      },
    );
    const credential = w.store.identities.issueCredential("seat", "default", "orch").credential;
    const refused = await cli(["seat", "clear", "dev"], { ...env, BATOLIN_CREDENTIAL: credential });
    assert.equal(refused.exit, EXIT.error);
    assert.match(refused.stderr, /^batolin: not_allowed: /);
    assert.equal((await cli(["seat", "stop"], env)).exit, EXIT.usage);
  });
});
