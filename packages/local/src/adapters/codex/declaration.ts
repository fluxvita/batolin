// The Codex adapter's declaration (4.14; research/codex-probes §8, §9). Read from the source of
// Codex 0.179.0, not measured: "item N" here and in this directory is an item of
// research/codex-probes §10, which a measurement has yet to settle.

import type { AdapterDeclaration } from "../claude-code/types.ts";

export const HOST = "codex";

/** The account variable: credentials, sessions and the daemon's socket are under it (~/.codex). */
export const ACCOUNT_ENV = ["CODEX_HOME"] as const;

/** Codex's sandbox modes (`codex exec --sandbox`); a seat's permission_mode is one of them. */
export const SANDBOX_MODES = ["read-only", "workspace-write", "danger-full-access"] as const;

/** The mode with no sandbox at all (4.11 `skip_permission_modes`). */
export const SKIP_PERMISSION_MODES = ["danger-full-access"] as const;

/** The read-only mode (4.13, 4.14 `read_only_permission_modes`). */
export const READ_ONLY_PERMISSION_MODES = ["read-only"] as const;

/** The modes a session may declare a seat with (4.13): only the strictest. */
export const SESSION_PERMISSION_MODES = ["read-only"] as const;

/** The mode a seat that writes none runs in (4.11): Codex's own default is not guessed at. */
export const DEFAULT_PERMISSION_MODE = "read-only";

/**
 * How messages get into a session (4.14): each batch is a turn, and passive ones, batolin's notices
 * among them, go along in its text. None starts a turn by itself.
 */
export const PUSH = ["turn", "passive"] as const;

/** The mode that is a sandbox which can write the working directory (4.8). */
export const SANDBOX_WRITE_MODES = ["workspace-write"] as const;

/** The modes whose sandbox lets a session reach no socket but one it is given (4.14). */
export const SEAT_SOCKET_MODES = ["read-only", "workspace-write"] as const;

/** The session marker in the commands a session runs (4.2 `session_hint`). */
export const SESSION_ENV = ["CODEX_THREAD_ID"] as const;

/** Every variable that belongs to one Codex session (4.11 `session_only_env`). */
export const SESSION_ONLY_ENV = [
  "CODEX_THREAD_ID",
  "CODEX_SESSION_ID",
  "CODEX_TOOL_CALL_ID",
  "CODEX_PERMISSION_PROFILE",
  "CODEX_SANDBOX",
  "CODEX_SANDBOX_NETWORK_DISABLED",
] as const;

/**
 * How a Codex process is recognized (4.2): the native `codex`, or `node` running npm's entry
 * point (an older Node stays as its parent). The app server is no one session's process, but it
 * runs them: the TUI hands its sessions to it, and their commands are its children (read in the
 * source, item 10). It hands its environment on to them too (4.11 `resident_args`).
 */
export const HOST_PROCESS = {
  exe: ["codex", "node"],
  scripts: { node: ["codex", "@openai/codex/bin/codex.js"] },
  exclude_args: ["app-server"],
  resident_args: ["app-server"],
  multi_session_args: ["app-server"],
} as const;

/**
 * Whether the seat's session reaches batolin on an endpoint of its own (4.11): `allow` also with
 * other people on its line, `deny` never.
 */
export const SOCKET_OPTION = "batolin_socket";

/** What a seat's start.options may name (4.15). */
export const START_OPTIONS = ["model", SOCKET_OPTION] as const;

/**
 * The declaration (4.14): one account per CODEX_HOME, ~/.codex only when a person takes it in; an
 * instance is a session, run one `codex exec` per batch, woken for a turn only.
 *
 * Left out until measured: `open_command` (`codex resume {session_id}`) and `attach_command`,
 * since a session open in the TUI while a batch resumes it may be written by both (items 2, 6);
 * `host_tags`, the tags the model sees around a message (§7 item 4); `confirms` (item 5).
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
    session_only_env: [...SESSION_ONLY_ENV],
    default_capabilities: { push: [...PUSH], take: [], confirms: false },
    account_env: [...ACCOUNT_ENV],
    permission_modes: [...SANDBOX_MODES],
    skip_permission_modes: [...SKIP_PERMISSION_MODES],
    asks: { never: [...SKIP_PERMISSION_MODES], host_decides: [] },
    session_permission_modes: [...SESSION_PERMISSION_MODES],
    read_only_permission_modes: [...READ_ONLY_PERMISSION_MODES],
    open_command: null,
    host_tags: [],
    instances: "per_batch",
    start_options: [...START_OPTIONS],
    sandbox_write_modes: [...SANDBOX_WRITE_MODES],
    default_permission_mode: DEFAULT_PERMISSION_MODE,
    seat_socket_modes: [...SEAT_SOCKET_MODES],
    default_account: "explicit",
    // The session's own record, the rollout, read-only (decision 0036).
    transcript: true,
    // batolin's hook is not in it: a new instance is told its seat by a notice (4.6).
    session_start_hint: false,
  };
}
