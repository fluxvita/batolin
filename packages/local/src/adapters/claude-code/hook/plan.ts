// What the Claude Code hook asks the local process, per event (specification 4.11, 4.14 "取",
// "状态上报", `seat.register`). Builds the `hello` and request objects only; sending them is the
// protocol client's job.
//
// Who the hook speaks for:
// - `BATOLIN=1`: an instance batolin started. It carries its credential, which identifies it.
// - `BATOLIN_SEAT` without `BATOLIN`: a session a person opened and declared through environment
//   variables (4.2). It registers itself as that seat at session start; `BATOLIN_LINE` missing
//   means the device's default line.
// - Neither, but inside a Claude Code session (`CLAUDE_CODE_SESSION_ID` set): for example a
//   session claimed by its `<line>:<seat>` name. The hook sends no credential, only its pid and
//   the session marker, and the local process identifies the caller (4.2). An unclaimed session is
//   answered `not_allowed` and the hook outputs nothing.
// - Not inside a Claude Code session at all: do nothing.

import { markersIn } from "../../../markers.ts";
import { HOST, SESSION_ENV } from "../declaration.ts";
import {
  type BackgroundByType,
  classifyHostError,
  type HookEvent,
  type HookInput,
  type HostErrorClass,
  hostErrorOf,
} from "./input.ts";

const NAME = /^[a-z0-9_-]{1,64}$/;

export type HookIdentity =
  | { kind: "instance"; credential: string | null }
  | { kind: "declared"; line: string | null; seat: string }
  | { kind: "session" }
  | { kind: "none" };

function nonEmpty(value: string | undefined): string | null {
  return value === undefined || value === "" ? null : value;
}

/**
 * Who the hook speaks for, from its environment (the session's, inherited by the hook).
 * `sessionEnv`: the host's session marker variables (Claude Code's unless given).
 */
export function hookIdentity(
  env: Readonly<Record<string, string | undefined>>,
  sessionEnv: readonly string[] = SESSION_ENV,
): HookIdentity {
  if (env["BATOLIN"] === "1") {
    return { kind: "instance", credential: nonEmpty(env["BATOLIN_CREDENTIAL"]) };
  }
  const seat = nonEmpty(env["BATOLIN_SEAT"]);
  if (seat !== null) {
    const line = nonEmpty(env["BATOLIN_LINE"]);
    // A malformed name is not a declaration this hook can act on; treat it as absent.
    if (NAME.test(seat) && (line === null || NAME.test(line))) {
      return { kind: "declared", line, seat };
    }
  }
  const inSession = sessionEnv.some((name) => nonEmpty(env[name]) !== null);
  return inSession ? { kind: "session" } : { kind: "none" };
}

export interface Hello {
  op: "hello";
  v: 1;
  client: { kind: "hook"; version: string };
  pid: number;
  session_hint?: { host: string; session_id: string };
  credential?: string;
  line?: string;
}

export type HookRequest =
  | {
      op: "seat.report";
      seq: number;
      observed: {
        turn?: "start" | "end";
        permission_mode?: string;
        background_tasks?: number;
        background?: BackgroundByType;
        question?: Question;
        tool_done?: string;
      };
      capabilities?: { take: ("passive" | "turn")[] };
      /** With turn: start: the markers of the messages that went in (4.14 "结束"). */
      entered?: string[];
    }
  | { op: "inbox.take"; at: "turn_start"; max_bytes: number }
  | { op: "seat.register"; name: string; via: "env" }
  | { op: "session.cleared" }
  /** Whether to say in this turn what the session is no more (4.14 `was_seat`): kept as said, if so. */
  | { op: "session.tell_was_seat" }
  /** Whether to remind the conversation that it waits no more in its window (4.11, Antigravity). */
  | { op: "seat.listen"; due: true };

export interface HookPlan {
  hello: Hello;
  requests: HookRequest[];
}

export interface PlanContext {
  event: HookEvent;
  input: HookInput;
  identity: HookIdentity;
  env: Readonly<Record<string, string | undefined>>;
  /** The hook's own pid: its ancestors include the session process (4.2). */
  pid: number;
  /** When the hook observed the event (Unix ms): the report's `seq` (4.14). */
  observedAt: number;
  /** The most bytes of batches `inbox.take` may return (output.ts). */
  maxTakeBytes: number;
  version: string;
}

/** The most of one string of a question sent; the local process cuts it to 200 (4.7). */
export const QUESTION_TEXT_MAX = 1024;

/** A question a seat waits on, as the hook reports it (4.14 `observed.question`). */
export interface Question {
  kind: "permission" | "question";
  tool: string;
  tool_use_id: string | null;
  text: string | null;
  options: string[] | null;
}

const bounded = (s: unknown): string | null =>
  typeof s === "string" && s !== "" ? s.slice(0, QUESTION_TEXT_MAX) : null;

/**
 * The question this event shows, or null (4.7 `signals.question`): a permission the host asks
 * a person for (PermissionRequest; what is asked for: the command, the file, the address), or
 * a question to a person (PreToolUse of AskUserQuestion: its questions' text, the first one's
 * option labels). Anything else shows none.
 */
export function questionOf(event: string, input: HookInput): Question | null {
  const tool = input.toolName;
  if (tool === null) return null;
  const given =
    typeof input.toolInput === "object" && input.toolInput !== null
      ? (input.toolInput as Record<string, unknown>)
      : {};
  if (event === "PermissionRequest") {
    const text = ["command", "file_path", "url", "pattern", "description"]
      .map((k) => bounded(given[k]))
      .find((v) => v !== null);
    return {
      kind: "permission",
      tool,
      tool_use_id: input.toolUseId,
      text: text ?? null,
      options: null,
    };
  }
  if (event !== "PreToolUse" || tool !== "AskUserQuestion") return null;
  const questions = Array.isArray(given["questions"]) ? (given["questions"] as unknown[]) : [];
  const asked = questions.map((q) =>
    typeof q === "object" && q !== null ? (q as Record<string, unknown>) : {},
  );
  const text = bounded(
    asked
      .map((q) => q["question"])
      .filter((s) => typeof s === "string" && s !== "")
      .join("\n"),
  );
  const first = Array.isArray(asked[0]?.["options"]) ? (asked[0]?.["options"] as unknown[]) : null;
  const options =
    first === null
      ? null
      : first
          .map((o) =>
            bounded(
              typeof o === "object" && o !== null ? (o as Record<string, unknown>)["label"] : o,
            ),
          )
          .filter((s): s is string => s !== null);
  return { kind: "question", tool, tool_use_id: input.toolUseId, text, options };
}

/** The hello and requests for one hook event, or null when the hook should do nothing. */
export function planHook(ctx: PlanContext): HookPlan | null {
  const { identity, input } = ctx;
  if (identity.kind === "none") return null;

  const hello: Hello = {
    op: "hello",
    v: 1,
    client: { kind: "hook", version: ctx.version },
    pid: ctx.pid,
  };
  const sessionId =
    input.sessionId ?? SESSION_ENV.map((n) => nonEmpty(ctx.env[n])).find((v) => v !== null) ?? null;
  if (sessionId !== null) hello.session_hint = { host: HOST, session_id: sessionId };
  if (identity.kind === "instance" && identity.credential !== null) {
    hello.credential = identity.credential;
  }
  if (identity.kind === "declared" && identity.line !== null) hello.line = identity.line;

  const seq = Math.floor(ctx.observedAt);
  switch (ctx.event) {
    case "PermissionRequest":
    case "PreToolUse": {
      // A question waiting on a person (4.7): reported, nothing decided (no output).
      const question = questionOf(ctx.event, input);
      if (question === null) return null;
      return { hello, requests: [{ op: "seat.report", seq, observed: { question } }] };
    }
    case "PostToolUse":
    case "PostToolUseFailure":
      // The call is over (4.14 `tool_done`): the local process clears a question of that call,
      // or one without a call id (a permission request), and nothing else.
      if (input.toolUseId === null) return null;
      return {
        hello,
        requests: [{ op: "seat.report", seq, observed: { tool_done: input.toolUseId } }],
      };
    case "SessionStart":
      // Only a session declared through environment variables registers itself. An instance
      // batolin started is identified by its credential; a session claimed by name, by the
      // adapter. Each still connects: the hello says which seat it is, for the session's hint
      // (4.13 "会话怎么知道 batolin").
      if (identity.kind !== "declared") return { hello, requests: [] };
      return { hello, requests: [{ op: "seat.register", name: identity.seat, via: "env" }] };
    case "UserPromptSubmit": {
      const observed: { turn: "start"; permission_mode?: string } = { turn: "start" };
      if (input.permissionMode !== null) observed.permission_mode = input.permissionMode;
      return {
        hello,
        requests: [
          // The hook is the side that takes, so it reports `take` (4.14 "能力": `take` is believed
          // only from the side that calls `inbox.take`; without it `passive` falls to `hold`,
          // 4.11). Never `push`: a seat's own connection may not report it. Once per turn.
          // `entered`: which pushed messages went in, by their markers, never the text itself. The
          // event fires also for what goes into a turn that is running (#613).
          {
            ...{ op: "seat.report", seq, observed, capabilities: { take: ["passive"] } },
            ...(input.prompt === null ? {} : { entered: markersIn(input.prompt) }),
          },
          { op: "inbox.take", at: "turn_start", max_bytes: ctx.maxTakeBytes },
        ],
      };
    }
    case "Stop":
    case "StopFailure": {
      // StopFailure fires instead of Stop when an API error ended the turn (§12.1): the turn
      // ended, with its error classified (4.16 `error`) and the host's own category given as
      // `host_error` when it has the form 4.16 takes. A StopFailure with no background task
      // list counts as an empty one (4.11).
      const observed: {
        turn: "end";
        permission_mode?: string;
        background_tasks?: number;
        error?: HostErrorClass;
        host_error?: string;
      } = { turn: "end" };
      const tasks = input.backgroundTasks ?? (ctx.event === "StopFailure" ? 0 : null);
      if (tasks !== null) observed.background_tasks = tasks;
      if (input.permissionMode !== null) observed.permission_mode = input.permissionMode;
      if (ctx.event === "StopFailure") {
        observed.error = classifyHostError(input.error);
        const hostError = hostErrorOf(input.error);
        if (hostError !== null) observed.host_error = hostError;
      }
      // By type, for 4.7 `background.by_type`; only at a turn's end. A report of its own,
      // after the turn's end: a local process that does not know the field yet refuses it
      // alone, and the turn's end stands.
      const byType =
        input.background ??
        (ctx.event === "StopFailure" ? { shell: 0, subagent: 0, other: 0 } : null);
      return {
        hello,
        requests: [
          { op: "seat.report", seq, observed },
          ...(byType === null
            ? []
            : [{ op: "seat.report" as const, seq, observed: { background: byType } }]),
        ],
      };
    }
  }
}
