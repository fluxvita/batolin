// The launcher's driver (specification 4.8, 4.14): against the real local store, the real
// configuration and rules stores over real files, a fake adapter port, fake launch credentials
// that follow the identities' semantics, and a manual clock.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext, test } from "node:test";
import { declaration as claudeCode } from "../src/adapters/claude-code/declaration.ts";
import {
  type AdapterPort,
  type InstanceRef,
  type LaunchCredentials,
  type LaunchEvent,
  Launcher,
  type LauncherOptions,
  STALE_STOP_MAX_MS,
  type Timers,
} from "../src/launcher/driver.ts";
import { BACKOFF, WAIT_FOR_SESSION } from "../src/launcher/plan.ts";
import { localParts, openFileStores } from "../src/local/process.ts";
import { SeatAccess } from "../src/local/seat-access.ts";
import { builtinSeatFacts } from "../src/local/seat-session.ts";
import { type RunEvent, Store } from "../src/local/store/store.ts";
import { NO_BATOLIN, seatEnv } from "../src/local/writable.ts";
import { identity, inProcessWithStore, removeTree, Sandbox, writeFileSync } from "./helpers.ts";

const T0 = Date.parse("2026-12-02T10:00:00.000Z");

/** A manual clock with timers that fire only when it is advanced. */
class Clock implements Timers {
  now = T0;
  private seq = 0;
  private readonly due = new Map<number, { at: number; fn: () => void }>();
  set(fn: () => void, ms: number): unknown {
    const id = ++this.seq;
    this.due.set(id, { at: this.now + ms, fn });
    return id;
  }
  clear(handle: unknown): void {
    this.due.delete(handle as number);
  }
  /** Moves the clock on, firing the timers that fall due, in order. */
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const next = [...this.due.entries()]
        .filter(([, d]) => d.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (next === undefined) break;
      this.due.delete(next[0]);
      this.now = Math.max(this.now, next[1].at);
      next[1].fn();
    }
    this.now = end;
  }
}

/** The adapter side: records what it is asked; online per host kind. */
class FakeAdapters implements AdapterPort {
  readonly up = new Set<string>(["claude-code"]);
  readonly launches: LaunchEvent[] = [];
  readonly stops: InstanceRef[] = [];
  online(kind: string): boolean {
    return this.up.has(kind);
  }
  launch(_kind: string, event: LaunchEvent): void {
    this.launches.push(event);
  }
  stop(_kind: string, ref: InstanceRef): void {
    this.stops.push(ref);
  }
  last(): LaunchEvent {
    const l = this.launches.at(-1);
    assert.ok(l, "a launch was sent");
    return l;
  }
}

/**
 * Launch credentials with the identities' semantics, in memory: bindStarted refuses a failed
 * launch (its credential revoked) and one that is not the seat's latest; a timed-out or orphaned
 * launch still binds while it is the latest.
 */
class FakeCredentials implements LaunchCredentials {
  private n = 0;
  private instances = 0;
  readonly launches = new Map<
    string,
    { line: string; seat: string; resume: string | null; state: string }
  >();
  /** The seat's current session (the last bound), and its latest launch. */
  readonly current = new Map<string, string>();
  readonly latest = new Map<string, string>();
  readonly failures: [string, string][] = [];
  issueLaunchCredential(line: string, seat: string, resume: { sessionId: string } | null) {
    const k = `${line}/${seat}`;
    if (resume !== null && this.current.get(k) !== resume.sessionId) {
      throw new Error(`cannot resume ${resume.sessionId}`);
    }
    const launch = `L${++this.n}`;
    this.launches.set(launch, { line, seat, resume: resume?.sessionId ?? null, state: "pending" });
    this.latest.set(k, launch);
    return { credential: `bt1.secret${this.n}`, launch };
  }
  bindStarted(launch: string, started: { sessionId: string }) {
    const l = this.launches.get(launch);
    if (l === undefined || l.state === "failed") throw new Error(`launch ${launch} cannot start`);
    const k = `${l.line}/${l.seat}`;
    if (this.latest.get(k) !== launch) throw new Error(`launch ${launch} is not the latest`);
    l.state = "started";
    this.current.set(k, started.sessionId);
    return { instance: `1.${++this.instances}` };
  }
  failLaunch(launch: string, reason: "failed" | "timeout" | "adapter_gone") {
    const l = this.launches.get(launch);
    if (l === undefined || l.state !== "pending") return;
    l.state = reason === "failed" ? "failed" : "orphaned";
    this.failures.push([launch, reason]);
  }
}

function home(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bld-")));
  chmodSync(dir, 0o700);
  mkdirSync(join(dir, "lines"), { mode: 0o700 });
  t.after(() => removeTree(dir));
  return dir;
}

const seat = (name: string, over: Record<string, unknown> = {}) => ({
  line: "default",
  name,
  kind: "claude-code",
  run: "always",
  restart: "permanent",
  start: { argv: ["claude", "--x"], cwd: "/srv/app", prompt: "You are dev.", env: { A: "1" } },
  ...over,
});

function writeConfig(dir: string, doc: unknown): void {
  writeFileSync(join(dir, "config.json"), typeof doc === "string" ? doc : JSON.stringify(doc), {
    mode: 0o600,
  });
}

interface World {
  dir: string;
  store: Store;
  clock: Clock;
  adapters: FakeAdapters;
  credentials: FakeCredentials;
  events: () => RunEvent[];
  /** A launcher over this world; a second one stands for a restarted local process. */
  launcher: (over?: Partial<LauncherOptions>) => Launcher;
}

function world(t: TestContext, config: unknown): World {
  const dir = home(t);
  writeConfig(dir, config);
  const clock = new Clock();
  const store = Store.open(join(dir, "local.db"), { now: () => clock.now });
  t.after(() => store.close());
  const { config: cs, rules } = openFileStores(
    dir,
    store,
    () => {},
    () => new Date(clock.now),
  );
  const adapters = new FakeAdapters();
  const credentials = new FakeCredentials();
  const launchers: Launcher[] = [];
  t.after(() => {
    for (const l of launchers) l.stop();
  });
  return {
    dir,
    store,
    clock,
    adapters,
    credentials,
    events: () => store.events().filter((e) => e.type !== "files"),
    launcher: (over = {}) => {
      const l = new Launcher({
        config: cs,
        rules,
        records: store.launcher,
        credentials,
        adapters,
        record: (e) => store.appendEvent(e),
        socket: join(dir, "local.sock"),
        env: { HOME: "/home/test", PATH: "/usr/bin", SECRET_OF_THE_SHELL: "x" },
        now: () => clock.now,
        random: () => 0.5,
        timers: clock,
        ...over,
      });
      launchers.push(l);
      l.start();
      return l;
    },
  };
}

const ONE = { version: 1, seats: [seat("dev")] };

/** Reports the last launch started as session `sid`. */
function startLast(w: World, l: Launcher, sid = "s-1") {
  return l.started({
    launch: w.adapters.last().launch,
    host: "claude-code",
    session_id: sid,
    pid: 4242,
  });
}

/** Moves the clock to the end of the seat's backoff, so its next launch goes out. */
function afterBackoff(w: World, l: Launcher, seat = "dev"): void {
  const r = l.reason("default", seat);
  assert.ok(r?.code === "backoff", `in backoff: ${JSON.stringify(r)}`);
  w.clock.advance(r.until - w.clock.now);
}

// Fails if the first launch is not sent, its environment leaks the local process's other
// variables or lacks the integration variables, its start is not charged, or started does not
// bind the credential, record the session and write the run log.
test("first start: the launch event, a fresh credential, usage charged, started recorded", (t) => {
  const w = world(t, ONE);
  const charged: string[] = [];
  const l = w.launcher({ usage: { chargeStart: (line, s) => charged.push(`${line}/${s}`) } });
  assert.equal(w.adapters.launches.length, 1);
  const ev = w.adapters.last();
  assert.equal(ev.resume, null);
  assert.deepEqual(ev.start.argv, ["claude", "--x"]);
  assert.equal(ev.start.prompt, "You are dev.");
  assert.deepEqual(
    { ...ev.start.env },
    {
      HOME: "/home/test",
      PATH: "/usr/bin",
      A: "1",
      BATOLIN: "1",
      BATOLIN_LINE: "default",
      BATOLIN_SEAT: "dev",
      BATOLIN_SOCKET: join(w.dir, "local.sock"),
      BATOLIN_CREDENTIAL: "bt1.secret1",
    },
  );
  assert.deepEqual(charged, ["default/dev"]);
  assert.deepEqual(startLast(w, l), { instance: "1.1" });
  assert.equal(w.store.launcher.seat("default", "dev").lastSession?.session_id, "s-1");
  assert.deepEqual(w.events(), [
    {
      ts: new Date(T0).toISOString(),
      type: "started",
      line: "default",
      seat: "dev",
      reason: "instance 1.1",
    },
  ]);
  w.clock.advance(120_000);
  assert.equal(w.adapters.launches.length, 1, "running: nothing more is launched");
});

// Fails if an account variable with an empty value reaches the host (4.11: it is one not
// written), at a launch or for a running instance's later batches; or if another host's
// variable, or another variable's empty value, is dropped.
test("an empty account variable is not handed to the host", (t) => {
  const start = { ...seat("dev").start, env: { ACCOUNT: "", OTHER: "" }, env_pass: ["PASSED"] };
  const w = world(t, { version: 1, seats: [seat("dev", { start })] });
  const l = w.launcher({
    env: { HOME: "/home/test", PASSED: "" },
    accountEnv: (host) => (host === "claude-code" ? ["ACCOUNT", "PASSED"] : ["OTHER"]),
  });
  const seen = (env: Record<string, string> | undefined) =>
    ["ACCOUNT", "PASSED", "OTHER"].map((k) => env?.[k]);
  assert.deepEqual(seen(w.adapters.last().start.env), [undefined, undefined, ""]);
  const { instance } = startLast(w, l) as { instance: string };
  const later = l.perBatchLaunch("default", "dev", instance);
  assert.deepEqual(seen(later?.start.env), [undefined, undefined, ""]);
});

// Fails if a declaration without a prompt has null sent to its host's adapter, which takes a text:
// Claude Code was given the word "null", and Codex did not start and said nothing.
for (const kind of ["claude-code", "codex", "antigravity", "dsh"]) {
  test(`${kind}: no prompt in the declaration is an empty text, at a launch and after`, (t) => {
    const start = { argv: ["host"], cwd: "/srv/app" };
    const w = world(t, { version: 1, seats: [seat("dev", { kind, start })] });
    w.adapters.up.add(kind);
    const l = w.launcher();
    const ev = w.adapters.last();
    assert.equal(ev.start.prompt, "");
    const started = { launch: ev.launch, host: kind, session_id: "s-1", pid: 4242 };
    const { instance } = l.started(started) as { instance: string };
    assert.equal(l.perBatchLaunch("default", "dev", instance)?.start.prompt, "");
  });
}

// Fails if a seat with no prompt, launched by an earlier version, is taken after the upgrade for one
// whose start changed (4.8): it would begin a new session in place of going on with its own.
test("no prompt, launched before the upgrade: not changed, its session gone on with", (t) => {
  const w = world(t, {
    version: 1,
    seats: [seat("dev", { start: { argv: ["claude"], cwd: "/srv/app" } })],
  });
  const before = w.launcher();
  const { instance } = startLast(w, before) as { instance: string };
  // As 0.3.0 keeps them, to the letter.
  const kept = '["claude-code",["claude"],"/srv/app",null,null,[],[],[]]';
  assert.equal(w.store.launcher.seat("default", "dev").lastLaunchStart, kept);
  const { launch } = w.adapters.last();
  assert.equal(JSON.parse(w.store.launcher.launch(launch)?.runSpec ?? "{}").prompt, null);
  before.stop();
  const after = w.launcher();
  after.exited({ line: "default", seat: "dev", instance });
  afterBackoff(w, after);
  assert.equal(w.adapters.launches.length, 2);
  assert.deepEqual([w.adapters.last().resume, w.adapters.last().start.prompt], ["s-1", ""]);
});

// Fails if what a seat's session can write stays on its PATH, at a launch or for a later batch,
// start.env's own PATH is let through, or what was left out is not recorded, or is each time.
test("a sandbox that writes: PATH without what the session can write, recorded once", (t) => {
  const start = { argv: ["dsh"], cwd: "/srv/app", prompt: "p" };
  const dsh = (env?: object) => ({
    version: 1,
    seats: [
      seat("dev", { kind: "dsh", start: { ...start, ...(env === undefined ? {} : { env }) } }),
    ],
  });
  const w = world(t, dsh());
  w.adapters.up.add("dsh");
  const PATH = ":bin:/tmp/x:/usr/bin";
  const l = w.launcher({
    env: { HOME: "/home/test", PATH },
    seatEnv: (...a) =>
      seatEnv(...a, { facts: builtinSeatFacts(a[0]), entryDir: "/tmp/data/bin", hostExe: null }),
  });
  const said = () => w.events().filter((e) => e.reason === "path_shortened");
  assert.equal(w.adapters.last().start.env["PATH"], "/usr/bin");
  const { instance } = startLast(w, l) as { instance: string };
  assert.equal(l.perBatchLaunch("default", "dev", instance)?.start.env["PATH"], "/usr/bin");
  const { ts, ...event } = said()[0] as RunEvent;
  assert.deepEqual(event, {
    ...{ type: "degraded", line: "default", seat: "dev" },
    ...{ reason: "path_shortened", message: `(an empty entry), bin, /tmp/x; ${NO_BATOLIN}` },
  });
  const again = (sid: string) => {
    l.exited({ line: "default", seat: "dev", instance: last });
    w.clock.advance(120_000);
    last = (startLast(w, l, sid) as { instance: string }).instance;
  };
  let last = instance;
  again("s-1");
  assert.equal(said().length, 1, "the same: once");
  writeConfig(w.dir, dsh({ PATH: "/tmp/y:/bin" }));
  again("s-1");
  assert.equal(w.adapters.last().start.env["PATH"], "/bin");
  assert.equal(said().length, 2);
  writeConfig(w.dir, dsh({ PATH: "/bin" }));
  again("s-1");
  assert.deepEqual([said().length, said().at(-1)?.message], [3, ""], "nothing any more: once");
  again("s-1");
  assert.equal(said().length, 3);
});

// Fails if a seat that runs on past a restart of the local process (after an update, say) gets the
// shorter PATH at its next batch and nothing is recorded, or is at every batch.
test("a sandbox that writes: recorded for an instance that runs on, once", (t) => {
  const start = { argv: ["dsh"], cwd: "/srv/app", prompt: "p" };
  const w = world(t, { version: 1, seats: [seat("dev", { kind: "dsh", start })] });
  w.adapters.up.add("dsh");
  const env = { HOME: "/home/test", PATH: "/tmp/z:/bin" };
  const before = w.launcher({ env });
  const { instance } = startLast(w, before) as { instance: string };
  assert.equal(w.adapters.last().start.env["PATH"], env.PATH, "as an older version did");
  before.stop();
  const l = w.launcher({
    env,
    seatEnv: (...a) =>
      seatEnv(...a, { facts: builtinSeatFacts(a[0]), entryDir: "/tmp/data/bin", hostExe: null }),
  });
  for (let i = 0; i < 2; i++) {
    assert.equal(l.perBatchLaunch("default", "dev", instance)?.start.env["PATH"], "/bin");
  }
  const said = w.events().filter((e) => e.reason === "path_shortened");
  assert.deepEqual(
    said.map((e) => [e.line, e.seat, e.message]),
    [["default", "dev", `/tmp/z; ${NO_BATOLIN}`]],
  );
});

// Fails if a seat of which it is no longer known how it was started is let in past its endpoint.
test("a launch whose record says nothing of how it was started: by its own endpoint alone", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  startLast(w, l);
  assert.equal(l.ownEndpointOnly("default", "dev"), false, "no host here needs one");
  const active = w.store.launcher.active.bind(w.store.launcher);
  t.mock.method(w.store.launcher, "active", () => active().map((r) => ({ ...r, runSpec: null })));
  assert.equal(l.ownEndpointOnly("default", "dev"), true);
});

/** A launcher whose seats of claude-code all need an endpoint of their own (4.14). */
function withAccess(w: World, over: { shared?: () => boolean } = {}) {
  const open = new Map<string, string>();
  let n = 0;
  const access = new SeatAccess({
    endpoints: {
      start: (launch) => ({ path: open.set(launch, `/s/${++n}`).get(launch) as string }),
      stop: (launch) => void open.delete(launch),
      path: (launch) => open.get(launch) ?? null,
    },
    needs: (host) => host === "claude-code",
    others: () => over.shared?.() === true,
    platform: "darwin",
    onReopened: () => {},
    onClosed: () => {},
    onChanged: () => {},
    onFailed: () => {},
  });
  const l = w.launcher();
  l.useSeatAccess(access);
  return { l, open, access };
}

// Fails if a sandboxed seat is launched, or its later batches run, with batolin's own endpoint or
// another launch's; if its endpoint outlives it, or a launch that failed; or if another seat's
// launch says anything of one.
test("a sandboxed seat: an endpoint for each launch, gone with it", (t) => {
  const w = world(t, { version: 1, seats: [] });
  const { l, open } = withAccess(w);
  writeConfig(w.dir, ONE);
  w.clock.advance(60_000);
  l.poke();
  const first = w.adapters.last();
  assert.deepEqual([first.seat_socket, first.reply_blocked], ["/s/1", null]);
  assert.equal(first.start.env["BATOLIN_SOCKET"], "/s/1");
  const { instance } = startLast(w, l) as { instance: string };
  const later = l.perBatchLaunch("default", "dev", instance);
  assert.deepEqual([later?.seat_socket, later?.start.env["BATOLIN_SOCKET"]], ["/s/1", "/s/1"]);
  assert.equal(l.ownEndpointOnly("default", "dev"), true);
  assert.equal(l.ownEndpointOnly("default", "other"), false, "none batolin started");
  l.exited({ line: "default", seat: "dev", instance });
  assert.equal(open.has(first.launch), false, "over");
  w.clock.advance(120_000);
  const second = w.adapters.last();
  assert.notEqual(second.launch, first.launch);
  assert.equal(second.seat_socket, open.get(second.launch));
  l.failed({ launch: second.launch, reason: "no" });
  assert.equal(open.has(second.launch), false, "failed");

  const plain = world(t, ONE);
  plain.launcher();
  assert.equal("seat_socket" in plain.adapters.last(), false);
});

// Fails if a seat that may not have one is not started, told nothing of why, or handed one; or its
// state does not say why.
test("a sandboxed seat with other people on its line: started, and cannot answer", (t) => {
  const w = world(t, { version: 1, seats: [] });
  const { l, open } = withAccess(w, { shared: () => true });
  writeConfig(w.dir, ONE);
  w.clock.advance(60_000);
  l.poke();
  const e = w.adapters.last();
  assert.deepEqual([e.seat_socket, e.reply_blocked, open.size], [null, "collaborators", 0]);
  const { instance } = startLast(w, l) as { instance: string };
  assert.equal(l.replyBlocked("default", "dev", instance), "collaborators");
  assert.equal(l.replyBlocked("default", "dev", null), null);
  assert.equal(l.replyBlocked("default", "dev", "9.9"), null);
});

// Fails if one that runs on past a restart of the local process gets no endpoint of its own then.
test("a sandboxed seat that runs on past a restart: a new endpoint", (t) => {
  const w = world(t, ONE);
  const before = w.launcher();
  const { instance } = startLast(w, before) as { instance: string };
  before.stop();
  const { l, open } = withAccess(w);
  const later = l.perBatchLaunch("default", "dev", instance);
  assert.equal(later?.seat_socket, "/s/1");
  l.poke();
  assert.equal(open.size, 1, "kept while it runs");
});

// Fails if a crash is not abnormal, the restart ignores the backoff, does not resume, or is
// not counted as a restart.
test("a crash: abnormal exit, backoff, then a resume counted as a restart", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  startLast(w, l);
  l.exited({ line: "default", seat: "dev", instance: "1.1" });
  assert.equal(w.adapters.launches.length, 1, "inside the backoff");
  assert.equal(l.reason("default", "dev")?.code, "backoff");
  w.clock.advance(BACKOFF.initialMs);
  assert.equal(w.adapters.launches.length, 2);
  const ev = w.adapters.last();
  assert.equal(ev.resume, "s-1");
  assert.equal(
    ev.start.env["BATOLIN_CREDENTIAL"],
    "bt1.secret2",
    "a resume passes its new credential (through the session's settings file)",
  );
  assert.equal(w.store.launcher.restarts("default", "dev", w.clock.now).length, 1);
  assert.deepEqual(
    w.events().map((e) => [e.type, e.reason]),
    [
      ["started", "instance 1.1"],
      ["exited", "instance 1.1 exited without batolin stopping it"],
    ],
  );
});

// Fails if a launch does not name the session's first launch (4.14 `first_launch`): itself for a
// fresh start, the session's first start for every resume of it, also after a restart of the
// local process; or a fresh start after a failed resume names the old session's.
test("first_launch: itself for a fresh start, the first start for each resume", (t) => {
  const w = world(t, ONE);
  let l = w.launcher();
  const first = w.adapters.last();
  assert.equal(first.first_launch, first.launch);
  startLast(w, l);
  l.exited({ line: "default", seat: "dev", instance: "1.1" });
  afterBackoff(w, l);
  const resume1 = w.adapters.last();
  assert.equal(resume1.resume, "s-1");
  assert.equal(resume1.first_launch, first.launch);
  assert.notEqual(resume1.launch, first.launch);
  const second = startLast(w, l);
  assert.equal(w.store.launcher.seat("default", "dev").lastSession?.first_launch, first.launch);
  // The local process restarts: the first launch is read back with the seat.
  l.stop();
  l = w.launcher();
  l.exited({ line: "default", seat: "dev", instance: second.instance });
  afterBackoff(w, l);
  const resume2 = w.adapters.last();
  assert.equal(resume2.resume, "s-1");
  assert.equal(resume2.first_launch, first.launch);
  // The resume fails: the next launch starts afresh and names itself.
  l.failed({ launch: resume2.launch, reason: "no such session" });
  if (l.reason("default", "dev")?.code === "backoff") afterBackoff(w, l);
  const fresh = w.adapters.last();
  assert.equal(fresh.resume, null);
  assert.equal(fresh.first_launch, fresh.launch);
});

// Fails if a plan checks a host's settings once per seat instead of once per host kind (the
// checks read the store), or does not hold the host's seats back when they fail.
test("host settings: checked once per host kind and plan", (t) => {
  const w = world(t, { version: 1, seats: [seat("a"), seat("b")] });
  const asked: string[] = [];
  const l = w.launcher({
    hostSettingsInvalid: (kind) => {
      asked.push(kind);
      return true;
    },
  });
  assert.deepEqual(asked, ["claude-code"]);
  assert.equal(w.adapters.launches.length, 0);
  assert.equal(l.reason("default", "a")?.code, "host_settings_invalid");
  assert.equal(l.reason("default", "b")?.code, "host_settings_invalid");
  l.poke();
  assert.deepEqual(asked, ["claude-code", "claude-code"], "again at the next plan");
});

/** Crashes the seat's instance right after every start, `n` times. */
function crashLoop(w: World, l: Launcher, n: number): void {
  for (let i = 0; i < n; i++) {
    const r = startLast(w, l, "s-1");
    l.exited({ line: "default", seat: "dev", instance: r.instance });
    if (l.reason("default", "dev")?.code === "backoff") afterBackoff(w, l);
  }
}

// Fails if a restarted local process forgets the restarts in the window or the failed
// state, or seat clear leaves the history that would fail it again at once.
test("the window limit survives a restart of the local process; failed persists; clear resets it", (t) => {
  const w = world(t, ONE);
  const first = w.launcher();
  crashLoop(w, first, 3);
  first.stop();
  const second = w.launcher(); // the local process restarted
  crashLoop(w, second, 3);
  assert.equal(second.reason("default", "dev"), null);
  assert.deepEqual(w.store.launcher.seat("default", "dev").failed, {
    code: "too_many_restarts",
    restarts: 5,
    window_ms: BACKOFF.windowMs,
  });
  const failed = w.events().filter((e) => e.type === "failed");
  assert.deepEqual(
    failed.map((e) => e.reason),
    [
      "the local process restarted before the launch started", // left out by the first one
      "restarted 5 times within 10 minutes",
    ],
  );
  const launched = w.adapters.launches.length;
  second.stop();
  const third = w.launcher();
  w.clock.advance(60 * 60_000);
  assert.equal(w.adapters.launches.length, launched, "failed: nothing is started");
  third.clearSeat("default", "dev");
  assert.equal(w.adapters.launches.length, launched + 1);
  assert.equal(w.store.launcher.restarts("default", "dev", w.clock.now).length, 0);
});

// Fails if the driver does not tell the plan which instances are per_batch (4.8): an idle
// per_batch instance, between batches, must leave room under max_instances for another seat;
// the same instance of a resident host must not.
test("per_batch: an idle instance leaves room under max_instances", (t) => {
  for (const perBatch of [true, false]) {
    const w = world(t, {
      version: 1,
      seats: [seat("a"), seat("b")],
      launcher: { max_instances: 1 },
    });
    const l = w.launcher({ perBatch: () => perBatch, idle: { isIdle: () => true } });
    assert.equal(w.adapters.launches.length, 1);
    const held = w.adapters.last().seat === "a" ? "b" : "a";
    startLast(w, l);
    w.clock.advance(60_000);
    if (perBatch) {
      assert.equal(w.adapters.launches.length, 2, "the other seat started");
      assert.equal(w.adapters.last().seat, held);
    } else {
      assert.equal(w.adapters.launches.length, 1);
      assert.equal(l.reason("default", held)?.code, "limit_instances");
    }
  }
});

// Fails if a limit is exceeded, the degraded event carries a line or repeats while the limit
// still holds, or a held-back seat is never started once a slot frees.
test("the shared limits: launches held back, degraded once without a line, started later", (t) => {
  const w = world(t, {
    version: 1,
    seats: [seat("a"), seat("b")],
    launcher: { max_instances: 1 },
  });
  const l = w.launcher();
  assert.equal(w.adapters.launches.length, 1);
  const held = w.adapters.last().seat === "a" ? "b" : "a";
  const r = startLast(w, l);
  assert.equal(l.reason("default", held)?.code, "limit_instances");
  w.clock.advance(120_000);
  assert.deepEqual(
    w.events().filter((e) => e.type === "degraded"),
    [{ ts: new Date(T0).toISOString(), type: "degraded", reason: "launcher_instances" }],
  );
  // The running one is stopped by a person: the slot frees and the other one starts.
  l.pauseSeat("default", w.adapters.last().seat);
  l.exited({ line: "default", seat: w.adapters.last().seat, instance: r.instance });
  assert.equal(w.adapters.last().seat, held);
});

test("the starts-per-hour limit: degraded launcher_starts, and the next start when it frees", (t) => {
  const w = world(t, { version: 1, seats: [seat("a")], launcher: { starts_per_hour: 2 } });
  const l = w.launcher();
  for (let i = 0; i < 2; i++) {
    const r = startLast(w, l, "s-1");
    l.exited({ line: "default", seat: "a", instance: r.instance });
    afterBackoff(w, l, "a");
  }
  assert.equal(w.adapters.launches.length, 2);
  assert.equal(l.reason("default", "a")?.code, "limit_starts_per_hour");
  w.clock.advance(10 * 60_000); // rechecks while the limit holds
  assert.deepEqual(
    w
      .events()
      .filter((e) => e.type === "degraded")
      .map((e) => [e.reason, e.line]),
    [["launcher_starts", undefined]],
  );
  w.clock.advance(T0 + 60 * 60_000 - w.clock.now);
  assert.equal(w.adapters.launches.length, 3, "an hour after the first start");
});

// Fails if a launch is sent with no adapter online, or the wait counts as a failure (backoff).
test("no adapter online: nothing sent, reported; once it is online, a first start, not a restart", (t) => {
  const w = world(t, ONE);
  w.adapters.up.clear();
  const l = w.launcher();
  w.clock.advance(10 * 60_000);
  assert.equal(w.adapters.launches.length, 0);
  assert.deepEqual(l.reason("default", "dev"), { code: "no_adapter", kind: "claude-code" });
  w.adapters.up.add("claude-code");
  l.poke();
  assert.equal(w.adapters.launches.length, 1);
  assert.equal(w.store.launcher.restarts("default", "dev", w.clock.now).length, 0);
});

// Fails if a failed resume is tried again, or a failure is not a failure (credential, backoff,
// run log).
test("a resume that fails: the next launch starts afresh; failures count towards the backoff", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  startLast(w, l);
  l.exited({ line: "default", seat: "dev", instance: "1.1" });
  w.clock.advance(BACKOFF.initialMs);
  const resume = w.adapters.last();
  assert.equal(resume.resume, "s-1");
  l.failed({ launch: resume.launch, reason: "no such session" });
  assert.deepEqual(w.credentials.failures, [[resume.launch, "failed"]]);
  assert.equal(w.adapters.launches.length, 2, "backoff after the failure");
  afterBackoff(w, l);
  const fresh = w.adapters.last();
  assert.equal(fresh.resume, null);
  assert.match(fresh.start.env["BATOLIN_CREDENTIAL"] ?? "", /^bt1\./);
  assert.deepEqual(
    w
      .events()
      .filter((e) => e.type === "failed")
      .map((e) => e.reason),
    ["launch failed: no such session"],
  );
});

// Fails if a launch with no result never times out, or the timeout does not fail it through
// the credentials (orphaning it) and the backoff.
test("a launch with no result times out after launch_timeout_seconds", (t) => {
  const w = world(t, { ...ONE, launcher: { launch_timeout_seconds: 30 } });
  const l = w.launcher();
  const first = w.adapters.last();
  w.clock.advance(29_999);
  assert.deepEqual(w.credentials.failures, []);
  w.clock.advance(1);
  assert.deepEqual(w.credentials.failures, [[first.launch, "timeout"]]);
  assert.equal(l.reason("default", "dev")?.code, "backoff");
  // A late started for that launch is still bound while it is the latest.
  assert.deepEqual(startLast(w, l), { instance: "1.1" });
  w.clock.advance(BACKOFF.maxMs);
  assert.equal(w.adapters.launches.length, 1, "it runs now: no second launch");
});

// Fails if a late started for a launch that is no longer the seat's latest is accepted.
test("a late started for an earlier launch is refused once a newer launch was sent", (t) => {
  const w = world(t, { ...ONE, launcher: { launch_timeout_seconds: 5 } });
  const l = w.launcher();
  const first = w.adapters.last();
  w.clock.advance(5_000 + BACKOFF.initialMs);
  assert.equal(w.adapters.launches.length, 2);
  assert.throws(
    () => l.started({ launch: first.launch, host: "claude-code", session_id: "late", pid: 1 }),
    /not the latest/,
  );
});

// Fails if the adapter leaving does not fail its pending launches.
test("the adapter goes away: its launches with no result fail", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  const first = w.adapters.last();
  w.adapters.up.clear();
  l.adapterGone("claude-code");
  assert.deepEqual(w.credentials.failures, [[first.launch, "adapter_gone"]]);
  assert.match(w.events().at(-1)?.reason ?? "", /adapter went away/);
});

// Fails if a seat removed from the configuration is stopped in the middle of a turn, not
// stopped once idle, or its stop is taken for an abnormal exit.
test("a seat removed from the configuration is stopped once idle, and that exit is normal", (t) => {
  const w = world(t, ONE);
  let idle = false;
  const l = w.launcher({ idle: { isIdle: () => idle } });
  startLast(w, l);
  writeConfig(w.dir, { version: 1, seats: [] });
  l.poke();
  assert.deepEqual(w.adapters.stops, []);
  assert.equal(l.reason("default", "dev")?.code, "stop_when_idle");
  idle = true;
  l.poke();
  l.poke();
  assert.deepEqual(w.adapters.stops, [{ line: "default", seat: "dev", instance: "1.1" }], "once");
  l.exited({ line: "default", seat: "dev", instance: "1.1" });
  assert.deepEqual(w.store.launcher.seat("default", "dev").lastExit, {
    at: w.clock.now,
    abnormal: false,
  });
  assert.match(w.events().at(-1)?.reason ?? "", /stopped by batolin/);
});

// Fails if an instance batolin did not start is stopped or replaced, or an exit report for it
// is taken as one of ours.
test("an instance batolin did not start is never stopped or replaced", (t) => {
  const w = world(t, ONE);
  const l = w.launcher({
    idle: { isIdle: () => true },
    claimed: { current: () => "1.9" },
  });
  assert.equal(w.adapters.launches.length, 0, "the seat has an instance");
  writeConfig(w.dir, { version: 1, seats: [] });
  l.poke();
  assert.deepEqual(w.adapters.stops, []);
  l.exited({ line: "default", seat: "dev", instance: "1.9" });
  assert.deepEqual(w.events(), []);
});

// Fails if the launcher starts anything while the configuration or a line's rules have no
// valid version.
test("nothing starts while config.json or the line's rules have no valid version", (t) => {
  const broken = world(t, '{"version": 1, "seats": [}');
  broken.launcher();
  broken.clock.advance(5 * 60_000);
  assert.equal(broken.adapters.launches.length, 0);

  const w = world(t, ONE);
  writeFileSync(join(w.dir, "lines", "default", "rules.json"), '{"version": 1, "nope": 1}', {
    mode: 0o600,
  });
  const l = w.launcher();
  assert.equal(w.adapters.launches.length, 0);
  assert.equal(l.reason("default", "dev")?.code, "rules_invalid");
});

// Fails if seat stop does not stop the instance and hold further starts, or seat start counts
// as a restart.
test("seat stop pauses and stops; seat start starts it again, not as a restart", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  startLast(w, l);
  l.pauseSeat("default", "dev");
  assert.deepEqual(w.adapters.stops, [{ line: "default", seat: "dev", instance: "1.1" }]);
  l.exited({ line: "default", seat: "dev", instance: "1.1" });
  w.clock.advance(30 * 60_000);
  assert.equal(w.adapters.launches.length, 1);
  assert.equal(l.reason("default", "dev")?.code, "paused");
  l.resumeSeat("default", "dev");
  assert.equal(w.adapters.launches.length, 2, "at once, no backoff");
  assert.equal(w.store.launcher.restarts("default", "dev", w.clock.now).length, 0);
});

// Fails if batolin starts a seat of its own accord in the hours without work (0061), does not once
// they are over, or does not start one that a person asks for.
test("the hours without work: started when they are over, or when a person asks", (t) => {
  let closed = true;
  const hours = { startsNone: () => closed };
  const w = world(t, ONE);
  const l = w.launcher({ hours });
  assert.equal(w.adapters.launches.length, 0);
  assert.equal(l.reason("default", "dev")?.code, "closed");
  closed = false;
  l.poke();
  assert.equal(w.adapters.launches.length, 1);
  const asked = world(t, ONE);
  closed = true;
  const other = asked.launcher({ hours });
  other.resumeSeat("default", "dev");
  assert.equal(asked.adapters.launches.length, 1);
});

// Fails if a launch an earlier local process left without a result stays pending (blocking the
// seat forever) instead of counting as a failure.
test("a launch left pending by an earlier local process is a failure at startup", (t) => {
  const w = world(t, ONE);
  const first = w.launcher();
  const pending = w.adapters.last();
  first.stop();
  w.launcher();
  assert.deepEqual(w.credentials.failures, [[pending.launch, "adapter_gone"]]);
  assert.equal(w.store.launcher.launch(pending.launch)?.result, "adapter_gone");
  assert.equal(w.adapters.launches.length, 1, "in backoff after the failure");
});

// Fails if an on_message seat starts without a wakeable message.
test("an on_message seat starts only when a message can wake it", (t) => {
  const w = world(t, { version: 1, seats: [seat("dev", { run: "on_message" })] });
  let wake = false;
  const l = w.launcher({ wake: { canWake: () => wake } });
  assert.equal(w.adapters.launches.length, 0);
  assert.equal(l.reason("default", "dev")?.code, "waiting_for_message");
  wake = true;
  l.poke();
  assert.equal(w.adapters.launches.length, 1);
});

// Fails if seat clear keeps the restarts that failed the seat: one more crash would fail it again
// at once instead of backing off.
test("seat clear inside the window: the next crash backs off instead of failing again", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  crashLoop(w, l, 6);
  assert.equal(w.store.launcher.seat("default", "dev").failed?.code, "too_many_restarts");
  l.clearSeat("default", "dev");
  const r = startLast(w, l);
  l.exited({ line: "default", seat: "dev", instance: r.instance });
  assert.equal(w.store.launcher.seat("default", "dev").failed, null);
  assert.deepEqual(l.reason("default", "dev"), {
    code: "backoff",
    until: w.clock.now + BACKOFF.initialMs,
    restarts: 0,
  });
});

// Fails if a changed start that never comes up is launched again and again as "the first start
// after start changed": no backoff, never failed.
test("a changed start that keeps failing backs off and fails like any other", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  startLast(w, l);
  l.exited({ line: "default", seat: "dev", instance: "1.1" });
  writeConfig(w.dir, {
    version: 1,
    seats: [seat("dev", { start: { argv: ["broken"], cwd: "/srv/app" } })],
  });
  afterBackoff(w, l);
  for (let i = 0; i < 10 && w.store.launcher.seat("default", "dev").failed === null; i++) {
    const ev = w.adapters.last();
    assert.equal(ev.start.argv[0], "broken");
    l.failed({ launch: ev.launch, reason: "cannot start" });
    if (l.reason("default", "dev")?.code === "backoff") afterBackoff(w, l);
  }
  assert.equal(w.store.launcher.seat("default", "dev").failed?.code, "too_many_restarts");
  // The first launch after the change was not a restart; the five after it were.
  assert.equal(w.adapters.launches.length, 1 + 1 + 5);
});

// 4.8 "要续接的会话正开着".
const open = (w: ReturnType<typeof world>, l: Launcher) =>
  l.failed({ launch: w.adapters.last().launch, reason: "it runs", code: "still_running" });

// Fails if a session open elsewhere is given up for a new one, is tried again at once or never,
// counts as a restart, a failed launch or a start of the hour, is in the run log for each try, or
// the end of the wait is not in it.
test("still_running: the same session waited for, counting for nothing", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  startLast(w, l);
  l.exited({ line: "default", seat: "dev", instance: "1.1" });
  w.clock.advance(BACKOFF.initialMs);
  const since = w.clock.now;
  let wait: number = WAIT_FOR_SESSION.initialMs;
  for (let i = 0; i < 40; i++) {
    const sent = w.adapters.launches.length;
    assert.equal(w.adapters.last().resume, "s-1", `try ${i}`);
    open(w, l);
    const next_at = w.clock.now + wait;
    assert.deepEqual(l.reason("default", "dev"), {
      code: "waiting_for_session",
      session_id: "s-1",
      since,
      next_at,
    });
    assert.equal(w.store.launcher.restarts("default", "dev", w.clock.now).length, 0);
    w.clock.advance(wait - 1);
    assert.equal(w.adapters.launches.length, sent, "not before");
    w.clock.advance(1);
    assert.equal(w.adapters.launches.length, sent + 1);
    wait = Math.min(wait * 2, WAIT_FOR_SESSION.maxMs);
  }
  const kept = w.store.launcher.seat("default", "dev");
  assert.deepEqual([kept.failed, kept.resumeFailed, kept.startFailed], [null, null, null]);
  assert.equal(w.store.launcher.startsSince(w.clock.now).length, 1, "the one out now");
  startLast(w, l);
  const log = w.events().map((e) => e.reason ?? "");
  assert.equal(log.filter((e) => e.includes("s-1 is open elsewhere")).length, 1);
  assert.match(log.at(-1) ?? "", /resumed, after waiting since .* for session s-1 to be closed/);
});

// Fails if seats waiting for their sessions use up the hour's starts, and a healthy one, whose
// session nobody has open, does not come up.
test("three seats waiting: another starts as usual", (t) => {
  const w = world(t, {
    version: 1,
    launcher: { starts_per_hour: 8 },
    seats: [seat("a"), seat("b"), seat("c"), seat("d", { run: "on_message" })],
  });
  let wake = false;
  const l = w.launcher({ wake: { canWake: () => wake } });
  for (const [i, e] of [...w.adapters.launches].entries()) {
    l.started({ launch: e.launch, host: "claude-code", session_id: `s-${i}`, pid: 1 });
  }
  for (const [i, e] of [...w.adapters.launches].entries()) {
    l.exited({ line: "default", seat: e.seat, instance: `1.${i + 1}` });
  }
  let answered = 3;
  for (let m = 0; m < 40; m++) {
    w.clock.advance(60_000);
    for (const e of w.adapters.launches.slice(answered)) {
      l.failed({ launch: e.launch, reason: "it runs", code: "still_running" });
    }
    answered = w.adapters.launches.length;
  }
  assert.ok(answered > 20, `${answered} tries`);
  for (const s of ["a", "b", "c"])
    assert.equal(l.reason("default", s)?.code, "waiting_for_session");
  wake = true;
  l.poke();
  assert.equal(w.adapters.last().seat, "d");
});

// Fails if, the session closed, the seat waits for its next try; one of another host or id
// closing ends the wait; or seat start does not try at once.
test("the session closed, or seat start: tried at once", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  startLast(w, l);
  l.exited({ line: "default", seat: "dev", instance: "1.1" });
  w.clock.advance(BACKOFF.initialMs);
  open(w, l);
  const sent = w.adapters.launches.length;
  l.sessionClosed("dsh", "s-1");
  l.sessionClosed("claude-code", "s-2");
  assert.equal(w.adapters.launches.length, sent);
  l.sessionClosed("claude-code", "s-1");
  assert.equal(w.adapters.launches.length, sent + 1);
  open(w, l);
  l.resumeSeat("default", "dev");
  assert.equal(w.adapters.launches.length, sent + 2);
  assert.equal(w.adapters.last().resume, "s-1");
});

// Fails if a seat waiting for its session whose account is taken out says it waits for the
// session (closing it would not help), tries it, or does not go on in it once both are right.
test("waiting for its session, its account taken out: the account is what is said", (t) => {
  const w = world(t, ONE);
  let out = false;
  const missing = { variable: "CLAUDE_CONFIG_DIR", wanted: null, accounts: [] };
  const l = w.launcher({ notTakenIn: () => (out ? missing : null) });
  startLast(w, l);
  l.exited({ line: "default", seat: "dev", instance: "1.1" });
  w.clock.advance(BACKOFF.initialMs);
  open(w, l);
  assert.equal(l.reason("default", "dev")?.code, "waiting_for_session");
  out = true;
  l.poke();
  assert.equal(l.reason("default", "dev")?.code, "account_not_taken_in");
  const sent = w.adapters.launches.length;
  l.sessionClosed("claude-code", "s-1");
  assert.equal(w.adapters.launches.length, sent);
  assert.equal(l.reason("default", "dev")?.code, "account_not_taken_in");
  out = false;
  l.poke();
  assert.equal(w.adapters.launches.length, sent + 1);
  assert.equal(w.adapters.last().resume, "s-1");
});

// Fails if a new session asked for by name still waits for the old one, or resumes it.
test("startAfresh: a new session, the old one given up", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  startLast(w, l);
  l.exited({ line: "default", seat: "dev", instance: "1.1" });
  w.clock.advance(BACKOFF.initialMs);
  open(w, l);
  l.startAfresh("default", "dev");
  assert.equal(w.adapters.last().resume, null);
});

// Fails if seat stop while the launch is out leaves the instance running once it starts.
test("seat stop while the launch is out: the instance is stopped once it starts", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  l.pauseSeat("default", "dev");
  assert.deepEqual(w.adapters.stops, []);
  startLast(w, l);
  assert.deepEqual(w.adapters.stops, [{ line: "default", seat: "dev", instance: "1.1" }]);
});

// Fails if a stop is pushed to an offline adapter (and so lost), or a recorded stop is never
// pushed again: after the adapter comes back, or after the local process restarts.
test("a stop is pushed while the adapter is online, and again after a restart of either", (t) => {
  const w = world(t, ONE);
  const first = w.launcher();
  startLast(w, first);
  w.adapters.up.clear();
  first.pauseSeat("default", "dev");
  assert.deepEqual(w.adapters.stops, [], "no adapter online");
  w.adapters.up.add("claude-code");
  first.poke();
  first.poke();
  assert.equal(w.adapters.stops.length, 1, "pushed once the adapter is back, once");
  first.adapterGone("claude-code");
  first.poke();
  assert.equal(w.adapters.stops.length, 2, "the adapter came back: pushed again");
  first.stop();
  w.launcher(); // the local process restarted with the stop recorded and the instance running
  assert.equal(w.adapters.stops.length, 3);
  const exit = w.launcher();
  exit.exited({ line: "default", seat: "dev", instance: "1.1" });
  assert.deepEqual(w.store.launcher.seat("default", "dev").lastExit, {
    at: w.clock.now,
    abnormal: false,
  });
});

// Fails if degraded is written again while the limit still holds, just because a plan had no
// seat waiting on it.
test("degraded is written once while the instance limit holds, through backoffs and swaps", (t) => {
  const w = world(t, { version: 1, seats: [seat("a"), seat("b")], launcher: { max_instances: 1 } });
  const l = w.launcher();
  let r = startLast(w, l, "s-0");
  for (let i = 1; i <= 5; i++) {
    const crashed = w.adapters.last().seat;
    const sent = w.adapters.launches.length;
    l.exited({ line: "default", seat: crashed, instance: r.instance });
    // The other seat takes the slot at once; the one that crashed backs off, then waits for it.
    assert.equal(w.adapters.launches.length, sent + 1);
    assert.notEqual(w.adapters.last().seat, crashed);
    r = startLast(w, l, `s-${i}`);
    w.clock.advance(BACKOFF.maxMs);
    assert.equal(l.reason("default", crashed)?.code, "limit_instances");
  }
  assert.equal(w.events().filter((e) => e.type === "degraded").length, 1);
});

// Fails if stop() leaves a launch timer that fails the launch later.
test("stop() clears the launch timers", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  l.stop();
  w.clock.advance(5 * 60_000);
  assert.deepEqual(w.credentials.failures, []);
});

// Fails if a failed report for a launch that already started is acted on.
test("a failed report for a launch that already started is ignored", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  startLast(w, l);
  l.failed({ launch: w.adapters.last().launch, reason: "late" });
  assert.deepEqual(w.credentials.failures, []);
  assert.equal(w.store.launcher.seat("default", "dev").lastExit, null);
  assert.equal(w.events().filter((e) => e.type === "failed").length, 0);
});

// Fails if a launch cut short by the adapter going away marks its resume as failed: the session
// is resumed again, not replaced by a fresh start.
test("a resume cut short by the adapter going away is tried again", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  startLast(w, l);
  l.exited({ line: "default", seat: "dev", instance: "1.1" });
  afterBackoff(w, l);
  assert.equal(w.adapters.last().resume, "s-1");
  l.adapterGone("claude-code");
  afterBackoff(w, l);
  assert.equal(w.adapters.last().resume, "s-1");
});

// Fails if a stop recorded but never pushed (the adapter was offline) is not pushed after a
// restart of the local process, when nothing else would push it: the seat was removed from the
// configuration and its instance is not idle now.
test("a stop recorded while the adapter was offline is pushed after a restart, idle or not", (t) => {
  const w = world(t, ONE);
  const first = w.launcher({ idle: { isIdle: () => true } });
  startLast(w, first);
  w.adapters.up.clear();
  writeConfig(w.dir, { version: 1, seats: [] });
  first.poke();
  assert.deepEqual(w.adapters.stops, []);
  first.stop();
  w.adapters.up.add("claude-code");
  w.launcher(); // not idle now: the planner would wait, the recorded stop does not
  assert.deepEqual(w.adapters.stops, [{ line: "default", seat: "dev", instance: "1.1" }]);
});

// Fails if degraded launcher_starts is written again while the hour is still full, just because
// a plan had no seat waiting on it.
test("degraded launcher_starts is written once while the hour stays full", (t) => {
  const w = world(t, { version: 1, seats: [seat("a")], launcher: { starts_per_hour: 1 } });
  const l = w.launcher();
  const r = startLast(w, l);
  l.exited({ line: "default", seat: "a", instance: r.instance });
  afterBackoff(w, l, "a");
  assert.equal(l.reason("default", "a")?.code, "limit_starts_per_hour");
  l.pauseSeat("default", "a"); // nothing waits on the limit now
  l.resumeSeat("default", "a");
  assert.equal(l.reason("default", "a")?.code, "limit_starts_per_hour");
  assert.equal(w.events().filter((e) => e.type === "degraded").length, 1);
});

// Fails if the driver does not work with the identities' real launch credentials:
// the credential put in the environment must verify for the seat, started must bind the
// instance to the session, a resume must carry a new credential while the session's stays
// valid, and a superseded launch must not start.
test("with the real launch credentials of the identities", (t) => {
  const w = world(t, { ...ONE, launcher: { launch_timeout_seconds: 5 } });
  const ids = w.store.identities;
  const l = w.launcher({ credentials: ids });
  const fresh = w.adapters.last();
  const credential = fresh.start.env["BATOLIN_CREDENTIAL"] ?? "";
  assert.deepEqual(
    { ...ids.verifyCredential(credential), id: undefined },
    { id: undefined, kind: "seat", line: "default", name: "dev" },
  );
  const { instance } = startLast(w, l, "s-1");
  const bound = ids.seat("default", "dev");
  assert.equal(bound?.registeredBy, "declared");
  assert.equal(bound?.instance?.sessionId, "s-1");
  assert.equal(`1.${bound?.instance?.seq}`, instance);

  l.exited({ line: "default", seat: "dev", instance });
  afterBackoff(w, l);
  const resume = w.adapters.last();
  assert.equal(resume.resume, "s-1");
  const resumeCredential = resume.start.env["BATOLIN_CREDENTIAL"] ?? "";
  assert.notEqual(resumeCredential, credential);
  assert.ok(ids.verifyCredential(resumeCredential), "the resume's credential is valid");
  assert.ok(ids.verifyCredential(credential), "the session keeps its credential meanwhile");

  // The resume never answers; the next launch supersedes it, and its late started is refused.
  w.clock.advance(5_000);
  afterBackoff(w, l);
  assert.notEqual(w.adapters.last().launch, resume.launch);
  assert.equal(w.adapters.last().resume, null, "the resume that timed out is not tried again");
  assert.throws(() =>
    l.started({ launch: resume.launch, host: "claude-code", session_id: "s-1", pid: 1 }),
  );
});

// Fails if the local process does not run the launcher over its own files and store, or the
// launcher launches anything with no adapter online (until the adapters' side is wired in), or
// stopping the local process leaves the launcher running over a closed store.
test("the local process runs the launcher: with no adapter online, declared seats wait", async (t) => {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  writeConfig(sb.home, ONE);
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const noAdapter = { code: "no_adapter", kind: "claude-code" };
  assert.deepEqual(local.launcher?.reason("default", "dev"), noAdapter);
  assert.deepEqual(local.store?.launcher.active(), []);
  assert.equal(local.store?.identities.seat("default", "dev"), null, "no launch credential issued");
  // A new config.json is planned as soon as anything reads it, not at the next recheck.
  writeConfig(sb.home, { version: 1, seats: [seat("dev"), seat("ops")] });
  local.rules?.view("default");
  assert.deepEqual(local.launcher?.reason("default", "ops"), noAdapter);
  local.stop();
  local.launcher?.poke(); // after stop: does nothing, and does not touch the closed store
});

// Fails if the local process's launcher does not take its launch credentials from the store's
// identities, or its BATOLIN_SOCKET from the data directory: visible once an adapter is
// online, so checked here with one.
test("the local process's launcher issues credentials from the store's identities", async (t) => {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  writeConfig(sb.home, ONE);
  const adapters = new FakeAdapters();
  const local = inProcessWithStore(t, sb, (store) =>
    localParts(sb.paths, store, () => {}, adapters),
  );
  await local.start(identity(sb.home));
  const env = adapters.last().start.env;
  assert.equal(env["BATOLIN_SOCKET"], sb.paths.socket);
  assert.equal(
    local.store?.identities.verifyCredential(env["BATOLIN_CREDENTIAL"] ?? "")?.name,
    "dev",
  );
});

// Fails if the local process does not tell its launcher which variables a host's account is.
test("the local process's launcher: what the host's adapter declared is its account", async (t) => {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  const start = { ...seat("dev").start, env: { CLAUDE_CONFIG_DIR: "" } };
  writeConfig(sb.home, { version: 1, seats: [seat("dev", { start })] });
  const adapters = new FakeAdapters();
  const local = inProcessWithStore(t, sb, (store) => {
    store.recordAdapterDeclaration(claudeCode(null));
    return localParts(sb.paths, store, () => {}, adapters);
  });
  await local.start(identity(sb.home));
  assert.equal("CLAUDE_CONFIG_DIR" in adapters.last().start.env, false);
});

// Fails if seat stop stops an instance batolin did not start (a claimed one, 4.8).
test("seat stop does not stop a claimed instance", (t) => {
  const w = world(t, ONE);
  const l = w.launcher({ claimed: { current: () => "1.9" }, idle: { isIdle: () => true } });
  l.pauseSeat("default", "dev");
  assert.deepEqual(w.adapters.stops, []);
  assert.equal(w.store.launcher.seat("default", "dev").paused, true);
});

// Fails if the state object's launcher shows the current report instead of the failure while
// the seat is failed, or is not in the wire form.
test("view: the failure while failed, else the current report, in the wire form", (t) => {
  const w = world(t, ONE);
  w.adapters.up.clear();
  const l = w.launcher();
  assert.deepEqual(l.view("default", "dev"), { code: "no_adapter", kind: "claude-code" });
  w.store.launcher.updateSeat("default", "dev", {
    failed: { code: "too_many_restarts", restarts: 5, window_ms: BACKOFF.windowMs },
  });
  assert.deepEqual(l.view("default", "dev"), {
    code: "too_many_restarts",
    restarts: 5,
    window_ms: BACKOFF.windowMs,
  });
});

// Fails if a start that 4.10 counts as a wake is not charged (an always seat's first start, its
// restart, the start after seat clear), or one it does not count is (a start a person asked for
// with seat start, an on_message seat's: the message that woke it counts when it is delivered).
test("which starts are charged as wakes", (t) => {
  const w = world(t, ONE);
  const charged: string[] = [];
  const l = w.launcher({ usage: { chargeStart: (line, s) => charged.push(`${line}/${s}`) } });
  assert.deepEqual(charged, ["default/dev"], "the first start");
  const r = startLast(w, l);
  l.exited({ line: "default", seat: "dev", instance: r.instance });
  afterBackoff(w, l);
  l.poke();
  assert.equal(w.adapters.launches.length, 2);
  assert.deepEqual(charged, ["default/dev", "default/dev"], "a restart");
  const again = startLast(w, l, "s-2");
  l.pauseSeat("default", "dev");
  l.exited({ line: "default", seat: "dev", instance: again.instance });
  l.resumeSeat("default", "dev");
  assert.equal(w.adapters.launches.length, 3);
  assert.equal(charged.length, 2, "seat start: a person asked for it");
  crashLoop(w, l, 6);
  assert.equal(w.store.launcher.seat("default", "dev").failed?.code, "too_many_restarts");
  const before = charged.length;
  const launches = w.adapters.launches.length;
  l.clearSeat("default", "dev");
  assert.equal(w.adapters.launches.length, launches + 1, "started again");
  assert.equal(charged.length, before + 1, "after seat clear: an always seat's start");

  const m = world(t, { version: 1, seats: [seat("dev", { run: "on_message" })] });
  const onMessage: string[] = [];
  m.launcher({
    wake: { canWake: () => true },
    usage: { chargeStart: (line, s) => onMessage.push(`${line}/${s}`) },
  });
  assert.equal(m.adapters.launches.length, 1);
  assert.deepEqual(onMessage, [], "an on_message start");
});

// Fails if a seat start that starts nothing (the seat runs, or is failed) leaves the seat marked
// as asked for: a later, unrelated start would then not be counted.
test("a seat start that starts nothing leaves no mark", (t) => {
  const w = world(t, ONE);
  const charged: string[] = [];
  const l = w.launcher({ usage: { chargeStart: (line, s) => charged.push(`${line}/${s}`) } });
  const r = startLast(w, l);
  l.resumeSeat("default", "dev");
  assert.equal(w.adapters.launches.length, 1, "it runs: nothing to start");
  w.clock.advance(3 * 60 * 60_000);
  l.exited({ line: "default", seat: "dev", instance: r.instance });
  afterBackoff(w, l);
  l.poke();
  assert.equal(w.adapters.launches.length, 2);
  assert.deepEqual(charged, ["default/dev", "default/dev"], "the restart counts");

  // Failed: seat start starts nothing; the start after seat clear counts.
  crashLoop(w, l, 6);
  assert.equal(w.store.launcher.seat("default", "dev").failed?.code, "too_many_restarts");
  const launches = w.adapters.launches.length;
  l.resumeSeat("default", "dev");
  assert.equal(w.adapters.launches.length, launches, "failed: seat start starts nothing");
  const before = charged.length;
  l.clearSeat("default", "dev");
  assert.equal(w.adapters.launches.length, launches + 1);
  assert.equal(charged.length, before + 1, "the start after seat clear counts");
});

/** dev running, then stopped by a person and gone, its adapter offline: charged so far. */
function stoppedOffline(t: TestContext) {
  const w = world(t, ONE);
  const charged: string[] = [];
  const l = w.launcher({ usage: { chargeStart: (line, s) => charged.push(`${line}/${s}`) } });
  const r = startLast(w, l);
  l.pauseSeat("default", "dev");
  l.exited({ line: "default", seat: "dev", instance: r.instance });
  w.adapters.up.clear();
  return { w, l, charged };
}

// Fails if a seat start made while the adapter is offline is counted as a wake once the adapter
// comes online and the start goes out: it is still the start a person asked for (4.10).
test("seat start while the adapter is offline: the start once it is online is not counted", (t) => {
  const { w, l, charged } = stoppedOffline(t);
  l.resumeSeat("default", "dev");
  assert.equal(w.adapters.launches.length, 1, "no adapter: nothing sent");
  assert.equal(l.reason("default", "dev")?.code, "no_adapter");
  w.clock.advance(10 * 60_000);
  l.poke();
  w.adapters.up.add("claude-code");
  l.poke();
  assert.equal(w.adapters.launches.length, 2);
  assert.deepEqual(charged, ["default/dev"], "only the first start counted");
});

// Fails if the mark of a seat start that never went out outlives the seat being stopped again:
// a later, unrelated start (a restart) would then not be counted.
test("seat start offline, then seat stop: no mark is left for a later start", (t) => {
  const { w, l, charged } = stoppedOffline(t);
  l.resumeSeat("default", "dev");
  l.pauseSeat("default", "dev");
  w.adapters.up.add("claude-code");
  l.poke();
  assert.equal(w.adapters.launches.length, 1, "paused: nothing sent");
  l.resumeSeat("default", "dev");
  assert.equal(w.adapters.launches.length, 2);
  assert.deepEqual(charged, ["default/dev"], "the second seat start: not counted");
  const r = startLast(w, l, "s-2");
  l.exited({ line: "default", seat: "dev", instance: r.instance });
  afterBackoff(w, l);
  l.poke();
  assert.equal(w.adapters.launches.length, 3);
  assert.deepEqual(charged, ["default/dev", "default/dev"], "the restart counts");
});

// Fails if an instance of ours ended for a stale holder (4.14 `from` as of !245) is not waited
// for (the seat shows stopping_previous, no launch, no backoff), is not stopped at its next idle
// or, busy, once STALE_STOP_MAX_MS is up; or, once it has exited, the seat is not resumed in the
// same session.
test("a stale holder's instance: waited for, stopped (idle, or after 10 min), then resumed", (t) => {
  for (const busy of [false, true]) {
    const w = world(t, ONE);
    const l = w.launcher();
    startLast(w, l, "s-1");
    const instance = (w.store.launcher.active()[0] as { instance: string }).instance;
    let state: "idle" | "busy" = "busy";
    (w.adapters as unknown as { sessionState: () => string }).sessionState = () => state;
    l.detachStale("default", "dev", instance);
    assert.deepEqual(l.reason("default", "dev"), { code: "stopping_previous" });
    assert.equal(w.adapters.launches.length, 1, "not started meanwhile");
    assert.deepEqual(w.adapters.stops, [], "busy: not stopped yet");
    if (busy) {
      w.clock.advance(STALE_STOP_MAX_MS - 1000);
      assert.deepEqual(w.adapters.stops, [], "still busy, its wait not up");
      w.clock.advance(1000);
    } else {
      state = "idle";
      l.poke();
    }
    // (Read afresh: the assertions above narrowed its type to empty.)
    const stops: InstanceRef[] = w.adapters.stops;
    assert.deepEqual(
      stops.map((s) => s.instance),
      [instance],
      busy ? "busy, its wait up: stopped" : "idle: stopped",
    );
    assert.deepEqual(l.reason("default", "dev"), { code: "stopping_previous" });
    l.exited({ line: "default", seat: "dev", instance });
    assert.equal(w.adapters.launches.length, 2);
    assert.equal(w.adapters.last().resume, "s-1", "resumed in the same session");
    assert.ok(
      !w.events().some((e) => e.type === "degraded" || /backoff/.test(e.reason ?? "")),
      "no backoff for the wait",
    );
  }
});

// Fails if a launch the adapter reports failed with code host_untrusted (4.14 as of !265) does
// not fail the seat with that code and its directory, or counts towards the backoff (started
// again later), or seat clear does not start it again; or an unknown code is not an ordinary
// failure (in backoff, not failed).
test("adapter.failed with code host_untrusted: failed with the directory; clear starts it", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  const ev = w.adapters.last();
  l.failed({ launch: ev.launch, reason: "not trusted", code: "host_untrusted" });
  assert.deepEqual(w.store.launcher.seat("default", "dev").failed, {
    code: "host_untrusted",
    cwd: ev.start.cwd,
  });
  assert.match(
    w.events().find((e) => e.type === "failed")?.reason ?? "",
    new RegExp(`has not been trusted in ${ev.start.cwd}`),
  );
  const launched = w.adapters.launches.length;
  w.clock.advance(60 * 60_000);
  l.poke();
  assert.equal(w.adapters.launches.length, launched, "not retried with the backoff");
  l.clearSeat("default", "dev");
  assert.equal(w.adapters.launches.length, launched + 1, "started again after seat clear");

  const other = world(t, ONE);
  const m = other.launcher();
  m.failed({ launch: other.adapters.last().launch, reason: "x", code: "some_new_code" });
  assert.equal(other.store.launcher.seat("default", "dev").failed, null);
  assert.equal(m.reason("default", "dev")?.code, "backoff");
});

// Fails if stopAll (local.stop with instances, 4.14) leaves the launcher planning (a stopped
// always seat started again), does not ask a started instance to stop, records its exit as
// abnormal (the next local process would then back off before bringing the seat up), or does
// not stop a launch still pending once it starts.
test("stopAll: planning stops; stops recorded as batolin's; a pending launch stopped once started", (t) => {
  const w = world(t, { version: 1, seats: [seat("dev"), seat("qa")] });
  const l = w.launcher();
  const devLaunch = w.adapters.launches.find((e) => e.seat === "dev") as LaunchEvent;
  const qaLaunch = w.adapters.launches.find((e) => e.seat === "qa") as LaunchEvent;
  const { instance } = l.started({
    launch: devLaunch.launch,
    host: "claude-code",
    session_id: "s-dev",
    pid: 4242,
  });
  const all = l.stopAll();
  assert.deepEqual(all.map((a) => [a.seat, a.instance, a.online]).sort(), [
    ["dev", instance, true],
    ["qa", null, true],
  ]);
  assert.deepEqual(w.adapters.stops, [{ line: "default", seat: "dev", instance }]);
  // qa starts after: asked to stop at once.
  const qa = l.started({
    launch: qaLaunch.launch,
    host: "claude-code",
    session_id: "s-qa",
    pid: 4343,
  });
  assert.deepEqual(w.adapters.stops.at(-1), { line: "default", seat: "qa", instance: qa.instance });
  l.exited({ line: "default", seat: "dev", instance });
  assert.match(w.events().at(-1)?.reason ?? "", /stopped by batolin/);
  assert.deepEqual(w.store.launcher.seat("default", "dev").lastExit?.abnormal, false);
  assert.deepEqual(
    l.running([devLaunch.launch, qaLaunch.launch]).map((r) => r.seat),
    ["qa"],
  );
  // Nothing is launched again by this launcher, however long.
  const before = w.adapters.launches.length;
  w.clock.advance(10 * 60_000);
  assert.equal(w.adapters.launches.length, before);
  // The next local process brings dev up again, as after any exit batolin made (the time above
  // is past the short backoff any restart has, 4.8).
  const next = w.launcher();
  assert.ok(w.adapters.launches.length > before, "dev launched again by the next one");
  assert.equal(next.reason("default", "dev")?.code === "backoff", false);
});

// Fails if a launch stopAll is stopping that then fails is recorded as an abnormal exit (a
// transient seat would be restarted, an on_message one woken as a restart).
test("stopAll: a launch that fails meanwhile is no abnormal exit", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  const pending = w.adapters.last().launch;
  l.stopAll();
  l.failed({ launch: pending, reason: "could not start" });
  assert.equal(w.store.launcher.seat("default", "dev").lastExit?.abnormal, false);
});

// Fails if stopAll marks a launch whose adapter is offline (the next local process would then
// stop a session the person may be busy in), or does not take back the mark of one that did not
// stop in time, or takes back a mark set before stopAll.
test("stopAll: offline not marked; unstopped unmarked; an earlier mark kept", (t) => {
  const w = world(t, { version: 1, seats: [seat("dev"), seat("qa")] });
  const l = w.launcher();
  const dev = w.adapters.launches.find((e) => e.seat === "dev") as LaunchEvent;
  const qa = w.adapters.launches.find((e) => e.seat === "qa") as LaunchEvent;
  l.started({ launch: dev.launch, host: "claude-code", session_id: "s-dev", pid: 1 });
  l.started({ launch: qa.launch, host: "claude-code", session_id: "s-qa", pid: 2 });
  // qa is being stopped by the launcher already (as after a rebind).
  w.store.launcher.markStopping(qa.launch);
  w.adapters.up.delete("claude-code");
  const all = l.stopAll();
  assert.deepEqual(
    all.map((a) => a.online),
    [false, false],
  );
  assert.equal(w.adapters.stops.length, 0, "nothing pushed to an offline adapter");
  assert.equal(w.store.launcher.launch(dev.launch)?.stoppedByUs, false, "offline: not marked");
  l.unmarkUnstopped([dev.launch, qa.launch]);
  assert.equal(w.store.launcher.launch(qa.launch)?.stoppedByUs, true, "an earlier mark kept");
  // The next local process, its adapter back: dev is not stopped for the person.
  w.adapters.up.add("claude-code");
  w.launcher();
  assert.ok(!w.adapters.stops.some((s) => s.seat === "dev"), "dev left running");
});

// Fails if a launch stopAll marked that did not stop in time keeps its mark (the next local
// process would stop it).
test("stopAll: one that did not stop in time is unmarked", (t) => {
  const w = world(t, ONE);
  const l = w.launcher();
  const dev = w.adapters.last().launch;
  l.started({ launch: dev, host: "claude-code", session_id: "s-dev", pid: 1 });
  l.stopAll();
  assert.equal(w.store.launcher.launch(dev)?.stoppedByUs, true);
  l.unmarkUnstopped([dev]);
  assert.equal(w.store.launcher.launch(dev)?.stoppedByUs, false);
  const stops = w.adapters.stops.length;
  w.launcher();
  assert.equal(w.adapters.stops.length, stops, "not stopped by the next one");
});

// Fails if a run: always seat is started while the data directory has the disabled mark (4.13
// uninstall: a local process doctor or a hook brought up must not bring back what uninstall
// stopped), or is not started once the mark is gone.
test("disabled: nothing started; started once the mark is gone", (t) => {
  const w = world(t, ONE);
  let disabled = true;
  const l = w.launcher({ disabled: () => disabled });
  assert.equal(w.adapters.launches.length, 0);
  l.poke();
  assert.equal(w.adapters.launches.length, 0, "not on a later plan either");
  disabled = false;
  l.poke();
  assert.equal(w.adapters.launches.length, 1);
});

describe("a line being removed (4.13)", () => {
  const TWO = { version: 1, seats: [seat("dev", { line: "old" }), seat("dev")] };

  // Fails if a seat declared on it is started, at once or later, or another line's is not.
  it("nothing is started on it", (t) => {
    const w = world(t, TWO);
    const l = w.launcher({ closed: (line) => line === "old" });
    l.poke();
    w.clock.advance(60 * 60_000);
    assert.deepEqual([...new Set(w.adapters.launches.map((e) => e.line))], ["default"]);
  });

  // Fails if its instance is not asked to stop, one still starting is not once it has, any is
  // asked twice, one of another line is asked, or one that has stopped is still counted.
  it("ours on it are stopped, nobody else's", (t) => {
    const w = world(t, TWO);
    let closed = false;
    const l = w.launcher({ closed: (line) => closed && line === "old" });
    const of = (line: string) => w.adapters.launches.find((e) => e.line === line) as LaunchEvent;
    l.started({ launch: of("default").launch, session_id: "s-default" } as never);
    closed = true;
    assert.equal(l.stopLine("old"), 1, "still starting: counted, nothing to stop yet");
    assert.deepEqual(w.adapters.stops, []);
    const { instance } = l.started({ launch: of("old").launch, session_id: "s-old" } as never);
    // Not asked for again: it is stopped because it was asked while it started.
    l.poke();
    assert.deepEqual(w.adapters.stops, [{ line: "old", seat: "dev", instance }]);
    assert.equal(l.stopLine("old"), 1);
    l.exited({ line: "old", seat: "dev", instance });
    assert.equal(l.stopLine("old"), 0);
    w.clock.advance(60 * 60_000);
    assert.equal(
      w.adapters.launches.filter((e) => e.line === "old").length,
      1,
      "not started again",
    );
    assert.equal(w.adapters.stops.length, 1);
  });
});

describe("a launch that failed: start_failed (4.14 launcher)", () => {
  const TEMPORARY = { version: 1, seats: [seat("dev", { restart: "temporary" })] };

  // Fails if a temporary seat whose launch failed is not failed with start_failed (the adapter's
  // code, the time, retry none, its account cleaned and cut to 256 characters), is tried again by
  // itself, or seat clear does not clear it and start it again.
  it("restart temporary: failed, retry none; not tried again; seat clear", (t) => {
    const w = world(t, TEMPORARY);
    const l = w.launcher();
    const ev = w.adapters.last();
    const at = w.clock.now;
    l.failed({
      launch: ev.launch,
      reason: `no such binary\u001b[31m${"x".repeat(400)}`,
      code: "spawn_failed",
    });
    l.poke();
    const view = l.view("default", "dev");
    assert.deepEqual(view, {
      code: "start_failed",
      at: new Date(at).toISOString(),
      reason: "spawn_failed",
      retry: "none",
      message: `no such binary[31m${"x".repeat(400)}`.slice(0, 256),
    });
    assert.equal(w.store.launcher.seat("default", "dev").failed?.code, "start_failed");
    const launched = w.adapters.launches.length;
    w.clock.advance(60 * 60_000);
    l.poke();
    assert.equal(w.adapters.launches.length, launched, "not tried again by itself");
    l.clearSeat("default", "dev");
    assert.equal(w.adapters.launches.length, launched + 1, "started again after seat clear");
    assert.equal(w.store.launcher.seat("default", "dev").startFailed, null);
    assert.equal(l.view("default", "dev"), null);
  });

  // Fails if an on_message seat whose launch failed, with no message to wake it now, says
  // waiting_for_message (read as "not woken yet") instead of start_failed with retry on_message,
  // is marked failed, or keeps saying so once a launch of it starts.
  it("run on_message: stopped with start_failed, retry on_message; cleared once one starts", (t) => {
    const w = world(t, { version: 1, seats: [seat("dev", { run: "on_message" })] });
    let wake = true;
    const l = w.launcher({ wake: { canWake: () => wake } });
    l.failed({ launch: w.adapters.last().launch, reason: "the host refused", code: "refused" });
    wake = false;
    l.poke();
    assert.equal(w.store.launcher.seat("default", "dev").failed, null, "not failed");
    const v = l.view("default", "dev") as { code: string; retry?: string; reason?: string };
    assert.equal(v.code, "start_failed");
    assert.equal(v.retry, "on_message");
    assert.equal(v.reason, "refused");
    wake = true;
    w.clock.advance(BACKOFF.maxMs);
    l.poke();
    assert.ok(w.adapters.launches.length >= 2, "tried again on a message");
    startLast(w, l);
    assert.equal(w.store.launcher.seat("default", "dev").startFailed, null);
    assert.notEqual(l.view("default", "dev")?.code, "start_failed");
  });

  // Fails if a launch that timed out is not a start failure with the launcher's own code
  // launch_timeout (an agent goes by the code; null would say nothing).
  it("timed out: launch_timeout", (t) => {
    const w = world(t, { ...TEMPORARY, launcher: { launch_timeout_seconds: 5 } });
    const l = w.launcher();
    w.clock.advance(5_000);
    l.poke();
    const v = l.view("default", "dev") as { code: string; reason?: string; message?: string };
    assert.equal(v.code, "start_failed");
    assert.equal(v.reason, "launch_timeout");
    assert.equal(v.message, "the launch timed out");
  });

  // Fails if a launch cut short by its adapter going away counts as a start failure: it is tried
  // again once an adapter is back.
  it("the adapter gone: no start failure", (t) => {
    const w = world(t, TEMPORARY);
    const l = w.launcher();
    l.adapterGone("claude-code");
    assert.equal(w.store.launcher.seat("default", "dev").startFailed, null);
    assert.notEqual(l.view("default", "dev")?.code, "start_failed");
  });

  // Fails if an always seat that restarts after a failure (permanent) shows start_failed
  // instead of its backoff: the launcher does try it again.
  it("restart permanent: in backoff, as before", (t) => {
    const w = world(t, ONE);
    const l = w.launcher();
    l.failed({ launch: w.adapters.last().launch, reason: "x", code: "spawn_failed" });
    assert.equal(l.view("default", "dev")?.code, "backoff");
    assert.equal(w.store.launcher.seat("default", "dev").failed, null);
  });
});

describe("a seat whose sandbox could write batolin's own (4.8)", () => {
  const COVERS = "give it another working directory";
  /** Refuses what is started in /home/test. */
  const covers: LauncherOptions["covers"] = (_kind, start) =>
    start.cwd === "/home/test" ? COVERS : null;
  const inHome = (over: Record<string, unknown> = {}) =>
    seat("dev", { start: { argv: ["claude"], cwd: "/home/test", prompt: "p" }, ...over });

  // Fails if one is launched, its state does not say why at once (also one that waits for a
  // message), what it says changes with every plan, or another working directory is not enough.
  it("not launched, said why, and started once it is elsewhere", (t) => {
    for (const run of ["always", "on_message"]) {
      const w = world(t, { version: 1, seats: [inHome({ run })] });
      const l = w.launcher({ covers });
      const said = l.view("default", "dev");
      assert.deepEqual(
        { ...said, at: "" },
        {
          code: "start_failed",
          at: "",
          reason: "sandbox_covers_batolin",
          retry: "none",
          message: COVERS,
        },
        run,
      );
      w.clock.advance(120_000);
      l.poke();
      assert.deepEqual(l.view("default", "dev"), said, "since the same moment");
      assert.equal(w.adapters.launches.length, 0);
    }
    const w = world(t, { version: 1, seats: [inHome()] });
    const l = w.launcher({ covers });
    writeConfig(w.dir, ONE);
    w.clock.advance(120_000);
    l.poke();
    assert.equal(w.adapters.launches.length, 1);
    assert.equal(w.adapters.last().start.cwd, "/srv/app");
    assert.notEqual(l.view("default", "dev")?.code, "start_failed");
  });

  // Fails if a wildcard seat's are not judged.
  it("one a wildcard seat makes", (t) => {
    const w = world(t, {
      version: 1,
      seats: [{ ...inHome({ run: "on_message" }), name: { prefix: "wk-" } }],
    });
    const asked: string[] = [];
    w.launcher({
      covers: (kind, start) => {
        asked.push(`${kind} ${start.cwd}`);
        return covers(kind, start);
      },
      wake: { waiting: () => ["wk-1"], wants: () => true } as never,
    });
    assert.equal(w.adapters.launches.length, 0);
  });

  // Fails if one running since before this rule goes on, or is cut in the middle of its work.
  it("one running already: ended once idle", (t) => {
    const w = world(t, { version: 1, seats: [inHome()] });
    const idle = { isIdle: () => false };
    const first = w.launcher({ idle });
    startLast(w, first);
    first.stop();
    const l = w.launcher({ covers, idle });
    l.poke();
    assert.equal(w.adapters.stops.length, 0, "working");
    assert.equal(l.view("default", "dev")?.code, "stop_when_idle");
    idle.isIdle = () => true;
    l.poke();
    assert.equal(w.adapters.stops.length, 1);
  });

  // Fails if one a person never has started by batolin is told off.
  it("a manual one is left alone", (t) => {
    const w = world(t, { version: 1, seats: [inHome({ run: "manual" })] });
    assert.equal(w.launcher({ covers }).view("default", "dev"), null);
  });
});

describe("a seat's start.env after a restart of the local process (4.11)", () => {
  const KEY = "made-up-key-0123456789";
  const withEnv = (env: Record<string, string> | null) => ({
    version: 1,
    seats:
      env === null
        ? []
        : [seat("dev", { run: "on_message", start: { ...seat("dev").start, env } })],
  });
  /** A seat of a per_batch host started with a key, and then a local process begun anew. */
  function restarted(t: TestContext, now: unknown, idle = () => true) {
    const w = world(t, withEnv({ A_KEY: KEY, CODEX_HOME: "/c" }));
    const over: Partial<LauncherOptions> = {
      perBatch: () => true,
      ...{ idle: { isIdle: idle }, wake: { canWake: () => true } },
    };
    const before = w.launcher(over);
    const { instance } = startLast(w, before) as { instance: string };
    const env = () => before.perBatchLaunch("default", "dev", instance)?.start.env;
    assert.deepEqual([env()?.["A_KEY"], env()?.["CODEX_HOME"]], [KEY, "/c"]);
    before.stop();
    writeConfig(w.dir, now);
    // A process of its own: nothing of the configuration before is known to it.
    const { config } = openFileStores(
      w.dir,
      w.store,
      () => {},
      () => new Date(w.clock.now),
    );
    const told: string[] = [];
    const instancesAnew = (kind: string) => told.push(kind);
    const l = w.launcher({
      ...over,
      config,
      adapters: Object.assign(w.adapters, { instancesAnew }),
    });
    const released: string[] = [];
    l.released = (line, name) => released.push(`${line}:${name}`);
    const later = () => l.perBatchLaunch("default", "dev", instance);
    /** Another configuration, taken up. */
    const write = (doc: unknown) => {
      writeConfig(w.dir, doc);
      w.clock.advance(60_000);
      l.poke();
    };
    return { w, l, instance, later, write, told, released };
  }

  // Fails if a value is kept in the store, or a seat whose start did not change is given another
  // environment, is stopped, or waits.
  it("not changed: the same environment, taken from what is declared", (t) => {
    const { w, l, later } = restarted(t, withEnv({ CODEX_HOME: "/c", A_KEY: KEY }));
    const row = JSON.stringify([
      w.store.launcher.active(),
      w.store.launcher.seat("default", "dev"),
    ]);
    assert.ok(!row.includes(KEY) && row.includes("/c"));
    assert.deepEqual([later()?.start.env["A_KEY"], later()?.start.env["CODEX_HOME"]], [KEY, "/c"]);
    assert.deepEqual([l.holds("default", "dev"), w.adapters.stops], [false, []]);
  });

  // Fails if its conversation goes on with another value, or with none; if a message is handed over
  // meanwhile; or if the new one is a restart, or goes on in the old session.
  for (const [what, env] of [
    ["changed", { A_KEY: "another", CODEX_HOME: "/c" }],
    ["gone from start.env", { CODEX_HOME: "/c" }],
  ] as [string, Record<string, string>][])
    it(`a value ${what}: it ends, and the next one begins anew`, (t) => {
      const { w, l, instance, later } = restarted(t, withEnv(env));
      assert.equal(later(), null);
      assert.equal(l.holds("default", "dev"), true);
      assert.deepEqual(
        w.adapters.stops.map((s) => s.instance),
        [instance],
      );
      l.exited({ line: "default", seat: "dev", instance });
      w.clock.advance(1);
      l.poke();
      assert.equal(w.adapters.launches.length, 2, "at once: no backoff");
      assert.equal(w.adapters.last().resume, null);
      assert.equal(w.adapters.last().start.env["A_KEY"], env["A_KEY"]);
      assert.deepEqual(w.store.launcher.restarts("default", "dev", w.clock.now), []);
    });

  // Fails if a turn that runs is cut off for a value that changed.
  it("a value changed while a turn runs: ended once it is idle", (t) => {
    let idle = false;
    const env = { A_KEY: "another", CODEX_HOME: "/c" };
    const { w, l, instance } = restarted(t, withEnv(env), () => idle);
    assert.equal(w.adapters.stops.length, 0);
    assert.equal(l.reason("default", "dev")?.code, "start_changed");
    assert.equal(l.holds("default", "dev"), true, "nothing more is handed over");
    idle = true;
    l.poke();
    assert.deepEqual(
      w.adapters.stops.map((s) => s.instance),
      [instance],
    );
  });

  // Fails if a seat is stopped, or its messages handed over, only because what it is started with is
  // not to be seen at the moment; or if nobody is told once it is.
  for (const [what, doc] of [
    ["config.json is not valid", "{"],
    ["the seat is not in config.json", withEnv(null)],
  ] as [string, unknown][])
    it(`${what}: what comes waits, and goes on after`, (t) => {
      const { w, l, later, write, told, released } = restarted(t, doc);
      if (doc !== "{") {
        // No longer declared: stopped by the rule for that, once idle; here it is not over yet.
        assert.equal(w.adapters.stops.length, 1);
      } else assert.deepEqual(w.adapters.stops, []);
      assert.equal(later(), null);
      assert.equal(l.holds("default", "dev"), true);
      assert.deepEqual([told, released], [[], []]);
      write(withEnv({ A_KEY: KEY, CODEX_HOME: "/c" }));
      assert.equal(l.holds("default", "dev"), false);
      assert.deepEqual([told, released], [["claude-code"], ["default:dev"]]);
      assert.equal(later()?.start.env["A_KEY"], KEY);
      l.poke();
      assert.equal(told.length, 1, "once");
    });

  // Fails if a host whose session runs on by itself is stopped for values nothing needs any more.
  it("a host that is not per_batch: left as it is", (t) => {
    const w = world(t, ONE);
    startLast(w, w.launcher());
    writeConfig(w.dir, {
      version: 1,
      seats: [seat("dev", { start: { argv: ["claude"], cwd: "/x" } })],
    });
    w.clock.advance(60_000);
    const l = w.launcher({ perBatch: () => false, idle: { isIdle: () => true } });
    assert.deepEqual([l.holds("default", "dev"), w.adapters.stops], [false, []]);
  });
});
