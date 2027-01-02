import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { subscribe } from "node:diagnostics_channel";
import * as fs from "node:fs";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { after, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { PROTOCOL_VERSION } from "@fluxvita/batolin-protocol/limits.ts";
import { languageForTests } from "../src/cli/language.ts";
import { processTreeForTests } from "../src/cli/session-env.ts";
import { Client, type ConnectOptions, LOCAL_MAIN } from "../src/client.ts";
import { certificateFingerprint } from "../src/cloud/cloud-file.ts";
import { unlistedForTests } from "../src/cloud/line-names.ts";
import { type CheckedHome, HOME_ENV, type Paths, pathsFor } from "../src/home.ts";
import { makeCertificate } from "../src/hub/lan/certificate.ts";
import { CLAUDE_CODE_MAIN } from "../src/local/builtin-adapters.ts";
import type { RequestContext } from "../src/local/connections.ts";
import { LocalProcess, type Registry } from "../src/local/process.ts";
import { processTableForTests } from "../src/local/proctree.ts";
import { Setting } from "../src/local/store/setting.ts";
import { Store } from "../src/local/store/store.ts";
import { LocalLog } from "../src/log.ts";
import { startsOf, traceOf } from "./start-trace.ts";

// A line named in a frame to or from a hub where line-names.ts does not say so: with another name
// there than here, it would go to the wrong one. The file fails, whichever of its tests it was in.
const unlisted = new Set<string>();
unlistedForTests.found = (where) => void unlisted.add(where);
process.on("exit", () => {
  if (unlisted.size === 0) return;
  process.exitCode = 1;
  process.stderr.write(
    `a line is named where src/cloud/line-names.ts does not list it: ${[...unlisted].join("; ")}\n`,
  );
});

// The tests' own process tree may be a host session's (they may run inside one): the command
// line's process tree check says operator unless a test passes its own (Io.inHostSession).
processTreeForTests.inHostSession = async () => false;
processTreeForTests.hostOfSession = async () => null;
// Nor in the language this computer is set to.
languageForTests.apple = () => null;
// The same for a local process run in this one: this test is where the process tree begins.
processTableForTests.root = process.pid;
// And for the ones started as processes of their own, through a preload of this directory's.
process.env["BL_TEST_ROOT_PID"] = String(process.pid);
process.env["NODE_OPTIONS"] =
  `${process.env["NODE_OPTIONS"] ?? ""} --import=${new URL("./root-tree.ts", import.meta.url).href}`.trim();

export { LOCAL_MAIN };

// ---- Never without the guard ----
//
// scripts/test-guard.ts keeps the tests off the person's files, accounts and programs. It is there
// only when loaded by the way the tests are run; without it they would go on, and nothing said.

if ((globalThis as Record<symbol, unknown>)[Symbol.for("batolin.test-guard")] !== true) {
  throw new Error(
    "the tests' guard is not loaded: run them with pnpm test, or with node --test --import ../../scripts/test-stdout.ts",
  );
}

// ---- Never the user's real data directory ------------------------------------------------
//
// A test that reaches the default location (no BATOLIN_HOME, or code that ignores it) would
// create the user's real ~/.batolin and start a local process there. So every test file that
// imports these helpers runs with HOME pointing at a throwaway directory (the default location
// then lies inside it, for this process and every child it starts), and fails if the real
// ~/.batolin changed during the run.
//
// The user may run batolin for real meanwhile (an acceptance on this computer), its local process
// writing in ~/.batolin. That one holds the directory's lock (local.pid) and is no process these
// tests started: while such a process holds it, before the run or after it, a change is taken
// for its own and not failed. A guardrail, not a boundary: a test that wrote there while the
// user's local process ran would go unnoticed then.

const REAL_HOME = homedir();
const REAL_DATA_DIR = join(REAL_HOME, ".batolin");

function snapshotOf(path: string): string {
  try {
    const st = lstatSync(path, { bigint: true });
    return `${st.ino}:${st.mtimeNs}:${st.ctimeNs}`;
  } catch {
    return "absent";
  }
}

/**
 * The pid in the real data directory's lock when it is a live process that is neither this
 * process nor one it started (the user's own local process), else null.
 */
function foreignHolder(): number | null {
  let pid: number;
  try {
    const lock = join(REAL_DATA_DIR, "local.pid");
    if (!lstatSync(lock).isFile()) return null;
    pid = Number.parseInt(readFileSync(lock, "utf8").trim(), 10);
  } catch {
    return null;
  }
  if (!Number.isInteger(pid) || pid <= 0 || !alive(pid)) return null;
  const parents = new Map<number, number>();
  for (const l of ps(["-A", "-o", "pid=,ppid="]).split("\n")) {
    const [a, b] = l.trim().split(/\s+/).map(Number);
    if (a !== undefined && b !== undefined && Number.isInteger(a)) parents.set(a, b);
  }
  for (let p: number | undefined = pid, n = 0; p !== undefined && p > 1 && n < 64; n++) {
    if (p === process.pid) return null;
    p = parents.get(p);
  }
  return pid;
}

const realDataDirBefore = snapshotOf(REAL_DATA_DIR);
/** The working directory before any in-process local process entered its data directory. */
const ORIGINAL_CWD = process.cwd();

/** HOME for the tests: a throwaway directory, short enough for socket paths. */
export const TEST_HOME = realpathSync(mkdtempSync(join(tmpdir(), "bl-home-")));
process.env["HOME"] = TEST_HOME;

// ---- Never the user's real host sessions -------------------------------------------------
//
// A local process started for real (by a test, or by a client autospawning it) starts the
// Claude Code adapter that comes with batolin (4.13), which lists and claims the host's sessions.
// Two layers keep it off the user's own: every Sandbox writes a config.json with that adapter
// off (builtin false) unless a test asks for none; and this process and every child it starts
// run with HOME the throwaway one above, which is what the adapter's host commands use for the
// default account (they carry only the base variables), and with an empty Claude configuration
// directory for anything else that reads it. An adapter started anyway lists nothing of the
// user's.

/** The Claude configuration directory for the tests: empty, inside TEST_HOME. */
export const TEST_CLAUDE_CONFIG_DIR = join(TEST_HOME, ".claude-config");
mkdirSync(TEST_CLAUDE_CONFIG_DIR, { mode: 0o700 });
process.env["CLAUDE_CONFIG_DIR"] = TEST_CLAUDE_CONFIG_DIR;

/**
 * The config.json a Sandbox starts with: the adapter that comes with batolin off, and sessions
 * seats by their names (4.2), as on a computer that had batolin before 0.7.1.
 */
export const SANDBOX_CONFIG = {
  version: 1,
  adapters: { "claude-code": { builtin: false, claim: "named" } },
};

after(() => {
  const underTest = (home: string) => home.startsWith(`${TEST_HOME}${sep}`);
  for (const pid of [...localPidsWhere(underTest), ...adapterPidsWhere(underTest)]) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Gone.
    }
  }
  removeTree(TEST_HOME);
  if (snapshotOf(REAL_DATA_DIR) !== realDataDirBefore) {
    const holder = holderBefore ?? foreignHolder();
    if (holder !== null) return;
    throw new Error(
      `a test changed the real data directory ${REAL_DATA_DIR}; tests must never touch it ` +
        "(no batolin of the user's held it: one started and stopped during the run would " +
        "look like this too)",
    );
  }
});

/** Throws if `path` is in the user's real home directory. */
export function assertNotRealHome(path: string): void {
  if (path === REAL_HOME || path.startsWith(`${REAL_HOME}${sep}`)) {
    throw new Error(`a test reached ${path}, inside the real home directory`);
  }
}
/**
 * Throws if the tests run as root. Root bypasses permission checks, so tests of permission
 * semantics would pass (or fail) for the wrong reason; they must fail loudly instead.
 */
export function assertNotRoot(): void {
  if (process.geteuid?.() === 0) {
    throw new Error("these tests must not run as root (euid 0): root bypasses permission checks");
  }
}

/** A local process's start that takes this long is printed: a client waits 5 seconds. */
const LONG_START_MS = 3000;

export const HELLO = fileURLToPath(new URL("../scripts/hello.ts", import.meta.url));

export interface Result {
  code: number | null;
  /** The signal that ended it, when one did (code is then null). */
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

export interface Running {
  child: ChildProcess;
  done: Promise<Result>;
}

/**
 * A throwaway data directory with helpers to drive real processes against it. Tests never
 * touch the user's own data directory.
 */
export class Sandbox {
  readonly home: string;
  readonly paths: Paths;
  /**
   * Leaves its store as whoever made it did: by this version, sessions are no seats by their names
   * (4.2). Else they are, as on a computer that had batolin before.
   */
  storeAsMade = false;
  private readonly children = new Set<ChildProcess>();

  /**
   * `config: false` leaves the data directory without config.json (a test of that case); a
   * local process started in it then starts the adapter that comes with batolin, which only the
   * empty Claude configuration directory keeps off the user's sessions.
   */
  constructor(t: TestContext, options: { config?: boolean } = {}) {
    // Keep the path short: unix socket paths are capped at ~104 bytes on macOS.
    this.home = realpathSync(mkdtempSync(join(tmpdir(), "bl-")));
    assertNotRealHome(this.home);
    this.paths = pathsFor(this.home);
    t.after(async () => {
      try {
        await this.sayLongStart(t);
      } finally {
        this.cleanup();
      }
    });
    if (options.config !== false && !existsSync(join(this.home, "config.json"))) {
      writeFileSync(join(this.home, "config.json"), `${JSON.stringify(SANDBOX_CONFIG)}\n`, {
        mode: 0o600,
      });
    }
  }

  env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return { ...process.env, [HOME_ENV]: this.home, ...extra };
  }

  /** Runs `node <script>` with this sandbox's environment. */
  spawn(script: string, extra: NodeJS.ProcessEnv = {}): Running {
    const child = spawn(process.execPath, [script], {
      env: this.env(extra),
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.children.add(child);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on("data", (d: Buffer) => out.push(d));
    child.stderr?.on("data", (d: Buffer) => err.push(d));
    const done = new Promise<Result>((resolve) => {
      child.on("close", (code, signal) => {
        this.children.delete(child);
        resolve({
          code,
          signal,
          stdout: Buffer.concat(out).toString("utf8"),
          stderr: Buffer.concat(err).toString("utf8"),
        });
      });
    });
    return { child, done };
  }

  /**
   * Runs a client (scripts/hello.ts) that says hello to the local process, starting it if
   * needed; asserts success and returns its output ({v, caller, limits}).
   */
  async hello(): Promise<Record<string, unknown>> {
    const r = await this.spawn(HELLO).done;
    if (r.code !== 0) throw new Error(`hello exited ${r.code ?? r.signal}: ${r.stderr}`);
    return JSON.parse(r.stdout) as Record<string, unknown>;
  }

  localPid(): number {
    return Number.parseInt(readFileSync(this.paths.pid, "utf8"), 10);
  }

  localPidOrNull(): number | null {
    try {
      return this.localPid();
    } catch {
      return null;
    }
  }

  async killLocal(signal: NodeJS.Signals = "SIGKILL"): Promise<void> {
    const pid = this.localPid();
    process.kill(pid, signal);
    await until(() => !alive(pid));
  }

  raw(allowHalfOpen = false): Promise<RawConn> {
    return RawConn.open(this.paths.socket, allowHalfOpen);
  }

  /**
   * Prints the steps of a local process's start that took long (#607), whether or not the test
   * failed of it. One a client gave up on is given some time more: whether it comes up at all.
   */
  private async sayLongStart(t: TestContext): Promise<void> {
    let starts = startsOf(this.home);
    if (starts === null || starts.tookMs < LONG_START_MS) return;
    const until = Date.now() + 10_000;
    while (starts !== null && !starts.up && localPids(this.home).length > 0 && Date.now() < until) {
      await sleep(50);
      starts = startsOf(this.home);
    }
    t.diagnostic(`a local process was long in starting (#607):\n${starts?.text ?? ""}`);
  }

  cleanup(): void {
    for (const child of this.children) child.kill("SIGKILL");
    for (const pid of [...localPids(this.home), ...adapterPidsWhere((h) => h === this.home)]) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Gone.
      }
    }
    rmSync(traceOf(this.home), { force: true });
    removeTree(this.home);
  }
}

/** Removes a directory tree, first dropping ACLs (a deny-delete entry would block it on macOS). */
export function removeTree(path: string): void {
  // A test may leave a directory without write or search permission (a write meant to fail):
  // given back first, or what is in it stays behind.
  try {
    execFileSync("/bin/chmod", ["-R", "u+rwx", path], { stdio: "ignore" });
  } catch {
    // Gone already.
  }
  if (process.platform === "darwin") {
    try {
      execFileSync("/bin/chmod", ["-RN", path], { stdio: "ignore" });
    } catch {
      // Gone already, or nothing to drop.
    }
  }
  // Retried: a process just stopped (an adapter's host command) may still be writing in it.
  rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

/** Messages pushed as they come, not gathered (4.6): for the tests that are not about that. */
export const AT_ONCE = { idle: 0, busy: 0 };

/**
 * A local process run inside the test process (to reach its internals). Whatever the test
 * does, it is stopped and the working directory restored when the test ends, so a failing
 * assertion cannot leave a server open that keeps the test runner from exiting.
 */
export function inProcess(
  t: TestContext,
  sb: Sandbox,
  extra: Partial<Registry> = {},
): LocalProcess {
  const cwd = ORIGINAL_CWD;
  // The fixed hook entry is left alone unless a test asks for it: whether this machine's Node.js
  // passes its ownership check (4.13) is not the test's to depend on.
  const local = new LocalProcess(sb.paths, new LocalLog(sb.paths.log), {
    hookEntry: null,
    gather: AT_ONCE,
    ...extra,
  });
  standInPidsOnly(t, local, extra);
  t.after(() => {
    local.stop();
    process.chdir(cwd);
  });
  return local;
}

/** As a store from before 0.7.1 is: sessions are seats by their names (4.2). */
export function seatsByName(store: Store): void {
  const { db } = store as unknown as { db: DatabaseSync };
  new Setting(db, "names").write({});
}

/** Like inProcess, with the local store open (for what needs it: registration, credentials). */
export function inProcessWithStore(
  t: TestContext,
  sb: Sandbox,
  extra: Partial<Registry> | ((store: Store) => Partial<Registry>) = {},
): LocalProcess {
  const cwd = ORIGINAL_CWD;
  // Without macOS's fullfsync: it flushes the whole drive's cache on every commit, and with
  // test files run side by side those flushes queue behind each other (#90). It guards against
  // power loss only, which no test here simulates; the tests of the store's settings and of
  // what survives a crash open their stores with the default.
  const store = Store.open(sb.paths.store, { fullfsync: false });
  // Sessions here take what they are pushed from the first moment on, but where a test says when.
  store.begun.openingWaitMs = 0;
  if (!sb.storeAsMade) seatsByName(store);
  const parts = typeof extra === "function" ? extra(store) : extra;
  // As inProcess: the fixed hook entry only when a test asks for it.
  const local = new LocalProcess(
    sb.paths,
    new LocalLog(sb.paths.log),
    { hookEntry: null, gather: AT_ONCE, ...parts },
    store,
  );
  standInPidsOnly(t, local, parts);
  // What a list leaves out counts at once; the tests of the time before that set it themselves.
  if (local.adapters !== null) local.adapters.settleMs = 0;
  t.after(() => {
    local.stop();
    process.chdir(cwd);
  });
  return local;
}

/** The directory's identity, as the local process compares it (bigint: see CheckedHome). */
export function identity(path: string): CheckedHome {
  const st = statSync(path, { bigint: true });
  return { path, dev: st.dev, ino: st.ino };
}

/** Connects a test client to the local process of `home` (see Client.connect). */
export function connect(
  home: string,
  extra: Omit<Partial<ConnectOptions>, "home"> = {},
): Promise<Client> {
  assertNotRealHome(home);
  return Client.connect({ client: { kind: "test" }, ...extra, home });
}

/** A bare NDJSON connection to the local process, for protocol-level checks. */
export class RawConn {
  readonly socket: Socket;
  /** The pieces of the frame being received (no newline among them yet). */
  private parts: string[] = [];
  private frames: Record<string, unknown>[] = [];
  private waiting: (() => void) | null = null;
  private nextId = 1;
  closed = false;

  private constructor(socket: Socket) {
    this.socket = socket;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      // A newline is looked for in the new chunk only: what came before has none (a frame of
      // megabytes, arriving in many chunks, is not scanned again for each).
      let nl = chunk.indexOf("\n");
      if (nl === -1) {
        this.parts.push(chunk);
      } else {
        let start = 0;
        while (nl !== -1) {
          this.parts.push(chunk.slice(start, nl));
          this.frames.push(JSON.parse(this.parts.join("")) as Record<string, unknown>);
          this.parts = [];
          start = nl + 1;
          nl = chunk.indexOf("\n", start);
        }
        if (start < chunk.length) this.parts.push(chunk.slice(start));
      }
      this.waiting?.();
    });
    socket.on("close", () => {
      this.closed = true;
      this.waiting?.();
    });
    socket.on("error", () => {});
  }

  /** A connection made elsewhere (one end of socketPair). */
  static wrap(socket: Socket): RawConn {
    return new RawConn(socket);
  }

  /** `allowHalfOpen` keeps this side open after the local process ends its side. */
  static open(path: string, allowHalfOpen = false): Promise<RawConn> {
    return new Promise((resolve, reject) => {
      const s = createConnection({ path, allowHalfOpen });
      s.once("connect", () => resolve(new RawConn(s)));
      s.once("error", reject);
    });
  }

  /** Frames received and not yet taken by next(). */
  pendingFrames(): number {
    return this.frames.length;
  }

  write(data: string): void {
    this.socket.write(data);
  }

  /** Next frame matching `pred`, waiting up to `ms`. */
  async next(
    pred: (f: Record<string, unknown>) => boolean = () => true,
    ms = 5000,
  ): Promise<Record<string, unknown>> {
    const deadline = Date.now() + ms;
    for (;;) {
      const i = this.frames.findIndex(pred);
      if (i !== -1) return this.frames.splice(i, 1)[0] as Record<string, unknown>;
      if (this.closed) throw new Error("connection closed");
      const left = deadline - Date.now();
      if (left <= 0) throw new Error("timed out waiting for a frame");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.waiting = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.waiting = null;
    }
  }

  /** Sends a request with a fresh id and returns its reply. */
  async request(
    op: string,
    params: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const id = `r${this.nextId++}`;
    this.write(`${JSON.stringify({ ...params, id, op })}\n`);
    return this.next((f) => f["id"] === id && "ok" in f);
  }

  /**
   * Sends hello (with `fields` added) and returns the reply, whatever it is. With this test's pid,
   * as every client sends its own: an operator's. `pid: undefined` sends none.
   */
  async helloReply(fields: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    this.write(
      `${JSON.stringify({ op: "hello", v: PROTOCOL_VERSION, client: { kind: "test" }, pid: process.pid, ...fields })}\n`,
    );
    return this.next((f) => f["id"] === null);
  }

  /** Sends hello and asserts it succeeds. */
  async hello(fields: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const r = await this.helloReply(fields);
    if (r["ok"] !== true) throw new Error(`hello failed: ${JSON.stringify(r)}`);
    return r;
  }

  close(): void {
    this.socket.destroy();
  }
}

/**
 * Two connected unix sockets (what a `pipe` in a child's stdio is), made through a listener in
 * a throwaway directory removed with the test: the builtin adapter's inherited connection.
 */
export async function socketPair(t: TestContext): Promise<[Socket, Socket]> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-p-")));
  t.after(() => removeTree(dir));
  const server = createServer();
  await new Promise<void>((r) => server.listen(join(dir, "s"), r));
  const accepted = new Promise<Socket>((r) => server.once("connection", r));
  const near = createConnection(join(dir, "s"));
  await new Promise<void>((r, j) => near.once("connect", r).once("error", j));
  const far = await accepted;
  server.close();
  t.after(() => {
    near.destroy();
    far.destroy();
  });
  return [far, near];
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * The first of the pids of stand-in sessions, above any a system gives (Linux: 2^22 at most). A
 * caller is known as a session by its process too: with a pid that a command of the test's happened
 * to be given, that command would be refused as the session's.
 */
export const STAND_IN_PID = 2 ** 22 + 1;

/** Every process this one has started, ended or not: Node.js says each as it is made. */
const started: ChildProcess[] = [];
subscribe("child_process", (message) => {
  started.push((message as { process: ChildProcess }).process);
});

/**
 * Whether `pid` is this process, one it started (ended by now or not), or one below those. Not
 * known: one still running below a child's child that has ended, for it is then under process 1.
 */
function ofThisTest(pid: number): boolean {
  const own = new Set([process.pid, ...started.map((c) => c.pid)]);
  for (let at = pid; at > 1; ) {
    if (own.has(at)) return true;
    const r = spawnSync("/bin/ps", ["-o", "ppid=", "-p", String(at)], { encoding: "utf8" });
    at = Number.parseInt(r.stdout, 10) || 0;
  }
  return false;
}

/**
 * Fails the test when an adapter reports a session under a small number made up, to a local process
 * that reads the real process table: the day the test's own process has that number, what it asks is
 * taken for the session's, and refused. STAND_IN_PID, always, for a session with no process.
 */
function standInPidsOnly(t: TestContext, local: LocalProcess, extra: Partial<Registry>): void {
  const adapters = local.adapters as unknown as Record<string, (ctx: RequestContext) => unknown>;
  if (adapters === null || extra.snapshots !== undefined) return;
  const made = new Set<number>();
  for (const op of ["sessions", "claim", "started"]) {
    const of = (adapters[op] as (ctx: RequestContext) => unknown).bind(adapters);
    adapters[op] = (ctx) => {
      const { frame } = ctx.request;
      const listed = Array.isArray(frame["sessions"]) ? frame["sessions"] : [];
      for (const { pid } of [frame, ...listed] as { pid?: unknown }[]) {
        if (typeof pid === "number" && pid < STAND_IN_PID && !ofThisTest(pid)) made.add(pid);
      }
      return of(ctx);
    };
  }
  t.after(() =>
    assert.deepEqual([...made], [], "sessions' pids made up: use STAND_IN_PID (helpers.ts)"),
  );
}

/** The pid of a process that has exited, so no process has it (barring reuse). */
export async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await new Promise((resolve) => child.once("exit", resolve));
  return child.pid as number;
}

export async function until(cond: () => boolean | Promise<boolean>, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await sleep(20);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Generous, explicit: `ps` output past this is an error, not a truncated list. */
const PS_MAX_BUFFER = 16 * 1024 * 1024;

/**
 * Runs `ps` and returns its output. On failure (including output over PS_MAX_BUFFER) it
 * throws an error naming the command and the code only: `ps` output can contain other
 * processes' environments, which must never end up in a test log.
 */
export function ps(args: string[], maxBuffer = PS_MAX_BUFFER): string {
  try {
    return execFileSync("ps", args, {
      encoding: "utf8",
      maxBuffer,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? (err as { status?: number }).status;
    throw new Error(`ps ${args.join(" ")} failed (${String(code)}); its output is not shown`);
  }
}

/**
 * PIDs of local processes serving `home`. Lists only the commands of all processes (no
 * environment), keeps those running LOCAL_MAIN, then reads the environment of just those to
 * match BATOLIN_HOME. (Listing every process with its environment overflowed buffers on CI
 * and is not something a test should read.)
 */
export function localPids(home: string): number[] {
  return localPidsWhere((h) => h === home);
}

/** PIDs of local processes whose BATOLIN_HOME satisfies `match`. */
function localPidsWhere(match: (home: string) => boolean): number[] {
  return pidsWhere(LOCAL_MAIN, match);
}

/** PIDs of Claude Code adapters (the builtin one included) whose BATOLIN_HOME satisfies `match`. */
export function adapterPidsWhere(match: (home: string) => boolean): number[] {
  return pidsWhere(CLAUDE_CODE_MAIN, match);
}

/** PIDs of processes running `script` whose BATOLIN_HOME satisfies `match`. */
function pidsWhere(script: string, match: (home: string) => boolean): number[] {
  const candidates = ps(["-A", "-ww", "-o", "pid=,command="])
    .split("\n")
    .filter((l) => l.includes(script))
    .map((l) => Number.parseInt(l.trim(), 10))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
  const prefix = `${HOME_ENV}=`;
  return candidates.filter((pid) =>
    (environmentOrNull(pid) ?? []).some(
      (e) => e.startsWith(prefix) && match(e.slice(prefix.length)),
    ),
  );
}

/**
 * PIDs of this user's Node.js processes started with `name`=`value` in their environment: a value
 * only the test's own processes have (its temporary directory).
 */
export function pidsWithEnv(name: string, value: string): number[] {
  const entry = `${name}=${value}`;
  // More after it, as in a NODE_OPTIONS the tests' guard is added to (scripts/test-guard.ts).
  const has = (e: string) => e === entry || e.startsWith(`${entry} `);
  return ps(["-A", "-ww", "-o", "pid=,command="])
    .split("\n")
    .filter((l) => l.includes(process.execPath))
    .map((l) => Number.parseInt(l.trim(), 10))
    .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid)
    .filter((pid) => (environmentOrNull(pid) ?? []).some(has));
}

/** The environment a process was started with, as `NAME=value` entries. */
export function environmentOf(pid: number): string[] {
  const env = environmentOrNull(pid);
  if (env === null) throw new Error(`process ${pid} is gone`);
  return env;
}

/** Like environmentOf; null if the process is gone. */
function environmentOrNull(pid: number): string[] | null {
  if (process.platform === "linux") {
    try {
      return readFileSync(`/proc/${pid}/environ`, "utf8")
        .split("\0")
        .filter((e) => e !== "");
    } catch {
      return null;
    }
  }
  if (!alive(pid)) return null;
  // macOS: `ps -E` appends the environment to the command, separated by spaces (so values
  // with spaces are split; the tests only look for whole NAME=value entries without spaces).
  let out: string;
  try {
    out = ps(["-E", "-ww", "-p", String(pid), "-o", "command="]);
  } catch {
    if (!alive(pid)) return null; // exited meanwhile
    throw new Error(`cannot read the environment of process ${pid}`);
  }
  return out
    .trim()
    .split(" ")
    .filter((e) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(e));
}

/**
 * A complete adapter declaration for tests (4.14: every field is required): empty lists, take
 * capabilities only, with `over` replacing any field.
 */
export function testDeclaration(
  host: string,
  over: Partial<import("../src/protocol/hello.ts").AdapterDeclaration> = {},
): import("../src/protocol/hello.ts").AdapterDeclaration {
  return {
    host,
    host_process: { exe: [], exclude_args: [], resident_args: [] },
    session_env: [],
    session_only_env: [],
    default_capabilities: { push: [], take: ["now", "turn", "passive"], confirms: false },
    permission_modes: [],
    skip_permission_modes: [],
    host_tags: [],
    account_env: [],
    open_command: null,
    ...over,
  };
}

/**
 * node:fs writeFileSync, the parent directory made first (owner only): rules files live in a
 * directory per line (lines/<line>/rules.json, 4.15), which a test writing one would otherwise
 * have to make each time.
 */
export function writeFileSync(
  path: string,
  data: string | NodeJS.ArrayBufferView,
  options?: Parameters<typeof fs.writeFileSync>[2],
): void {
  fs.mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path, data, options);
}

/**
 * A LAN hub's pinned fields of cloud.json (4.15), for tests: a real certificate made once, its
 * fingerprint, a network identifier and epoch 1.
 */
export const LAN_PIN = (() => {
  const der = makeCertificate("test-hub").der;
  return {
    mode: "lan" as const,
    certificate: der.toString("base64url"),
    fingerprint: certificateFingerprint(der),
    network_id: "AAAAAAAAAAAAAAAAAAAAAA",
    epoch: 1,
  };
})();

// After ps's constants: the user's local process holding the real data directory, at the start.
const holderBefore = foreignHolder();

/** All a stream holds now: from Node 26 on, one read() gives only the first piece written. */
export function readAll(stream: { read(): unknown }): string {
  let text = "";
  for (let c = stream.read(); c !== null; c = stream.read()) text += String(c);
  return text;
}
