// The Antigravity hook from start to output (4.11 "Antigravity"; research/antigravity-probes §4,
// §6): `batolin hook antigravity <Event>`, run by batolin's plugin for SessionStart,
// PreInvocation and Stop. The connection to the local process is passed in (the same exchange
// the Claude Code hook uses).
//
// - SessionStart: a conversation declared through BATOLIN_SEAT registers itself. Nothing is
//   brought in: this host's SessionStart injections do not reach the conversation (research
//   §8), so the hint comes as the claimed notice the local process sends each new instance
//   (4.6, 4.14 `session_start_hint: false`), with the first turn's batch.
// - PreInvocation: the host runs it before every model call; only the first of a turn
//   (`invocationNum` 0) is a turn start (4.11): reported, and what is waiting taken and brought
//   in. Later ones bring nothing. In a conversation titled for a seat that it is not any more
//   (4.2 "离开") batolin starts no turn, so this one is its person's: it is told so, once a day.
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
import type { Exchange, HookDeps } from "../claude-code/hook/run.ts";
import { HOST, SESSION_ENV } from "./declaration.ts";

export const HOOK_EVENTS = ["SessionStart", "PreInvocation", "Stop"] as const;
export type AntigravityHookEvent = (typeof HOOK_EVENTS)[number];

/** As the Claude Code hook: well under the plugin's 10 s timeout, from process start. */
export const HOOK_BUDGET_MS = 1500;

/** The fields of the host's hook input the hook uses (Antigravity's hooks reference). */
export interface AntigravityInput {
  conversationId: string | null;
  /** The top-level conversation's; another than `conversationId` in a subagent's. */
  rootConversationId: string | null;
  invocationNum: number | null;
  fullyIdle: boolean | null;
  /** Stop: this turn goes on already because a hook asked for it. */
  continuationActive: boolean;
  /** Stop: why the turn ended. */
  terminationReason: string | null;
}

export function parseInput(raw: unknown): AntigravityInput | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = r["conversationId"];
  const root = r["rootConversationId"];
  const n = r["invocationNum"];
  const idle = r["fullyIdle"];
  const why = r["terminationReason"];
  return {
    conversationId: typeof id === "string" && id !== "" ? id : null,
    rootConversationId: typeof root === "string" && root !== "" ? root : null,
    invocationNum: typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : null,
    fullyIdle: typeof idle === "boolean" ? idle : null,
    continuationActive: r["continuationActive"] === true,
    terminationReason: typeof why === "string" ? why : null,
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

/** What a conversation that waits in its window for its messages is told when nothing waits (4.11). */
export const WAIT_AGAIN =
  "batolin: nothing waits for this conversation's messages in this window now. Run batolin listen, in the background (do not wait for it), then end your turn. To wait here no more: batolin listen --off";

/** The output that changes nothing for `event`. */
export function nothingFor(event: string): string {
  return event === "Stop" ? STOP_OUTPUT : renderInject(null);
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
  /** Unused by this host's hook (no hint at a session's start); kept for one shape of deps. */
  command?: string;
  /** As the Claude Code hook's; here its `window`, for this host shows a userMessage to its person. */
  wasSeat?: HookDeps["wasSeat"];
}

/** Runs the hook for one event and returns what to print (never throws). */
export async function runAntigravityHook(deps: AntigravityHookDeps): Promise<string> {
  const event = deps.event;
  if (!(HOOK_EVENTS as readonly string[]).includes(event)) return nothingFor(event);
  try {
    const identity = hookIdentity(deps.env, SESSION_ENV);
    const left = (): number => HOOK_BUDGET_MS - deps.elapsedMs();
    if (identity.kind === "none") return nothingFor(event);
    const input = parseInput(await readHookInput(deps.stdin, left()));
    if (input === null) return nothingFor(event);
    // A subagent's conversation is no seat, and its process is that of the one it works for: its
    // turns are not said to be that process's (4.11). Not told before agy 1.5.22.
    const { conversationId, rootConversationId: root } = input;
    if (conversationId !== null && root !== null && root !== conversationId) {
      return nothingFor(event);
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
      // Only a declared seat registers (4.2); it is told its seat by the claimed notice (4.6).
      if (identity.kind === "declared" && left() > 0) {
        await deps.exchange(
          { hello, requests: [{ op: "seat.register", name: identity.seat, via: "env" }] },
          left(),
        );
      }
      return nothingFor(event);
    }

    if (event === "PreInvocation") {
      // Each model call fires it; only the first of a turn starts the turn (4.11).
      if (input.invocationNum !== 0 || left() <= 0) return nothingFor(event);
      const replies = await deps.exchange(
        {
          hello,
          requests: [
            // The hook takes, so it reports take (4.14 "能力"): passive, at a turn's start. Turn
            // batches go in on a CLI batch's stdin (the adapter's push, 4.11).
            {
              op: "seat.report",
              seq,
              observed: { turn: "start" },
              capabilities: { take: ["passive"] },
            },
            { op: "inbox.take", at: "turn_start", max_bytes: TAKE_MAX_BYTES },
          ],
        },
        left(),
      );
      const was = deps.wasSeat?.(replies.wasSeat) ?? null;
      if (was !== null && was !== "quiet" && left() > 0) {
        // The local process says whether it is time, and keeps that it was said: not asked or not
        // kept, nothing is said, or it would be at every turn.
        const plan = { hello, requests: [{ op: "session.tell_was_seat" as const }] };
        const [reply] = await deps.exchange(plan, left());
        const tell = reply?.ok === true && (reply.result as { tell?: unknown } | null)?.tell;
        return tell === true ? renderInject(was.window) : nothingFor(event);
      }
      const take = replies[1];
      if (take === undefined || !take.ok) return nothingFor(event);
      const batches = batchesOf(take.result);
      return renderInject(batches.length === 0 ? null : joinBatches(batches));
    }

    // Stop: the turn ended; whether work still runs in the background (4.7 idle needs none).
    if (left() > 0) {
      const observed: { turn: "end"; background_tasks?: number } = { turn: "end" };
      if (input.fullyIdle !== null) observed.background_tasks = input.fullyIdle ? 0 : 1;
      // Reminded once a turn, and not in one a person broke off.
      const asks = !input.continuationActive && input.terminationReason !== "USER_CANCELED";
      const replies = await deps.exchange(
        {
          hello,
          requests: [
            { op: "seat.report", seq, observed },
            ...(asks ? [{ op: "seat.listen" as const, due: true as const }] : []),
          ],
        },
        left(),
      );
      const due = replies[1];
      if (due?.ok === true && (due.result as { due?: unknown } | null)?.due === true) {
        return `${JSON.stringify({ decision: "continue", reason: WAIT_AGAIN })}\n`;
      }
    }
    return STOP_OUTPUT;
  } catch {
    return nothingFor(event);
  }
}
