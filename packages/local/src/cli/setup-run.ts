// What the setup commands (4.13 "接入命令": start, account add/rm, hook install/uninstall, line
// use) share when a session's agent runs them: who the caller is, the directories a session may
// not take in, and the setup record each change is reported in before it is made (4.14
// setup.record).
//
// A session: the connection's caller is not an operator; with no local process, this command's
// environment has a host session's variables (4.2, a guardrail like the local process's own).
// For a session the record is required: a change that could not be reported is not made, and
// the command stops with exit 1 saying what was changed already. For an operator it is kept
// when the local process is there and takes it, and nothing waits on it.

import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type Client, LocalUnavailable, RequestError } from "../client.ts";
import type { CommandContext } from "./command.ts";
import { sessionVarsInEnv } from "./session-env.ts";

/** An account taken in or out (4.14 setup.record's accounts). */
export interface SetupAccount {
  host: string;
  config_dir: string;
  action: "add" | "remove";
}

/** Whether `dir` looks like a Claude Code account directory: projects/ or .claude.json in it. */
export function looksLikeAccount(dir: string): boolean {
  try {
    if (statSync(join(dir, "projects")).isDirectory()) return true;
  } catch {
    // Not there.
  }
  return existsSync(join(dir, ".claude.json"));
}

/**
 * The git working tree `dir` is in, or null: by its real path, every directory up to the root
 * checked for a `.git` entry (a directory, or a file for a worktree or a submodule).
 */
export function gitWorkTreeOf(dir: string): string | null {
  let at: string;
  try {
    at = realpathSync(resolve(dir));
  } catch {
    at = resolve(dir);
  }
  for (;;) {
    try {
      lstatSync(join(at, ".git"));
      return at;
    } catch {
      // None here.
    }
    const up = dirname(at);
    if (up === at) return null;
    at = up;
  }
}

/**
 * For a session taking in or installing into `dir` (4.13 "接入命令"): not_allowed when it does
 * not look like an account directory, or is in a git working tree (a prompt in a message
 * could otherwise have settings and a skill written into a project and committed with it).
 */
export function refuseSessionDir(dir: string, what: string): void {
  const tree = gitWorkTreeOf(dir);
  if (tree !== null) {
    throw new RequestError({
      code: "not_allowed",
      message: `${what}: ${dir} is in a git working tree (${tree}); a session does not write there: run it in a terminal not started from a session if you mean it`,
    });
  }
  if (!looksLikeAccount(dir)) {
    throw new RequestError({
      code: "not_allowed",
      message: `${what}: ${dir} does not look like a Claude Code account directory (no projects/ or .claude.json); a session does not write there: run it in a terminal not started from a session if you mean it`,
    });
  }
}

/** Whether the connection's caller (or, with none, this environment) is a session. */
export function isSession(ctx: CommandContext, client: Client | null): boolean {
  return client !== null ? client.caller.kind !== "operator" : sessionVarsInEnv(ctx.env).length > 0;
}

/**
 * The connection of a setup command that does not otherwise start the local process (hook
 * install, hook uninstall): an operator's is the running one or none; a session's starts it,
 * since its changes must be recorded (4.13), and nothing is done when it cannot be reached.
 */
export async function setupConnection(
  ctx: CommandContext,
): Promise<{ client: Client | null; session: boolean }> {
  try {
    const client = await ctx.connect({ autospawn: false });
    return { client, session: isSession(ctx, client) };
  } catch (e) {
    if (!(e instanceof LocalUnavailable)) throw e;
  }
  if (!isSession(ctx, null)) return { client: null, session: false };
  // Unreachable (exit 4) when it cannot be started: nothing changed.
  const client = await ctx.connect();
  return { client, session: isSession(ctx, client) };
}

/** A change a session could not report first: not made (4.13). */
export class NotRecorded extends RequestError {}

/** The setup records of one command run: each change reported before it is made. */
export class SetupRecorder {
  /** What was changed already, for the message when a later change cannot be reported. */
  readonly done: string[] = [];

  private readonly ctx: CommandContext;
  private readonly client: Client | null;
  private readonly session: boolean;
  readonly command: string;

  constructor(ctx: CommandContext, client: Client | null, session: boolean, command: string) {
    this.ctx = ctx;
    this.client = client;
    this.session = session;
    this.command = command;
  }

  /**
   * Reports a change about to be made to `files` (and `accounts`). A session's that cannot be
   * reported throws NotRecorded: the change must not be made. An operator's is best effort.
   */
  async before(files: string[], accounts: SetupAccount[] = []): Promise<void> {
    try {
      if (this.client === null) throw new Error("the local process is not running");
      await this.client.request(
        "setup.record",
        { command: this.command, files, ...(accounts.length > 0 ? { accounts } : {}) },
        { signal: this.ctx.signal },
      );
    } catch (e) {
      if (!this.session) return;
      const done =
        this.done.length === 0 ? "nothing was changed" : `changed already: ${this.done.join("; ")}`;
      throw new NotRecorded({
        code: "internal",
        message: `not changed, it could not be recorded first (${(e as Error).message}): ${files.join(", ") || this.command}; ${done}`,
      });
    }
  }

  /** Reports that a change reported before failed (best effort; nothing is undone). */
  async failed(files: string[], message: string): Promise<void> {
    if (this.client === null) return;
    try {
      await this.client.request(
        "setup.record",
        { command: this.command, files, outcome: "failed", message },
        { signal: this.ctx.signal },
      );
    } catch {
      // Not recorded: what was written stays written (4.14).
    }
  }

  /** Notes a change made, for the message of a later one that cannot be reported. */
  changed(what: string): void {
    this.done.push(what);
  }
}
