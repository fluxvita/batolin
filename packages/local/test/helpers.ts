import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { LOCAL_MAIN } from "../src/client.ts";
import { type CheckedHome, HOME_ENV, type Paths, pathsFor } from "../src/home.ts";
import { LocalProcess } from "../src/local/process.ts";
import { LocalLog } from "../src/log.ts";
import { PROTOCOL_VERSION } from "../src/protocol/placeholder.ts";

export { LOCAL_MAIN };
/**
 * Throws if the tests run as root. Root bypasses permission checks, so tests of permission
 * semantics would pass (or fail) for the wrong reason; they must fail loudly instead.
 */
export function assertNotRoot(): void {
  if (process.geteuid?.() === 0) {
    throw new Error("these tests must not run as root (euid 0): root bypasses permission checks");
  }
}

export const PING = fileURLToPath(new URL("../scripts/ping.ts", import.meta.url));

export interface Result {
  code: number | null;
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
  private readonly children = new Set<ChildProcess>();

  constructor(t: TestContext) {
    // Keep the path short: unix socket paths are capped at ~104 bytes on macOS.
    this.home = realpathSync(mkdtempSync(join(tmpdir(), "bl-")));
    this.paths = pathsFor(this.home);
    t.after(() => this.cleanup());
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
      child.on("close", (code) => {
        this.children.delete(child);
        resolve({
          code,
          stdout: Buffer.concat(out).toString("utf8"),
          stderr: Buffer.concat(err).toString("utf8"),
        });
      });
    });
    return { child, done };
  }

  /** Runs a client that pings the local process, starting it if needed; asserts success. */
  async ping(): Promise<Record<string, unknown>> {
    const r = await this.spawn(PING).done;
    if (r.code !== 0) throw new Error(`ping exited ${r.code}: ${r.stderr}`);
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

  raw(): Promise<RawConn> {
    return RawConn.open(this.paths.socket);
  }

  cleanup(): void {
    for (const child of this.children) child.kill("SIGKILL");
    for (const pid of localPids(this.home)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Gone.
      }
    }
    removeTree(this.home);
  }
}

/** Removes a directory tree, first dropping ACLs (a deny-delete entry would block it on macOS). */
export function removeTree(path: string): void {
  if (process.platform === "darwin") {
    try {
      execFileSync("/bin/chmod", ["-RN", path], { stdio: "ignore" });
    } catch {
      // Gone already, or nothing to drop.
    }
  }
  rmSync(path, { recursive: true, force: true });
}

/**
 * A local process run inside the test process (to reach its internals). Whatever the test
 * does, it is stopped and the working directory restored when the test ends, so a failing
 * assertion cannot leave a server open that keeps the test runner from exiting.
 */
export function inProcess(t: TestContext, sb: Sandbox): LocalProcess {
  const cwd = process.cwd();
  const local = new LocalProcess(sb.paths, new LocalLog(sb.paths.log));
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

/** A bare NDJSON connection to the local process, for protocol-level checks. */
export class RawConn {
  readonly socket: Socket;
  private buffer = "";
  private frames: Record<string, unknown>[] = [];
  private waiting: (() => void) | null = null;
  private nextRid = 1;
  closed = false;

  private constructor(socket: Socket) {
    this.socket = socket;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      this.buffer += chunk;
      let nl = this.buffer.indexOf("\n");
      while (nl !== -1) {
        this.frames.push(JSON.parse(this.buffer.slice(0, nl)) as Record<string, unknown>);
        this.buffer = this.buffer.slice(nl + 1);
        nl = this.buffer.indexOf("\n");
      }
      this.waiting?.();
    });
    socket.on("close", () => {
      this.closed = true;
      this.waiting?.();
    });
    socket.on("error", () => {});
  }

  static open(path: string): Promise<RawConn> {
    return new Promise((resolve, reject) => {
      const s = createConnection(path);
      s.once("connect", () => resolve(new RawConn(s)));
      s.once("error", reject);
    });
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

  async request(
    type: string,
    payload: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const rid = this.nextRid++;
    this.write(`${JSON.stringify({ ...payload, rid, type })}\n`);
    return this.next((f) => f["rid"] === rid);
  }

  async hello(): Promise<void> {
    const r = await this.request("hello", { v: PROTOCOL_VERSION });
    if (r["ok"] !== true) throw new Error(`hello failed: ${JSON.stringify(r)}`);
  }

  close(): void {
    this.socket.destroy();
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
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
  const candidates = ps(["-A", "-ww", "-o", "pid=,command="])
    .split("\n")
    .filter((l) => l.includes(LOCAL_MAIN))
    .map((l) => Number.parseInt(l.trim(), 10))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
  const want = `${HOME_ENV}=${home}`;
  return candidates.filter((pid) => environmentOrNull(pid)?.includes(want) === true);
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
