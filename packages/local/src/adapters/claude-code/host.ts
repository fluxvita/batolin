// The real Host: host commands run like execFile (no shell; exec.ts, which never hands on the
// builtin adapter's connection on fd 3), each with a timeout, at most a few at a time. Claude
// Code commands start a full node process; letting dozens run at once (a scan per configuration
// directory, several launches and stops) would slow every one of them.

import { hostCommand } from "../host-command.ts";
import { execNoInherit } from "./exec.ts";
import { writeInbox } from "./inbox.ts";
import type { HostCommand } from "./launch.ts";
import type { Host, RawOutput } from "./link.ts";
import { parseSessionList } from "./sessions.ts";
import { parseHostVersion } from "./version.ts";

/** A counting semaphore: run() waits for one of `limit` slots. */
export class Limiter {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly limit: number;
  constructor(limit: number) {
    if (limit < 1) throw new Error("the limit must be at least 1");
    this.limit = limit;
  }
  async run<T>(task: () => Promise<T>): Promise<T> {
    // A finishing task hands its slot straight to the next waiter, so a newcomer cannot take it
    // in between and exceed the limit.
    if (this.active >= this.limit) await new Promise<void>((r) => this.waiting.push(r));
    else this.active++;
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
  get running(): number {
    return this.active;
  }
}

export interface ExecHostOptions {
  /** The executable for listing and the version (`claude` unless configured). */
  exe?: string;
  timeoutMs?: number;
  /** `claude --version` is quick; a host that hangs on it must not hold up start or stop. */
  versionTimeoutMs?: number;
  concurrency?: number;
  /** The claude batolin start found (BATOLIN_HOST_EXE), run for a bare `claude`; null: PATH. */
  hostExe?: string | null;
}

/** Runs one command; resolves stdout followed by stderr. */
export function execCommand(command: HostCommand, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execNoInherit(
      command.exe,
      command.args,
      { cwd: command.cwd, env: command.env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr).trim() || error.message;
          reject(new Error(`${command.exe} ${command.args.join(" ")}: ${detail}`));
          return;
        }
        resolve(`${String(stdout)}${String(stderr)}`);
      },
    );
  });
}

/**
 * Runs one command and resolves what it gave, failure included: its exit code (null when it did
 * not exit with one: not started, timed out, killed), stdout and stderr apart, and the error.
 */
export function execRaw(command: HostCommand, timeoutMs: number): Promise<RawOutput> {
  return new Promise((resolve) => {
    execNoInherit(
      command.exe,
      command.args,
      { cwd: command.cwd, env: command.env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = (error as { code?: unknown } | null)?.code;
        resolve({
          exit: error === null ? 0 : typeof code === "number" ? code : null,
          stdout: String(stdout),
          stderr: String(stderr),
          error: error === null ? null : error.message,
        });
      },
    );
  });
}

export function execHost(options: ExecHostOptions = {}): Host {
  const exe = options.exe ?? "claude";
  const timeoutMs = options.timeoutMs ?? 30_000;
  const limiter = new Limiter(options.concurrency ?? 4);
  // A bare `claude` (listing, the version, a seat's start.argv[0]): the one batolin start found.
  const resolve = (command: HostCommand): HostCommand => {
    const r = hostCommand(command.exe, "claude", options.hostExe ?? null, command.env);
    return { ...command, exe: r.exe, env: r.env };
  };
  const run = (command: HostCommand) => limiter.run(() => execCommand(resolve(command), timeoutMs));
  // Listing and the version do not depend on a directory; run them from the root.
  const plain = (args: string[], env: Record<string, string>): HostCommand => ({
    exe,
    args,
    cwd: "/",
    env,
  });
  return {
    run,
    list: async (env) => parseSessionList(await run(plain(["agents", "--json"], env))),
    listRaw: (env) =>
      limiter.run(() => execRaw(resolve(plain(["agents", "--json"], env)), timeoutMs)),
    version: async (env) =>
      parseHostVersion(
        await limiter.run(() =>
          execCommand(resolve(plain(["--version"], env)), options.versionTimeoutMs ?? 5_000),
        ),
      ),
    writeInbox,
  };
}
