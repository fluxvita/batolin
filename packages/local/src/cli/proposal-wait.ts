// Waiting for the person to decide on a proposal the command line submitted (4.13: `device
// reset-key`, `rules push`): cloud.proposal polled until the proposal is no longer pending.

import { type Client, RequestError } from "../client.ts";
import { type Upstream, upstreamForEnv } from "../cloud/deployment.ts";
import { abortableSleep } from "../cloud/join.ts";
import { SUBMISSION_MAX_S } from "../cloud/proofs.ts";
import type { CommandContext } from "./command.ts";
import { visible } from "./picker.ts";
import { note } from "./window-lines.ts";
import type { Language } from "./words/catalogue.ts";
import { confirmWords, whyFailed } from "./words/confirm.ts";

/** How often cloud.proposal is asked while the person decides. */
const PROPOSAL_POLL_MS = 2_000;
/** The longest wait between two asks while the local process answers offline. */
const OFFLINE_BACKOFF_MAX_MS = 30_000;
/** Past the proposal's own expiry, how long an offline answer is still waited out. */
const EXPIRY_GRACE_MS = 60_000;

/** What the wait uses that tests replace. */
export interface WaitDeps {
  /** Tests only: the person's choice for a proposal confirmed here (confirming.ts confirmHere). */
  ask?: (question: string) => Promise<"confirm" | "reject" | "leave">;
  /** Tests only: the answer whether the line is put on the hub (line share). */
  putIt?: (question: string) => Promise<boolean>;
  now?: () => number;
  pollMs?: number;
  /** Waits `ms`, or rejects with AbortedError when `signal` aborts. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface WaitOptions {
  /** The command's: English until it is said in Chinese whole (decision 0054). */
  language: Language;
  /** Its kind, and whom an invitation is to: whether one made void was done all the same. */
  kind?: string;
  who?: string | undefined;
  line?: string | undefined;
  /** What the proposal does, for the messages ("the revocation", "the rule change"). */
  what: string;
  /**
   * Said after a state other than confirmed, or a timeout ("the old key stays in use"). Not while
   * offline: it is mostly about the hub, where another device may have confirmed it.
   */
  unchanged: string;
  /** --timeout in ms; 0 waits until it is decided. */
  ms: number;
  /**
   * Asked when the local process answers offline: true when the outcome is known to be
   * confirmed anyway (reset-key: the device seen revoked). Absent: never.
   */
  confirmedWhenOffline?: () => Promise<boolean>;
  /** The message for --timeout running out, with what to do next; a generic one by default. */
  timeoutMessage?: string;
  /** The message for the proposal expired while offline, with what to do next. */
  expiredMessage?: string;
  /** The message for --timeout running out while offline, with what to do next. */
  offlineTimeoutMessage?: string;
}

/**
 * Polls cloud.proposal until the proposal is decided. Returns when it is confirmed; throws
 * RequestError: its state (rejected, expired, failed, cancelled) with the reason, timeout, or
 * offline. cloud.proposal only reads, so offline is asked again, the wait doubling up to 30 s;
 * but not past the proposal's own expiry (15 minutes from its submission, and a minute's grace):
 * by then it can no longer be confirmed, and the outcome is all that is unknown.
 */
export async function waitForProposal(
  ctx: CommandContext,
  client: Client,
  id: string,
  o: WaitOptions,
  deps: WaitDeps = {},
): Promise<void> {
  const say = confirmWords(o.language);
  const at = shownUpstream(upstreamForEnv(ctx.env), o.language);
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? abortableSleep;
  const pollMs = deps.pollMs ?? PROPOSAL_POLL_MS;
  const deadline = o.ms === 0 ? Number.POSITIVE_INFINITY : now() + o.ms;
  const expired = now() + SUBMISSION_MAX_S * 1000 + EXPIRY_GRACE_MS;
  let wait = pollMs;
  for (;;) {
    let state = "pending";
    let offline = false;
    let reason: string | null = null;
    try {
      const r = (await client.request(
        "cloud.proposal",
        { proposal_id: id },
        { signal: ctx.signal },
      )) as { state: string; reason?: string };
      state = r.state;
      // Shown only as a code: the cloud's text is not printed as it is.
      reason = typeof r.reason === "string" && /^[a-z_]+$/.test(r.reason) ? r.reason : null;
      wait = pollMs;
    } catch (err) {
      if (!(err instanceof RequestError && err.code === "offline")) throw err;
      if ((await o.confirmedWhenOffline?.()) === true) return;
      if (now() >= expired) {
        throw new RequestError({
          code: "offline",
          message: o.expiredMessage ?? say("too_late", { at, what: o.what }),
        });
      }
      offline = true;
      wait = Math.min(wait * 2, OFFLINE_BACKOFF_MAX_MS);
    }
    if (state === "confirmed") return;
    // Done, if not by this one: the command goes on as from its own.
    const over = await voided(
      { state, reason },
      { id, kind: o.kind ?? "", ...whom(o.who), ...(o.line === undefined ? {} : { line: o.line }) },
      o.language,
      (line) => takesPartIn(client, line, ctx.signal),
    );
    if (over instanceof DoneByAnother) {
      await note(ctx, `batolin: ${over.message}`);
      return;
    }
    if (over !== null) throw over;
    if (state !== "pending") {
      throw new RequestError({
        code: state,
        message:
          reason === null
            ? say("ended", { what: o.what, state, unchanged: o.unchanged })
            : say("ended_why", {
                what: o.what,
                state,
                reason: state === "failed" ? whyFailed(reason, o.language) : reason,
                unchanged: o.unchanged,
              }),
        ...(reason === null ? {} : { reason }),
      });
    }
    if (now() >= deadline) {
      throw new RequestError({
        code: "timeout",
        message: offline
          ? (o.offlineTimeoutMessage ?? say("not_known", { at, what: o.what }))
          : (o.timeoutMessage ?? say("not_yet", { what: o.what, unchanged: o.unchanged })),
      });
    }
    // Not past --timeout: the last wait is cut to what is left of it.
    await sleep(Math.max(0, Math.min(wait, deadline - now())), ctx.signal);
  }
}

/** Text that can go to a terminal as it is: no whitespace, no control characters. */
export function printable(text: unknown): boolean {
  return typeof text === "string" && text !== "" && !/[\s\p{Cc}\p{Cf}]/u.test(text);
}

/** A submitted proposal: its confirmation page, or null on a LAN hub (5.11: no web pages). */
/**
 * A proposal left pending where it could be confirmed here (4.13 "局域网上交了就当场确认"): the
 * person chose to leave it, or there was no terminal and no passphrase file to confirm it with.
 * The command stops waiting and exits 0 (main: `--json` gives `{state: "pending", proposal_id,
 * confirm_by}`), who confirms it and until when said already. `next` is said after it, when there
 * is more to do once it is confirmed.
 */
export class LeftPending extends Error {
  readonly proposalId: string;
  readonly confirmBy: Submitted["confirm_by"] | null;
  readonly next: string | null;
  constructor(submitted: Submitted, next: string | null = null) {
    super(`left pending: ${submitted.proposal_id}`);
    this.proposalId = submitted.proposal_id;
    this.confirmBy = submitted.confirm_by ?? null;
    this.next = next;
  }
}

/**
 * What was asked for was done already, by another proposal, and this one is void: no failure (main: said, exit
 * 0; `--json` gives `{state: "cancelled", reason: "superseded", proposal_id}`).
 */
export class DoneByAnother extends Error {
  /** As a page tells it (batolin ui). */
  readonly code = "superseded";
  readonly proposalId: string;
  constructor(proposalId: string, language: Language) {
    super(confirmWords(language)("done_by_another"));
    this.proposalId = proposalId;
  }
}

/** Whether this computer takes part in `line`, as its local process has it. */
export async function takesPartIn(
  client: Client,
  line: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const status = (await client.request(
    "local.status",
    {},
    signal === undefined ? {} : { signal },
  )) as { cloud?: { lines?: unknown } | null };
  const lines = status.cloud?.lines;
  return Array.isArray(lines) && lines.includes(line);
}

const whom = (who: string | undefined) => (who === undefined ? {} : { who });

/** What a proposal is for, as far as its end is told by it. */
export interface About {
  id: string;
  kind: string;
  /** Whom an invitation is to; whose account it is. */
  who?: string;
  /** The line of an invitation accepted. */
  line?: string;
}

/** Whether this computer takes part in a line. */
export type TakesPart = (line: string) => Promise<boolean>;

/**
 * How one that was made void ends the command (5.10 "同一件事只做一次"): done by another; or, where the other
 * did not give what was asked for here (its own invitation, its own code), not done. Null: it ended
 * some other way.
 */
export async function voided(
  now: { state?: unknown; reason?: unknown },
  p: About,
  language: Language,
  takesPart: TakesPart,
): Promise<DoneByAnother | RequestError | null> {
  if (now.state !== "cancelled") return null;
  const say = confirmWords(language);
  const not = (message: string) =>
    new RequestError({ code: "cancelled", message, reason: String(now.reason) });
  if (now.reason === "collaborator_gone") return not(say("not_there_now"));
  if (now.reason !== "superseded") return null;
  if (p.kind === "invite.create") {
    return not(say("invited_by_another", { user: visible(p.who ?? "?") }));
  }
  if (p.kind === "user.add" || p.kind === "user.reset") {
    const name = visible(p.who ?? "<name>");
    const command =
      p.kind === "user.add" ? `batolin hub user add ${name}` : `batolin hub user reset ${name}`;
    return not(say("code_by_another", { command }));
  }
  // It joins the computer it is accepted on, and no other.
  if (p.kind === "invite.accept" && p.line !== undefined && !(await takesPart(p.line))) {
    return not(say("accepted_elsewhere", { line: visible(p.line) }));
  }
  return new DoneByAnother(p.id, language);
}

export interface Submitted {
  proposal_id: string;
  confirm_url: string | null;
  /** On a LAN hub, who confirms it (5.11); null or absent when the hub does not say. */
  confirm_by?: { account: string; device_name: string | null } | null;
  /** Decided as it was submitted (0064): nothing to confirm. */
  state?: "confirmed" | "failed";
  reason?: string;
}

/** Whether a submitted proposal's id and page can go to a terminal as they are. */
export function showable(s: Submitted): boolean {
  return printable(s.proposal_id) && (s.confirm_url === null || printable(s.confirm_url));
}

/**
 * Where the person confirms it: its page; on a LAN hub, `batolin confirm <id>` on one of their
 * devices (5.11).
 */
export function confirmWhere(s: Submitted, language: Language): string {
  if (s.confirm_url !== null) return s.confirm_url;
  // An id may start with "-": after "--" it is not taken for an option.
  const id = s.proposal_id.startsWith("-") ? `-- ${s.proposal_id}` : s.proposal_id;
  return confirmWords(language)("on_a_device", { id });
}

/** Where a line or a proposal is, for a person: the LAN hub, or the cloud. */
export const shownUpstream = (at: Upstream, language: Language): string =>
  confirmWords(language)(at === "the hub" ? "at_hub" : "at_cloud");
