// The adapter's main loop, driven by an in-memory stand-in of the local process (FakeLink) and a
// fake host (FakeHost) that plays `claude agents --json`, `claude --bg` and `claude stop`, with a
// session list per configuration directory. No real Claude Code runs here.

import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  type AdapterOptions,
  ClaudeCodeAdapter,
  MAX_WAITING_FOR_BYTES,
  RAW_LIST_LOG_CHARS,
} from "../src/adapters/claude-code/adapter.ts";
import { Limiter } from "../src/adapters/claude-code/host.ts";
import type { InboxResult, WriteInboxOptions } from "../src/adapters/claude-code/inbox.ts";
import type { HostCommand } from "../src/adapters/claude-code/launch.ts";
import {
  type AdapterEvent,
  type AdapterHello,
  type AdapterLink,
  type Host,
  RequestError,
} from "../src/adapters/claude-code/link.ts";
import type { HostSession } from "../src/adapters/claude-code/sessions.ts";
import type { InstanceRef, LaunchEvent } from "../src/adapters/claude-code/types.ts";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function until(pred: () => boolean, ms = 1000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await sleep(1);
  }
}

type Responder = (params: Record<string, unknown>) => unknown;

class FakeLink implements AdapterLink {
  readonly requests: { op: string; params: Record<string, unknown> }[] = [];
  readonly responders = new Map<string, Responder>();
  attachError: Error | null = null;
  closeCount = 0;
  private handler: ((e: AdapterEvent) => Promise<void>) | null = null;
  private resolveClosed: () => void = () => {};
  readonly closed = new Promise<void>((r) => {
    this.resolveClosed = r;
  });
  private resolveAttached: () => void = () => {};
  readonly attached = new Promise<void>((r) => {
    this.resolveAttached = r;
  });
  async request(op: string, params: Record<string, unknown>): Promise<unknown> {
    this.requests.push({ op, params });
    const responder = this.responders.get(op);
    return responder ? responder(params) : null;
  }
  async attach(onEvent: (e: AdapterEvent) => Promise<void>): Promise<void> {
    if (this.attachError) throw this.attachError;
    this.handler = onEvent;
    this.resolveAttached();
  }
  emit(event: AdapterEvent): Promise<void> {
    if (!this.handler) throw new Error("not attached");
    return this.handler(event);
  }
  close(): void {
    this.closeCount++;
    this.resolveClosed();
  }
  ops(op?: string) {
    return this.requests.filter((r) => op === undefined || r.op === op);
  }
}

const S1 = "37e39487-0594-427d-901d-fde89620dd6d";
const S2 = "5b0d77aa-1111-4222-8333-944455556666";
const WORK = "/home/alice/.claude-work";

function bg(
  sessionId: string,
  pid: number,
  name: string,
  status = "idle",
  state = "done",
): HostSession {
  return {
    sessionId,
    pid,
    kind: "background",
    name,
    status,
    state,
    shortId: sessionId.slice(0, 8),
  };
}

const dirOf = (env: Record<string, string>) => env["CLAUDE_CONFIG_DIR"] ?? "";

class FakeHost implements Host {
  /** Session lists by configuration directory ("" is the default). */
  readonly dirs = new Map<string, HostSession[]>([["", []]]);
  readonly commands: HostCommand[] = [];
  readonly listEnvs: Record<string, string>[] = [];
  readonly writes: WriteInboxOptions[] = [];
  /** Directories whose list fails. */
  readonly failing = new Set<string>();
  runError: Error | null = null;
  runDelayMs = 0;
  /** What `claude --bg` adds to the list; null prints no id. Appears after `appearAfter` lists. */
  nextStart: HostSession | null = null;
  /** What `claude --bg` prints instead, when set (and adds nothing). */
  bgOutput: string | null = null;
  appearAfter = 0;
  inbox: (o: WriteInboxOptions) => Promise<InboxResult> = async () => ({ status: "written" });
  private pending: { session: HostSession; dir: string; lists: number } | null = null;

  get sessions(): HostSession[] {
    return this.dirs.get("") ?? [];
  }
  set sessions(list: HostSession[]) {
    this.dirs.set("", list);
  }

  async run(command: HostCommand): Promise<string> {
    this.commands.push(command);
    if (this.runDelayMs) await sleep(this.runDelayMs);
    if (this.runError) throw this.runError;
    if (command.args[0] === "stop") {
      for (const [d, list] of this.dirs) {
        this.dirs.set(
          d,
          list.filter((s) => s.shortId !== command.args[1]),
        );
      }
      return `stopped ${command.args[1]}`;
    }
    if (command.args.includes("--bg")) {
      if (this.bgOutput !== null) return this.bgOutput;
      const s = this.nextStart;
      if (!s) return "Starting background service…\n";
      this.pending = { session: s, dir: dirOf(command.env), lists: this.appearAfter };
      return `backgrounded · ${s.shortId} · ${s.name}\n`;
    }
    return "";
  }
  async list(env: Record<string, string>): Promise<HostSession[]> {
    this.listEnvs.push(env);
    const dir = dirOf(env);
    if (this.failing.has(dir)) throw new Error(`list failed for '${dir}'`);
    if (this.pending && this.pending.dir === dir) {
      if (this.pending.lists <= 0) {
        const p = this.pending;
        this.dirs.set(dir, [
          ...(this.dirs.get(dir) ?? []).filter((s) => s.sessionId !== p.session.sessionId),
          p.session,
        ]);
        this.pending = null;
      } else this.pending.lists--;
    }
    return (this.dirs.get(dir) ?? []).map((s) => ({ ...s }));
  }
  readonly versionEnvs: Record<string, string>[] = [];
  hostVersion = "2.1.330";
  async version(env: Record<string, string>): Promise<string | null> {
    this.versionEnvs.push(env);
    return this.hostVersion;
  }
  writeInbox(options: WriteInboxOptions): Promise<InboxResult> {
    this.writes.push(options);
    return this.inbox(options);
  }
}

interface Rig {
  adapter: ClaudeCodeAdapter;
  host: FakeHost;
  link: FakeLink;
  links: FakeLink[];
  hellos: AdapterHello[];
  settings: [string, string][];
  logs: string[];
  done: () => Promise<void>;
}

const BASE_ENV = { HOME: "/home/alice", PATH: "/usr/bin" };

function options(over: Partial<AdapterOptions>, host: Host): AdapterOptions {
  return {
    connect: async () => new FakeLink(),
    host,
    writeSettings: async () => {},
    home: "/home/alice/.batolin",
    batolinArgv: ["/usr/bin/node", "/opt/batolin/cli.js"],
    env: BASE_ENV,
    version: "0.0.0",
    pid: 999,
    scanIntervalMs: 1_000_000,
    launchBudgetMs: 200,
    pollIntervalMs: 5,
    backoffMinMs: 5,
    backoffMaxMs: 20,
    // Unreferenced, so a timer the adapter failed to clear fails a test instead of keeping the
    // test process alive.
    timers: {
      setInterval: (fn, ms) => setInterval(fn, ms).unref(),
      clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
    },
    ...over,
  };
}

async function rig(over: Partial<AdapterOptions> = {}, host = new FakeHost()): Promise<Rig> {
  const links: FakeLink[] = [];
  const hellos: AdapterHello[] = [];
  const settings: [string, string][] = [];
  const logs: string[] = [];
  const adapter = new ClaudeCodeAdapter(
    options(
      {
        connect: async (hello) => {
          hellos.push(hello);
          const link = new FakeLink();
          links.push(link);
          return link;
        },
        writeSettings: async (path, content) => {
          settings.push([path, content]);
        },
        log: (line) => logs.push(line),
        ...over,
      },
      host,
    ),
  );
  const running = adapter.run();
  await until(() => links.length > 0);
  const link = links[0];
  assert.ok(link);
  await link.attached;
  await adapter.scanOnce();
  return {
    adapter,
    host,
    link,
    links,
    hellos,
    settings,
    logs,
    done: async () => {
      adapter.stop();
      await running;
    },
  };
}

const DEV: InstanceRef = {
  line: "default",
  seat: "dev",
  instance: "1.1",
  session_id: S1,
  pid: 88327,
  host_env: {},
};
const plain = (r: InstanceRef) => ({
  line: r.line,
  seat: r.seat,
  instance: r.instance,
  session_id: r.session_id,
  pid: r.pid,
});

const LAUNCH: LaunchEvent = {
  launch: "L1",
  line: "default",
  seat: "dev",
  start: {
    argv: ["claude", "--model", "haiku"],
    cwd: "/home/alice/project",
    permission_mode: "auto",
    prompt: "You are the dev seat.",
    env: {
      HOME: "/home/alice",
      PATH: "/usr/bin",
      CLAUDE_CONFIG_DIR: WORK,
      BATOLIN_CREDENTIAL: "c",
    },
  },
  resume: null,
  first_launch: "L1",
};

/** The host commands of a launch run with the base and account variables only (4.11). */
const LAUNCH_COMMAND_ENV = { HOME: "/home/alice", PATH: "/usr/bin", CLAUDE_CONFIG_DIR: WORK };

// ---- 1. lifecycle ----

test("hello carries the declaration (with account_env) and no credential", async () => {
  const r = await rig();
  try {
    const h = r.hellos[0];
    assert.equal(h?.client.kind, "adapter");
    assert.equal(h?.pid, 999);
    assert.equal(h?.adapter.host, "claude-code");
    assert.deepEqual(h?.adapter.account_env, ["CLAUDE_CONFIG_DIR"]);
    assert.deepEqual(h?.adapter.default_capabilities.push, ["now", "turn"]);
    assert.equal("credential" in (h ?? {}), false);
  } finally {
    await r.done();
  }
});

test("reconnects after the connection closes, and after a failed connect", async () => {
  let attempts = 0;
  const links: FakeLink[] = [];
  const adapter = new ClaudeCodeAdapter(
    options(
      {
        connect: async () => {
          attempts++;
          if (attempts === 2) throw new Error("ENOENT: no local process");
          const l = new FakeLink();
          links.push(l);
          return l;
        },
      },
      new FakeHost(),
    ),
  );
  const running = adapter.run();
  await until(() => links.length === 1);
  links[0]?.close(); // disconnect → attempt 2 fails → attempt 3 succeeds
  await until(() => links.length === 2);
  assert.equal(attempts, 3);
  adapter.stop();
  await running;
});

test("reconnect attempts back off, doubling up to the maximum", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let clock = 0;
  let attempts = 0;
  const adapter = new ClaudeCodeAdapter(
    options(
      {
        backoffMinMs: 20,
        backoffMaxMs: 80,
        now: () => clock,
        connect: async () => {
          attempts++;
          throw new Error("refused");
        },
      },
      new FakeHost(),
    ),
  );
  const flush = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const running = adapter.run();
  try {
    await flush();
    assert.equal(attempts, 1);
    for (const [i, gap] of [20, 40, 80, 80].entries()) {
      t.mock.timers.tick(gap - 1);
      clock += gap - 1;
      await flush();
      assert.equal(attempts, i + 1, `not before ${gap} ms`);
      t.mock.timers.tick(1);
      clock += 1;
      await flush();
      assert.equal(attempts, i + 2, `retried at ${gap} ms (capped at 80)`);
    }
  } finally {
    adapter.stop();
    await running;
  }
});

test("an end event closes the link and the adapter reconnects", async () => {
  const r = await rig();
  try {
    await r.link.emit({ event: "end", reason: "local process stopping" });
    assert.ok(r.link.closeCount > 0);
    await until(() => r.links.length === 2);
  } finally {
    await r.done();
  }
});

test("stop() during connect returns, and the late link is closed", async () => {
  let release: (l: FakeLink) => void = () => {};
  const late = new FakeLink();
  const adapter = new ClaudeCodeAdapter(
    options(
      {
        connect: () =>
          new Promise<AdapterLink>((r) => {
            release = r;
          }),
      },
      new FakeHost(),
    ),
  );
  const running = adapter.run();
  await sleep(10);
  adapter.stop();
  release(late);
  await running;
  assert.ok(late.closeCount > 0);
});

test("stop() cuts the backoff wait short", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let attempts = 0;
  let firstAttempt: () => void = () => {};
  const attempted = new Promise<void>((r) => {
    firstAttempt = r;
  });
  const adapter = new ClaudeCodeAdapter(
    options(
      {
        backoffMinMs: 60_000,
        backoffMaxMs: 60_000,
        now: () => 0,
        connect: async () => {
          attempts++;
          firstAttempt();
          throw new Error("refused");
        },
      },
      new FakeHost(),
    ),
  );
  const running = adapter.run();
  await attempted;
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(attempts, 1);
  // The 60 s timer is held and never ticked: stop() must wake the wait itself.
  adapter.stop();
  await running;
  assert.equal(attempts, 1);
});

test("a failed attach closes the link before reconnecting", async () => {
  const links: FakeLink[] = [];
  const adapter = new ClaudeCodeAdapter(
    options(
      {
        connect: async () => {
          const l = new FakeLink();
          if (links.length === 0) l.attachError = new RequestError("taken");
          links.push(l);
          return l;
        },
      },
      new FakeHost(),
    ),
  );
  const running = adapter.run();
  await until(() => links.length === 2);
  assert.ok((links[0]?.closeCount ?? 0) > 0);
  adapter.stop();
  await running;
});

test("no scanning while disconnected, and the scan timer stops with the link", async () => {
  const host = new FakeHost();
  let connects = 0;
  const links: FakeLink[] = [];
  const active = new Set<unknown>();
  const adapter = new ClaudeCodeAdapter(
    options(
      {
        scanIntervalMs: 5,
        timers: {
          setInterval: (fn, ms) => {
            const h = setInterval(fn, ms).unref();
            active.add(h);
            return h;
          },
          clearInterval: (h) => {
            active.delete(h);
            clearInterval(h as ReturnType<typeof setInterval>);
          },
        },
        connect: async () => {
          connects++;
          if (connects > 1) return new Promise<AdapterLink>(() => {}); // never connects again
          const l = new FakeLink();
          links.push(l);
          return l;
        },
      },
      host,
    ),
  );
  const running = adapter.run();
  try {
    await until(() => host.listEnvs.length >= 3);
    links[0]?.close();
    await until(() => connects === 2);
    await sleep(10);
    assert.equal(active.size, 0, "the scan timer is cleared when the link closes");
    const n = host.listEnvs.length;
    await sleep(40);
    assert.equal(host.listEnvs.length, n, "no list after the link closed");
    await adapter.scanOnce();
    assert.equal(host.listEnvs.length, n, "scanOnce does nothing while disconnected");
  } finally {
    adapter.stop();
    await running;
    for (const h of active) clearInterval(h as ReturnType<typeof setInterval>);
  }
});

// ---- 2. scanning ----

// Fails if a claim refused again and again (the seat taken) is logged at every scan instead of
// once, or not claimed again (it is retried), or a session that left the lists and came back is
// not logged again.
test("a claim refused at every scan is logged once per session", async () => {
  const host = new FakeHost();
  host.sessions = [bg(S1, 88327, "default:dev")];
  const r = await rig({}, host);
  try {
    r.link.responders.set("adapter.claim", () => {
      throw new RequestError("taken");
    });
    const before = r.link.ops("adapter.claim").length;
    for (let i = 0; i < 4; i++) await r.adapter.scanOnce();
    assert.equal(r.link.ops("adapter.claim").length - before, 4, "claimed again at each scan");
    const refusals = () => r.logs.filter((l) => l.startsWith("claim default:dev")).length;
    assert.equal(refusals(), 1);
    host.sessions = [];
    await r.adapter.scanOnce();
    host.sessions = [bg(S1, 88327, "default:dev")];
    await r.adapter.scanOnce();
    assert.equal(refusals(), 2, "logged again after it came back");
  } finally {
    await r.done();
  }
});

// Fails if session_held (the session is another seat's instance, 4.2) is logged at all, or the
// claim is not tried again at the next scan.
test("session_held: retried at every scan, never logged", async () => {
  const host = new FakeHost();
  host.sessions = [bg(S1, 88327, "default:dev")];
  const r = await rig({}, host);
  try {
    r.link.responders.set("adapter.claim", () => {
      throw new RequestError("session_held");
    });
    const before = r.link.ops("adapter.claim").length;
    for (let i = 0; i < 3; i++) await r.adapter.scanOnce();
    assert.equal(r.link.ops("adapter.claim").length - before, 3, "tried at each scan");
    assert.deepEqual(
      r.logs.filter((l) => l.startsWith("claim default:dev")),
      [],
    );
  } finally {
    await r.done();
  }
});

// Fails if an instance the local process ended (seat.report answered not_found) stays owned (the
// session is never claimed again), or another error drops it, or the drop is logged at every scan.
test("an instance ended by the local process is dropped and claimed again", async () => {
  const host = new FakeHost();
  host.sessions = [bg(S1, 88327, "default:dev")];
  const r = await rig({}, host);
  try {
    const given = ["1.4", "2.1"];
    r.link.responders.set("adapter.claim", () => ({ instance: given.shift() ?? "x" }));
    await r.adapter.scanOnce();
    assert.equal(r.adapter.instances()[0]?.instance, "1.4");
    // Another error keeps it: logged, not dropped.
    r.link.responders.set("seat.report", () => {
      throw new RequestError("internal");
    });
    host.sessions = [bg(S1, 88327, "default:dev", "busy", "working")];
    await r.adapter.scanOnce();
    assert.equal(r.adapter.instances()[0]?.instance, "1.4", "kept on another error");
    // Ended there (e.g. its holder changed): dropped, and claimed again on the next scan.
    let ended = true;
    r.link.responders.set("seat.report", (params) => {
      if (ended && params["instance"] === "1.4") throw new RequestError("not_found");
      return null;
    });
    const claims = r.link.ops("adapter.claim").length;
    await r.adapter.scanOnce();
    assert.equal(r.adapter.instances().length, 0, "dropped");
    await r.adapter.scanOnce();
    assert.equal(r.link.ops("adapter.claim").length - claims, 1, "claimed again");
    assert.deepEqual(r.adapter.instances(), [
      { line: "default", seat: "dev", session_id: S1, pid: 88327, instance: "2.1" },
    ]);
    const drops = () => r.logs.filter((l) => l.includes("ended by the local process")).length;
    assert.equal(drops(), 1);
    // Ended again in the same run: dropped again, not logged again.
    ended = false;
    r.link.responders.set("seat.report", () => {
      throw new RequestError("not_found");
    });
    host.sessions = [bg(S1, 88327, "default:dev", "idle", "done")];
    await r.adapter.scanOnce();
    assert.equal(r.adapter.instances().length, 0, "dropped again");
    assert.equal(drops(), 1, "logged once per session run");
  } finally {
    await r.done();
  }
});

test("a scan reports the full list with host_env, claims with host_env, retries taken", async () => {
  const host = new FakeHost();
  host.sessions = [bg(S1, 88327, "default:dev"), bg(S2, 70000, "notes")];
  let taken = true;
  const r = await rig({}, host);
  try {
    r.link.responders.set("adapter.claim", () => {
      if (taken) throw new RequestError("taken");
      return { instance: "1.4" };
    });
    await r.adapter.scanOnce();
    const sessions = r.link.ops("adapter.sessions").at(-1)?.params["sessions"] as
      | { session_id: string; host_env: unknown }[]
      | undefined;
    assert.equal(sessions?.length, 2);
    assert.deepEqual(sessions?.[0]?.host_env, {});
    assert.deepEqual(r.link.ops("adapter.claim").at(-1)?.params, {
      line: "default",
      seat: "dev",
      session_id: S1,
      pid: 88327,
      host_env: {},
      // Its own group only (4.14 "能力"): take is the hook's to report.
      capabilities: { push: ["now", "turn"], confirms: false },
    });
    assert.equal(r.adapter.instances().length, 0);
    taken = false;
    await r.adapter.scanOnce();
    assert.deepEqual(r.adapter.instances(), [
      { line: "default", seat: "dev", session_id: S1, pid: 88327, instance: "1.4" },
    ]);
    const before = r.link.ops("adapter.claim").length;
    await r.adapter.scanOnce();
    assert.equal(
      r.link.ops("adapter.claim").length,
      before,
      "an owned session is not claimed again",
    );
  } finally {
    await r.done();
  }
});

test("the scan set lists under each environment and reports where each session was", async () => {
  const host = new FakeHost();
  host.sessions = [bg(S1, 88327, "default:dev")];
  host.dirs.set(WORK, [bg(S2, 70000, "default:qa")]);
  const r = await rig({}, host);
  try {
    await r.link.emit({ event: "scan", scan: [{}, { CLAUDE_CONFIG_DIR: WORK }] });
    host.listEnvs.length = 0;
    await r.adapter.scanOnce();
    assert.deepEqual(host.listEnvs.map(dirOf).sort(), ["", WORK]);
    const sessions = r.link.ops("adapter.sessions").at(-1)?.params["sessions"] as {
      session_id: string;
      host_env: Record<string, string>;
    }[];
    assert.deepEqual(
      sessions.map((s) => [s.session_id, s.host_env]),
      [
        [S1, {}],
        [S2, { CLAUDE_CONFIG_DIR: WORK }],
      ],
    );
    // The listing keeps the adapter's own variables and replaces the account ones.
    assert.equal(host.listEnvs.find((e) => dirOf(e) === WORK)?.["HOME"], "/home/alice");
    const claimQa = r.link.ops("adapter.claim").find((c) => c.params["seat"] === "qa");
    assert.deepEqual(claimQa?.params["host_env"], { CLAUDE_CONFIG_DIR: WORK });
  } finally {
    await r.done();
  }
});

test("status: on change, in full after fullReportMs, and again after a reconnect", async () => {
  let now = 1_000_000;
  const host = new FakeHost();
  host.sessions = [bg(S1, 88327, "default:dev", "busy", "working")];
  const r = await rig({ now: () => now, fullReportMs: 30_000 }, host);
  try {
    await r.link.emit({ event: "instances", instances: [DEV], scan: [{}] });
    await r.adapter.scanOnce();
    const reports = () => r.link.ops("seat.report");
    assert.deepEqual(reports().at(-1)?.params, {
      line: "default",
      seat: "dev",
      instance: "1.1",
      seq: 1_000_000,
      observed: { host_status: "busy", host_state: "working" },
      // Handed over by the local process: what it can be pushed, once.
      capabilities: { push: ["now", "turn"], confirms: false },
    });
    now += 1_000;
    await r.adapter.scanOnce();
    assert.equal(reports().length, 1, "unchanged: not sent again");
    host.sessions = [bg(S1, 88327, "default:dev", "idle", "done")];
    now += 1_000;
    await r.adapter.scanOnce();
    assert.equal(reports().length, 2);
    now += 30_000;
    await r.adapter.scanOnce();
    assert.equal(reports().length, 3, "full report after fullReportMs");
    await r.link.emit({ event: "instances", instances: [DEV], scan: [{}] });
    now += 1;
    await r.adapter.scanOnce();
    assert.equal(reports().length, 4);
  } finally {
    await r.done();
  }
});

// Fails if a report's seq is taken after the session list was read (it takes a host command):
// it would come out later than a hook report made while the list was read, and seem newer.
test("status: the seq is when the list was asked for, not when it came back", async () => {
  let now = 1_000_000;
  const host = new FakeHost();
  host.sessions = [bg(S1, 88327, "default:dev", "busy", "working")];
  const r = await rig({ now: () => now }, host);
  try {
    await r.link.emit({ event: "instances", instances: [DEV], scan: [{}] });
    const list = host.list.bind(host);
    host.list = async (env) => {
      now += 1_500; // reading the list takes a while
      return list(env);
    };
    const started = now;
    await r.adapter.scanOnce();
    assert.equal(r.link.ops("seat.report").at(-1)?.params["seq"], started);
  } finally {
    await r.done();
  }
});

// Fails if what the host says a session waits for (waitingFor) is not reported as waiting_for,
// a change of it alone is not reported, or one over the report's limit is not cut to it on a
// character boundary (the local process refuses a longer one).
test("status: waiting_for, as the host says it, within the limit", async () => {
  let now = 1_000_000;
  const host = new FakeHost();
  host.sessions = [bg(S1, 88327, "default:dev", "busy", "working")];
  const r = await rig({ now: () => now, fullReportMs: 30_000 }, host);
  try {
    await r.link.emit({ event: "instances", instances: [DEV], scan: [{}] });
    await r.adapter.scanOnce();
    const last = () => r.link.ops("seat.report").at(-1)?.params;
    assert.equal(last()?.["waiting_for"], undefined, "nothing waited for: not sent");
    const waiting = { ...bg(S1, 88327, "default:dev", "waiting", "blocked") };
    host.sessions = [{ ...waiting, waitingFor: "permission prompt" }];
    now += 1_000;
    await r.adapter.scanOnce();
    assert.equal(last()?.["waiting_for"], "permission prompt");
    host.sessions = [{ ...waiting, waitingFor: "input needed" }];
    now += 1_000;
    await r.adapter.scanOnce();
    assert.equal(last()?.["waiting_for"], "input needed", "a change of it alone is reported");
    const long = "é".repeat(200); // 400 bytes
    host.sessions = [{ ...waiting, waitingFor: long }];
    now += 1_000;
    await r.adapter.scanOnce();
    assert.equal(last()?.["waiting_for"], "é".repeat(128));
    assert.equal(MAX_WAITING_FOR_BYTES, 256);
  } finally {
    await r.done();
  }
});

// Fails if a change in whether turn can be offered (a version doctor --probe recorded, or one
// the table lost) is not reported for the instances at the next scan, or is reported again
// when nothing changed (4.11).
test("status: push reported again when the later table changes it", async () => {
  let now = 1_000_000;
  const host = new FakeHost();
  host.hostVersion = "2.1.999";
  host.sessions = [bg(S1, 88327, "default:dev", "busy", "working")];
  let probed: string[] = [];
  const r = await rig({ now: () => now, fullReportMs: 30_000, laterVersions: () => probed }, host);
  try {
    await r.link.emit({ event: "instances", instances: [DEV], scan: [{}] });
    await r.adapter.scanOnce();
    const caps = () => r.link.ops("seat.report").map((o) => o.params["capabilities"]);
    assert.deepEqual(caps(), [{ push: ["now"], confirms: false }]);
    probed = ["2.1.999"];
    now += 1_000;
    await r.adapter.scanOnce();
    assert.deepEqual(caps().at(-1), { push: ["now", "turn"], confirms: false });
    now += 1_000;
    await r.adapter.scanOnce();
    assert.equal(caps().length, 2, "unchanged: not sent again");
    probed = [];
    now += 1_000;
    await r.adapter.scanOnce();
    assert.deepEqual(caps().at(-1), { push: ["now"], confirms: false });
  } finally {
    await r.done();
  }
});

test("an instance gone from a listed environment is reported exited", async () => {
  const host = new FakeHost();
  host.sessions = [bg(S1, 88327, "default:dev")];
  const r = await rig({}, host);
  try {
    await r.link.emit({ event: "instances", instances: [DEV], scan: [{}] });
    host.sessions = [];
    await r.adapter.scanOnce();
    assert.deepEqual(r.link.ops("adapter.exited").at(-1)?.params, {
      line: "default",
      seat: "dev",
      instance: "1.1",
    });
    assert.deepEqual(r.adapter.instances(), []);
  } finally {
    await r.done();
  }
});

test("an instance taken on while the list was read is not judged by that list", async () => {
  const host = new FakeHost();
  const r = await rig({}, host);
  try {
    // The list (empty) is read first; during adapter.sessions an `assigned` arrives.
    r.link.responders.set("adapter.sessions", async () => {
      await r.link.emit({ event: "assigned", ...DEV });
      return null;
    });
    await r.adapter.scanOnce();
    assert.equal(r.link.ops("adapter.exited").length, 0);
    assert.deepEqual(r.adapter.instances().map(plain), [plain(DEV)]);
    // The next scan, with the session listed, sees it alive.
    r.link.responders.delete("adapter.sessions");
    host.sessions = [bg(S1, 88327, "default:dev")];
    await r.adapter.scanOnce();
    assert.equal(r.link.ops("adapter.exited").length, 0);
  } finally {
    await r.done();
  }
});

test("an instance whose environment is unknown is not reported exited until it is learned", async () => {
  const host = new FakeHost();
  const r = await rig({}, host);
  try {
    // From a local process without host_env.
    await r.link.emit({ event: "instances", instances: [plain(DEV)] });
    await r.adapter.scanOnce();
    assert.equal(r.link.ops("adapter.exited").length, 0);
    assert.ok(r.logs.some((l) => l.includes("account environment is unknown")));
    // Seen in the default list: the environment is learned; gone later: exited.
    host.sessions = [bg(S1, 88327, "default:dev")];
    await r.adapter.scanOnce();
    host.sessions = [];
    await r.adapter.scanOnce();
    assert.equal(r.link.ops("adapter.exited").length, 1);
  } finally {
    await r.done();
  }
});

test("an instance whose environment could not be listed is not reported exited", async () => {
  const host = new FakeHost();
  host.failing.add(WORK);
  const r = await rig({}, host);
  try {
    const work = { ...DEV, host_env: { CLAUDE_CONFIG_DIR: WORK } };
    await r.link.emit({
      event: "instances",
      instances: [work],
      scan: [{}, { CLAUDE_CONFIG_DIR: WORK }],
    });
    const sessionsBefore = r.link.ops("adapter.sessions").length;
    await r.adapter.scanOnce();
    assert.equal(r.link.ops("adapter.exited").length, 0);
    assert.ok(r.logs.some((l) => l.includes("was not listed")));
    // The default list still worked, so the scan went on.
    assert.equal(r.link.ops("adapter.sessions").length, sessionsBefore + 1);
  } finally {
    await r.done();
  }
});

test("a scan whose every list fails reports an empty list with nothing listed, and no exit", async () => {
  const host = new FakeHost();
  const r = await rig({}, host);
  try {
    await r.link.emit({ event: "instances", instances: [DEV], scan: [{}] });
    const before = r.link.requests.length;
    host.failing.add("");
    await r.adapter.scanOnce();
    const sent = r.link.requests.slice(before);
    assert.deepEqual(
      sent.map((q) => q.op),
      ["adapter.sessions"],
    );
    const { scan_started_at: at, ...params } = (sent[0]?.params ?? {}) as Record<string, unknown>;
    assert.deepEqual(params, { sessions: [], listed: [] });
    assert.ok(Number.isSafeInteger(at), "when it was read (session.cleared)");
    assert.deepEqual(r.adapter.instances().map(plain), [plain(DEV)]);
  } finally {
    await r.done();
  }
});

test("one failed request does not end the scan", async () => {
  const host = new FakeHost();
  host.sessions = [bg(S2, 70000, "default:qa")];
  const r = await rig({}, host);
  try {
    await r.link.emit({ event: "instances", instances: [DEV], scan: [{}] });
    r.link.responders.set("adapter.sessions", () => {
      throw new Error("write EPIPE");
    });
    r.link.responders.set("adapter.exited", () => {
      throw new Error("write EPIPE");
    });
    await r.adapter.scanOnce();
    assert.equal(r.link.ops("adapter.exited").length, 1);
    assert.ok(r.link.ops("adapter.claim").some((c) => c.params["seat"] === "qa"));
  } finally {
    await r.done();
  }
});

test("a claim answered after a launch took the session on does not replace it", async () => {
  const host = new FakeHost();
  host.sessions = [bg(S1, 88327, "default:dev")];
  host.nextStart = bg(S1, 88327, "default:dev");
  const r = await rig({ launchBudgetMs: 10_000 }, host);
  try {
    r.link.responders.set("adapter.started", () => ({ instance: "1.1" }));
    r.link.responders.set("adapter.claim", async () => {
      await r.link.emit({ event: "launch", ...LAUNCH, start: { ...LAUNCH.start, env: BASE_ENV } });
      return { instance: "1.9" };
    });
    await r.adapter.scanOnce();
    assert.deepEqual(
      r.adapter.instances().map((i) => i.instance),
      ["1.1"],
    );
  } finally {
    await r.done();
  }
});

test("assigned adds an instance", async () => {
  const r = await rig();
  try {
    await r.link.emit({ event: "assigned", ...DEV });
    assert.deepEqual(r.adapter.instances().map(plain), [plain(DEV)]);
  } finally {
    await r.done();
  }
});

// Fails if an assigned instance of a session run the adapter already holds under another
// instance (a seat rebound back to a session it had) does not take that reference's place: the
// adapter would go on reporting the earlier instance, and never the new one.
test("assigned replaces the reference of the same session run", async () => {
  const r = await rig();
  try {
    await r.link.emit({ event: "instances", instances: [DEV], scan: [{}] });
    const again = { ...DEV, instance: "1.3" };
    await r.link.emit({ event: "assigned", ...again });
    assert.deepEqual(r.adapter.instances().map(plain), [plain(again)]);
  } finally {
    await r.done();
  }
});

// ---- 3. deliver ----

const deliver = (over: Record<string, unknown> = {}): AdapterEvent =>
  ({
    event: "deliver",
    ...DEV,
    mode: "now",
    ids: ["01JDZ3K8Q2V7W5M9T4N6B1C0XA"],
    text: "[batolin] 1 message on line default.\n",
    ...over,
  }) as AdapterEvent;

test("deliver: written needs nothing more; the probed version allows turn", async () => {
  const r = await rig();
  try {
    await r.link.emit(deliver({ mode: "turn" }));
    assert.deepEqual(r.host.writes.at(-1), {
      pid: 88327,
      mode: "turn",
      text: "[batolin] 1 message on line default.\n",
      turnSupported: true,
    });
    assert.equal(r.link.ops("inbox.ack").length, 0);
  } finally {
    await r.done();
  }
});

// Fails if, after a delivery, the next scan waits for fullReportMs to report a session whose
// status looks unchanged: a short turn the delivery started may have run between two scans,
// idle before and after, and the local process takes the session for busy until it hears idle
// again (4.14), so a follow-up message would wait a turn. A failed write changes nothing.
test("deliver: the next scan reports the status at once, even if unchanged", async () => {
  let now = 1_000_000;
  const host = new FakeHost();
  host.sessions = [bg(S1, 88327, "default:dev", "idle", "done")];
  const r = await rig({ now: () => now, fullReportMs: 30_000 }, host);
  try {
    await r.link.emit({ event: "instances", instances: [DEV], scan: [{}] });
    await r.adapter.scanOnce();
    const reports = () => r.link.ops("seat.report").length;
    assert.equal(reports(), 1);
    now += 1_000;
    await r.adapter.scanOnce();
    assert.equal(reports(), 1, "unchanged, no delivery: not sent again");
    await r.link.emit(deliver());
    now += 1_000;
    await r.adapter.scanOnce();
    assert.equal(reports(), 2, "after a delivery: sent at once");
    now += 1_000;
    await r.adapter.scanOnce();
    assert.equal(reports(), 2, "only once per delivery");
    host.inbox = async () => ({ status: "failed", reason: "no_socket", detail: "gone" });
    await r.link.emit(deliver());
    now += 1_000;
    await r.adapter.scanOnce();
    assert.equal(reports(), 2, "a failed write: nothing to report");
  } finally {
    await r.done();
  }
});

// Fails if a version doctor --probe recorded is not taken into account without a restart (the
// table is read again at each decision, 4.11), or turn is offered before it is recorded.
test("deliver: a version recorded by doctor --probe allows turn, read again each time", async () => {
  const host = new FakeHost();
  host.hostVersion = "2.1.999";
  let probed: string[] = [];
  const r = await rig({ laterVersions: () => probed }, host);
  try {
    await r.link.emit(deliver({ mode: "turn" }));
    assert.equal(r.host.writes.at(-1)?.turnSupported, false);
    probed = ["2.1.999"];
    await r.link.emit(deliver({ mode: "turn" }));
    assert.equal(r.host.writes.at(-1)?.turnSupported, true);
  } finally {
    await r.done();
  }
});

// Fails if a write that may have reached the host is acked failed (it would be sent twice), or not
// at all (its sender waits for good, and it keeps one of the seat's eight places).
test("deliver: failed is acked failed with the reason; uncertain is unconfirmed", async () => {
  const r = await rig();
  try {
    r.host.inbox = async () => ({ status: "failed", reason: "no_socket", detail: "gone" });
    await r.link.emit(deliver());
    assert.deepEqual(r.link.ops("inbox.ack").at(-1)?.params, {
      line: "default",
      seat: "dev",
      instance: "1.1",
      ids: ["01JDZ3K8Q2V7W5M9T4N6B1C0XA"],
      stage: "failed",
      reason: "no_socket",
      can_retry: true,
    });
    // What the session cannot take now, it may later (4.14); what will not change, it may not.
    for (const [reason, again] of [
      ["refused", true],
      ["timeout", true],
      ["turn_unsupported", undefined],
      ["socket_untrusted", undefined],
    ] as const) {
      r.host.inbox = async () => ({ status: "failed", reason, detail: "x" });
      await r.link.emit(deliver());
      assert.equal(r.link.ops("inbox.ack").at(-1)?.params["can_retry"], again, reason);
    }
    r.host.inbox = async () => ({ status: "uncertain", reason: "io_error", detail: "EPIPE" });
    await r.link.emit(deliver());
    assert.deepEqual(r.link.ops("inbox.ack").at(-1)?.params, {
      line: "default",
      seat: "dev",
      instance: "1.1",
      ids: ["01JDZ3K8Q2V7W5M9T4N6B1C0XA"],
      stage: "unconfirmed",
      reason: "io_error",
    });
    assert.equal(r.link.ops("inbox.ack").length, 6);
    assert.ok(r.logs.some((l) => l.includes("uncertain")));
  } finally {
    await r.done();
  }
});

test("deliver: batches to one instance never overlap; other instances are not held up", async () => {
  const r = await rig();
  try {
    const log: string[] = [];
    let releaseA: () => void = () => {};
    const cDone = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    r.host.inbox = async (o) => {
      log.push(`start ${o.pid} ${o.text}`);
      if (o.text === "a") await cDone;
      log.push(`end ${o.pid} ${o.text}`);
      if (o.text === "c") releaseA();
      return { status: "written" };
    };
    const a = r.link.emit(deliver({ text: "a" }));
    const b = r.link.emit(deliver({ text: "b" }));
    const c = r.link.emit(deliver({ text: "c", instance: "1.2", pid: 5 }));
    await Promise.all([a, b, c]);
    assert.ok(log.indexOf("end 88327 a") < log.indexOf("start 88327 b"));
    assert.ok(log.indexOf("end 5 c") < log.indexOf("end 88327 a"));
  } finally {
    await r.done();
  }
});

test("deliver: a write that throws does not block the next batch, and is not acked", async () => {
  const r = await rig();
  try {
    let first = true;
    r.host.inbox = async () => {
      if (first) {
        first = false;
        throw new Error("unexpected");
      }
      return { status: "written" };
    };
    await r.link.emit(deliver({ text: "a" }));
    await r.link.emit(deliver({ text: "b" }));
    assert.deepEqual(
      r.host.writes.map((w) => w.text),
      ["a", "b"],
    );
    assert.equal(r.link.ops("inbox.ack").length, 0);
  } finally {
    await r.done();
  }
});

test("deliver: a pid the latest list gives to another session is not written to", async () => {
  const host = new FakeHost();
  host.sessions = [bg(S2, 88327, "notes")]; // pid 88327 now belongs to another session
  const r = await rig({}, host);
  try {
    await r.link.emit(deliver());
    assert.equal(host.writes.length, 0);
    assert.equal(r.link.ops("inbox.ack").at(-1)?.params["reason"], "pid_mismatch");
    host.sessions = [bg(S1, 90000, "default:dev")]; // the session runs under another pid
    await r.adapter.scanOnce();
    await r.link.emit(deliver());
    assert.equal(host.writes.length, 0);
  } finally {
    await r.done();
  }
});

// ---- 4. launch ----

test("launch: first start writes the settings, runs the command, reports started", async () => {
  const host = new FakeHost();
  host.nextStart = bg(S1, 88327, "default:dev");
  host.appearAfter = 2;
  const r = await rig({ launchBudgetMs: 10_000 }, host);
  try {
    r.link.responders.set("adapter.started", () => ({ instance: "1.1" }));
    await r.link.emit({ event: "launch", ...LAUNCH });
    // The session's own settings file, named by its first launch: the hooks, and the instance's
    // environment with the session variables a resident process may carry emptied.
    assert.equal(r.settings[0]?.[0], "/home/alice/.batolin/launch-L1.json");
    const written = JSON.parse(r.settings[0]?.[1] ?? "{}");
    assert.equal(
      written.hooks.UserPromptSubmit[0].hooks[0].command,
      "/usr/bin/node /opt/batolin/cli.js hook claude-code UserPromptSubmit",
    );
    assert.equal(written.env.BATOLIN_CREDENTIAL, "c");
    // The tool-call hooks look for this data directory's question marker first (4.11).
    assert.match(
      written.hooks.PostToolUse[0].hooks[0].command,
      /^\[ -e \/home\/alice\/\.batolin\/question-pending \] \|\| exit 0; exec /,
    );
    assert.equal(written.hooks.PreToolUse[0].matcher, "AskUserQuestion");
    // batolin's status line (4.11 "status line"): this session's only, by the same CLI.
    assert.deepEqual(written.statusLine, {
      type: "command",
      command: "/usr/bin/node /opt/batolin/cli.js statusline run",
    });
    assert.equal(written.env.CLAUDE_CONFIG_DIR, WORK);
    assert.equal(written.env.CLAUDECODE, "");
    assert.equal(written.env.CLAUDE_CODE_CHILD_SESSION, "");
    const bgCmd = host.commands.find((c) => c.args.includes("--bg"));
    assert.ok(bgCmd?.args.includes("/home/alice/.batolin/launch-L1.json"));
    assert.deepEqual(bgCmd?.env, LAUNCH_COMMAND_ENV);
    assert.equal(bgCmd?.cwd, "/home/alice/project");
    assert.deepEqual(r.link.ops("adapter.started").at(-1)?.params, {
      launch: "L1",
      session_id: S1,
      pid: 88327,
      // Its own group only (4.14 "能力"): take is the hook's to report.
      capabilities: { push: ["now", "turn"], confirms: false },
      // The short id the host lists for the new background session (4.14 `host_id`).
      host_id: "37e39487",
    });
    assert.deepEqual(r.adapter.instances().map(plain), [plain(DEV)]);
  } finally {
    await r.done();
  }
});

test("launch: the started session is found by its short id, not by its name", async () => {
  const host = new FakeHost();
  // A session a person opened under the same name is already there.
  host.dirs.set(WORK, [bg(S2, 70000, "default:dev")]);
  host.nextStart = bg(S1, 88327, "default:dev");
  host.appearAfter = 2;
  const r = await rig({ launchBudgetMs: 10_000 }, host);
  try {
    r.link.responders.set("adapter.started", () => ({ instance: "1.1" }));
    await r.link.emit({ event: "launch", ...LAUNCH });
    assert.equal(r.link.ops("adapter.started").at(-1)?.params["session_id"], S1);
  } finally {
    await r.done();
  }
});

test("launch: a scan meanwhile does not claim the session being launched", async () => {
  const host = new FakeHost();
  host.nextStart = bg(S1, 88327, "default:dev");
  const r = await rig({}, host);
  try {
    let releaseStarted: () => void = () => {};
    r.link.responders.set(
      "adapter.started",
      () =>
        new Promise((res) => {
          releaseStarted = () => res({ instance: "1.1" });
        }),
    );
    host.sessions = [bg(S1, 88327, "default:dev")];
    const launching = r.link.emit({ event: "launch", ...LAUNCH });
    await until(() => r.link.ops("adapter.started").length > 0);
    await r.adapter.scanOnce();
    assert.equal(r.link.ops("adapter.claim").length, 0);
    releaseStarted();
    await launching;
  } finally {
    await r.done();
  }
});

// Fails if a launch that fails after claude --bg started a session (it printed its short id,
// but the session did not show in the list within the budget) leaves that session running: it
// keeps the seat's name, the launcher starts another, and the leftover is claimed in vain at
// every scan (seen on a real host: two bltest:dev sessions, "claim … has a live instance" every
// 2 s).
test("launch: a session started but not found in time is stopped, not left running", async () => {
  const host = new FakeHost();
  host.nextStart = bg(S1, 1, "default:dev");
  host.appearAfter = 1_000;
  const r = await rig({}, host);
  try {
    await r.link.emit({ event: "launch", ...LAUNCH });
    assert.match(String(r.link.ops("adapter.failed").at(-1)?.params["reason"]), /did not appear/);
    const stop = host.commands.find((c) => c.args[0] === "stop");
    assert.deepEqual(stop?.args, ["stop", S1.slice(0, 8)], "the session it started is stopped");
  } finally {
    await r.done();
  }
});

// Fails if the session it started, listed under its short id but not recognised (here its kind
// is not background), is left running when the budget runs out, or the log does not show it was
// listed but not taken, with its kind and name: what to look into on a real host.
test("launch: listed but not recognised: stopped at the end of the budget, and logged", async () => {
  const host = new FakeHost();
  host.dirs.set(WORK, [{ ...bg(S1, 1, "default:dev"), kind: "interactive" }]);
  host.nextStart = null;
  // claude --bg prints the short id, but the entry it shows is not a background one.
  const run = host.run.bind(host);
  host.run = async (command) => {
    if (command.args.includes("--bg")) {
      host.commands.push(command);
      return `backgrounded · ${S1.slice(0, 8)} · default:dev\n`;
    }
    return run(command);
  };
  const r = await rig({ launchBudgetMs: 50 }, host);
  try {
    await r.link.emit({ event: "launch", ...LAUNCH });
    assert.match(
      String(r.link.ops("adapter.failed").at(-1)?.params["reason"]),
      /it started was stopped and removed/,
    );
    assert.deepEqual(
      host.commands.filter((c) => c.args[0] === "stop" || c.args[0] === "rm").map((c) => c.args),
      [
        ["stop", S1.slice(0, 8)],
        ["rm", S1.slice(0, 8)],
      ],
    );
    assert.ok(
      r.logs.some((l) =>
        /37e39487 listed after \d+ ms but not taken for the started session: id 37e39487, name default:dev, kind interactive/.test(
          l,
        ),
      ),
      JSON.stringify(r.logs),
    );
  } finally {
    await r.done();
  }
});

// Fails if a background session listed without its `id` (only its session id starting with the
// short id that claude --bg printed) is not taken for the started session, or the log does not
// say it was found that way.
test("launch: a started session listed without its id is found by its session id", async () => {
  const host = printsS1(new FakeHost());
  host.dirs.set(WORK, [{ ...bg(S1, 88327, "default:dev"), shortId: null }]);
  const r = await rig({}, host);
  try {
    r.link.responders.set("adapter.started", () => ({ instance: "1.1" }));
    await r.link.emit({ event: "launch", ...LAUNCH });
    assert.equal(r.link.ops("adapter.started").at(-1)?.params["session_id"], S1);
    assert.ok(
      r.logs.some((l) => l.includes("37e39487 in the list") && l.includes("listed with id none")),
      JSON.stringify(r.logs),
    );
  } finally {
    await r.done();
  }
});

/** A FakeHost whose claude --bg prints S1's short id but adds nothing to the list. */
function printsS1(host: FakeHost): FakeHost {
  host.nextStart = null;
  const run = host.run.bind(host);
  host.run = async (command) => {
    if (command.args.includes("--bg")) {
      host.commands.push(command);
      return `backgrounded · ${S1.slice(0, 8)} · default:dev\n`;
    }
    return run(command);
  };
  return host;
}

// Fails if, when the started session is missed, the log does not show the last list command as it
// came (exit code, stdout cut to RAW_LIST_LOG_CHARS, stderr), or if a failed last list is not
// told apart from the sessions kept from the list before it.
test("launch: a missed session logs the last session list as it came", async () => {
  const host = printsS1(new FakeHost());
  const entry = { pid: 1, kind: "interactive", name: "default:dev", sessionId: S1 };
  const listed = JSON.stringify([entry]);
  let calls = 0;
  const h: Host = host;
  h.listRaw = async () =>
    ++calls === 1
      ? { exit: 0, stdout: listed, stderr: "", error: null }
      : { exit: 1, stdout: "", stderr: "boom", error: "Command failed" };
  const r = await rig({ launchBudgetMs: 50 }, host);
  try {
    await r.link.emit({ event: "launch", ...LAUNCH });
    const logs = JSON.stringify(r.logs);
    // The entry is from the first list, kept when the later ones failed.
    assert.ok(
      r.logs.some((l) => l.includes("not taken") && l.includes("id none")),
      logs,
    );
    assert.ok(
      r.logs.some((l) => l.includes("session list: Command failed")),
      logs,
    );
    assert.ok(
      r.logs.some((l) =>
        l.endsWith('the last session list: exit 1 (Command failed), stdout "", stderr "boom"'),
      ),
      logs,
    );
  } finally {
    await r.done();
  }
  const long = printsS1(new FakeHost());
  const padded = `[]${" ".repeat(RAW_LIST_LOG_CHARS)}`;
  const l: Host = long;
  l.listRaw = async () => ({ exit: 0, stdout: padded, stderr: "", error: null });
  const r2 = await rig({ launchBudgetMs: 50 }, long);
  try {
    await r2.link.emit({ event: "launch", ...LAUNCH });
    const line = r2.logs.find((x) => x.includes("the last session list: exit 0, stdout "));
    assert.ok(line?.includes(`… (${padded.length} characters)`), JSON.stringify(r2.logs));
    assert.ok(line !== undefined && line.length < RAW_LIST_LOG_CHARS + 300, line);
  } finally {
    await r2.done();
  }
});

// Fails if a resume that did not show in time is removed (rm) and not only stopped: a resumed
// session has its history and may be resumed again (4.14); a first start's is removed.
test("launch: a resume not found in time is stopped, not removed", async () => {
  const host = new FakeHost();
  host.nextStart = bg(S1, 90001, "default:dev");
  host.appearAfter = 1_000;
  const r = await rig({}, host);
  try {
    await r.link.emit({ event: "launch", ...LAUNCH, launch: "L2", resume: S1 });
    assert.match(
      String(r.link.ops("adapter.failed").at(-1)?.params["reason"]),
      /the session 37e39487 it started was stopped$/,
    );
    assert.deepEqual(
      host.commands.filter((c) => c.args[0] === "stop" || c.args[0] === "rm").map((c) => c.args),
      [["stop", S1.slice(0, 8)]],
    );
  } finally {
    await r.done();
  }
});

// Fails if a launch with no short id (claude --bg failed, or printed none) stops anything by
// name (it could be a person's session) or does not say a session may be left running; or one
// whose id could also select another session is stopped.
test("launch: no short id, or one shared: nothing stopped, the reason says so", async () => {
  const noId = new FakeHost();
  noId.nextStart = null;
  const r1 = await rig({}, noId);
  try {
    await r1.link.emit({ event: "launch", ...LAUNCH });
    assert.match(
      String(r1.link.ops("adapter.failed").at(-1)?.params["reason"]),
      /a session named default:dev may have been left running/,
    );
    assert.equal(r1.link.ops("adapter.failed").at(-1)?.params["code"], "no_session");
    assert.equal(
      noId.commands.some((c) => c.args[0] === "stop" || c.args[0] === "rm"),
      false,
    );
  } finally {
    await r1.done();
  }
  const shared = new FakeHost();
  shared.nextStart = bg(S1, 1, "default:dev");
  shared.appearAfter = 1_000;
  // Another session's name contains the short id: `claude stop <id>` could select it.
  shared.dirs.set(WORK, [bg(S2, 2, `notes-${S1.slice(0, 8)}`)]);
  const r2 = await rig({}, shared);
  try {
    await r2.link.emit({ event: "launch", ...LAUNCH });
    assert.match(String(r2.link.ops("adapter.failed").at(-1)?.params["reason"]), /was not stopped/);
    assert.equal(r2.link.ops("adapter.failed").at(-1)?.params["code"], "no_session");
    assert.equal(
      shared.commands.some((c) => c.args[0] === "stop"),
      false,
    );
  } finally {
    await r2.done();
  }
});

// Fails if a launch the host refuses for an untrusted directory (failing, or saying so in its
// output) is not reported as that, with the directory, or says a session may be left running
// (none was started), or stops anything.
test("launch: the host not trusted in the directory", async () => {
  const refusal =
    "Workspace not trusted. Run claude in /home/alice/projects/app once and accept the trust prompt, then retry.";
  for (const how of ["fails", "prints"] as const) {
    const host = new FakeHost();
    if (how === "fails") host.runError = new Error(`claude --bg: ${refusal}`);
    else host.bgOutput = `${refusal}\n`;
    const r = await rig({}, host);
    try {
      await r.link.emit({ event: "launch", ...LAUNCH });
      const failed = r.link.ops("adapter.failed").at(-1)?.params;
      assert.equal(failed?.["code"], "host_untrusted", how);
      const reason = String(failed?.["reason"]);
      assert.match(reason, new RegExp(`has not been trusted in ${LAUNCH.start.cwd}`), how);
      assert.doesNotMatch(reason, /left running/, how);
      assert.equal(
        host.commands.some((c) => c.args[0] === "stop" || c.args[0] === "rm"),
        false,
        how,
      );
    } finally {
      await r.done();
    }
  }
});

// Fails if a launch does not log when claude --bg started and returned (with its short id),
// and when the session showed in the list; or a delivery does not log where it went and how
// the write went.
test("launch and delivery leave a trace in the adapter's log", async () => {
  const host = new FakeHost();
  host.nextStart = bg(S1, 88327, "default:dev");
  host.appearAfter = 2;
  const r = await rig({ launchBudgetMs: 10_000 }, host);
  try {
    r.link.responders.set("adapter.started", () => ({ instance: "1.1" }));
    await r.link.emit({ event: "launch", ...LAUNCH });
    const launchLogs = r.logs.filter((l) => l.startsWith("launch default:dev (L1)"));
    assert.match(launchLogs[0] ?? "", /claude --bg started$/);
    assert.match(launchLogs[1] ?? "", /claude --bg returned after \d+ ms: short id 37e39487$/);
    assert.match(launchLogs[2] ?? "", /37e39487 in the list after \d+ ms \(pid 88327\)$/);
    await r.link.emit(deliver());
    assert.ok(
      r.logs.some(
        (l) => l === `deliver default:dev 1.1 (session ${S1}, pid 88327, now, 1 message): written`,
      ),
      JSON.stringify(r.logs),
    );
  } finally {
    await r.done();
  }
});

test("launch failures are reported as adapter.failed", async () => {
  const cases: [string, (h: FakeHost) => void, Partial<AdapterOptions>][] = [
    [
      "command fails",
      (h) => {
        h.runError = new Error("Workspace not trusted.");
      },
      {},
    ],
    [
      "no short id",
      (h) => {
        h.nextStart = null;
      },
      {},
    ],
    [
      "never appears",
      (h) => {
        h.nextStart = bg(S1, 1, "default:dev");
        h.appearAfter = 1_000;
      },
      {},
    ],
    [
      "settings cannot be written",
      (h) => {
        h.nextStart = bg(S1, 1, "default:dev");
      },
      {
        writeSettings: async () => {
          throw new Error("EACCES");
        },
      },
    ],
  ];
  for (const [name, arrange, over] of cases) {
    const host = new FakeHost();
    arrange(host);
    const r = await rig(over, host);
    try {
      await r.link.emit({ event: "launch", ...LAUNCH });
      const failed = r.link.ops("adapter.failed").at(-1);
      assert.equal(failed?.params["launch"], "L1", name);
      assert.equal(typeof failed?.params["reason"], "string", name);
      assert.equal(r.link.ops("adapter.started").length, 0, name);
    } finally {
      await r.done();
    }
  }
});

test("launch: the budget covers the command and the polling together", async () => {
  const host = new FakeHost();
  host.nextStart = bg(S1, 1, "default:dev");
  host.appearAfter = 1_000_000;
  let clock = 0;
  let polling = false;
  const run = host.run.bind(host);
  host.run = async (cmd) => {
    if (cmd.args.includes("--bg")) {
      clock += 60;
      polling = true;
    } else if (cmd.args[0] === "stop" || cmd.args[0] === "rm") {
      polling = false;
    }
    return run(cmd);
  };
  const list = host.list.bind(host);
  host.list = async (env) => {
    if (polling) clock += 10;
    return list(env);
  };
  const r = await rig({ launchBudgetMs: 100, pollIntervalMs: 0, now: () => clock }, host);
  try {
    await r.link.emit({ event: "launch", ...LAUNCH });
    // If the budget reset after the 60 ms command, polling would run until 160 ms.
    assert.equal(clock, 100, `budget clock ${clock} ms`);
    assert.equal(r.link.ops("adapter.failed").length, 1);
  } finally {
    await r.done();
  }
});

test("launch: resume continues the same session under a new pid", async () => {
  const host = new FakeHost();
  host.nextStart = bg(S1, 90001, "default:dev");
  const r = await rig({}, host);
  try {
    r.link.responders.set("adapter.started", () => ({ instance: "1.2" }));
    const listed = host.listEnvs.length;
    await r.link.emit({
      event: "launch",
      ...LAUNCH,
      launch: "L2",
      start: { ...LAUNCH.start, env: { ...LAUNCH.start.env, BATOLIN_CREDENTIAL: "c2" } },
      resume: S1,
      first_launch: "L1",
    });
    const cmd = host.commands.find((c) => c.args.includes("--resume"));
    assert.deepEqual(cmd?.args, ["--bg", "--resume", S1, "--", "You are the dev seat."]);
    assert.deepEqual(cmd?.env, LAUNCH_COMMAND_ENV);
    assert.deepEqual(r.link.ops("adapter.started").at(-1)?.params["pid"], 90001);
    // The host reads the settings file of the first start again: the resume rewrites it with
    // its own launch's environment (its new credential).
    assert.equal(r.settings.length, 1);
    assert.equal(r.settings[0]?.[0], "/home/alice/.batolin/launch-L1.json");
    assert.equal(JSON.parse(r.settings[0]?.[1] ?? "{}").env.BATOLIN_CREDENTIAL, "c2");
    // Its session lists, too, run with the base and account variables only.
    assert.ok(host.listEnvs.length > listed);
    for (const env of host.listEnvs.slice(listed)) assert.deepEqual(env, LAUNCH_COMMAND_ENV);
  } finally {
    await r.done();
  }
});

test("launch: a resume that started a copy fails and the copy is stopped", async () => {
  const host = new FakeHost();
  host.nextStart = bg(S2, 90002, "default:dev");
  const r = await rig({}, host);
  try {
    await r.link.emit({ event: "launch", ...LAUNCH, resume: S1 });
    assert.match(String(r.link.ops("adapter.failed").at(-1)?.params["reason"]), /copy/);
    assert.equal(r.link.ops("adapter.failed").at(-1)?.params["code"], "resume_copy");
    const stop = host.commands.find((c) => c.args[0] === "stop");
    assert.deepEqual(stop?.args, ["stop", S2.slice(0, 8)]);
    assert.deepEqual(stop?.env, LAUNCH_COMMAND_ENV);
  } finally {
    await r.done();
  }
});

// Fails if a copy a resume started is left running because its list entry does not show its
// `id` yet: it carries the old session's environment and credential.
test("launch: a copy listed without its id is still stopped", async () => {
  const host = new FakeHost();
  host.dirs.set(WORK, [{ ...bg(S2, 90002, "default:dev"), shortId: null }]);
  const run = host.run.bind(host);
  host.run = async (command) => {
    if (command.args.includes("--bg")) {
      host.commands.push(command);
      return `backgrounded · ${S2.slice(0, 8)} · default:dev\n`;
    }
    return run(command);
  };
  const r = await rig({}, host);
  try {
    await r.link.emit({ event: "launch", ...LAUNCH, resume: S1 });
    assert.match(String(r.link.ops("adapter.failed").at(-1)?.params["reason"]), /copy/);
    const stop = host.commands.find((c) => c.args[0] === "stop");
    assert.deepEqual(stop?.args, ["stop", S2.slice(0, 8)]);
  } finally {
    await r.done();
  }
});

test("launch: resuming a session that is still running is refused without running anything", async () => {
  const host = new FakeHost();
  host.dirs.set(WORK, [bg(S1, 88327, "default:dev")]);
  const r = await rig({}, host);
  try {
    await r.link.emit({ event: "launch", ...LAUNCH, resume: S1 });
    assert.match(String(r.link.ops("adapter.failed").at(-1)?.params["reason"]), /still running/);
    assert.equal(r.link.ops("adapter.failed").at(-1)?.params["code"], "still_running");
    assert.equal(host.commands.length, 0);
    // Its settings file is left alone: the running session would reload it.
    assert.deepEqual(r.settings, []);
  } finally {
    await r.done();
  }
});

// Fails if a launch failure is reported without its class (4.14 adapter.failed `code`, one list
// for every host), or with another one's: an empty start, the settings not written, the host's
// command failing.
test("launch: each failure with its code", async () => {
  const cases: [string, Partial<AdapterOptions>, (h: FakeHost) => void, LaunchEvent, string][] = [
    ["empty argv", {}, () => {}, { ...LAUNCH, start: { ...LAUNCH.start, argv: [] } }, "bad_start"],
    [
      "settings unwritable",
      {
        writeSettings: async () => {
          throw new Error("EACCES");
        },
      },
      () => {},
      LAUNCH,
      "settings_unwritable",
    ],
    [
      "the host's command fails",
      {},
      (h) => {
        h.runError = new Error("claude: command failed");
      },
      LAUNCH,
      "not_started",
    ],
  ];
  // The error Node.js has for a directory that is not there is that of a program that is not.
  const gone = new FakeHost();
  gone.runError = Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" });
  const r = await rig({}, gone);
  try {
    const cwd = "/nowhere/of/these/tests";
    await r.link.emit({ event: "launch", ...LAUNCH, start: { ...LAUNCH.start, cwd } });
    const { code, reason } = r.link.ops("adapter.failed").at(-1)?.params ?? {};
    assert.deepEqual([code, reason], ["not_started", `its directory ${cwd} does not exist`]);
  } finally {
    await r.done();
  }
  for (const [what, over, setup, event, code] of cases) {
    const host = new FakeHost();
    setup(host);
    const r = await rig(over, host);
    try {
      await r.link.emit({ event: "launch", ...event });
      assert.equal(r.link.ops("adapter.failed").at(-1)?.params["code"], code, what);
    } finally {
      await r.done();
    }
  }
});

// ---- 5. stop ----

test("stop: runs claude stop with the listed short id under the instance's host_env", async () => {
  const host = new FakeHost();
  host.dirs.set(WORK, [bg(S1, 88327, "default:dev")]);
  // The adapter's own environment carries more than the base variables: none of it reaches a
  // host command, which might start the resident process (4.11).
  const r = await rig(
    {
      env: {
        ...BASE_ENV,
        LC_ALL: "C",
        CLAUDECODE: "1",
        EXAMPLE_PROXY: "http://proxy.example:8080",
        CLAUDE_CONFIG_DIR: "/home/alice/.claude-other",
      },
    },
    host,
  );
  try {
    const work = { ...DEV, host_env: { CLAUDE_CONFIG_DIR: WORK } };
    await r.link.emit({
      event: "instances",
      instances: [work],
      scan: [{}, { CLAUDE_CONFIG_DIR: WORK }],
    });
    await r.link.emit({ event: "stop", ...work });
    const stop = host.commands.find((c) => c.args[0] === "stop");
    assert.deepEqual(stop?.args, ["stop", "37e39487"]);
    assert.deepEqual(stop?.env, { ...BASE_ENV, LC_ALL: "C", CLAUDE_CONFIG_DIR: WORK });
    // The version probe too: the default account, the base variables only.
    assert.deepEqual(host.versionEnvs.at(-1), { ...BASE_ENV, LC_ALL: "C" });
    // Its lists of the default environment carry no account variable at all.
    assert.ok(host.listEnvs.some((e) => e["CLAUDE_CONFIG_DIR"] === undefined));
    for (const e of host.listEnvs) {
      assert.equal(e["CLAUDECODE"], undefined);
      assert.equal(e["EXAMPLE_PROXY"], undefined);
    }
    await r.adapter.scanOnce();
    assert.equal(r.link.ops("adapter.exited").length, 1, "the next scan reports it exited");
  } finally {
    await r.done();
  }
});

// Fails if an instance the adapter started cannot be stopped while its list entry does not show
// its `id` (seen for a new session on a real host), or if a claimed one, for which no short id
// was printed, is stopped by a guess instead of being refused with the reason.
test("stop: listed without its id: stopped by the printed short id, else refused", async () => {
  const host = printsS1(new FakeHost());
  host.dirs.set(WORK, [{ ...bg(S1, 88327, "default:dev"), shortId: null }]);
  const r = await rig({}, host);
  try {
    r.link.responders.set("adapter.started", () => ({ instance: "1.1" }));
    await r.link.emit({ event: "launch", ...LAUNCH });
    await r.link.emit({ event: "stop", ...DEV, host_env: { CLAUDE_CONFIG_DIR: WORK } });
    const stop = host.commands.find((c) => c.args[0] === "stop");
    assert.deepEqual(stop?.args, ["stop", "37e39487"]);
  } finally {
    await r.done();
  }
  const claimed = new FakeHost();
  claimed.dirs.set(WORK, [{ ...bg(S1, 88327, "default:dev"), shortId: null }]);
  const r2 = await rig({}, claimed);
  try {
    const work = { ...DEV, host_env: { CLAUDE_CONFIG_DIR: WORK } };
    await r2.link.emit({
      event: "instances",
      instances: [work],
      scan: [{ CLAUDE_CONFIG_DIR: WORK }],
    });
    await r2.link.emit({ event: "stop", ...work });
    assert.equal(claimed.commands.filter((c) => c.args[0] === "stop").length, 0);
    assert.ok(
      r2.logs.some((l) => l.includes("no_short_id")),
      JSON.stringify(r2.logs),
    );
  } finally {
    await r2.done();
  }
});

test("stop: an instance already gone is reported exited once, even if a scan also sees it", async () => {
  const host = new FakeHost();
  const r = await rig({}, host);
  try {
    await r.link.emit({ event: "instances", instances: [DEV], scan: [{}] });
    await Promise.all([r.link.emit({ event: "stop", ...DEV }), r.adapter.scanOnce()]);
    await r.adapter.scanOnce();
    assert.equal(r.link.ops("adapter.exited").length, 1);
  } finally {
    await r.done();
  }
});

test("stop: ambiguous stops nothing; a failed list stops nothing", async () => {
  const host = new FakeHost();
  host.sessions = [
    bg(S1, 88327, "default:dev"),
    { ...bg("37e39487-ffff-4fff-8fff-ffffffffffff", 5, "x"), shortId: "37e39487" },
  ];
  const r = await rig({}, host);
  try {
    await r.link.emit({ event: "instances", instances: [DEV], scan: [{}] });
    await r.link.emit({ event: "stop", ...DEV });
    assert.equal(host.commands.filter((c) => c.args[0] === "stop").length, 0);
    assert.ok(r.logs.some((l) => l.includes("ambiguous")));
    host.failing.add("");
    await r.link.emit({ event: "stop", ...DEV });
    assert.equal(host.commands.filter((c) => c.args[0] === "stop").length, 0);
  } finally {
    await r.done();
  }
});

test("stop: unknown environment and not found: neither stopped nor reported", async () => {
  const host = new FakeHost();
  const r = await rig({}, host);
  try {
    await r.link.emit({ event: "instances", instances: [plain(DEV)] });
    await r.link.emit({ event: "stop", ...plain(DEV) });
    assert.equal(host.commands.length, 0);
    assert.equal(r.link.ops("adapter.exited").length, 0);
    assert.ok(r.logs.some((l) => l.includes("nothing stopped")));
    // The stop event's own host_env is enough.
    host.dirs.set(WORK, [bg(S1, 88327, "default:dev")]);
    await r.link.emit({ event: "stop", ...plain(DEV), host_env: { CLAUDE_CONFIG_DIR: WORK } });
    assert.deepEqual(host.commands.at(-1)?.args, ["stop", "37e39487"]);
  } finally {
    await r.done();
  }
});

// ---- 6. host commands ----

test("Limiter runs at most N at once and hands slots over in order", async () => {
  const limiter = new Limiter(2);
  let running = 0;
  let peak = 0;
  const task = (i: number) => async () => {
    running++;
    peak = Math.max(peak, running);
    await sleep(5);
    running--;
    return i;
  };
  const results = await Promise.all([1, 2, 3, 4, 5].map((i) => limiter.run(task(i))));
  assert.deepEqual(results, [1, 2, 3, 4, 5]);
  assert.equal(peak, 2);
  assert.equal(limiter.running, 0);
  await assert.rejects(
    limiter.run(async () => {
      throw new Error("x");
    }),
  );
  assert.equal(limiter.running, 0, "a failing task frees its slot");
});

// --- the session's record (4.14 transcript.open, decision 0036) ------------------------------------

test("hello declares transcript", async () => {
  const r = await rig();
  try {
    assert.equal(r.hellos[0]?.adapter.transcript, true);
  } finally {
    await r.done();
  }
});

const line = (text: string) =>
  JSON.stringify({ type: "user", timestamp: "2026-12-18T10:00:00Z", message: { content: text } });

test("transcript.open gives the last entries, follows, and stops on transcript.close", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-cc-transcript-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, `${S1}.jsonl`);
  writeFileSync(path, `${line("one")}\n${line("two")}\n`);
  const asked: [string, string][] = [];
  const r = await rig({
    transcriptPollMs: 5,
    findTranscript: async (configDir, sessionId) => {
      asked.push([configDir, sessionId]);
      return path;
    },
  });
  try {
    await r.link.emit({
      event: "instances",
      instances: [{ ...DEV, host_env: { CLAUDE_CONFIG_DIR: WORK } }],
      scan: [{}],
    });
    await r.link.emit({
      event: "transcript.open",
      tid: "t1",
      instance: "1.1",
      session_id: S1,
      tail: 1,
    });
    assert.deepEqual(asked, [[WORK, S1]], "looked under the instance's account");
    assert.deepEqual(r.link.ops("adapter.transcript")[0]?.params, {
      tid: "t1",
      entries: [{ at: "2026-12-18T10:00:00Z", kind: "user", text: "two" }],
      synced: true,
    });
    appendFileSync(path, `${line("three")}\n`);
    await until(() => r.link.ops("adapter.transcript").length === 2);
    assert.deepEqual(r.link.ops("adapter.transcript")[1]?.params, {
      tid: "t1",
      entries: [{ at: "2026-12-18T10:00:00Z", kind: "user", text: "three" }],
    });
    await r.link.emit({ event: "transcript.close", tid: "t1" });
    appendFileSync(path, `${line("four")}\n`);
    await sleep(40);
    assert.equal(r.link.ops("adapter.transcript").length, 2, "nothing after the close");
    // Line breaks for a stream that asks (#1096); the one above did not.
    appendFileSync(path, `${line("# five\n\n- a\tb")}\n`);
    const again = { event: "transcript.open", instance: "1.1", session_id: S1, tail: 1 } as const;
    await r.link.emit({ ...again, tid: "t2", line_breaks: true });
    await r.link.emit({ ...again, tid: "t3" });
    const [kept, flat] = ["t2", "t3"].map((tid) => {
      const sent = r.link.ops("adapter.transcript").find((s) => s.params["tid"] === tid);
      return ((sent?.params["entries"] ?? []) as { text: string }[])[0]?.text;
    });
    assert.deepEqual([kept, flat], ["# five\n\n- a\tb", "# five  - a b"]);
  } finally {
    await r.done();
  }
});

test("transcript.open ends gone for an instance not held or a session without a record", async () => {
  const r = await rig({ findTranscript: async () => null });
  try {
    await r.link.emit({ event: "instances", instances: [DEV], scan: [{}] });
    await r.link.emit({
      event: "transcript.open",
      tid: "a",
      instance: "9.9",
      session_id: S1,
      tail: 5,
    });
    await r.link.emit({
      event: "transcript.open",
      tid: "b",
      instance: "1.1",
      session_id: S1,
      tail: 5,
    });
    assert.deepEqual(
      r.link.ops("adapter.transcript").map((x) => x.params),
      [
        { tid: "a", entries: [], end: { reason: "gone" } },
        { tid: "b", entries: [], end: { reason: "gone" } },
      ],
    );
  } finally {
    await r.done();
  }
});

test("the default account's record is under the adapter's own configuration directory", async () => {
  const asked: string[] = [];
  const r = await rig({
    env: { ...BASE_ENV, HOME: "/home/alice" },
    findTranscript: async (configDir) => {
      asked.push(configDir);
      return null;
    },
  });
  try {
    await r.link.emit({ event: "instances", instances: [DEV], scan: [{}] });
    await r.link.emit({
      event: "transcript.open",
      tid: "a",
      instance: "1.1",
      session_id: S1,
      tail: 5,
    });
    assert.deepEqual(asked, ["/home/alice/.claude"]);
  } finally {
    await r.done();
  }
});

test("a record followed for a connection stops when the connection goes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-cc-transcript-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, `${S1}.jsonl`);
  writeFileSync(path, `${line("one")}\n`);
  const r = await rig({ transcriptPollMs: 5, findTranscript: async () => path });
  try {
    await r.link.emit({ event: "instances", instances: [DEV], scan: [{}] });
    await r.link.emit({
      event: "transcript.open",
      tid: "t1",
      instance: "1.1",
      session_id: S1,
      tail: 5,
    });
    r.link.close();
    await until(() => r.links.length === 2);
    const next = r.links[1];
    assert.ok(next);
    await next.attached;
    appendFileSync(path, `${line("two")}\n`);
    await sleep(40);
    assert.deepEqual(next.ops("adapter.transcript"), [], "the new connection never opened it");
  } finally {
    await r.done();
  }
});

test("a record found in two projects ends the stream unreadable", async () => {
  const { AmbiguousRecord } = await import("../src/adapters/transcript.ts");
  const r = await rig({
    findTranscript: async () => {
      throw new AmbiguousRecord("two projects");
    },
  });
  try {
    await r.link.emit({ event: "instances", instances: [DEV], scan: [{}] });
    await r.link.emit({
      event: "transcript.open",
      tid: "a",
      instance: "1.1",
      session_id: S1,
      tail: 5,
    });
    assert.deepEqual(
      r.link.ops("adapter.transcript").map((x) => x.params),
      [{ tid: "a", entries: [], end: { reason: "unreadable" } }],
    );
  } finally {
    await r.done();
  }
});

// Fails if a delivery written while a report waits for its answer does not have the next one sent,
// its status the same: the local process takes the session for busy until it hears idle again.
test("written while a report is not answered yet: the next scan reports all the same", async () => {
  const host = new FakeHost();
  host.sessions = [bg(S1, 88327, "default:dev")];
  const r = await rig({}, host);
  try {
    let answer: () => void = () => {};
    const held = new Promise<null>((resolve) => {
      answer = () => resolve(null);
    });
    r.link.responders.set("seat.report", () => held);
    const assigned = r.link.emit({
      event: "instances",
      instances: [DEV],
      scan: [{}],
    } as AdapterEvent);
    const scan = r.adapter.scanOnce();
    await until(() => r.link.ops("seat.report").length === 1);
    await r.link.emit(deliver());
    answer();
    await Promise.all([assigned, scan]);
    const n = r.link.ops("seat.report").length;
    await r.adapter.scanOnce();
    assert.equal(r.link.ops("seat.report").length, n + 1);
    await r.adapter.scanOnce();
    assert.equal(r.link.ops("seat.report").length, n + 1, "and not at every scan");
  } finally {
    await r.done();
  }
});

// Fails if the adapter keeps an error of its own to itself: the link would not report the launch
// failed (adapter-wire.test.ts), and the seat would stay stopped with nothing said.
test("what it throws at a launch goes to the link", async () => {
  const r = await rig();
  try {
    const broken = { event: "launch", ...LAUNCH, start: null };
    await assert.rejects(r.adapter.onEvent(broken as never), TypeError);
  } finally {
    await r.done();
  }
});
