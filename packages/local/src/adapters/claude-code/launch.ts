// Starting, resuming and stopping Claude Code instances from `launch` and `stop` events
// (specification 4.8, 4.11, 4.14 "适配器"; research/claude-code-probes §5a, §8.1, §8.4).
//
// Everything here builds commands and reads their output; nothing is run and no file is written.

import { join } from "node:path";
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
 * Where the hook settings passed with `--settings` live: inside the data directory, which only its
 * owner can enter or change (specification 4.2). Another user who could replace this file could run
 * commands in this user's sessions.
 */
export function hookSettingsPath(home: string): string {
  // Directly in the data directory: a subdirectory would need its own checks (4.2).
  return join(home, "claude-code-hooks.json");
}

/**
 * The hook events the adapter installs: `UserPromptSubmit` for turn start and `passive` (it fires
 * on prompts from people, socket wake-ups and task notifications alike, §8.2), `Stop` for turn end
 * and the background task list (§8.2, §10.2), `SessionStart` for registration. `PostToolUse` is
 * left out: bringing messages in after a tool call is `now` behavior (4.11).
 */
export const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "Stop"] as const;

/** Quotes one argument for a POSIX shell: the host runs hook commands through one. */
export function shellQuote(arg: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(arg)) return arg;
  return `'${arg.replaceAll("'", `'\\''`)}'`;
}

/**
 * The content of the hook settings file. `hookCommand` is the argv of the hook program; the event
 * name is appended as its last argument.
 */
export function hookSettings(hookCommand: readonly string[], timeoutSeconds = 10): string {
  if (hookCommand.length === 0) throw new Error("the hook command is empty");
  const base = hookCommand.map(shellQuote).join(" ");
  const hooks: Record<string, unknown> = {};
  for (const event of HOOK_EVENTS) {
    hooks[event] = [
      { hooks: [{ type: "command", command: `${base} ${event}`, timeout: timeoutSeconds }] },
    ];
  }
  return `${JSON.stringify({ hooks }, null, 2)}\n`;
}

/**
 * The host command for a `launch` event.
 *
 * First start: `start.argv` as declared, then `--bg`, `--name <line>:<seat>`, `--settings <file>`,
 * `--permission-mode <mode>` when one is declared, and the fixed startup prompt.
 *
 * Resume: only the executable (`start.argv[0]`) with `--bg --resume <session id>` and the fixed
 * prompt. Any other option makes the host start a copy under a new id instead (§8.4); the name,
 * settings and model carry over from the first start, and so does the environment.
 *
 * `start.env` is used exactly as given (it already holds the instance credential and the seat's
 * account variables); the adapter's own environment is not merged in. `start.cwd` is the working
 * directory, which is also how the host picks the session's directory (§5a).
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
      env: { ...start.env },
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
  return { exe, args, cwd: start.cwd, env: { ...start.env } };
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
       * another pid): nothing to stop, report `adapter.exited`. `not_background`: the session has
       * no short id, so the host cannot stop it. `ambiguous`: its short id could also select
       * another session; refuse rather than risk stopping someone else's (4.8).
       */
      reason: "exited" | "not_background" | "ambiguous";
      detail: string;
    };

/**
 * The host command that stops an instance (`claude stop <short id>`), planned against the current
 * session list. The session is not removed (`claude rm`): whether a removed session can still be
 * resumed was not probed.
 */
export function planStop(
  sessions: readonly HostSession[],
  instance: { session_id: string; pid: number },
  exe: string,
  env: Record<string, string>,
  cwd: string,
): StopPlan {
  const self = sessions.find((s) => s.sessionId === instance.session_id && s.pid === instance.pid);
  if (!self) {
    return {
      ok: false,
      reason: "exited",
      detail: `${instance.session_id} (pid ${instance.pid}) is not in the session list`,
    };
  }
  if (self.shortId === null || self.kind !== "background") {
    return {
      ok: false,
      reason: "not_background",
      detail: `${self.sessionId} is not a background session`,
    };
  }
  if (sharedWith(sessions, self.shortId, self)) {
    return {
      ok: false,
      reason: "ambiguous",
      detail: `the short id ${self.shortId} also matches another session`,
    };
  }
  return { ok: true, command: { exe, args: ["stop", self.shortId], cwd, env: { ...env } } };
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
  | { found: true; session: HostSession }
  /** `not_listed`: not in the list yet, poll again. `ambiguous`: more than one session has it. */
  | { found: false; reason: "not_listed" | "ambiguous" };

/** The one session in the list whose `id` is `short`. */
export function findByShortId(sessions: readonly HostSession[], short: string): Lookup {
  const matches = sessions.filter((s) => s.shortId === short);
  const [only, ...rest] = matches;
  if (only === undefined) return { found: false, reason: "not_listed" };
  if (rest.length > 0) return { found: false, reason: "ambiguous" };
  return { found: true, session: only };
}

/** The session a first start created, found by the short id it printed; background only. */
export function findStarted(
  sessions: readonly HostSession[],
  short: string,
): { session_id: string; pid: number } | null {
  const r = findByShortId(sessions, short);
  if (!r.found || r.session.kind !== "background") return null;
  return { session_id: r.session.sessionId, pid: r.session.pid };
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
