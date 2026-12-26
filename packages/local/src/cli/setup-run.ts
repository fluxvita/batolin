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

import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Client, LocalUnavailable, RequestError } from "../client.ts";
import { workTreeOf } from "../work-tree.ts";
import type { CommandContext } from "./command.ts";
import { sessionVarsInEnv } from "./session-env.ts";

/** An account taken in or out (4.14 setup.record's accounts). */
export interface SetupAccount {
  host: string;
  config_dir: string;
  action: "add" | "remove";
}

/** Where OpenCode keeps a person's settings: named in a record only, never read or written. */
export const openCodeDir = (env: NodeJS.ProcessEnv): string =>
  join(env["XDG_CONFIG_HOME"] || join(env["HOME"] || homedir(), ".config"), "opencode");

/** The hosts whose account directories batolin knows how to tell (4.13). */
export type AccountHost = "claude-code" | "dsh" | "codex";

/**
 * Whether `dir` looks like an account directory of `host` (4.13): Claude Code's has projects/ or
 * .claude.json in it; dsh's (a DSH_HOME) has profiles/, which dsh makes the first time it runs;
 * Codex's (a CODEX_HOME) its settings, its login (only that it is there) or its sessions.
 */
export function looksLikeAccount(dir: string, host: AccountHost = "claude-code"): boolean {
  if (host === "codex") {
    return ["config.toml", "auth.json", "sessions"].some((n) => existsSync(join(dir, n)));
  }
  if (host === "dsh") {
    try {
      return statSync(join(dir, "profiles")).isDirectory();
    } catch {
      return false;
    }
  }
  try {
    if (statSync(join(dir, "projects")).isDirectory()) return true;
  } catch {
    // Not there.
  }
  return existsSync(join(dir, ".claude.json"));
}

/**
 * For a session taking in or installing into `dir` (4.13 "接入命令"): not_allowed when it does
 * not look like an account directory, or is in a git working tree (a prompt in a message
 * could otherwise have settings and a skill written into a project and committed with it).
 */
/**
 * A session naming the program batolin runs (--exe, --dsh): refused, before anything is run
 * (8.3: hosts.json and accounts.json's dsh redirect what batolin runs later).
 */
export function refuseExe(what: string): RequestError {
  return new RequestError({
    code: "not_allowed",
    message: `${what}: a session does not name the program batolin runs (--exe, --dsh): run it in your own terminal`,
  });
}

export function refuseSessionDir(
  dir: string,
  what: string,
  host: AccountHost = "claude-code",
): void {
  const tree = workTreeOf(dir);
  if (tree !== null) {
    throw new RequestError({
      code: "not_allowed",
      message: `${what}: ${dir} is in a version-controlled working tree (${tree}); a session does not write there: run it in your own terminal if you mean it`,
    });
  }
  if (!looksLikeAccount(dir, host)) {
    const like =
      host === "dsh"
        ? "a dsh home (no profiles/: run dsh with it once first)"
        : host === "codex"
          ? "a Codex home (no config.toml, auth.json or sessions/: log in to codex with it first)"
          : "a Claude Code account directory (no projects/ or .claude.json)";
    throw new RequestError({
      code: "not_allowed",
      message: `${what}: ${dir} does not look like ${like}; a session does not write there: run it in your own terminal if you mean it`,
    });
  }
}

/**
 * Whether the connection's caller is a session; with no connection, whether this command runs
 * in one: its environment's session variables, or else its process tree (4.2), so a session
 * that cleared its variables is one all the same.
 */
export async function isSession(ctx: CommandContext, client: Client | null): Promise<boolean> {
  if (client !== null && client.caller.kind !== "operator") return true;
  // An operator by the connection may still be a session that cleared its variables, in one
  // the adapter does not list (the local process recognises only those, and recorded pids):
  // its process tree says so (4.2).
  if (client === null && sessionVarsInEnv(ctx.env).length > 0) return true;
  return (await ctx.inHostSession?.()) ?? false;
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
    return { client, session: await isSession(ctx, client) };
  } catch (e) {
    if (!(e instanceof LocalUnavailable)) throw e;
  }
  if (!(await isSession(ctx, null))) return { client: null, session: false };
  // Unreachable (exit 4) when it cannot be started: nothing changed.
  const client = await ctx.connect();
  return { client, session: await isSession(ctx, client) };
}

/** A change a session could not report first: not made (4.13). */
export class NotRecorded extends RequestError {}

/** The setup records of one command run: each change reported before it is made. */
export class SetupRecorder {
  /** What was changed already, for the message when a later change cannot be reported. */
  readonly done: string[] = [];

  private readonly ctx: CommandContext;
  private readonly client: Client | null;
  /** Whether a session runs the command (4.13): what it may send is narrower. */
  readonly session: boolean;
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
      // Refused is refused, whoever this command takes itself for (4.13): the local process may
      // know less of where it comes from.
      const refused = e instanceof RequestError && e.code === "not_allowed";
      if (!this.session && !refused) return;
      const done =
        this.done.length === 0 ? "nothing was changed" : `changed already: ${this.done.join("; ")}`;
      throw new NotRecorded({
        code: refused ? "not_allowed" : "internal",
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
