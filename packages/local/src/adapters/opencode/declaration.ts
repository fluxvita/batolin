// The OpenCode adapter's declaration (4.14; decision 0027 "OpenCode").

import type { AdapterDeclaration } from "../claude-code/types.ts";
import { PERMISSION_MODES } from "./rules.ts";

export const HOST = "opencode";

/** Where OpenCode's own installer puts its program (4.14 `install_dirs`). */
export const INSTALL_DIRS = ["~/.opencode/bin"] as const;

/** The variable OpenCode 2.6 sets in what a session runs, with its id. */
export const SESSION_ENV = ["OPENCODE_SESSION_ID"] as const;

/**
 * How an OpenCode process is recognized (4.2): its own program, which npm's `@opencode/cli` names
 * `opencode.exe` on every system, with `opencode2` beside it; or `node` running an older package's
 * entry point.
 * `opencode serve` runs the sessions of others: one of its own for `acp`, or a person's background
 * service with several, so by itself it tells of no one session.
 */
export const HOST_PROCESS = {
  exe: ["opencode", "opencode.exe", "opencode2", "node"],
  scripts: { node: ["opencode", "opencode-ai/bin/opencode"] },
  exclude_args: ["serve"],
  resident_args: [],
  multi_session_args: ["serve"],
} as const;

export const DEFAULT_PERMISSION_MODE = "read-only";

/** What a seat's start.options may name (4.15). */
export const START_OPTIONS = ["model"] as const;

/**
 * One login for all of it (`accounts: single`), a person's own: taken in once they enable it (4.15);
 * an instance is a session, run one `opencode acp` for each batch, woken for a turn only. Its
 * session reaches batolin by batolin's tool, over an endpoint of its own in every mode.
 *
 * Left out until measured: `open_command`, for a session may be open elsewhere meanwhile;
 * `host_tags`; the session's own record.
 */
export function declaration(): AdapterDeclaration {
  return {
    host: HOST,
    host_process: {
      exe: [...HOST_PROCESS.exe],
      exclude_args: [...HOST_PROCESS.exclude_args],
      resident_args: [...HOST_PROCESS.resident_args],
      multi_session_args: [...HOST_PROCESS.multi_session_args],
      scripts: { node: [...HOST_PROCESS.scripts.node] },
    },
    session_env: [...SESSION_ENV],
    session_only_env: [...SESSION_ENV],
    // passive: along with what begins a turn, never by itself.
    default_capabilities: { push: ["turn", "passive"], take: [], confirms: false },
    account_env: [],
    accounts: "single",
    permission_modes: [...PERMISSION_MODES],
    default_permission_mode: DEFAULT_PERMISSION_MODE,
    read_only_permission_modes: ["read-only"],
    session_permission_modes: ["read-only"],
    // By its rules, not a sandbox: it is not to work where batolin's own files are (4.8).
    guarded_write_modes: ["edit"],
    skip_permission_modes: ["full"],
    asks: { never: ["full"], host_decides: [] },
    seat_socket_modes: [...PERMISSION_MODES],
    // Not for a sandbox: it has none. Its session has no other way than batolin's tool.
    seat_socket_for: "tool",
    open_command: null,
    host_tags: [],
    install_dirs: [...INSTALL_DIRS],
    instances: "per_batch",
    start_options: [...START_OPTIONS],
    session_start_hint: false,
  };
}
