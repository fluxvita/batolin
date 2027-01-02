// Several computers of a LAN network on one machine, for tests (#188): each a temporary data
// directory (a Sandbox, its own BATOLIN_HOME) with a complete local process started in this
// process (the real cloud link, its certificate pinned), used as a person uses it: the command
// line (main(), as a terminal runs it) and the local protocol (an operator's connection). Its
// process tree check says operator (this process, not a session's). `hub start` starts the hub
// as its real process, in the computer's own data directory.
//
// Using it (acceptance-chain.test.ts is the worked example):
//
// - A computer: `const box = await computer(t, "box")`. Everything it makes goes with the test:
//   its data directory, its passphrase file (`box.passFile`, holding PASS), its connections.
// - The command line: `await box.cli(["hub", "start", "--listen", "127.0.0.1:0", "--admin",
//   "joseph", "--passphrase-file", box.passFile, "--same-user"])` gives `{code, stdout, stderr}`.
//   `onLine` gets standard output line by line as it comes (device join's pending line, to
//   approve on another computer); `env` adds to its environment (a HOME of the test's own, for
//   commands that look there: never the real one).
// - Joining: `device join --lan 127.0.0.1:<port> --account lan:joseph --passphrase-file …`, its
//   pending line answered with `other.approve(userCode)` (device approve, said yes, PASS typed).
// - The local protocol: `request(op, params)` as an operator; `operator()` for a connection of
//   its own; `seat(line, name)` registers a seat and connects it by its credential (`send(to,
//   body)`); `queuedFor(line, seat)` reads what is queued for a seat. On a line on the hub,
//   everything is refused until its rules are pulled (5.0): wait for line.list's rules state to
//   be other than pending before reading a queue (acceptance-chain.test.ts rulesHere).
// - Switched off and on: `stopLocal()` stops its local process (its connection to the hub goes);
//   `startLocal()` starts a new one in the same data directory (a stopped one does not start
//   again: its store is closed).
// - Hubs: each hub a command starts (hub start, hub accept) has its pid noted when the command
//   returns (`hubPids()`), and is stopped by that pid after the test: SIGTERM, then SIGKILL; while
//   its data directory is there, only if the hub running in it is still that pid; never this
//   test's own process (a hub run in-process with startLanHub holds the lock under it).
//   `noteHub()` notes one started some other way.
// - The network, never the real one: everything listens on loopback addresses, so nothing is
//   advertised or multicast (5.11: a hub on loopback alone advertises nothing). The cloud link's
//   look for its hub by mDNS is a stand-in that finds nothing and counts (`seeks()`; assert 0).
//   Ask before a test that would listen off loopback, multicast or reach the internet.
// - A hand-over: a real hub process takes no loopback address for the new hub at hub.transfer;
//   run the old hub in-process from what hub start made (hub start, hub stop, then startLanHub
//   with addressCheck LOOPBACK_TOO and a recording mDNS transport) and put the new one on a
//   loopback address other than 127.0.0.1 (newHubPlace: ::1, or 127.0.0.2), which the address
//   check given in-process (LOOPBACK_TOO, the default here) takes.

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import type { TestContext } from "node:test";
import { type CommandContext, EXIT } from "../../src/cli/command.ts";
import { deviceApproveCommand } from "../../src/cli/commands/device-approve.ts";
import { COMMANDS, main } from "../../src/cli/main.ts";
import type { Client } from "../../src/client.ts";
import { type CloudFile, readCloudFile } from "../../src/cloud/cloud-file.ts";
import { HUB_LOG, hubDir, runningHub } from "../../src/hub/lan/control.ts";
import type { Found } from "../../src/hub/lan/mdns/service.ts";
import type { AddressCheck } from "../../src/hub/lan/moved.ts";
import { processAlive } from "../../src/local/lock.ts";
import { localParts } from "../../src/local/process.ts";
import { ProcessSnapshots } from "../../src/local/proctree.ts";
import type { Store } from "../../src/local/store/store.ts";
import { connect, identity, inProcessWithStore, Sandbox } from "../helpers.ts";
import { LOOPBACK_TOO } from "./lan-rig.ts";
import { bindable, freePort } from "./ports.ts";

/** The passphrase every computer's confirm key is under, in these tests. */
export const PASS = "correct horse battery staple";

/** Waits until `f` holds or `ms` pass; whether it holds. */
export async function until(f: () => boolean | Promise<boolean>, ms = 20_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (!(await f()) && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  return f();
}

export { bindable, freePort };

/**
 * A LAN address and a port for a new hub, both free here (the hub also takes 127.0.0.1); the
 * port off the ephemeral range (ports.ts).
 */
export async function newHubPlace(): Promise<{ address: string; port: number }> {
  for (const address of ["::1", "127.0.0.2"]) {
    if (!(await bindable(address, 0))) continue;
    return { address, port: await freePort("127.0.0.1", address) };
  }
  throw new Error("no loopback address other than 127.0.0.1 to stand in for a LAN address");
}

/** What a command run as a terminal runs it came to. */
export interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}

export interface Computer {
  name: string;
  sb: Sandbox;
  home: string;
  /** A file holding PASS, only the owner's: --passphrase-file's. */
  passFile: string;
  /**
   * The command line as a terminal runs it (main(), BATOLIN_HOME this computer's); `onLine`
   * gets its standard output line by line as it comes; `signal` stands for Ctrl-C.
   */
  cli(
    argv: string[],
    o?: {
      onLine?: (line: string) => void;
      signal?: AbortSignal;
      env?: NodeJS.ProcessEnv;
      /** Its standard error a terminal, where a person reads the notices (4.14). */
      terminal?: boolean;
    },
  ): Promise<Ran>;
  /**
   * Notes the pid of the hub running here (one started otherwise than by cli(), say through the
   * local protocol's hub.accept), to stop it after the test.
   */
  noteHub(): Promise<void>;
  /** The pids of the hubs noted, to be stopped after the test. */
  hubPids(): number[];
  /** An operator's connection to this computer's local process (closed after the test). */
  operator(): Promise<Client>;
  /** Its local process's store, for what no command does yet. */
  store(): Store;
  /** A local protocol request as an operator: its result. */
  request(op: string, params?: Record<string, unknown>): Promise<unknown>;
  /** The local process's cloud state (local.status's cloud.state). */
  cloudState(): string;
  /** Waits until its local process is connected to its hub; whether it is. */
  connected(ms?: number): Promise<boolean>;
  /** Stops its local process (as a computer switched off: its connection to the hub goes). */
  stopLocal(): void;
  /** Starts a local process again in its data directory (switched on again). */
  startLocal(): Promise<void>;
  /**
   * A seat `seat` on `line` registered by an operator and connected by its credential: what it
   * sends (msg.publish to seat.<to>), and the bodies queued for it (queue.list).
   */
  seat(
    line: string,
    seat: string,
  ): Promise<{
    send(to: string, body: string): Promise<Record<string, unknown>>;
    queued(): Promise<string[]>;
  }>;
  /** The bodies queued for seat `seat` on `line` (queue.list, a new operator's connection). */
  queuedFor(line: string, seat: string): Promise<string[]>;
  /** How often its cloud link looked for the hub (never on the network: a stand-in). */
  seeks(): number;
  /** cloud.json, or null. */
  cloudFile(): CloudFile | null;
  /**
   * `batolin device approve <userCode>` on this computer, the person answering yes and typing
   * PASS (device approve is used in a terminal only: these two are its terminal).
   */
  approve(userCode: string): Promise<Record<string, unknown>>;
}

/** A directory of the test's own, removed after it. */
function tempDir(t: TestContext, prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** What the computers of a test tell when it fails, each by its name. */
const scenes = new WeakMap<TestContext, Map<string, () => Promise<string>>>();
/** How long each may take: a local process that hangs must not hide the test's own failure. */
const SCENE_MS = 5_000;

/**
 * Has `scene` printed if the test fails, before anything of it is stopped (the first `after` of
 * the test prints every computer's): a failure that comes once in many runs is all there is to
 * learn from.
 */
function onFailure(t: TestContext, name: string, scene: () => Promise<string>): void {
  let of = scenes.get(t);
  if (of === undefined) {
    of = new Map();
    scenes.set(t, of);
    const all = of;
    t.after(async () => {
      // In Node since 21.7, not in the types here yet.
      if ((t as unknown as { passed: boolean }).passed) return;
      for (const [n, f] of all) {
        const late = new Promise<string>((r) =>
          setTimeout(r, SCENE_MS, "(no answer in time)").unref(),
        );
        const text = await Promise.race([f().catch((e) => `(not known: ${String(e)})`), late]);
        for (const line of text.split("\n")) t.diagnostic(`${n}: ${line}`);
      }
    });
  }
  of.set(name, scene);
}

/** A computer: its data directory, its local process started. */
export async function computer(
  t: TestContext,
  name: string,
  o: {
    addressCheck?: AddressCheck;
    /** What its look for the hub finds (mDNS stood in for); nothing by default. */
    discover?: () => Promise<Found[]>;
  } = {},
): Promise<Computer> {
  // Its local process's log, and what its commands came to.
  const logged: string[] = [];
  const note = (line: string) => void logged.push(`${new Date().toISOString()} ${line}`);
  onFailure(t, name, async () => {
    const cloud = ((await self.request("local.status")) as { cloud: unknown }).cloud;
    const out = [`cloud ${JSON.stringify(cloud)}`];
    for (const { line } of (await self.request("line.list")) as { line: string }[]) {
      const on = await connect(sb.home, { client: { kind: "cli", version: "0.0.0-test" }, line });
      clients.push(on);
      const ask = async (op: string, params = {}) => JSON.stringify(await on.request(op, params));
      out.push(`line ${line}: ${await ask("status.get")}`);
      const { events } = (await on.request("log.query", { limit: 100 })) as { events: unknown[] };
      for (const e of events) out.push(`line ${line}: event ${JSON.stringify(e)}`);
    }
    const hubLog = join(hubDir(sb.home), HUB_LOG);
    const hub = existsSync(hubLog) ? readFileSync(hubLog, "utf8").trimEnd().split("\n") : [];
    return [
      ...out,
      ...logged.slice(-200).map((l) => `log ${l}`),
      ...hub.slice(-100).map((l) => `hub.log ${l}`),
    ].join("\n");
  });
  // The hubs this computer starts (hub start, hub accept), their pids noted as soon as they run
  // and stopped after the test by them: nothing read from the data directory then, which may be
  // gone already.
  const hubs = new Set<number>();
  t.after(async () => {
    for (const pid of hubs) await stopByPid(pid, hubDir(sb.home));
  });
  const sb = new Sandbox(t);
  /**
   * Notes the pid of the hub running in this computer's data directory, if one is: never this
   * process's, a hub a test runs in-process (startLanHub) holding the directory's lock.
   */
  const noteHub = async () => {
    const pid = await runningHub(hubDir(sb.home));
    if (pid !== null && pid !== process.pid) hubs.add(pid);
  };
  const passFile = join(tempDir(t, "bl-pass-"), "pass");
  writeFileSync(passFile, `${PASS}\n`, { mode: 0o600 });
  // How often its cloud link looked for the hub (it never does on the network here).
  let seeks = 0;
  // The local process: stopped and started again as a new one in the same data directory (a
  // stopped one does not start again: its store is closed).
  const newLocal = () =>
    inProcessWithStore(t, sb, (store) => ({
      ...localParts(
        sb.paths,
        store,
        note,
        undefined,
        undefined,
        o.addressCheck ?? LOOPBACK_TOO,
        // Never looking for the hub on the network (mDNS): found nothing, counted.
        {
          discover: async () => {
            seeks += 1;
            return o.discover?.() ?? [];
          },
        },
      ),
      // This process, not a session's: an operator (4.2).
      snapshots: new ProcessSnapshots({
        read: async () => `${process.pid} 1 ${process.geteuid?.() ?? 0} x`,
      }),
      envReader: async () => null,
    }));
  let local = newLocal();
  await local.start(identity(sb.home));
  const env = { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin" };
  const clients: Client[] = [];
  t.after(() => {
    for (const c of clients) c.close();
  });
  const operator = async () => {
    const c = await connect(sb.home, { client: { kind: "cli", version: "0.0.0-test" } });
    clients.push(c);
    return c;
  };
  let shared: Client | null = null;
  const self: Computer = {
    name,
    sb,
    home: sb.home,
    passFile,
    store: () => local.store as Store,
    async cli(argv, opts = {}) {
      const out: string[] = [];
      const err: string[] = [];
      const stdout = new PassThrough();
      const stderr = Object.assign(new PassThrough(), { isTTY: opts.terminal === true });
      let partial = "";
      stdout.on("data", (d: Buffer) => {
        out.push(d.toString());
        partial += d.toString();
        for (let i = partial.indexOf("\n"); i >= 0; i = partial.indexOf("\n")) {
          opts.onLine?.(partial.slice(0, i));
          partial = partial.slice(i + 1);
        }
      });
      stderr.on("data", (d: Buffer) => err.push(d.toString()));
      const code = await main(
        argv,
        {
          env: { ...env, ...opts.env },
          stdin: Readable.from([]),
          stdout,
          stderr,
          ...(opts.signal === undefined ? {} : { signal: opts.signal }),
        },
        COMMANDS,
      );
      // A hub this command started (hub start, hub accept): its pid noted now.
      await noteHub();
      const ran = { code, stdout: out.join(""), stderr: err.join("") };
      note(`ran ${JSON.stringify([argv, ran])}`);
      return ran;
    },
    operator,
    noteHub,
    hubPids: () => [...hubs],
    async request(op, params = {}) {
      shared ??= await operator();
      const r = await shared.request(op, params);
      // A hub this computer's local process started (hub.accept): its pid noted too.
      if (op === "hub.accept") await noteHub();
      return r;
    },
    stopLocal() {
      for (const c of clients.splice(0)) c.close();
      shared = null;
      local.stop();
    },
    async startLocal() {
      local = newLocal();
      await local.start(identity(sb.home));
    },
    async queuedFor(line, seatName) {
      const op = await connect(sb.home, { client: { kind: "cli", version: "0.0.0-test" }, line });
      clients.push(op);
      return (
        (await op.request("queue.list", { seat: seatName })) as { message: { body?: unknown } }[]
      ).map((q) => String(q.message.body));
    },
    async seat(line, seatName) {
      const op = await connect(sb.home, { client: { kind: "cli", version: "0.0.0-test" }, line });
      clients.push(op);
      const { credential } = (await op.request("seat.register", { name: seatName })) as {
        credential: string;
      };
      const seat = await connect(sb.home, {
        client: { kind: "test", version: "0.0.0-test" },
        line,
        credential,
      });
      clients.push(seat);
      return {
        send: (to: string, body: string) =>
          seat.request("msg.publish", { subject: `seat.${to}`, body }) as Promise<
            Record<string, unknown>
          >,
        queued: async () =>
          (
            (await op.request("queue.list", { seat: seatName })) as {
              message: { body?: unknown };
            }[]
          ).map((q) => String(q.message.body)),
      };
    },
    seeks: () => seeks,
    cloudState: () => local.cloud?.status().state ?? "none",
    connected: (ms = 20_000) => until(() => local.cloud?.status().state === "connected", ms),
    cloudFile: () => {
      const f = readCloudFile(sb.home);
      return f.kind === "present" ? f.file : null;
    },
    async approve(userCode) {
      const results: unknown[] = [];
      const ctx = {
        env,
        stdin: Readable.from([]),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        signal: new AbortController().signal,
        json: true,
        language: async () => "en",
        inHostSession: async () => false,
        connect: operator,
        emit: (r: unknown) => results.push(r),
        readStdin: async () => "",
      } as unknown as CommandContext;
      const command = deviceApproveCommand({
        ask: async () => true,
        whose: async () => "mine",
        passphrase: async () => PASS,
      });
      await command.run(ctx, { values: {} as never, positionals: [userCode] });
      return results[0] as Record<string, unknown>;
    },
  };
  return self;
}

/**
 * Stops the process `pid` (a hub this test started): SIGTERM, then SIGKILL after 5 s. While its
 * data directory is still there, only when the hub running in it is still `pid`: a pid reused by
 * another process since is not signalled.
 */
export async function stopByPid(pid: number, dir: string): Promise<void> {
  // Never this test's own process (an in-process hub's lock names it).
  if (pid === process.pid || !processAlive(pid)) return;
  if (existsSync(dir) && (await runningHub(dir)) !== pid) return;
  process.kill(pid, "SIGTERM");
  const end = Date.now() + 5_000;
  while (processAlive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  if (processAlive(pid)) process.kill(pid, "SIGKILL");
}

/** `b` joins the hub at `port` as `name` of lan:joseph, approved on `a` (device approve). */
export async function joinTo(a: Computer, b: Computer, port: number, name: string): Promise<void> {
  const approvals: Promise<Record<string, unknown>>[] = [];
  const joined = await b.cli(
    [
      "device",
      "join",
      "--lan",
      `127.0.0.1:${port}`,
      "--account",
      "lan:joseph",
      "--name",
      name,
      "--passphrase-file",
      b.passFile,
      "--timeout",
      "30",
      "--json",
    ],
    {
      onLine: (line) => {
        const f = JSON.parse(line) as Record<string, unknown>;
        if (f["state"] === "pending") approvals.push(a.approve(f["user_code"] as string));
      },
    },
  );
  assert.equal(joined.code, EXIT.ok, joined.stderr + joined.stdout);
  assert.deepEqual(
    (await Promise.all(approvals)).map((r) => r["state"]),
    ["confirmed"],
  );
  assert.ok(await b.connected(), `${name}: ${b.cloudState()}`);
}

/**
 * Waits until `c` has team's rules (line.list's rules state no longer pending): until then,
 * everything on the line is refused there (5.0), reading a seat's queue too.
 */
export async function rulesHere(c: Computer): Promise<void> {
  const ok = await until(async () => {
    const listed = (await c.request("line.list")) as { line: string; rules: { state: string } }[];
    return listed.some((l) => l.line === "team" && l.rules.state !== "pending");
  }, 60_000);
  assert.ok(ok, `${c.name} has team's rules`);
}

/** Waits until `seat`'s queue on `c` holds `body`; its queue then. */
export async function arrives(c: Computer, seat: string, body: string): Promise<string[]> {
  let queued: string[] = [];
  const ok = await until(async () => {
    queued = await c.queuedFor("team", seat);
    return queued.includes(body);
  }, 30_000);
  assert.ok(ok, `${c.name}'s ${seat} has "${body}" (it has ${JSON.stringify(queued)})`);
  return queued;
}
