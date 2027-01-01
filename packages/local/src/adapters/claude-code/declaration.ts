// What the Claude Code adapter declares in `hello` (specification 4.14, "版本与握手").

import { CLAUDE_CODE_SESSION_VARIABLES } from "../../env.ts";
import type { AdapterDeclaration } from "./types.ts";
import { capabilitiesFor } from "./version.ts";

export const HOST = "claude-code";

/**
 * How a Claude Code session process is recognized when the host does not list it (specification
 * 4.2, auxiliary recognition). Session processes run `claude`; a background session is a
 * `claude bg-spare --bg-spare` process prepared by the host's resident daemon, which itself runs
 * as `claude daemon run …` and `claude bg-pty-host …` (research/claude-code-probes §8.1). Those two
 * host processes are excluded. The resident process (`resident_args`, 4.11, decision 0008) is the
 * daemon: the one whose environment the background sessions get (§12.3).
 */
export const HOST_PROCESS = {
  // npm's program is named claude.exe on every system. The official installer's is named by its
  // version, and starts itself again by that path.
  exe: ["claude", "claude.exe"],
  exe_paths: ["claude/versions/*"],
  exclude_args: ["daemon run", "bg-pty-host"],
  resident_args: ["daemon run"],
} as const;

/**
 * The environment variable that marks a Claude Code session to commands run inside it, for
 * `session_hint` (research/claude-code-probes §8.1, §10.1). The host sets it in interactive and
 * background sessions alike, and for a copy started by resuming with options it holds the copy's
 * new id (§8.4).
 */
export const SESSION_ENV = ["CLAUDE_CODE_SESSION_ID"] as const;

/**
 * The opening tags Claude Code wraps text in before the model sees it. `<cross-session-message`
 * carries a reply address that the session answers with the host's own tool, around the local
 * process (research/claude-code-probes §10.5); `<system-reminder` is the frame the host puts
 * around its own text, and around a message delivered mid-turn (§4). Listed so the local process
 * breaks them in every body (specification 4.6); the breaking is done there, not here.
 */
export const HOST_TAGS = ["<cross-session-message", "<system-reminder"] as const;

/**
 * The variables that select Claude Code's account and configuration directory: the host keeps a
 * session list per configuration directory (4.11). The local process builds each instance's
 * `host_env` from these (4.14).
 */
export const ACCOUNT_ENV = ["CLAUDE_CONFIG_DIR"] as const;

/**
 * Every variable that belongs to one Claude Code session (4.11, 4.14 `session_only_env`): cleared
 * when the local process is started, refused in a seat's `env` and `env_pass`, never put into an
 * instance's environment. `SESSION_ENV` is a subset.
 */
export const SESSION_ONLY_ENV: readonly string[] = CLAUDE_CODE_SESSION_VARIABLES;

/**
 * Every permission mode Claude Code knows (4.14 `permission_modes`): the choices of
 * `--permission-mode` in `claude --help`, Claude Code 2.1.330. 4.15 checks a seat's declared
 * `permission_mode` against these.
 */
export const PERMISSION_MODES = [
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "manual",
  "dontAsk",
  "plan",
] as const;

/**
 * The permission modes that skip confirmation (4.11, 4.14 `skip_permission_modes`). In
 * `bypassPermissions` the host holds what is written to the session's inbox socket for a person
 * to approve, so the seat turns blocked (research/claude-code-probes §9.4); in `auto` it does not
 * (§3, §8).
 */
export const SKIP_PERMISSION_MODES = ["bypassPermissions"] as const;

/** The permission modes that are read-only (4.13, 4.14 `read_only_permission_modes`). */
export const READ_ONLY_PERMISSION_MODES = ["plan"] as const;

/**
 * The permission modes a session may declare a seat with (4.13, 4.14
 * `session_permission_modes`): asking as the default does, or stricter.
 */
export const SESSION_PERMISSION_MODES = ["plan", "manual"] as const;

/**
 * How to open a session the host's own way (4.14 `open_command`): `claude attach` with the short
 * id `claude agents` lists, which this adapter reports as `host_id`. attach opens a running
 * background session and takes the short id, not the session id: `claude attach <session id>`
 * answers "No session matching" (research/claude-code-probes §11). `claude --resume <session
 * id>` would start a copy of a session that is running.
 */
export const OPEN_COMMAND: readonly string[] | null = ["claude", "attach", "{host_id}"];

/** How to enter a running session (4.14 `attach_command`): the same, for any instance. */
export const ATTACH_COMMAND: readonly string[] = ["claude", "attach", "{host_id}"];

/** The `adapter` field of `hello` for this host version. */
export function declaration(
  version: string | null,
  extraLaterVersions: readonly string[] = [],
): AdapterDeclaration {
  return {
    host: HOST,
    host_process: {
      exe: [...HOST_PROCESS.exe],
      exe_paths: [...HOST_PROCESS.exe_paths],
      exclude_args: [...HOST_PROCESS.exclude_args],
      resident_args: [...HOST_PROCESS.resident_args],
    },
    session_env: [...SESSION_ENV],
    default_capabilities: capabilitiesFor(version, extraLaterVersions),
    host_tags: [...HOST_TAGS],
    account_env: [...ACCOUNT_ENV],
    session_only_env: [...SESSION_ONLY_ENV],
    permission_modes: [...PERMISSION_MODES],
    skip_permission_modes: [...SKIP_PERMISSION_MODES],
    asks: { never: [...SKIP_PERMISSION_MODES], host_decides: ["auto"] },
    read_only_permission_modes: [...READ_ONLY_PERMISSION_MODES],
    session_permission_modes: [...SESSION_PERMISSION_MODES],
    open_command: OPEN_COMMAND === null ? null : [...OPEN_COMMAND],
    // Entering a running session is attaching to it, by the same short id (4.14).
    attach_command: [...ATTACH_COMMAND],
    // The session's own record, read-only (4.11 "会话记录", decision 0036).
    transcript: true,
  };
}
