// The host session variables of the adapters batolin ships (4.14 `session_env`), as the command
// line reads them from its own environment: the session hint it sends the local process (4.2),
// and, when no local process is running, whether the caller is a session (4.13: the commands
// that change settings files or the data directory are for operators). An external adapter's
// variables are not known before connecting, so a session of a host only an external adapter
// serves is identified by its process tree alone, and not at all without a local process.

import {
  HOST as CLAUDE_CODE,
  SESSION_ENV as CLAUDE_CODE_SESSION_ENV,
} from "../adapters/claude-code/declaration.ts";

/** Every built-in adapter's host kind and its session variables. */
export const BUILT_IN_SESSION_ENV: readonly { host: string; env: readonly string[] }[] = [
  { host: CLAUDE_CODE, env: CLAUDE_CODE_SESSION_ENV },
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
