// The dsh adapter's declaration (4.11 "dsh", 4.14; decision 0038; research/dsh-probes §8, §9).

import type { AdapterDeclaration } from "../claude-code/types.ts";
import { PERMISSION_PRESETS } from "./batch.ts";

export const HOST = "dsh";

/** The account variable: credentials, sessions and storage all live under it (`~/.dsh` unset). */
export const ACCOUNT_ENV = ["DSH_HOME"] as const;

/**
 * How a dsh process is recognized (4.2): `dsh`, or `node` running dsh's entry point (dsh as npm
 * installs it). dsh's web serves every session open in it and sets no session variable, so a
 * command in one of them is known only as some dsh session (4.2, 4.11).
 */
export const HOST_PROCESS = {
  exe: ["dsh", "node"],
  exclude_args: [],
  resident_args: [],
  include_args: ["@deepseek-ai/dsh/lib/bin.js"],
} as const;

/** What a seat's start.options may name (4.15): the model route, and asking for approvals. */
export const START_OPTIONS = [
  "provider",
  "model",
  "approvals",
  "approval_timeout_seconds",
] as const;

/** The presets that skip asking (4.11 `skip_permission_modes`). */
export const SKIP_PERMISSION_MODES = ["danger-full-access"] as const;

/** The presets a session may declare a seat with (4.13): only the strictest. */
export const SESSION_PERMISSION_MODES = ["read-only"] as const;

/**
 * The declaration (4.14): one account per `DSH_HOME`; an instance is a session, run one batch per
 * process of the seat's profile (`per_batch`), woken for a turn only; no command enters a
 * session (dsh's web takes no session argument). Its record is read (0036).
 */
export function declaration(): AdapterDeclaration {
  return {
    host: HOST,
    host_process: {
      exe: [...HOST_PROCESS.exe],
      exclude_args: [...HOST_PROCESS.exclude_args],
      resident_args: [...HOST_PROCESS.resident_args],
      include_args: [...HOST_PROCESS.include_args],
    },
    // dsh sets no session variable in the commands a session runs.
    session_env: [],
    session_only_env: [],
    default_capabilities: { push: ["turn"], take: [], confirms: false },
    account_env: [...ACCOUNT_ENV],
    permission_modes: [...PERMISSION_PRESETS],
    skip_permission_modes: [...SKIP_PERMISSION_MODES],
    session_permission_modes: [...SESSION_PERMISSION_MODES],
    open_command: null,
    host_tags: [],
    instances: "per_batch",
    start_options: [...START_OPTIONS],
    // 4.11 "dsh": ~/.dsh is taken in only when a person says so (#385).
    default_account: "explicit",
    // dsh's own installer puts it here (4.14; batolin start looks, 4.13 step 2).
    install_dirs: ["~/.local/share/dsh/bin"],
    // The session's own record, read-only (4.11 "dsh", decision 0036).
    transcript: true,
  };
}
