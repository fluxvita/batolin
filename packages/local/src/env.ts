// Environment variables that belong to one host session and must not leak into processes
// batolin starts (specification 4.11). A process started with another session's child-session
// marker is hidden from the host's session list. Variables the user set themselves (for
// example a configuration directory) are kept, or instances would start under the wrong
// account.

import {
  HOST as ANTIGRAVITY,
  SESSION_ONLY_ENV as ANTIGRAVITY_SESSION_ONLY_ENV,
} from "./adapters/antigravity/declaration.ts";
import {
  HOST as CODEX,
  SESSION_ONLY_ENV as CODEX_SESSION_ONLY_ENV,
} from "./adapters/codex/declaration.ts";
import {
  HOST as OPENCODE,
  SESSION_ENV as OPENCODE_SESSION_ONLY_ENV,
} from "./adapters/opencode/declaration.ts";

/**
 * Claude Code: the variables that belong to one session, following the probe record
 * (research/claude-code-probes). Named one by one, never by prefix: variables the user set
 * (CLAUDE_CONFIG_DIR, CLAUDE_CODE_USE_BEDROCK, ...) are kept.
 */
const INHERITED_SESSION_VARIABLES = [
  "CLAUDECODE",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_PID",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_JOB_DIR",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_EFFORT",
  "AI_AGENT",
] as const;

/** The variables that belong to one Claude Code session (4.11; its `session_only_env`, 4.14). */
export const CLAUDE_CODE_SESSION_VARIABLES: readonly string[] = INHERITED_SESSION_VARIABLES;

/**
 * The session variables of every host whose adapter comes with batolin, by host (local.status
 * `session_only_env`, 4.14): known before any adapter has said hello, so a local process started
 * from inside such a session clears them at once (4.11). Antigravity's are its declaration's
 * (the app's local interface credential among them).
 */
export const BUILTIN_SESSION_VARIABLES: readonly { host: string; names: readonly string[] }[] = [
  { host: "claude-code", names: CLAUDE_CODE_SESSION_VARIABLES },
  { host: ANTIGRAVITY, names: ANTIGRAVITY_SESSION_ONLY_ENV },
  { host: CODEX, names: CODEX_SESSION_ONLY_ENV },
  { host: OPENCODE, names: OPENCODE_SESSION_ONLY_ENV },
];

/** Every built-in host's session variables (4.11), each once. */
export const SESSION_VARIABLES: readonly string[] = [
  ...new Set(BUILTIN_SESSION_VARIABLES.flatMap((h) => h.names)),
];

/**
 * batolin's own integration-convention variables (specification 4.14). A local process
 * started from inside an instance would otherwise carry that instance's seat and credential.
 * BATOLIN_HOME is not one of them: it is the user's own setting and is kept.
 */
const INTEGRATION_VARIABLES = [
  "BATOLIN",
  "BATOLIN_LINE",
  "BATOLIN_SEAT",
  "BATOLIN_SOCKET",
  "BATOLIN_CREDENTIAL",
] as const;

/** The base variables an instance takes from the local process (4.11); `LC_*` as well. */
export const BASE_VARIABLES: readonly string[] = [
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "PATH",
  "LANG",
  "TERM",
  "TMPDIR",
];

/** A variable name (4.15): `[A-Za-z_][A-Za-z0-9_]*`. */
export const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Why `name` cannot be a session-only variable an adapter declares (4.11, 4.14
 * `session_only_env`), or null if it can. Clearing one is never undone: a base variable, a
 * batolin variable (BATOLIN_HOME included) or a malformed name would be removed from the local
 * process's environment at every start.
 */
export function sessionOnlyRefusal(name: string): string | null {
  if (!VARIABLE_NAME.test(name)) return "a variable name is [A-Za-z_][A-Za-z0-9_]*";
  if (BASE_VARIABLES.includes(name) || name.startsWith("LC_"))
    return "a base variable an instance takes from the local process";
  if (name === "BATOLIN" || name.startsWith("BATOLIN_")) return "a batolin variable";
  return null;
}

/**
 * Removes from `env` the session-only variables the adapters declared (4.11), as `source` keeps
 * them; a name that may not be one is left. Returns the names removed.
 */
export function clearSessionOnly(
  source: { sessionOnlyEnv(): readonly string[] },
  env: NodeJS.ProcessEnv,
): string[] {
  const removed: string[] = [];
  for (const name of source.sessionOnlyEnv()) {
    if (sessionOnlyRefusal(name) !== null || !Object.hasOwn(env, name)) continue;
    delete env[name];
    removed.push(name);
  }
  return removed;
}

/**
 * A copy of `env` without the calling session's host variables and batolin integration variables.
 */
export function withoutSessionVariables(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const name of SESSION_VARIABLES) delete out[name];
  for (const name of INTEGRATION_VARIABLES) delete out[name];
  return out;
}
