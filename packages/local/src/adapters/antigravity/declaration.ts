// What the Antigravity adapter declares in `hello` (specification 4.11 "Antigravity", 4.14
// "版本与握手"; research/antigravity-probes).

import { hasArgs, namedAsHost } from "../../local/proctree.ts";
import type { AdapterDeclaration } from "../claude-code/types.ts";

export const HOST = "antigravity";

/**
 * The variables Antigravity sets in the commands a conversation runs (research/antigravity-probes
 * §6), and the one it sets in a hook's process. All belong to one conversation (4.11
 * `session_only_env`). `ANTIGRAVITY_CSRF_TOKEN` is the credential of the app's local interface:
 * cleared like the rest, never used by batolin (4.11).
 */
export const SESSION_ONLY_ENV = [
  "ANTIGRAVITY_AGENT",
  "ANTIGRAVITY_AGENTAPI_EXE",
  "ANTIGRAVITY_APP_DATA_DIR",
  "ANTIGRAVITY_CONVERSATION_ID",
  "ANTIGRAVITY_CSRF_TOKEN",
  "ANTIGRAVITY_LS_ADDRESS",
  "ANTIGRAVITY_LS_VERSION",
  "ANTIGRAVITY_PROJECT_ID",
  "ANTIGRAVITY_SOURCE_METADATA",
  "ANTIGRAVITY_TRAJECTORY_ID",
  "AGY_REQUIRE_AUTHENTICATED_UI_BOOTSTRAP",
] as const;

/**
 * The tags Antigravity wraps what the model reads in (research/antigravity-probes §8): an injected
 * user message in `<USER_REQUEST>`, followed by `<ADDITIONAL_METADATA>`; the host's own notices in
 * `<SYSTEM_MESSAGE>`. Broken in every body (4.6), so a message cannot close the host's wrapping
 * and open a system message of its own. To be checked again when the host's version changes.
 */
export const HOST_TAGS = ["<USER_REQUEST", "<ADDITIONAL_METADATA", "<SYSTEM_MESSAGE"] as const;

/** The conversation marker in a conversation's commands and hooks (4.2 `session_hint`). */
export const SESSION_ENV = ["ANTIGRAVITY_CONVERSATION_ID"] as const;

/**
 * How a conversation's own process is recognized (4.2, 4.11): `agy`, while a batch runs. The
 * app's language server serves all of its conversations: no conversation's own process, but a
 * command under it is one's (taken to be its child; not measured).
 */
export const HOST_PROCESS = {
  exe: ["agy", "language_server"],
  exclude_args: ["--standalone"],
  resident_args: [],
  multi_session_args: ["--standalone"],
} as const;

/**
 * Whether an `agy` runs without a window (4.11, 0050): `--print`, `-p` and `--prompt` are one
 * option, its value in the same word or the next. `--prompt-interactive` opens a window. One with
 * such a word in its prompt counts too: the stricter side.
 */
export function runsHeadless(args: string): boolean {
  return args.split(" ").some((w) => /^(?:--?print|-p|--?prompt)(?:=|$)/.test(w));
}

/**
 * Whether a process of these runs several conversations at a time (4.14 `look_for`): the app's
 * language server, and agy's own shared server (`agy … server run`, research §12). Which of them a
 * command under it is in, only its marker says. An agy with those words in its prompt counts too:
 * the stricter side.
 */
export function runsSeveral(exe: string, args: string): boolean {
  return namedAsHost(exe, args, ["language_server"]) || hasArgs(args, ["server run"]);
}

/** Whether an agy was started to run this conversation, by its command line. */
export function startedWith(args: string, id: string): boolean {
  return hasArgs(args, [`--conversation=${id}`, `--conversation ${id}`]);
}

/**
 * The declaration (4.14). One login for the app and the CLI (`accounts: single`, no account
 * variables); an instance is a conversation, run one batch per process (`instances: per_batch`).
 * Only `agy` runs a conversation as a process of its own; the app's language server serves all
 * of the app's conversations and is not one (4.11).
 */
export function declaration(): AdapterDeclaration {
  return {
    host: HOST,
    host_process: {
      exe: [...HOST_PROCESS.exe],
      exclude_args: [...HOST_PROCESS.exclude_args],
      resident_args: [...HOST_PROCESS.resident_args],
      multi_session_args: [...HOST_PROCESS.multi_session_args],
    },
    session_env: [...SESSION_ENV],
    session_only_env: [...SESSION_ONLY_ENV],
    // A seat with no instance yet: batolin starts it on the CLI, which can be woken (turn);
    // the hook takes passive at a turn's start (4.11).
    default_capabilities: { push: ["turn"], take: ["passive"], confirms: false },
    account_env: [],
    permission_modes: [],
    skip_permission_modes: [],
    open_command: ["agy", "--conversation={session_id}"],
    // A CLI conversation is entered by its id, its host_id (4.11 "进入"); the app's have none,
    // and are opened in the app.
    attach_command: ["agy", "--conversation={host_id}"],
    // The conversation's own record, read-only (4.11 "会话记录", decision 0036).
    transcript: true,
    host_tags: [...HOST_TAGS],
    accounts: "single",
    instances: "per_batch",
    // SessionStart's injectSteps do not reach the conversation (research §8): the local process
    // sends each new instance a claimed notice instead (4.6).
    session_start_hint: false,
    // Those titled <line>:<seat>, those that are seats, and those asked for.
    lists_some_sessions: true,
  };
}
