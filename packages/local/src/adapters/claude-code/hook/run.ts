// The Claude Code hook from start to output, with the protocol connection passed in (the client
// is wired in a later change). The hook command runs this once per event.
//
// Rules (specification 4.11; the experience carried over from agentline, decision 0002):
// - Any failure is silent and never affects the session: runHook never throws, prints nothing but
//   the context text, and the command always exits 0.
// - The time budget is counted from process start, so node's own start-up is included.
// - The hook never starts the local process. 4.14 lets a client start it when it cannot connect;
//   the hook is the exception. Every session with the hook installed runs it on every turn, and
//   most of them have no seat; autospawning would start a local process for each of them. When the
//   connection fails, the hook gives up.

import { VERSION } from "../../../version.ts";
import { type InputStream, isHookEvent, parseHookInput, readHookInput } from "./input.ts";
import { batchesOf, renderPromptContext, TAKE_MAX_BYTES } from "./output.ts";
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
 * A refused hello (for example `bad_credential`) rejects.
 */
export type Exchange = (plan: HookPlan, deadlineMs: number) => Promise<Reply[]>;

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
}

/** Runs the hook for one event and returns what to print on standard output (often ""). */
export async function runHook(deps: HookDeps): Promise<string> {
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
