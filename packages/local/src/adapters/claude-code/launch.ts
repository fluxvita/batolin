// Starting, resuming and stopping Claude Code instances from `launch` and `stop` events
// (specification 4.8, 4.11, 4.14 "适配器"; research/claude-code-probes §5a, §8.1, §8.4).
//
// Everything here builds commands and reads their output; nothing is run and no file is written.

import { BASE_VARIABLES } from "../../env.ts";
import { ACCOUNT_ENV } from "./declaration.ts";
import type { HostSession } from "./sessions.ts";
import type { LaunchEvent } from "./types.ts";

/** A host command to run: argv without a shell, in `cwd`, with exactly `env`. */
export interface HostCommand {
  exe: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

/** The session name of every instance batolin starts, so it can be claimed again (4.14). */
export function sessionName(line: string, seat: string): string {
  return `${line}:${seat}`;
}

/**
 * The hook events the adapter installs: `UserPromptSubmit` for turn start and `passive` (it fires
 * on prompts from people, socket wake-ups and task notifications alike, §8.2), `Stop` for turn end
 * and the background task list (§8.2, §10.2), `StopFailure` for a turn an API error ended (it
 * fires instead of `Stop`, §12.1), `SessionStart` for registration. For the question a seat waits
 * on (4.7 `signals.question`): `PermissionRequest` and `PreToolUse` of `AskUserQuestion` report
 * it, `PostToolUse` and `PostToolUseFailure` clear it. They never bring messages in (that after a
 * tool call is `now` behavior, 4.11) and decide nothing.
 */
export const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "Stop",
  "StopFailure",
  "PermissionRequest",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
] as const;

/** The tool a hook group is for, where not every tool's: `AskUserQuestion` only (4.7). */
export const HOOK_MATCHERS: Readonly<Partial<Record<string, string>>> = {
  PreToolUse: "AskUserQuestion",
};

/**
 * The events that fire on every tool call (4.11): their command first looks for the marker the
 * local process keeps while a question is waiting, and without it ends at once, without starting
 * node (a hook process costs some 120-160 ms, the check about 2 ms). A sieve, not a boundary.
 */
export const MARKED_EVENTS: readonly string[] = ["PostToolUse", "PostToolUseFailure"];

/** The marker's name in the data directory (4.11 `PostToolUse`). */
export const QUESTION_MARKER = "question-pending";

/** The shell words that end a marked event's command unless `marker` is there. */
export function markerGuard(marker: string): string {
  return `[ -e ${shellQuote(marker)} ] || exit 0; exec `;
}

/** Quotes one argument for a POSIX shell: the host runs hook commands through one. */
export function shellQuote(arg: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(arg)) return arg;
  return `'${arg.replaceAll("'", `'\\''`)}'`;
}

/** One hook entry of a settings file: a group with the one command, as the host takes it. */
export interface HookGroup {
  matcher?: string;
  hooks: { type: "command"; command: string; timeout: number }[];
}

/**
 * The hook command for `event`: `hookCommand` quoted for the shell the host runs it through,
 * after the variable assignments of `env` (none for the instances).
 */
export function hookEventCommand(
  hookCommand: readonly string[],
  event: string,
  env: Readonly<Record<string, string>> = {},
  marker: string | null = null,
): string {
  if (hookCommand.length === 0) throw new Error("the hook command is empty");
  const assignments = Object.entries(env).map(([name, value]) => `${name}=${shellQuote(value)} `);
  const guard = marker !== null && MARKED_EVENTS.includes(event) ? markerGuard(marker) : "";
  return `${guard}${assignments.join("")}${hookCommand.map(shellQuote).join(" ")} ${event}`;
}

/** How long the host lets a hook run, in seconds. */
export const HOOK_TIMEOUT_SECONDS = 10;

/**
 * The `hooks` of a settings file: one group per event of HOOK_EVENTS, running `hookCommand` with
 * the event name appended. The one source of both the instances' settings files and what
 * `batolin hook print` and `hook install` give a person's own sessions (4.13).
 */
export function hookSettings(
  hookCommand: readonly string[],
  timeoutSeconds = HOOK_TIMEOUT_SECONDS,
  env: Readonly<Record<string, string>> = {},
  marker: string | null = null,
): Record<string, HookGroup[]> {
  const hooks: Record<string, HookGroup[]> = {};
  for (const event of HOOK_EVENTS) {
    const matcher = HOOK_MATCHERS[event];
    hooks[event] = [
      {
        ...(matcher === undefined ? {} : { matcher }),
        hooks: [
          {
            type: "command",
            command: hookEventCommand(hookCommand, event, env, marker),
            timeout: timeoutSeconds,
          },
        ],
      },
    ];
  }
  return hooks;
}

/**
 * The content of a session's settings file: the hooks, and the instance's environment (4.11).
 * `hookCommand` is the argv of the hook program; the event name is appended as its last argument.
 * `env` is the instance's environment as the local process built it (its credential included):
 * the host gives a session the environment of whichever command started its resident process, so
 * only this file's `env` reaches this one session (§12.3). Each name in `cleared` that `env` does
 * not set is set to the empty string: a session variable the resident process carries from
 * whoever started it is emptied (the host cannot remove one here).
 */
export function sessionSettings(
  hookCommand: readonly string[],
  env: Readonly<Record<string, string>> = {},
  cleared: readonly string[] = [],
  timeoutSeconds = HOOK_TIMEOUT_SECONDS,
  statusLine: string | null = null,
  marker: string | null = null,
): string {
  const hooks = hookSettings(hookCommand, timeoutSeconds, {}, marker);
  const sessionEnv: Record<string, string> = Object.create(null);
  for (const name of cleared) sessionEnv[name] = "";
  for (const [name, value] of Object.entries(env)) sessionEnv[name] = value;
  // batolin's status line (4.11 "status line"): it runs the person's own and reports the
  // context window and rate limits; only this session's, the person's settings untouched.
  const line = statusLine === null ? {} : { statusLine: { type: "command", command: statusLine } };
  return `${JSON.stringify({ hooks, ...line, env: { ...sessionEnv } }, null, 2)}\n`;
}

/**
 * The environment of the host command itself: the base variables (and `LC_*`) and the account
 * variables of the instance's environment, nothing else. The account variables choose the
 * resident process (one per configuration directory); everything else reaches the session only
 * through its settings file, and a command that happens to start the resident process leaks
 * nothing more into the sessions it later serves (4.11, §12.3).
 */
export function commandEnv(env: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (BASE_VARIABLES.includes(name) || name.startsWith("LC_")) out[name] = value;
    // An empty account variable means the default (4.14 host_env): left out, as everywhere.
    else if ((ACCOUNT_ENV as readonly string[]).includes(name) && value !== "") out[name] = value;
  }
  return out;
}

/**
 * The host command for a `launch` event.
 *
 * First start: `start.argv` as declared, then `--bg`, `--name <line>:<seat>`, `--settings <file>`,
 * `--permission-mode <mode>` when one is declared, and the fixed startup prompt.
 *
 * Resume: only the executable (`start.argv[0]`) with `--bg --resume <session id>` and the fixed
 * prompt. Any other option makes the host start a copy under a new id instead (§8.4); the name,
 * model and settings path carry over from the first start, and the host reads that settings file
 * again (§12.3).
 *
 * The command runs with commandEnv(start.env) only; the rest of `start.env` (the instance
 * credential, the seat's variables) is in the session's settings file (launch-settings.ts). The
 * adapter's own environment is not merged in. `start.cwd` is the working directory, which is also
 * how the host picks the session's directory (§5a).
 */
export function buildLaunchCommand(event: LaunchEvent, settingsPath: string): HostCommand {
  const { start } = event;
  const exe = start.argv[0];
  if (exe === undefined || exe === "") throw new Error("start.argv is empty");
  const prompt = start.prompt === "" ? [] : ["--", start.prompt];
  if (event.resume !== null) {
    return {
      exe,
      args: ["--bg", "--resume", event.resume, ...prompt],
      cwd: start.cwd,
      env: commandEnv(start.env),
    };
  }
  const args = [
    ...start.argv.slice(1),
    "--bg",
    "--name",
    sessionName(event.line, event.seat),
    "--settings",
    settingsPath,
  ];
  if (start.permission_mode !== null) args.push("--permission-mode", start.permission_mode);
  args.push(...prompt);
  return { exe, args, cwd: start.cwd, env: commandEnv(start.env) };
}

// Short ids. `claude stop` and `claude rm` take the short id that `claude --bg` prints and the
// session list shows as `id`, not the full session id: on 2.1.330 `claude stop <session id>`
// answers "No session matching" (probed for this module). The short id is the first 8 characters
// of the session id (§8.1), so two sessions can share it, and the host also matches part of a
// session name for `claude attach`. A short id is therefore always taken from the current list,
// never computed, and used only when it names exactly one session; otherwise nothing is done.

/** Whether `short` could also select a session other than `self` in a host command. */
function sharedWith(sessions: readonly HostSession[], short: string, self: HostSession): boolean {
  return sessions.some(
    (s) =>
      s !== self &&
      (s.shortId === short || s.sessionId.startsWith(short) || (s.name ?? "").includes(short)),
  );
}

export type StopPlan =
  | { ok: true; command: HostCommand }
  | {
      ok: false;
      /**
       * `exited`: the instance's run is not in the list (gone, or the session runs again under
       * another pid): nothing to stop, report `adapter.exited`. `not_background`: not a
       * background session, which the host cannot stop. `no_short_id`: a background session
       * listed without its `id`, as just after it started, and no short id printed for it:
       * try again later. `ambiguous`: its short id could also select another session; refuse
       * rather than risk stopping someone else's (4.8).
       */
      reason: "exited" | "not_background" | "no_short_id" | "ambiguous";
      detail: string;
    };

/**
 * The host command that stops an instance (`claude stop <short id>`), planned against the current
 * session list. The short id is the one the list gives, else `printed`: the one `claude --bg`
 * printed when it started or resumed this session, used only if the session's id starts with it
 * (a new session is listed for a while without its `id`). The session is not removed (`claude
 * rm`): whether a removed session can still be resumed was not probed.
 */
export function planStop(
  sessions: readonly HostSession[],
  instance: { session_id: string; pid: number },
  exe: string,
  env: Record<string, string>,
  cwd: string,
  printed: string | null = null,
): StopPlan {
  const self = sessions.find((s) => s.sessionId === instance.session_id && s.pid === instance.pid);
  if (!self) {
    return {
      ok: false,
      reason: "exited",
      detail: `${instance.session_id} (pid ${instance.pid}) is not in the session list`,
    };
  }
  if (self.kind !== "background") {
    return {
      ok: false,
      reason: "not_background",
      detail: `${self.sessionId} is not a background session`,
    };
  }
  const short =
    self.shortId ?? (printed !== null && self.sessionId.startsWith(printed) ? printed : null);
  if (short === null) {
    return {
      ok: false,
      reason: "no_short_id",
      detail: `${self.sessionId} is listed without the short id that claude stop takes`,
    };
  }
  if (sharedWith(sessions, short, self)) {
    return {
      ok: false,
      reason: "ambiguous",
      detail: `the short id ${short} also matches another session`,
    };
  }
  return { ok: true, command: { exe, args: ["stop", short], cwd, env: { ...env } } };
}

/**
 * The short id in the output of `claude --bg`, e.g. `backgrounded · 37e39487 · default:dev`
 * (§5a), or null.
 */
export function parseBackgroundOutput(output: string): string | null {
  const match = /backgrounded\s*·\s*([0-9a-f]{8})\b/.exec(output);
  return match?.[1] ?? null;
}

export type Lookup =
  /** `by`: whether the entry's `id` is the short id, or only its session id starts with it. */
  | { found: true; session: HostSession; by: "id" | "prefix" }
  /** `not_listed`: not in the list yet, poll again. `ambiguous`: more than one session has it. */
  | { found: false; reason: "not_listed" | "ambiguous" };

/**
 * The one session in the list that `short` names: its `id` is `short`, or its session id starts
 * with it (the short id is the session id's first 8 characters, §8.1), so an entry listed
 * without the `id` it should have is still found. More than one such session is ambiguous.
 */
export function findByShortId(sessions: readonly HostSession[], short: string): Lookup {
  const matches = sessions.filter((s) => s.shortId === short || s.sessionId.startsWith(short));
  const [only, ...rest] = matches;
  if (only === undefined) return { found: false, reason: "not_listed" };
  if (rest.length > 0) return { found: false, reason: "ambiguous" };
  return { found: true, session: only, by: only.shortId === short ? "id" : "prefix" };
}

/** The session a first start created, found by the short id it printed; background only. */
export function findStarted(
  sessions: readonly HostSession[],
  short: string,
): { session_id: string; pid: number; by: "id" | "prefix" } | null {
  const r = findByShortId(sessions, short);
  if (!r.found || r.session.kind !== "background") return null;
  return { session_id: r.session.sessionId, pid: r.session.pid, by: r.by };
}

/**
 * Whether a resume continued the session or started a copy, read from the short id `claude --bg`
 * printed and the current list. When the session is still running, or when options were passed,
 * the host starts a copy under a new id and says so (§8.4, `claude --help`). A copy carries the old
 * session's environment, credential included, under a new id; it is reported as `adapter.failed`
 * and stopped, and the seat starts afresh (4.8). `unknown` (no short id printed) and `ambiguous`
 * are failures too; `not_listed` means poll again.
 */
export function resumeOutcome(
  sessions: readonly HostSession[],
  resumedId: string,
  printedShortId: string | null,
): "same" | "copy" | "not_listed" | "ambiguous" | "unknown" {
  if (printedShortId === null) return "unknown";
  const r = findByShortId(sessions, printedShortId);
  if (!r.found) return r.reason;
  return r.session.sessionId === resumedId ? "same" : "copy";
}

/**
 * Whether resuming would start a copy because the session is still in the list. Resume only a
 * session that is no longer running.
 */
export function stillRunning(sessions: readonly HostSession[], sessionId: string): boolean {
  return sessions.some((s) => s.sessionId === sessionId);
}
