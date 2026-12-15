// The Antigravity hook from start to output (4.11 "Antigravity"; research/antigravity-probes §4,
// §6): `batolin hook antigravity <Event>`, run by batolin's plugin for SessionStart,
// PreInvocation and Stop. The connection to the local process is passed in (the same exchange
// the Claude Code hook uses).
//
// - SessionStart: the hint pointing at `batolin guide` (4.13 "会话怎么知道 batolin"); a
//   conversation declared through BATOLIN_SEAT registers itself first and is told its seat.
// - PreInvocation: the host runs it before every model call; only the first of a turn
//   (`invocationNum` 0) is a turn start (4.11): reported, and what is waiting taken and brought
//   in. Later ones bring nothing.
// - Stop: the turn's end reported; `fullyIdle` false means work still runs in the background.
//
// What is brought in goes as `userMessage` steps, never `systemMessage` (4.11, 8.2): the batch's
// own framing (4.6) is kept as the local process wrote it. The host labels a userMessage as the
// person's, a limit of this host written in 8.2. Every output is written with explicit values, not
// left to what the host does with a missing field (4.11): PreInvocation an empty injectSteps and
// terminationBehavior "", Stop decision "stop". Whatever fails, the output is that same "nothing
// to do", the exit code 0, and the local process is never started; the host would fail open
// anyway, and what was not taken stays queued.

import { VERSION } from "../../version.ts";
import { type InputStream, readHookInput } from "../claude-code/hook/input.ts";
import { batchesOf, joinBatches, TAKE_MAX_BYTES } from "../claude-code/hook/output.ts";
import { hookIdentity } from "../claude-code/hook/plan.ts";
import type { Exchange } from "../claude-code/hook/run.ts";
import { HOST, SESSION_ENV } from "./declaration.ts";

export const HOOK_EVENTS = ["SessionStart", "PreInvocation", "Stop"] as const;
export type AntigravityHookEvent = (typeof HOOK_EVENTS)[number];

/** As the Claude Code hook: well under the plugin's 10 s timeout, from process start. */
export const HOOK_BUDGET_MS = 1500;

/** The names a hint may carry: fixed syntax only (4.13, as 4.6). */
const NAME = /^[a-z0-9_-]{1,64}$/;

/** The fields of the host's hook input the hook uses (Antigravity's hooks reference). */
export interface AntigravityInput {
  conversationId: string | null;
  invocationNum: number | null;
  fullyIdle: boolean | null;
}

export function parseInput(raw: unknown): AntigravityInput | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = r["conversationId"];
  const n = r["invocationNum"];
  const idle = r["fullyIdle"];
  return {
    conversationId: typeof id === "string" && id !== "" ? id : null,
    invocationNum: typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : null,
    fullyIdle: typeof idle === "boolean" ? idle : null,
  };
}

/** Output for SessionStart and PreInvocation: the user message steps, or none. */
export function renderInject(text: string | null): string {
  return `${JSON.stringify({
    injectSteps: text === null ? [] : [{ userMessage: text }],
    terminationBehavior: "",
  })}\n`;
}

/** Output for Stop: stopping allowed, said explicitly. */
export const STOP_OUTPUT = `${JSON.stringify({ decision: "stop" })}\n`;

/** The output that changes nothing for `event`. */
export function nothingFor(event: string): string {
  return event === "Stop" ? STOP_OUTPUT : renderInject(null);
}

/** The hint for a conversation the hook cannot name a seat for (4.13, the title being its name). */
export function genericHint(command = "batolin"): string {
  return (
    "batolin: if this conversation's title has the form <line>:<seat>, it is that seat on that " +
    `line (check with: ${command} status); otherwise it can register as one with: ` +
    `${command} seat register <name>. For how to use batolin, run: ${command} guide`
  );
}

/** The hint for a conversation that is a seat, as the hello identified it. */
export function seatHint(caller: unknown, command = "batolin"): string {
  const c = (typeof caller === "object" && caller !== null ? caller : {}) as Record<
    string,
    unknown
  >;
  const line = typeof c["line"] === "string" && NAME.test(c["line"]) ? c["line"] : null;
  const name = typeof c["name"] === "string" && NAME.test(c["name"]) ? c["name"] : null;
  if (c["kind"] === "seat" && line !== null && name !== null) {
    return `batolin: this conversation is seat ${name} on line ${line}. For how to use batolin, run: ${command} guide`;
  }
  return genericHint(command);
}

export interface AntigravityHookDeps {
  event: string;
  stdin: InputStream;
  env: Readonly<Record<string, string | undefined>>;
  pid: number;
  /** When the process started (Unix ms): the observation time, the reports' seq. */
  startedAt: number;
  elapsedMs: () => number;
  exchange: Exchange;
  /** The batolin command to name in hints. */
  command?: string;
}

/** Runs the hook for one event and returns what to print (never throws). */
export async function runAntigravityHook(deps: AntigravityHookDeps): Promise<string> {
  const event = deps.event;
  if (!(HOOK_EVENTS as readonly string[]).includes(event)) return nothingFor(event);
  try {
    const identity = hookIdentity(deps.env, SESSION_ENV);
    const left = (): number => HOOK_BUDGET_MS - deps.elapsedMs();
    if (identity.kind === "none") {
      return event === "SessionStart"
        ? renderInject(`${genericHint(deps.command)}\n`)
        : nothingFor(event);
    }
    const input = parseInput(await readHookInput(deps.stdin, left()));
    if (input === null) {
      return event === "SessionStart"
        ? renderInject(`${genericHint(deps.command)}\n`)
        : nothingFor(event);
    }
    const sessionId =
      input.conversationId ??
      SESSION_ENV.map((n) => deps.env[n]).find((v) => v !== undefined && v !== "") ??
      null;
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
    const seq = Math.floor(deps.startedAt);

    if (event === "SessionStart") {
      // A conversation that is not a declared seat or an instance is told the generic hint
      // without connecting, as the Claude Code hook does (a title may change later).
      if (identity.kind === "session") return renderInject(`${genericHint(deps.command)}\n`);
      try {
        if (left() <= 0) throw new Error("no time left");
        const requests =
          identity.kind === "declared"
            ? [{ op: "seat.register" as const, name: identity.seat }]
            : [];
        const replies = await deps.exchange({ hello, requests }, left());
        const registered = requests.length > 0 && replies[0]?.ok === true;
        const caller = replies.caller as { line?: unknown } | undefined;
        const seat =
          registered && identity.kind === "declared"
            ? { kind: "seat", line: caller?.line, name: identity.seat }
            : replies.caller;
        return renderInject(`${seatHint(seat, deps.command)}\n`);
      } catch {
        return renderInject(`${genericHint(deps.command)}\n`);
      }
    }

    if (event === "PreInvocation") {
      // Each model call fires it; only the first of a turn starts the turn (4.11).
      if (input.invocationNum !== 0 || left() <= 0) return nothingFor(event);
      const replies = await deps.exchange(
        {
          hello,
          requests: [
            // The hook takes, so it reports take (4.14 "能力"): passive and turn are both brought
            // in here, at the start of a turn (4.11).
            {
              op: "seat.report",
              seq,
              observed: { turn: "start" },
              capabilities: { take: ["passive", "turn"] },
            },
            { op: "inbox.take", at: "turn_start", max_bytes: TAKE_MAX_BYTES },
          ],
        },
        left(),
      );
      const take = replies[1];
      if (take === undefined || !take.ok) return nothingFor(event);
      const batches = batchesOf(take.result);
      return renderInject(batches.length === 0 ? null : joinBatches(batches));
    }

    // Stop: the turn ended; whether work still runs in the background (4.7 idle needs none).
    if (left() > 0) {
      const observed: { turn: "end"; background_tasks?: number } = { turn: "end" };
      if (input.fullyIdle !== null) observed.background_tasks = input.fullyIdle ? 0 : 1;
      await deps.exchange({ hello, requests: [{ op: "seat.report", seq, observed }] }, left());
    }
    return STOP_OUTPUT;
  } catch {
    return event === "SessionStart"
      ? renderInject(`${genericHint(deps.command)}\n`)
      : nothingFor(event);
  }
}
