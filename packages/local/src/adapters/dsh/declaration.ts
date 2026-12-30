// The dsh adapter's declaration (4.11 "dsh", 4.14; decision 0038; research/dsh-probes §8, §9).

import type { AdapterDeclaration } from "../claude-code/types.ts";
import { PERMISSION_PRESETS } from "./batch.ts";

export const HOST = "dsh";

/** The account variable: credentials, sessions and storage all live under it (`~/.dsh` unset). */
export const ACCOUNT_ENV = ["DSH_HOME"] as const;

/**
 * The scripts that are dsh. ps shows the link that was run, not its target: `bin/dsh` of a global
 * install, `node_modules/.bin/dsh` of a project's or npx's. So by the name alone; somebody else's
 * script of that very name is taken for dsh.
 */
const SCRIPTS = [
  "dsh",
  "@deepseek-ai/dsh/lib/bin.js",
  "dsh-tui",
  "@deepseek-harness-tui/dsh-tui/bin/dsh-tui.js",
  "@deepseek-harness-tui/dsh-tui/lib/bundle/dsh-adapter/host-entry.js",
] as const;

/**
 * How a dsh process is recognized (4.2): `dsh`, or `node` running dsh's entry point (dsh as npm
 * installs it), or the front end that runs dsh in its own process, dsh-tui. Another front end is
 * known by its process, from batolin's plugin in it (4.14 `session_processes`). dsh's web serves every session open in it and sets no session variable, so a
 * command in one of them is known only as some dsh session (4.2, 4.11).
 */
export const HOST_PROCESS = {
  // An interpreter here must be in `scripts` too: by its name alone it would be any program.
  exe: ["dsh", "node", "bun", "deno"],
  exclude_args: [],
  resident_args: [],
  scripts: { node: SCRIPTS, bun: SCRIPTS, deno: SCRIPTS },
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

/** The read-only preset (4.13, 4.14 `read_only_permission_modes`). */
export const READ_ONLY_PERMISSION_MODES = ["read-only"] as const;

/** The preset that is a sandbox which can write the working directory (4.8). */
export const SANDBOX_WRITE_MODES = ["workspace-write"] as const;

/** dsh's own variable for it, which some profiles read. */
export const MODE_VARIABLE = "DSH_PERMISSION_MODE";

/** dsh's own when a seat names none: its `sdk` template's, which batolin's profile is made from. */
export const DEFAULT_PERMISSION_MODE = "workspace-write";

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
      scripts: Object.fromEntries(
        Object.entries(HOST_PROCESS.scripts).map(([name, list]) => [name, [...list]]),
      ),
    },
    // dsh sets no session variable in the commands a session runs.
    session_env: [],
    session_only_env: [],
    // passive: along with what begins a turn, never by itself (4.14); nothing here takes them.
    default_capabilities: { push: ["turn", "passive"], take: [], confirms: false },
    account_env: [...ACCOUNT_ENV],
    permission_modes: [...PERMISSION_PRESETS],
    skip_permission_modes: [...SKIP_PERMISSION_MODES],
    asks: { never: [...SKIP_PERMISSION_MODES], host_decides: [] },
    read_only_permission_modes: [...READ_ONLY_PERMISSION_MODES],
    session_permission_modes: [...SESSION_PERMISSION_MODES],
    sandbox_write_modes: [...SANDBOX_WRITE_MODES],
    default_permission_mode: DEFAULT_PERMISSION_MODE,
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
    // A session on disk alone is listed too, with no status: closed (4.2 "开着").
    open_by_status: true,
    // The titles it leaves out of its lists, for a person who chooses a session (4.11 "dsh").
    session_titles: true,
  };
}
