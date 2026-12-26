// The host session variables of the adapters batolin ships (4.14 `session_env`), as the command
// line reads them from its own environment: the session hint it sends the local process (4.2),
// and, when no local process is running, whether the caller is a session (4.13: the commands
// that change settings files or the data directory are for operators). An external adapter's
// variables are not known before connecting, so a session of a host only an external adapter
// serves is identified by its process tree alone, and not at all without a local process.

import {
  HOST as ANTIGRAVITY,
  SESSION_ENV as ANTIGRAVITY_SESSION_ENV,
} from "../adapters/antigravity/declaration.ts";
import {
  HOST as CLAUDE_CODE,
  SESSION_ENV as CLAUDE_CODE_SESSION_ENV,
} from "../adapters/claude-code/declaration.ts";
import { HOST as CODEX, SESSION_ENV as CODEX_SESSION_ENV } from "../adapters/codex/declaration.ts";
import {
  HOST as OPENCODE,
  SESSION_ENV as OPENCODE_SESSION_ENV,
} from "../adapters/opencode/declaration.ts";
import { hostAbove, insideHost } from "../local/host-process.ts";
import { ancestors, ProcessSnapshots } from "../local/proctree.ts";

/** Every built-in adapter's host kind and its session variables. */
export const BUILT_IN_SESSION_ENV: readonly { host: string; env: readonly string[] }[] = [
  { host: CLAUDE_CODE, env: CLAUDE_CODE_SESSION_ENV },
  // A command an Antigravity conversation runs (4.11): a session, never an operator (4.2).
  { host: ANTIGRAVITY, env: ANTIGRAVITY_SESSION_ENV },
  { host: CODEX, env: CODEX_SESSION_ENV },
  { host: OPENCODE, env: OPENCODE_SESSION_ENV },
];

/** The session hint from the built-in adapters' session variables: the first one set. */
export function sessionHint(env: NodeJS.ProcessEnv): { host: string; session_id: string } | null {
  for (const { host, env: names } of BUILT_IN_SESSION_ENV) {
    for (const name of names) {
      const value = env[name];
      if (value !== undefined && value !== "") return { host, session_id: value };
    }
  }
  return null;
}

/** The built-in adapters' session variables set (non-empty) in `env`, by name; none: []. */
export function sessionVarsInEnv(env: NodeJS.ProcessEnv): string[] {
  return BUILT_IN_SESSION_ENV.flatMap(({ env: names }) =>
    names.filter((name) => (env[name] ?? "") !== ""),
  );
}

/**
 * Whether this process runs inside a built-in host's session by its process tree (4.2): an
 * ancestor that looks like a host session process. With no local process to identify the
 * caller, a session that cleared its session variables is still one (4.13 "接入命令"). When the
 * table cannot be read the answer is yes, as 4.2 fails closed: never an operator unchecked.
 */
export async function inHostSession(
  pid: number = process.pid,
  snapshots: ProcessSnapshots = new ProcessSnapshots(),
): Promise<boolean> {
  for (let again = false; ; again = true) {
    const table = await snapshots.fresh();
    if (table === null || !table.has(pid)) return true;
    const above = ancestors(table, pid).slice(1);
    const commands = await snapshots.commandsOf(table, above);
    // One of them ended in between, perhaps: looked at once more.
    if (commands.size < above.length && !again) continue;
    return insideHost(table, commands, pid);
  }
}

/**
 * The builtin host this process runs in by its process tree, the nearest one; null when there is
 * none or it cannot be told. For what is said to a session, never for what it may do.
 */
export async function hostOfSession(
  pid: number = process.pid,
  snapshots: ProcessSnapshots = new ProcessSnapshots(),
): Promise<string | null> {
  const table = await snapshots.fresh();
  if (table === null || !table.has(pid)) return null;
  return hostAbove(table, await snapshots.commandsOf(table, ancestors(table, pid).slice(1)), pid);
}

/**
 * In place of inHostSession and hostOfSession for a test run (tests may run inside a host session themselves).
 * Set in-process only: nothing a command is given can set it.
 */
export const processTreeForTests: {
  inHostSession?: () => Promise<boolean>;
  hostOfSession?: () => Promise<string | null>;
} = {};
