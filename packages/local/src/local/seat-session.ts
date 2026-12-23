// What a session may give seat.add (4.13 "声明一个席位", 4.14 `seat.add`; decision 0041): it
// declares a seat no stronger than itself. An allowlist: the name, line, host, working directory,
// `run` (on_message or manual), the prompt (at most PROMPT_MAX_BYTES), the account, a permission
// mode the host declares and that does not skip the asking, dsh's provider and model, and the
// host's own start.argv for a session. Anything else is refused, whatever it holds: env and
// env_pass (they reach the seat's process), replace (a seat a person declared), other options.
// Guardrails within one operating system user (8.1): a session can edit config.json itself.

import { declaration as antigravity } from "../adapters/antigravity/declaration.ts";
import { declaration as claudeCode } from "../adapters/claude-code/declaration.ts";
import { declaration as dsh } from "../adapters/dsh/declaration.ts";
import { isSessionArgv } from "./seat-defaults.ts";

/** The longest prompt a session's seat may have (bytes, UTF-8; guardrail). */
export const PROMPT_MAX_BYTES = 8 * 1024;

/** What a seat is judged by: its host adapter's declaration (4.14 `hello`). */
export interface SeatHostFacts {
  account_env: readonly string[];
  permission_modes: readonly string[];
  skip_permission_modes: readonly string[];
}

/** batolin's own adapters' declarations, for a host whose adapter has not said hello yet. */
export function builtinSeatFacts(host: string): SeatHostFacts | undefined {
  switch (host) {
    case "claude-code":
      return claudeCode(null);
    case "antigravity":
      return antigravity();
    case "dsh":
      return dsh();
    default:
      return undefined;
  }
}

/** The start.options a session may set, by host. */
const SESSION_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  dsh: ["provider", "model"],
};

/** The parameters of seat.add a session may give (4.14). */
const SESSION_PARAMS: ReadonlySet<string> = new Set([
  "line",
  "name",
  "host",
  "cwd",
  "run",
  "prompt",
  "account",
  "permission_mode",
  "options",
  "argv",
]);

/** Why a session may not declare the seat `params` (seat.add's) describe; null when it may. */
export function sessionSeatProblem(
  params: Readonly<Record<string, unknown>>,
  facts: SeatHostFacts,
): string | null {
  const host = params["host"] as string;
  const other = Object.keys(params).find((k) => !SESSION_PARAMS.has(k));
  if (other !== undefined) return `a session may not give ${other}`;
  const { run, prompt, permission_mode: mode, options, argv } = params;
  if (run !== undefined && run !== "on_message" && run !== "manual") {
    return "a session's seat runs on_message or manual";
  }
  if (typeof prompt === "string" && Buffer.byteLength(prompt, "utf8") > PROMPT_MAX_BYTES) {
    return `a session's seat has a prompt of at most ${PROMPT_MAX_BYTES} bytes`;
  }
  if (mode !== undefined) {
    if (typeof mode !== "string" || !facts.permission_modes.includes(mode)) {
      return `${host} declares no permission mode ${JSON.stringify(mode)}`;
    }
    if (facts.skip_permission_modes.includes(mode)) {
      return `a session may not declare a seat that skips the asking (${mode})`;
    }
  }
  if (options !== undefined) {
    if (typeof options !== "object" || options === null || Array.isArray(options)) {
      return "options must be an object";
    }
    const allowed = SESSION_OPTIONS[host] ?? [];
    const extra = Object.keys(options).find((k) => !allowed.includes(k));
    if (extra !== undefined) return `a session may not set the option ${extra}`;
  }
  if (argv !== undefined && !isSessionArgv(host, argv)) {
    return "a session may not give a seat's command (argv)";
  }
  return null;
}
