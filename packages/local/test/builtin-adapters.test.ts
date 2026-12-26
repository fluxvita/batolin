import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BUILTIN_BACKOFF,
  BUILTIN_STOP_GRACE_MS,
  BuiltinAdapters,
  type BuiltinChild,
  type BuiltinOptions,
} from "../src/local/builtin-adapters.ts";

// The supervisor of the adapters that come with batolin (4.13 "自带适配器的拉起"), with fake
// processes, a fake process table and a fake clock.

class FakeChild implements BuiltinChild {
  readonly pid: number;
  readonly connection = null;
  readonly signals: string[] = [];
  private fn: ((code: number | null, signal: NodeJS.Signals | null) => void) | null = null;
  constructor(pid: number) {
    this.pid = pid;
  }
  kill(signal: NodeJS.Signals): boolean {
    this.signals.push(signal);
    return true;
  }
  onExit(fn: (code: number | null, signal: NodeJS.Signals | null) => void): void {
    this.fn = fn;
  }
  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.fn?.(code, signal);
  }
}

function rig(over: Partial<BuiltinOptions> = {}) {
  let now = 1_000_000;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let nextTimer = 1;
  const children: FakeChild[] = [];
  const logs: string[] = [];
  let pid = 4000;
  const flags = { enabled: true, available: true, external: false };
  /** The hosts whose inherited connection was handed to the local process. */
  const adopted: string[] = [];
  const b = new BuiltinAdapters({
    hosts: ["claude-code"],
    enabled: () => flags.enabled,
    available: () => flags.available,
    externalConnected: () => flags.external,
    start: () => {
      const c = new FakeChild(++pid);
      children.push(c);
      return c;
    },
    adopt: (host) => adopted.push(host),
    backoff: BUILTIN_BACKOFF,
    stopGraceMs: BUILTIN_STOP_GRACE_MS,
    timers: {
      set: (fn, ms) => {
        const id = nextTimer++;
        timers.set(id, { at: now + ms, fn });
        return id;
      },
      clear: (h) => void timers.delete(h as number),
    },
    now: () => now,
    log: (l) => logs.push(l),
    ...over,
  });
  /** Moves the clock on by `ms`, firing the timers due (an iteration guard against loops). */
  const advance = (ms: number) => {
    const end = now + ms;
    for (let guard = 0; guard < 100; guard++) {
      const due = [...timers].filter(([, t]) => t.at <= end).sort((x, y) => x[1].at - y[1].at)[0];
      if (due === undefined) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = end;
  };
  const state = () => b.states()[0];
  return { b, children, logs, flags, adopted, advance, timers, state, at: () => now };
}

// Fails if the adapter is not started at start, or its states are not starting, then running
// once connected.
test("started; starting, then running once connected", () => {
  const r = rig();
  r.b.start();
  assert.equal(r.children.length, 1);
  const c = r.children[0] as FakeChild;
  assert.equal(r.state()?.state, "starting");
  assert.equal(r.state()?.pid, c.pid);
  r.b.connected("claude-code", true);
  assert.equal(r.state()?.state, "running");
  r.b.connected("claude-code", false);
  assert.equal(r.state()?.state, "starting");
  assert.equal(r.b.manages("claude-code"), true);
});

// Fails if builtin false starts the adapter, or the state is not disabled, or such a host is
// still managed (an external adapter refused).
test("builtin false: not started, disabled, not managed", () => {
  const r = rig();
  r.flags.enabled = false;
  r.b.start();
  assert.equal(r.children.length, 0);
  assert.equal(r.state()?.state, "disabled");
  assert.equal(r.b.manages("claude-code"), false);
});

// Fails if an exited adapter is not started again after 1 s doubling up to 60 s, or a 60 s run
// does not reset it, or last_exit is not the exit code or the signal's name.
test("an exit: started again after 1 s, doubling up to 60 s; a 60 s run resets it", () => {
  const r = rig();
  r.b.start();
  const waits: number[] = [];
  for (let i = 0; i < 8; i++) {
    const before = r.children.length;
    r.children.at(-1)?.exit(1);
    assert.equal(r.state()?.state, "backoff");
    assert.equal(r.state()?.last_exit, 1);
    const wait = Date.parse(r.state()?.next_start_at ?? "") - r.at();
    waits.push(wait);
    r.advance(wait - 1);
    assert.equal(r.children.length, before, "not before the backoff");
    r.advance(1);
    assert.equal(r.children.length, before + 1, "started again");
  }
  assert.deepEqual(waits, [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
  r.advance(60_000);
  r.children.at(-1)?.exit(null, "SIGKILL");
  assert.equal(r.state()?.last_exit, "SIGKILL");
  assert.equal(Date.parse(r.state()?.next_start_at ?? "") - r.at(), 1_000);
});

// Fails if a start that throws is not retried with the backoff.
test("a start that throws is retried after the backoff", () => {
  let fail = true;
  const r = rig({
    start: () => {
      if (fail) throw new Error("spawn failed");
      return new FakeChild(77);
    },
  });
  r.b.start();
  assert.equal(r.state()?.state, "backoff");
  assert.equal(r.state()?.last_exit, "spawn_failed");
  fail = false;
  r.advance(1_000);
  assert.equal(r.state()?.state, "starting");
});

// Fails if the adapter is started while its command is not on PATH, or is not started at the
// next check once it is.
test("the host's command not on PATH: unavailable until a check finds it", () => {
  const r = rig();
  r.flags.available = false;
  r.b.start();
  assert.equal(r.children.length, 0);
  assert.equal(r.state()?.state, "unavailable");
  assert.equal(r.b.manages("claude-code"), true, "an external adapter is still refused");
  r.b.reconcile();
  assert.equal(r.logs.filter((l) => l.includes("not on PATH")).length, 1, "logged once");
  r.flags.available = true;
  r.b.reconcile();
  assert.equal(r.children.length, 1);
  assert.equal(r.state()?.state, "starting");
});

// Fails if a host found since (batolin start records it) is still said to be missing when somebody
// asks, its adapter started only at the next check; or if one that is not there, or runs, is started.
test("asked how they stand: a host found since is started at once", () => {
  const r = rig();
  r.b.lookAgain();
  assert.equal(r.children.length, 0, "not before it began");
  r.flags.available = false;
  r.b.start();
  r.b.lookAgain();
  assert.deepEqual([r.children.length, r.state()?.state], [0, "unavailable"]);
  r.flags.available = true;
  r.b.lookAgain();
  assert.deepEqual([r.children.length, r.state()?.state], [1, "starting"]);
  r.b.lookAgain();
  assert.equal(r.children.length, 1);
});

// Fails if the program of a host that a person turned off is still looked for at every question.
test("asked how they stand: one turned off is not looked for", () => {
  let asked = 0;
  const r = rig({
    available: () => {
      asked++;
      return false;
    },
  });
  r.b.start();
  assert.equal(r.state()?.state, "unavailable");
  r.b.lookAgain();
  const before = asked;
  assert.ok(before > 1, "looked for while it is on");
  r.flags.enabled = false;
  r.b.lookAgain();
  assert.equal(asked, before);
  assert.equal(r.state()?.state, "disabled");
});

// Fails if builtin becoming false does not SIGTERM the running adapter, or not SIGKILL it after
// 10 s, or the state is not stopping then disabled, or it is started again.
test("builtin true → false: SIGTERM, stopping, SIGKILL after 10 s, then disabled", () => {
  const r = rig();
  r.b.start();
  const c = r.children[0] as FakeChild;
  r.flags.enabled = false;
  r.b.reconcile();
  assert.deepEqual(c.signals, ["SIGTERM"]);
  assert.equal(r.state()?.state, "stopping");
  r.b.reconcile();
  assert.deepEqual(c.signals, ["SIGTERM"], "not signalled again by a later check");
  r.advance(BUILTIN_STOP_GRACE_MS - 1);
  assert.deepEqual(c.signals, ["SIGTERM"]);
  r.advance(1);
  assert.deepEqual(c.signals, ["SIGTERM", "SIGKILL"]);
  c.exit(null, "SIGKILL");
  assert.equal(r.state()?.state, "disabled");
  r.advance(120_000);
  assert.equal(r.children.length, 1, "not started again");
});

// Fails if an adapter stopped for builtin false is not started at once when it exits after
// builtin became true again (it would wait for the next check, in backoff with no time due).
test("builtin true → false → true while stopping: started again when it exits", () => {
  const r = rig();
  r.b.start();
  const c = r.children[0] as FakeChild;
  r.flags.enabled = false;
  r.b.reconcile();
  assert.equal(r.state()?.state, "stopping");
  r.flags.enabled = true;
  r.b.reconcile();
  assert.equal(r.children.length, 1, "not a second one while the first is stopping");
  c.exit(null, "SIGTERM");
  assert.equal(r.children.length, 2, "started at once");
  assert.equal(r.state()?.state, "starting");
});

// Fails if quiesce does not keep anything from starting (the local process is stopping), from
// a pending backoff or from a check.
test("quiesce: nothing started from a backoff or a check", () => {
  const r = rig();
  r.b.start();
  r.children[0]?.exit(1);
  r.b.quiesce();
  r.advance(120_000);
  r.b.reconcile();
  assert.equal(r.children.length, 1);
  assert.equal(r.timers.size, 0);
});

// Fails if builtin becoming true starts the adapter while an external one is still connected,
// or does not start it once that one is gone.
test("builtin false → true: the external adapter stays; started once it is gone", () => {
  const r = rig();
  r.flags.enabled = false;
  r.flags.external = true;
  r.b.start();
  r.flags.enabled = true;
  r.b.reconcile();
  assert.equal(r.children.length, 0, "the external adapter stays connected");
  assert.equal(r.state()?.state, "waiting_external");
  r.flags.external = false;
  r.b.reconcile();
  assert.equal(r.children.length, 1);
});

// Fails if stop does not SIGTERM, or does not SIGKILL one still running after 10 s, or an
// adapter is started again after stop (from an exit or a pending backoff).
test("stop: SIGTERM, SIGKILL after 10 s, nothing started again", async () => {
  const r = rig();
  r.b.start();
  const c = r.children[0] as FakeChild;
  const stopped = r.b.stop();
  assert.deepEqual(c.signals, ["SIGTERM"]);
  assert.equal(r.state()?.state, "stopping");
  r.advance(BUILTIN_STOP_GRACE_MS);
  assert.deepEqual(c.signals, ["SIGTERM", "SIGKILL"]);
  c.exit(null, "SIGKILL");
  await stopped;
  r.advance(120_000);
  assert.equal(r.children.length, 1, "not started again");

  const w = rig();
  w.b.start();
  w.children[0]?.exit(1);
  await w.b.stop();
  w.advance(120_000);
  assert.equal(w.children.length, 1);
  assert.equal(w.timers.size, 0, "no timer left");
});

// Fails if a host its supervisor is told not to have an adapter for (Antigravity not enabled) is
// started, listed in states (local.status would show it to everyone), its connections refused
// `taken`, or its running adapter kept once it is turned off; or once on again, not started.
test("active false: not started, not listed, not managed; turned off, stopped", () => {
  let on = false;
  const r = rig({
    hosts: ["claude-code", "antigravity"],
    active: (h) => h !== "antigravity" || on,
  });
  r.b.start();
  assert.equal(r.children.length, 1, "claude-code only");
  assert.deepEqual(
    r.b.states().map((s) => s.host),
    ["claude-code"],
  );
  assert.equal(r.b.manages("antigravity"), false);
  assert.equal(r.b.manages("claude-code"), true);
  assert.ok(!r.logs.some((l) => l.includes("antigravity")), r.logs.join("\n"));
  on = true;
  r.b.reconcile();
  assert.equal(r.children.length, 2);
  assert.equal(r.b.manages("antigravity"), true);
  assert.deepEqual(
    r.b.states().map((s) => s.host),
    ["claude-code", "antigravity"],
  );
  on = false;
  r.b.reconcile();
  assert.deepEqual(r.children[1]?.signals, ["SIGTERM"]);
  assert.deepEqual(
    r.b.states().map((s) => [s.host, s.state]),
    [
      ["claude-code", "starting"],
      ["antigravity", "stopping"],
    ],
    "listed while it stops",
  );
  r.children[1]?.exit(0);
  r.advance(BUILTIN_BACKOFF.maxMs);
  assert.deepEqual(
    r.b.states().map((s) => s.host),
    ["claude-code"],
  );
  assert.equal(r.children.length, 2, "not started again");
});

// Fails if an adapter whose host is to have none any more is stopped while instances still end
// through it (4.8: a batch that runs would be cut short), is kept once they have, or one that
// does not run is started for them.
test("finishing: kept until its instances ended, then stopped; never started for them", () => {
  let on = true;
  let instances = true;
  const r = rig({ hosts: ["dsh"], active: () => on, finishing: () => instances });
  r.b.start();
  on = false;
  r.b.reconcile();
  assert.deepEqual(r.children[0]?.signals, []);
  instances = false;
  r.b.reconcile();
  assert.deepEqual(r.children[0]?.signals, ["SIGTERM"]);
  r.children[0]?.exit(0);
  instances = true;
  r.b.reconcile();
  r.advance(BUILTIN_BACKOFF.maxMs);
  assert.equal(r.children.length, 1);
});

// Fails if an adapter goes on with an executable that is another by now, is stopped in the middle
// of its work for that, or is stopped although there is none to start it with instead; or one
// gone while the adapter runs is not looked for.
test("its host's executable changed: started again with it, not while busy", () => {
  let exe: string | null = "/shell/dsh";
  let busy = true;
  let looked = 0;
  const refind = () => void looked++;
  const r = rig({ hosts: ["dsh"], exe: () => exe, busy: () => busy, refind });
  r.b.start();
  r.b.reconcile();
  assert.deepEqual(r.children[0]?.signals, []);
  assert.equal(looked, 0);
  // Gone while it runs: looked for again, and not stopped for nothing.
  exe = null;
  r.b.reconcile();
  assert.equal(looked, 1);
  exe = "/install/dsh";
  r.b.reconcile();
  assert.deepEqual(r.children[0]?.signals, [], "busy");
  busy = false;
  r.b.reconcile();
  assert.deepEqual(r.children[0]?.signals, ["SIGTERM"]);
  r.children[0]?.exit(0);
  assert.equal(r.children.length, 2);
  r.b.reconcile();
  assert.deepEqual(r.children[1]?.signals, []);
});

// Fails if the Antigravity adapter is started for a person who never turned it on: it reads the
// program's conversation lists, so its default is off (4.15 `adapters.<host>.enabled`), also with
// no configuration adopted; or if another host's builtin adapter is held to that switch.
test("builtinActive: Antigravity only once enabled; other hosts always", async () => {
  const { builtinActive } = await import("../src/local/process.ts");
  const { validateConfig } = await import("../src/protocol/config.ts");
  const with_ = (adapters: Record<string, unknown> | undefined) => {
    const parsed = validateConfig(
      JSON.stringify({ version: 1, ...(adapters ? { adapters } : {}) }),
    );
    assert.ok(parsed.config, JSON.stringify(parsed.problems));
    return builtinActive(() => parsed.config);
  };
  assert.equal(builtinActive(() => null)("antigravity"), false, "no configuration adopted");
  assert.equal(with_(undefined)("antigravity"), false, "not written");
  assert.equal(with_({ antigravity: {} })("antigravity"), false, "the host listed, not enabled");
  assert.equal(with_({ antigravity: { enabled: false } })("antigravity"), false);
  assert.equal(with_({ antigravity: { enabled: true } })("antigravity"), true);
  assert.equal(builtinActive(() => null)("claude-code"), true);
  assert.equal(with_({ "claude-code": { enabled: false } })("claude-code"), true);
});

// Fails if the dsh adapter is started for a person who never took a dsh account in: it reads
// dsh's sessions directory, so it waits for an account taken in (4.14: `adapters.dsh.env`
// written, as account add writes it for ~/.dsh, or an entry of its `scan`), never for dsh merely
// being on PATH, nor for an `adapters.dsh` holding other settings only (`claim`, say).
test("builtinActive: dsh only once an account of it is taken in", async () => {
  const { builtinActive } = await import("../src/local/process.ts");
  const { validateConfig } = await import("../src/protocol/config.ts");
  const with_ = (adapters: Record<string, unknown> | undefined) => {
    const parsed = validateConfig(
      JSON.stringify({ version: 1, ...(adapters ? { adapters } : {}) }),
    );
    assert.ok(parsed.config, JSON.stringify(parsed.problems));
    return builtinActive(() => parsed.config);
  };
  assert.equal(builtinActive(() => null)("dsh"), false, "no configuration adopted");
  assert.equal(with_(undefined)("dsh"), false, "not written");
  assert.equal(with_({ "claude-code": {} })("dsh"), false, "another host's account");
  assert.equal(with_({ dsh: {} })("dsh"), false, "listed, no account taken in");
  assert.equal(with_({ dsh: { claim: "launched" } })("dsh"), false, "other settings only");
  assert.equal(with_({ dsh: { env: {} } })("dsh"), true, "the default account taken in");
  assert.equal(with_({ dsh: { scan: [{ DSH_HOME: "/home/alice/.dsh-work" }] } })("dsh"), true);
  // Codex the same: ~/.codex is a person's own until they take it in.
  assert.equal(with_({ dsh: { env: {} } })("codex"), false);
  assert.equal(with_({ codex: { claim: "launched" } })("codex"), false);
  assert.equal(with_({ codex: { env: {} } })("codex"), true);
});

// Fails if a host whose default account is a person's to take in has its version read in it: a run
// for the version alone may write there (codex does).
test("explicit hosts: the version is read with an account directory of its own", async () => {
  const { BUILTIN_HOST_LOOKUP, BUILTIN_HOSTS, explicitDefault } = await import(
    "../src/local/builtin-adapters.ts"
  );
  const explicit = BUILTIN_HOSTS.filter((h) => explicitDefault(h));
  assert.deepEqual(
    explicit.map((h) => [h, BUILTIN_HOST_LOOKUP[h]?.scratchEnv]),
    [
      ["dsh", "DSH_HOME"],
      ["codex", "CODEX_HOME"],
    ],
  );
  // One login, and its own directories are no more to be touched for it.
  const xdg = ["CONFIG", "DATA", "STATE", "CACHE"].map((d) => `XDG_${d}_HOME`);
  assert.deepEqual(BUILTIN_HOST_LOOKUP["opencode"]?.scratchEnv, xdg);
});

// Fails if a host with one login (Antigravity) counts as an account taken in while it is not
// enabled: an entry holding other settings only (claim, as a real-machine test writes) put it in
// configured_accounts, and so made hub start ask for --same-user; or an enabled one is left out.
test("configured_accounts: a host with one login only once enabled", async () => {
  const { configuredAccounts } = await import("../src/local/admin.ts");
  const { validateConfig } = await import("../src/protocol/config.ts");
  const hosts = (adapters: Record<string, unknown>) => {
    const parsed = validateConfig(JSON.stringify({ version: 1, adapters }));
    assert.ok(parsed.config, JSON.stringify(parsed.problems));
    return (configuredAccounts(parsed.config) ?? []).map((a) => a.host);
  };
  assert.deepEqual(hosts({ antigravity: { claim: "launched" } }), []);
  assert.deepEqual(hosts({ antigravity: { enabled: false } }), []);
  assert.deepEqual(hosts({ antigravity: { enabled: true } }), ["antigravity"]);
  assert.deepEqual(hosts({ opencode: { claim: "launched" } }), []);
  assert.deepEqual(hosts({ opencode: { enabled: true } }), ["opencode"]);
  assert.deepEqual(hosts({ "claude-code": { claim: "launched" } }), ["claude-code"]);
  // An adapter that declares one login is held to it too; one that declares config_dir is not.
  const declared = (accounts: "single" | "config_dir") => () => ({ accounts });
  const parsed = validateConfig(JSON.stringify({ version: 1, adapters: { other: {} } }));
  assert.deepEqual(configuredAccounts(parsed.config, null, declared("single")), []);
  assert.equal(configuredAccounts(parsed.config, null, declared("config_dir"))?.length, 1);
});
