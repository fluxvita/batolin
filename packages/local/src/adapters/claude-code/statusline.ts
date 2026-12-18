// batolin's status line command for Claude Code (4.11 "status line"; decision 0033): the host runs
// it as a session's `statusLine` with the status line input on stdin. It hands that input, as it
// came, to the person's own status line command and prints that command's output as it came; at
// the same time it reports the input's `context_window` and `rate_limits` to the local process
// over the session's connection (4.14 `seat.report` `observed`). Whatever fails, the person's
// status line is never held up: the whole command has a time limit (STATUSLINE_BUDGET_MS from
// process start), the person's output so far is still printed, and the exit code is 0.
//
// The local process parses, checks and bounds what is reported (it never trusts a seat's own
// connection); this only passes the two objects on, each at most OBSERVED_MAX_BYTES as JSON.

import { VERSION } from "../../version.ts";
import type { InputStream } from "./hook/input.ts";
import { hookIdentity } from "./hook/plan.ts";
import type { Exchange } from "./hook/run.ts";
import { shellQuote } from "./launch.ts";

/** The subcommand after the batolin executable. */
export const STATUSLINE_SUBCOMMAND = ["statusline", "run"] as const;

/** The whole command's time limit, from process start (4.11: 2 s, initial value). */
export const STATUSLINE_BUDGET_MS = 2000;

/** The most of one reported object, as JSON; a larger one is not reported. */
export const OBSERVED_MAX_BYTES = 8 * 1024;

/**
 * Set in the environment of the person's command: a `statusline run` that finds it does nothing.
 * The person's own command may itself run batolin's (wrapped by hand, `… 2>/dev/null`), which
 * would run theirs again: each level a process group of its own, a chain without end.
 */
export const DEPTH_VARIABLE = "BATOLIN_STATUSLINE_DEPTH";

/** The most of the input read; a larger one is neither passed on nor reported. */
export const INPUT_MAX_BYTES = 1024 * 1024;

const HOST = "claude-code";

/** The `statusLine` command, given the absolute argv of the batolin CLI (as hook commands are). */
export function statusLineCommand(batolin: readonly string[]): string {
  if (batolin.length === 0) throw new Error("the batolin command is empty");
  return [...batolin, ...STATUSLINE_SUBCOMMAND].map(shellQuote).join(" ");
}

/**
 * Whether a `statusLine` command runs this batolin's own: it names one of `programs` (the data
 * directory's fixed entry, the CLI running now) and `statusline run`, wherever in the command (a
 * person may have wrapped it). Another program's `statusline run` is not batolin's.
 */
export function isBatolinStatusLine(command: unknown, programs: readonly string[]): boolean {
  if (typeof command !== "string" || !/(^|[\s'"])statusline'?\s+'?run($|[\s'"])/.test(command)) {
    return false;
  }
  return programs.some((p) => p !== "" && command.includes(p));
}

/**
 * The person's own status line command: the account's `settings.json` `statusLine` when it is a
 * command and not batolin's; when it is batolin's (statusline install put it there), the one
 * recorded when it was put there (`recorded`); null when there is none.
 */
export function userStatusLine(
  settingsText: string | null,
  recorded: string | null,
  programs: readonly string[],
): string | null {
  if (settingsText === null) return recorded;
  let settings: unknown;
  try {
    settings = JSON.parse(settingsText);
  } catch {
    return recorded;
  }
  const line =
    typeof settings === "object" && settings !== null
      ? (settings as Record<string, unknown>)["statusLine"]
      : undefined;
  if (typeof line !== "object" || line === null) return recorded;
  const { type, command } = line as Record<string, unknown>;
  if (type !== "command" || typeof command !== "string" || command.trim() === "") return recorded;
  return isBatolinStatusLine(command, programs) ? recorded : command;
}

/** The status line input's `context_window` and `rate_limits` as reported: objects, bounded. */
export function observedOf(input: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof input !== "object" || input === null || Array.isArray(input)) return out;
  for (const key of ["context_window", "rate_limits"]) {
    const value = (input as Record<string, unknown>)[key];
    if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
    if (Buffer.byteLength(JSON.stringify(value)) > OBSERVED_MAX_BYTES) continue;
    out[key] = value;
  }
  return out;
}

/** Reads the input to its end, as text; null when it is too large, fails or is late. */
export function readInput(stream: InputStream, limitMs: number): Promise<string | null> {
  if (stream.isTTY) return Promise.resolve(null);
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const done = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => done(null), Math.max(0, limitMs));
    stream.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > INPUT_MAX_BYTES) done(null);
      else chunks.push(chunk);
    });
    stream.on("error", () => done(null));
    stream.on("end", () => done(Buffer.concat(chunks).toString("utf8")));
  });
}

export interface StatusLineDeps {
  stdin: InputStream;
  env: Readonly<Record<string, string | undefined>>;
  pid: number;
  /** When the process started (Unix ms): the observation time, the report's seq. */
  startedAt: number;
  elapsedMs: () => number;
  exchange: Exchange;
  /** The person's own status line command, or null (userStatusLine). */
  userCommand: string | null;
  /**
   * Runs the person's command with `input` on its stdin and resolves its output; by `limitMs` it
   * resolves what came so far and the command is ended. Never rejects.
   */
  run: (command: string, input: string, limitMs: number) => Promise<string>;
}

/** Runs the status line once and returns what to print (never throws). */
export async function runStatusLine(deps: StatusLineDeps): Promise<string> {
  const left = () => STATUSLINE_BUDGET_MS - deps.elapsedMs();
  try {
    const input = await readInput(deps.stdin, left());
    if (input === null) return "";
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(input);
    } catch {
      // Not JSON: still passed on as it came; nothing to report.
    }
    const shown =
      deps.userCommand === null ? Promise.resolve("") : deps.run(deps.userCommand, input, left());
    const reported = report(deps, parsed, left).catch(() => {});
    // The report never holds up the output: it gets what is left after the output, no more.
    const out = await shown.catch(() => "");
    // The timer is cleared once the report is done: left pending, it would keep the process up
    // to the full limit on every refresh.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      reported,
      new Promise((r) => {
        timer = setTimeout(r, Math.max(0, left()));
      }),
    ]);
    clearTimeout(timer);
    return out;
  } catch {
    return "";
  }
}

/** The observed values over the session's connection, as the hook connects (4.2). */
async function report(deps: StatusLineDeps, parsed: unknown, left: () => number): Promise<void> {
  const observed = observedOf(parsed);
  if (Object.keys(observed).length === 0) return;
  const identity = hookIdentity(deps.env);
  if (identity.kind === "none") return;
  const sid =
    typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)["session_id"]
      : undefined;
  const sessionId = typeof sid === "string" && sid !== "" ? sid : null;
  const hello = {
    op: "hello" as const,
    v: 1 as const,
    client: { kind: "hook" as const, version: VERSION },
    pid: deps.pid,
    ...(sessionId === null ? {} : { session_hint: { host: HOST, session_id: sessionId } }),
    ...(identity.kind === "instance" && identity.credential !== null
      ? { credential: identity.credential }
      : {}),
    ...(identity.kind === "declared" && identity.line !== null ? { line: identity.line } : {}),
  };
  if (left() <= 0) return;
  await deps.exchange(
    {
      hello,
      requests: [{ op: "seat.report", seq: Math.floor(deps.startedAt), observed }],
    } as Parameters<Exchange>[0],
    left(),
  );
}
