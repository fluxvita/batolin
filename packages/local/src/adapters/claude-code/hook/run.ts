// The Claude Code hook from start to output, with the protocol connection passed in (the client
// is wired in a later change). The hook command runs this once per event.
//
// Rules (specification 4.11; the experience carried over from agentline, decision 0002):
// - Any failure is silent and never affects the session: runHook never throws, prints nothing but
//   the context text, and the command always exits 0. At SessionStart a failure still gives the
//   line pointing at batolin guide, without a seat name (4.13).
// - The time budget is counted from process start, so node's own start-up is included.
// - The hook never starts the local process. 4.14 lets a client start it when it cannot connect;
//   the hook is the exception. Every session with the hook installed runs it on every turn, and
//   most of them have no seat; autospawning would start a local process for each of them. When the
//   connection fails, the hook gives up.

import { VERSION } from "../../../version.ts";
import { type InputStream, isHookEvent, parseHookInput, readHookInput } from "./input.ts";
import {
  batchesOf,
  genericHint,
  guideHint,
  renderPromptContext,
  renderSessionContext,
  sessionHint,
  supersededHint,
  TAKE_MAX_BYTES,
} from "./output.ts";
import { type HookPlan, hookIdentity, planHook } from "./plan.ts";

/**
 * The hook's own budget, from process start. Well under the 10 s timeout in the hook settings
 * (launch.ts) and Claude Code's 30 s default for UserPromptSubmit: the hook delays the start of the
 * turn, and messages it cannot fetch in time simply wait for the next turn.
 */
export const HOOK_BUDGET_MS = 1500;

/** One reply as the exchange returns it, in the order of the plan's requests. */
export type Reply = { ok: true; result: unknown } | { ok: false; code: string };

/**
 * Sends the plan's hello and requests over one connection and returns the replies, or rejects.
 * It must not start the local process, and must give up by `deadline` (ms of budget left).
 * A refused hello (for example `bad_credential`) rejects. `caller` is the caller as the hello
 * identified it (the session-start hint names it); `superseded` the seat hello says this session
 * joined, which another took while it was closed (4.2); `wasSeat` the seat it is still named for,
 * and is not any more (4.14 `was_seat`).
 */
export type Exchange = (
  plan: HookPlan,
  deadlineMs: number,
) => Promise<Reply[] & { caller?: unknown; superseded?: unknown; wasSeat?: unknown }>;

export interface HookDeps {
  event: string;
  stdin: InputStream;
  env: Readonly<Record<string, string | undefined>>;
  pid: number;
  /** When the process started (Unix ms, `performance.timeOrigin`): the observation time. */
  startedAt: number;
  /** Milliseconds since the process started (`performance.now()`). */
  elapsedMs: () => number;
  exchange: Exchange;
  /** The batolin command to name in the session-start hint (hintCommand; `batolin` if absent). */
  command?: string;
  /**
   * The words of a session named for a seat that it is not any more, from hello's `was_seat`: for the
   * person and for the session; null when there is nothing to say of it, `quiet` when its person
   * said no to it.
   */
  wasSeat?: (value: unknown) => WasSeatSaid | null;
}

/** `window`: both in one, for a host that shows its person what the session is told. */
export type WasSeatSaid = { person: string; session: string; window: string } | "quiet";

/** Runs the hook for one event and returns what to print on standard output (often ""). */
export async function runHook(deps: HookDeps): Promise<string> {
  // 4.13 "会话怎么知道 batolin": every session start gets the line pointing at the guide, also
  // when the local process cannot be reached (then without a seat name; it is never started).
  if (deps.event === "SessionStart") {
    try {
      return await sessionStart(deps);
    } catch {
      return renderSessionContext(genericHint(deps.command));
    }
  }
  try {
    if (!isHookEvent(deps.event)) return "";
    const identity = hookIdentity(deps.env);
    if (identity.kind === "none") return "";
    const left = (): number => HOOK_BUDGET_MS - deps.elapsedMs();

    const input = parseHookInput(await readHookInput(deps.stdin, left()));
    if (input === null) return "";
    const plan = planHook({
      event: deps.event,
      input,
      identity,
      env: deps.env,
      pid: deps.pid,
      observedAt: deps.startedAt,
      maxTakeBytes: TAKE_MAX_BYTES,
      version: VERSION,
    });
    if (plan === null || left() <= 0) return "";

    const replies = await deps.exchange(plan, left());
    const takeAt = plan.requests.findIndex((r) => r.op === "inbox.take");
    if (takeAt < 0) return "";
    const take = replies[takeAt];
    if (take === undefined || !take.ok) return "";
    return renderPromptContext(batchesOf(take.result));
  } catch {
    return "";
  }
}

/**
 * SessionStart (4.13 as of !270): a session declared through environment variables is told its
 * seat (the one it registers), and so is an instance batolin started (its credential names it).
 * Any other session gets the generic hint, without connecting: the host gives no session name
 * at its start and a person may rename it later; it is told its seat by a claimed notice once
 * taken. One opened again, cleared or compacted connects: it may be no seat any more, which no
 * notice can tell it (4.2 "离开"). The person is told as well when they open it again: said at any
 * other start, it would stay in the conversation and be shown at every later one (research §17).
 * Throws when the local process cannot be reached in time; the caller then gives the generic hint.
 */
async function sessionStart(deps: HookDeps): Promise<string> {
  const identity = hookIdentity(deps.env);
  if (identity.kind === "none") return renderSessionContext(genericHint(deps.command));
  const left = (): number => HOOK_BUDGET_MS - deps.elapsedMs();
  const input = parseHookInput(await readHookInput(deps.stdin, left()));
  if (input === null) throw new Error("no hook input");
  const cleared = input.source === "clear" && identity.kind !== "instance";
  const again = ["resume", "clear", "compact"].includes(input.source ?? "");
  if (identity.kind === "session" && !again) {
    return renderSessionContext(genericHint(deps.command));
  }
  const plan = planHook({
    event: "SessionStart",
    input,
    identity,
    env: deps.env,
    pid: deps.pid,
    observedAt: deps.startedAt,
    maxTakeBytes: TAKE_MAX_BYTES,
    version: VERSION,
  });
  if (plan === null || left() <= 0) throw new Error("no time left");
  if (cleared) {
    // The same process under another id (4.2 "清空对话"): its seat goes on, said to a session
    // that no longer remembers it.
    const told = { ...plan, requests: [{ op: "session.cleared" } as const] };
    const [reply] = await deps.exchange(told, left());
    const moved = reply?.ok === true ? (reply.result as { moved?: unknown } | null)?.moved : null;
    const [its] = Array.isArray(moved) ? (moved as { line?: unknown; seat?: unknown }[]) : [];
    if (its !== undefined) {
      const seat = { kind: "seat", line: its.line, name: its.seat };
      return renderSessionContext(sessionHint(seat, deps.command));
    }
    if (left() <= 0) throw new Error("no time left");
  }
  const replies = await deps.exchange(plan, left());
  const isSeat = (replies.caller as { kind?: unknown } | undefined)?.kind === "seat";
  const was = again && !isSeat ? (deps.wasSeat?.(replies.wasSeat) ?? null) : null;
  // Not the generic hint after it: that says a session so named is the seat.
  if (was === "quiet") return renderSessionContext(`batolin: ${guideHint(deps.command)}`);
  if (was !== null) {
    const { person, session } = was;
    const opened = input.source === "resume" ? person : null;
    return renderSessionContext(`${session} ${guideHint(deps.command)}`, opened);
  }
  if (identity.kind === "session") {
    // Said as it is opened again, once: not at each start of the same one.
    const lost = input.source === "resume" ? replies.superseded : null;
    return renderSessionContext(supersededHint(lost, deps.command));
  }
  // A declared session just registered itself: its hello was still unclaimed.
  const registered = plan.requests.findIndex((r) => r.op === "seat.register");
  const caller = replies.caller as { line?: unknown } | undefined;
  const seat =
    registered >= 0 && replies[registered]?.ok === true && identity.kind === "declared"
      ? { kind: "seat", line: caller?.line, name: identity.seat }
      : replies.caller;
  return renderSessionContext(sessionHint(seat, deps.command));
}
