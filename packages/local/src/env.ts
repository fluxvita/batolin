// Environment variables that belong to one host session and must not leak into processes
// batolin starts (specification 4.11). A process started with another session's child-session
// marker is hidden from the host's session list. Variables the user set themselves (for
// example a configuration directory) are kept, or instances would start under the wrong
// account.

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

/** The variables that belong to one Claude Code session (4.11; `session_only_env`, 4.14). */
export const SESSION_VARIABLES: readonly string[] = INHERITED_SESSION_VARIABLES;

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

/** A copy of `env` without the calling session's host variables and batolin integration variables. */
export function withoutSessionVariables(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const name of INHERITED_SESSION_VARIABLES) delete out[name];
  for (const name of INTEGRATION_VARIABLES) delete out[name];
  return out;
}
