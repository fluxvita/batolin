import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import type { Socket } from "node:net";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { BuiltinAdapters, type BuiltinChild } from "../src/local/builtin-adapters.ts";
import type { HostSession, HostSessions } from "../src/local/host-sessions.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { runPs } from "../src/local/ps.ts";
import {
  identity,
  inProcessWithStore,
  RawConn,
  Sandbox,
  socketPair,
  testDeclaration,
  until,
  writeFileSync,
} from "./helpers.ts";

// The adapters that come with batolin as the local process wires them (4.13 "自带适配器的拉起"):
// started with it; the builtin one is the connection it inherited, never one from the endpoint
// (whatever pid that hello gives); shown in local.status; stopped with it, in 4.13's order.

const CHILD_PID = 4242;
const EUID = process.geteuid?.() ?? 0;

/** A started adapter: a fake process whose inherited connection is one end of a socket pair. */
class FakeChild implements BuiltinChild {
  readonly pid = CHILD_PID;
  readonly signals: string[] = [];
  readonly connection: Socket;
  /** What happened, in order: the signals, and whether the adapter's side was still open. */
  readonly events: string[];
  private fn: ((code: number | null, signal: NodeJS.Signals | null) => void) | null = null;
  constructor(connection: Socket, events: string[]) {
    this.connection = connection;
    this.events = events;
  }
  kill(signal: NodeJS.Signals): boolean {
    this.signals.push(signal);
    this.events.push(`${signal} (connection ${this.connection.destroyed ? "closed" : "open"})`);
    // Exits on the signal, as the adapter does on SIGTERM.
    queueMicrotask(() => this.fn?.(null, signal));
    return true;
  }
  onExit(fn: (code: number | null, signal: NodeJS.Signals | null) => void): void {
    this.fn = fn;
  }
  exit(code: number): void {
    this.fn?.(code, null);
  }
}

/** pid ppid uid lstart: 300 inside the host session process 200; adapters outside any. */
const TABLE = ["300 200", "200 100", "100 1", `${CHILD_PID} 1`, "5151 1"]
  .map((l) => `${l} ${EUID} Mon Dec  7 12:00:00 2026`)
  .join("\n");
const SESSION = {
  host: "claude-code",
  sessionId: "37e39487-0594-427d-901d-fde89620dd6d",
  pid: 200,
  claimed: null,
} as unknown as HostSession;
const HOSTS: HostSessions = {
  byPid: (pid) => (pid === 200 ? SESSION : null),
  bySessionId: () => null,
};

async function serve(
  t: TestContext,
  config: Record<string, unknown>,
  requests: [string, () => unknown][] = [],
  snapshots = new ProcessSnapshots({ read: async () => TABLE }),
  available = true,
) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  writeFileSync(join(sb.home, "config.json"), JSON.stringify(config), { mode: 0o600 });
  // One inherited connection per start: [the local process's end, the adapter's end].
  const pairs = [await socketPair(t), await socketPair(t)];
  const children: FakeChild[] = [];
  const events: string[] = [];
  const flags = { external: false, available: true };
  let adopt: (host: string, s: Socket) => void = () => {};
  const local = inProcessWithStore(t, sb, (store) => {
    const parts = localParts(sb.paths, store, () => {});
    const builtin = new BuiltinAdapters({
      hosts: ["claude-code"],
      enabled: (host) => parts.config.view().config?.adapters.get(host)?.builtin ?? true,
      available: () => flags.available,
      externalConnected: () => flags.external,
      start: () => {
        const [far] = pairs[children.length] as [Socket, Socket];
        const c = new FakeChild(far, events);
        children.push(c);
        return c;
      },
      adopt: (host, s) => adopt(host, s),
      backoff: { initialMs: 1_000, factor: 2, maxMs: 60_000, stableMs: 60_000 },
      stopGraceMs: 5_000,
      timers: {
        set: (fn, ms) => setTimeout(fn, ms).unref(),
        clear: (h) => clearTimeout(h as never),
      },
      now: Date.now,
      log: () => {},
    });
    return {
      ...parts,
      builtin,
      snapshots,
      hostSessions: HOSTS,
      requests,
    };
  });
  adopt = (host, s) => local.adoptBuiltin(host, s);
  flags.available = available;
  await local.start(identity(sb.home));
  const conns: RawConn[] = [];
  t.after(() => {
    for (const c of conns) c.close();
  });
  const hello = (conn: RawConn, pid: number) =>
    conn.helloReply({
      client: { kind: "adapter", version: "9.9" },
      pid,
      adapter: testDeclaration("claude-code"),
    });
  /** The adapter's end of the n-th inherited connection. */
  const inherited = (n: number) => {
    const conn = RawConn.wrap((pairs[n] as [Socket, Socket])[1]);
    conns.push(conn);
    return conn;
  };
  /** A connection that came in on the endpoint. */
  const endpoint = async () => {
    const conn = await sb.raw();
    conns.push(conn);
    return conn;
  };
  const status = async () => {
    const op = await endpoint();
    await op.hello();
    return (await op.request("local.status", {}))["result"] as Record<string, unknown>;
  };
  const online = async () =>
    ((await status())["adapters"] as Record<string, unknown>[]).map((a) => [
      a["host"],
      a["builtin"],
    ]);
  const builtinStates = async () =>
    ((await status())["builtin_adapters"] as Record<string, unknown>[]).map((a) => [
      a["host"],
      a["state"],
    ]);
  return { sb, local, children, events, flags, hello, inherited, endpoint, online, builtinStates };
}

const code = (reply: Record<string, unknown>) =>
  (reply["error"] as Record<string, unknown> | undefined)?.["code"];

// Fails if the adapter is not started with the local process, or its inherited connection is
// not taken for the builtin adapter, or is walked up for a host session (its hello's pid is
// inside one here and it is still let in), or local.status does not say so.
test("the inherited connection is the builtin adapter, not walked up for a session", async (t) => {
  const s = await serve(t, { version: 1 });
  assert.equal(s.children.length, 1, "started with the local process");
  assert.deepEqual(await s.builtinStates(), [["claude-code", "starting"]]);
  const own = s.inherited(0);
  const r = await s.hello(own, 300);
  assert.equal(r["ok"], true, JSON.stringify(r));
  assert.equal((r["caller"] as Record<string, unknown>)["kind"], "adapter");
  const attached = await own.request("adapter.attach");
  assert.equal(attached["ok"], true, JSON.stringify(attached));
  assert.deepEqual(await s.online(), [["claude-code", true]]);
  assert.deepEqual(await s.builtinStates(), [["claude-code", "running"]]);
});

// Fails if an adapter connection from the endpoint whose hello gives the builtin child's pid is
// taken for the builtin adapter (the way to pass for it), or skips the session check.
test("from the endpoint with the child's pid: not the builtin one; sessions checked", async (t) => {
  const s = await serve(t, { version: 1 });
  const posing = await s.hello(await s.endpoint(), CHILD_PID);
  assert.equal(code(posing), "taken", JSON.stringify(posing));
  // Inside a host session: refused for that, as any adapter from the endpoint is.
  const inside = await s.hello(await s.endpoint(), 300);
  assert.equal(code(inside), "not_allowed", JSON.stringify(inside));
  // The real one still gets in afterwards.
  assert.equal((await s.hello(s.inherited(0), CHILD_PID))["ok"], true);
});

// Fails if a program that says nothing true of where it comes from is let in as an adapter: a
// session could be one that way, which no session may (4.2, 4.14).
test("an adapter from the endpoint without a pid that checks out: not_allowed", async (t) => {
  const s = await serve(t, { version: 1, adapters: { "claude-code": { builtin: false } } });
  const gone = await s.hello(await s.endpoint(), 9999);
  assert.equal(code(gone), "not_allowed", JSON.stringify(gone));
  const none = await (await s.endpoint()).helloReply({
    client: { kind: "adapter", version: "9.9" },
    pid: undefined,
    adapter: testDeclaration("claude-code"),
  });
  assert.equal(code(none), "not_allowed", JSON.stringify(none));
  assert.match(JSON.stringify(none), /gives its own process id as pid in hello/);
  assert.equal((await s.hello(await s.endpoint(), 5151))["ok"], true, "one that does");
});

// Fails if a session gets in as an adapter by making the process table unreadable: a few processes
// with long command lines take ps's output past its limit. The builtin one still gets in.
test("a process table too large to read: no adapter from the endpoint", async (t) => {
  const paths = [process.execPath];
  const large = () =>
    runPs(
      ["-e", 'process.stdout.write("x".repeat(100000))'],
      { timeout: 10_000, maxBuffer: 1_000 },
      paths,
    );
  await assert.rejects(large(), /ps gave more than/, "as a table past the limit fails");
  const snapshots = new ProcessSnapshots({ read: large });
  const off = { version: 1, adapters: { "claude-code": { builtin: false } } };
  const s = await serve(t, off, [], snapshots);
  const posing = await s.hello(await s.endpoint(), 9999);
  assert.equal(code(posing), "not_allowed", JSON.stringify(posing));
  assert.match(JSON.stringify(posing), /processes cannot be read/);
  const on = await serve(t, { version: 1 }, [], snapshots);
  assert.equal((await on.hello(on.inherited(0), CHILD_PID))["ok"], true, "the inherited one");
});

// Fails if builtin false still starts the adapter, or refuses an external one, or local.status
// calls the external one builtin.
test("builtin false: nothing started; an external adapter connects, not builtin", async (t) => {
  const s = await serve(t, { version: 1, adapters: { "claude-code": { builtin: false } } });
  assert.equal(s.children.length, 0);
  const other = await s.endpoint();
  const r = await s.hello(other, 5151);
  assert.equal(r["ok"], true, JSON.stringify(r));
  assert.equal((await other.request("adapter.attach"))["ok"], true);
  assert.deepEqual(await s.online(), [["claude-code", false]]);
  assert.deepEqual(await s.builtinStates(), [["claude-code", "disabled"]]);
});

// Fails if the builtin adapter is not started once an external adapter, still connected when
// builtin became true, goes away (the local process tells the supervisor when it closes).
test("builtin false → true: started once the external adapter's connection closes", async (t) => {
  const s = await serve(t, { version: 1, adapters: { "claude-code": { builtin: false } } });
  const other = await s.endpoint();
  assert.equal((await s.hello(other, 5151))["ok"], true);
  writeFileSync(
    join(s.sb.home, "config.json"),
    JSON.stringify({ version: 1, adapters: { "claude-code": { builtin: true } } }),
    { mode: 0o600 },
  );
  s.flags.external = true;
  assert.equal(s.children.length, 0, "not while it is connected");
  s.flags.external = false;
  other.close();
  await until(() => s.children.length === 1, 5_000);
});

// Fails if local stop does not stop the builtin adapter while its connection is still up
// (4.13: the streams end, then SIGTERM, then the connections and the endpoint close), or the
// endpoint is gone before the adapter was stopped.
test("local stop: SIGTERM while the adapter's connection is up, endpoint closed after", async (t) => {
  const s = await serve(t, { version: 1 });
  const own = s.inherited(0);
  assert.equal((await s.hello(own, CHILD_PID))["ok"], true);
  assert.equal((await own.request("adapter.attach"))["ok"], true);
  let socketAtKill: boolean | null = null;
  const child = s.children[0] as FakeChild;
  const kill = child.kill.bind(child);
  child.kill = (signal) => {
    socketAtKill ??= existsSync(s.sb.paths.socket);
    return kill(signal);
  };
  await s.local.shutdown();
  assert.deepEqual(s.events, ["SIGTERM (connection open)"]);
  assert.equal(socketAtKill, true, "the endpoint is still there when the adapter is stopped");
  assert.equal(existsSync(s.sb.paths.socket), false, "closed afterwards");
});

// Fails if a backoff that falls due while the local process is stopping (a request still in
// flight holds the stop up past it) starts an adapter: nothing builtin starts once stopping.
test("local stop: a backoff due meanwhile starts nothing", async (t) => {
  // Held until after the backoff falls due while shutdown() is waiting on this request.
  let entered = false;
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const s = await serve(t, { version: 1 }, [
    [
      "test.slow",
      async () => {
        entered = true;
        await gate;
        return {};
      },
    ],
  ]);
  const op = await s.endpoint();
  await op.hello();
  (s.children[0] as FakeChild).exit(1);
  assert.deepEqual(await s.builtinStates(), [["claude-code", "backoff"]]);
  const slow = op.request("test.slow", {});
  await until(() => entered);
  const stopping = s.local.shutdown();
  await new Promise((r) => setTimeout(r, 1_100));
  release();
  await stopping;
  await slow.catch(() => {});
  assert.equal(s.children.length, 1, "not started again while stopping");
});

// Fails if a host found since this process began (batolin start records it) is still said to be
// missing, its sessions unseen until the next check: the first start then warned of it (#899).
test("local.status: a host's command found since has its adapter started at once", async (t) => {
  const s = await serve(t, { version: 1 }, [], undefined, false);
  assert.deepEqual(await s.builtinStates(), [["claude-code", "unavailable"]]);
  assert.equal(s.children.length, 0);
  s.flags.available = true;
  assert.deepEqual(await s.builtinStates(), [["claude-code", "starting"]]);
  assert.equal(s.children.length, 1);
});
