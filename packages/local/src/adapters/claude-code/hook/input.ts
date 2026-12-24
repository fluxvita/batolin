// Reading what Claude Code hands a hook on standard input (research/claude-code-probes §8.2,
// §9.1, §10.2). The input is one JSON object; the fields used here are `session_id`,
// `permission_mode` (on UserPromptSubmit, PostToolUse and Stop, not on SessionStart), `source` (on
// SessionStart), `background_tasks` (on Stop: the shell tasks and subagents still running when
// the turn ended, each with `type` and `status`) and `error` (on StopFailure: the host's own error
// category, §12.1).

/** The hook events the adapter installs (launch.ts HOOK_EVENTS). */
export type HookEvent =
  | "SessionStart"
  | "UserPromptSubmit"
  | "Stop"
  | "StopFailure"
  | "PermissionRequest"
  | "PreToolUse"
  | "PostToolUse"
  | "PostToolUseFailure";

const EVENTS: readonly string[] = [
  "SessionStart",
  "UserPromptSubmit",
  "Stop",
  "StopFailure",
  "PermissionRequest",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
];

export function isHookEvent(value: string): value is HookEvent {
  return EVENTS.includes(value);
}

/** Background tasks still running at a turn's end, by type (4.7 `background.by_type`). */
export interface BackgroundByType {
  shell: number;
  subagent: number;
  other: number;
}

export interface HookInput {
  sessionId: string | null;
  permissionMode: string | null;
  /**
   * Stop and StopFailure: how many background tasks are still running; null when the host gave
   * no list.
   */
  backgroundTasks: number | null;
  /** SessionStart only: `startup`, `resume`, `clear`, `compact`. */
  source: string | null;
  /** StopFailure only: the host's error category as given, e.g. `server_error` (§12.1). */
  error: string | null;
  /** Stop and StopFailure: the running background tasks by type; null with no list. */
  background: BackgroundByType | null;
  /**
   * The tool events: the tool's name, its input as given, the call's id (none on
   * PermissionRequest).
   */
  /** UserPromptSubmit only: the text that goes into the session (#613); null when not given. */
  prompt: string | null;
  toolName: string | null;
  toolInput: unknown;
  toolUseId: string | null;
}

/**
 * The classes of a turn a host error ended (specification 4.16 `error`): `transient` (try
 * again), `request` (the request itself is wrong), `quota` (the account's usage limit),
 * `account` (authentication, organisation, billing), `unknown`.
 */
export type HostErrorClass = "transient" | "request" | "quota" | "account" | "unknown";

/** StopFailure's `error` values (the host program's list, §12.1) by class (4.16). */
const ERROR_CLASSES: Readonly<Record<string, HostErrorClass>> = {
  server_error: "transient",
  overloaded: "transient",
  rate_limit: "quota",
  authentication_failed: "account",
  oauth_org_not_allowed: "account",
  account_on_hold: "account",
  verification_required: "account",
  billing_error: "account",
  cloud_credential_error: "account",
  invalid_request: "request",
  model_not_found: "request",
  max_output_tokens: "request",
};

/** The class of a StopFailure `error`: `unknown` for `unknown`, a missing one, or any other. */
export function classifyHostError(error: string | null): HostErrorClass {
  return (
    (error !== null && Object.hasOwn(ERROR_CLASSES, error) && ERROR_CLASSES[error]) || "unknown"
  );
}

/** The host's own category as 4.16 `host_error` takes it (`[a-z0-9_]{1,64}`), or null. */
export function hostErrorOf(error: string | null): string | null {
  return error !== null && /^[a-z0-9_]{1,64}$/.test(error) ? error : null;
}

/** The largest input read; anything longer is treated as unreadable. */
export const MAX_INPUT_BYTES = 4 * 1024 * 1024;

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** Statuses that mean a task is over. */
const FINISHED = new Set(["completed", "failed", "killed", "stopped", "cancelled"]);

/**
 * Counts the background tasks not known to be over. The host lists running tasks with
 * `status: running` (§8.2, §9.1, §10.2); any other or unreadable status that is not plainly
 * finished counts as running too: when unsure, do not report idle (specification 4.7).
 */
function runningTasks(value: unknown): number | null {
  if (!Array.isArray(value)) return null;
  let running = 0;
  for (const task of value) {
    const status =
      typeof task === "object" && task !== null
        ? (task as Record<string, unknown>)["status"]
        : null;
    if (typeof status !== "string" || !FINISHED.has(status)) running++;
  }
  return running;
}

/** The running background tasks by type, as runningTasks counts them; null with no list. */
function tasksByType(value: unknown): BackgroundByType | null {
  if (!Array.isArray(value)) return null;
  const out: BackgroundByType = { shell: 0, subagent: 0, other: 0 };
  for (const task of value) {
    const t = typeof task === "object" && task !== null ? (task as Record<string, unknown>) : {};
    const status = t["status"];
    if (typeof status === "string" && FINISHED.has(status)) continue;
    const type = t["type"];
    if (type === "shell") out.shell++;
    else if (type === "subagent") out.subagent++;
    else out.other++;
  }
  return out;
}

/** The fields the adapter uses, or null when the input is not a JSON object. */
export function parseHookInput(raw: unknown): HookInput | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  return {
    sessionId: stringOrNull(r["session_id"]),
    permissionMode: stringOrNull(r["permission_mode"]),
    backgroundTasks: runningTasks(r["background_tasks"]),
    source: stringOrNull(r["source"]),
    error: stringOrNull(r["error"]),
    background: tasksByType(r["background_tasks"]),
    prompt: typeof r["prompt"] === "string" ? r["prompt"] : null,
    toolName: stringOrNull(r["tool_name"]),
    toolInput: r["tool_input"],
    toolUseId: stringOrNull(r["tool_use_id"]),
  };
}

/** What readHookInput needs from standard input. */
export interface InputStream {
  isTTY?: boolean;
  on(event: "data", listener: (chunk: Buffer) => void): unknown;
  on(event: "end" | "close", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  destroy(): unknown;
}

/**
 * Reads the hook input to its end and parses it. The pipe may still be empty when the hook starts,
 * so this waits for the end of input, but never longer than `limitMs`. Resolves null (never
 * rejects) when the input does not arrive in time, is too large, or is not JSON: callers then do
 * nothing.
 */
export function readHookInput(stream: InputStream, limitMs: number): Promise<unknown | null> {
  if (stream.isTTY) return Promise.resolve(null);
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const done = (value: unknown | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => done(null), Math.max(0, limitMs));
    stream.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_INPUT_BYTES) done(null);
      else chunks.push(chunk);
    });
    stream.on("error", () => done(null));
    stream.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        done(text.trim() === "" ? null : (JSON.parse(text) as unknown));
      } catch {
        done(null);
      }
    });
  });
}
