// What a session may declare with seat.add (4.13 "声明一个席位", 4.14 seat.add; decision 0041, as
// its security review settled it). A session may not declare a seat with more than it has itself:
// it may set the name, line, host, working directory, when it runs (on_message or manual, never
// always), the prompt (at most PROMPT_MAX_BYTES), the host's account variable (one directory, as
// account add checks it), and dsh's provider and model. Nothing else: no other start.env, no
// env_pass or requires, no other options, no command of its own (the session's default, which
// for Claude Code allows nothing more), no permission mode that skips the asking, no restart.
// Guardrails within one operating system user (8.1): a session can edit config.json directly.

import { declaration as antigravity } from "../adapters/antigravity/declaration.ts";
import { declaration as claudeCode } from "../adapters/claude-code/declaration.ts";
import { declaration as dsh } from "../adapters/dsh/declaration.ts";
import { isDefaultArgv } from "./seat-defaults.ts";

/** The longest prompt a session's seat may have (bytes, UTF-8; guardrail). */
export const PROMPT_MAX_BYTES = 8 * 1024;

/** What a seat's limits are judged by: the host adapter's declaration, or batolin's own. */
export interface SeatHostFacts {
  account_env: readonly string[];
  skip_permission_modes: readonly string[];
}

/** batolin's own adapters' declarations, for a host whose adapter has not said hello yet. */
export function builtinSeatFacts(host: string): SeatHostFacts | undefined {
  const d =
    host === "claude-code"
      ? claudeCode(null)
      : host === "antigravity"
        ? antigravity()
        : host === "dsh"
          ? dsh()
          : undefined;
  return d === undefined
    ? undefined
    : { account_env: d.account_env, skip_permission_modes: d.skip_permission_modes };
}

/** The start.options a session may set, by host (dsh's provider and model; none elsewhere). */
const SESSION_OPTIONS: Record<string, readonly string[]> = { dsh: ["provider", "model"] };

const SEAT_KEYS = ["line", "name", "kind", "run", "start"];
const START_KEYS = ["argv", "cwd", "prompt", "env", "options", "permission_mode"];

/** Why a session may not declare `seat` (a config.json seats entry) for a host of `facts`; null. */
export function sessionSeatProblem(
  seat: Record<string, unknown>,
  facts: SeatHostFacts,
): string | null {
  const kind = seat["kind"] as string;
  const extra = Object.keys(seat).find((k) => !SEAT_KEYS.includes(k));
  if (extra !== undefined) return `a session may not set the seat's ${extra}`;
  if (seat["run"] === "always") return "a session may not declare a seat that always runs";
  const start = (seat["start"] ?? {}) as Record<string, unknown>;
  const extraStart = Object.keys(start).find((k) => !START_KEYS.includes(k));
  if (extraStart !== undefined) return `a session may not set start.${extraStart}`;
  const argv = start["argv"];
  if (
    !Array.isArray(argv) ||
    !argv.every((a) => typeof a === "string") ||
    !isDefaultArgv(kind, argv)
  ) {
    return "a session may not give a seat's command (its argv)";
  }
  const mode = start["permission_mode"];
  if (typeof mode === "string" && facts.skip_permission_modes.includes(mode)) {
    return `a session may not declare a seat whose permission mode skips the asking (${mode})`;
  }
  const prompt = start["prompt"];
  if (typeof prompt === "string" && Buffer.byteLength(prompt, "utf8") > PROMPT_MAX_BYTES) {
    return `a session's seat prompt is at most ${PROMPT_MAX_BYTES} bytes`;
  }
  const env = (start["env"] ?? {}) as Record<string, unknown>;
  const keys = Object.keys(env);
  if (keys.length > 1 || keys.some((k) => !facts.account_env.includes(k))) {
    return `a session may set only the account (${facts.account_env.join(", ") || "none"}) in start.env`;
  }
  const options = (start["options"] ?? {}) as Record<string, unknown>;
  const allowed = SESSION_OPTIONS[kind] ?? [];
  const other = Object.keys(options).find((k) => !allowed.includes(k));
  if (other !== undefined) return `a session may not set start.options.${other}`;
  return null;
}
