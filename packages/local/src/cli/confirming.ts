// What `batolin confirm` and `batolin device approve` share (5.11 "人在场"): this device on a LAN
// hub with a confirm key, operators only; a proposal fetched and checked to be the one asked for;
// and the decision itself: the content's SHA-256 computed here (JCS) from what was shown, the
// passphrase asked, the confirm key unlocked, the hub's challenge signed and the signature sent,
// all through cloud.control. The local process never sees the passphrase or the key. A challenge
// given on a connection that changed since is refused (bad_request): a new one is asked once.

import { createHash, type KeyObject } from "node:crypto";
import { RequestError } from "../client.ts";
import { confirmByOf } from "../cloud/confirm-by.ts";
import { SUBMISSION_MAX_S } from "../cloud/proofs.ts";
import { theRegistration } from "../cloud/registrations.ts";
import {
  ConfirmKeyError,
  type ConfirmKind,
  readConfirmKey,
  signConfirmation,
  unlockConfirmKey,
} from "../confirm-key.ts";
import { prepareHome, resolveHome } from "../home.ts";
import { canonicalize } from "../hub/proposals/jcs.ts";
import { quoted } from "../names.ts";
import { drawn, readLine } from "./asking.ts";
import type { CommandContext } from "./command.ts";
import { confirmPage, confirmSummary } from "./confirm-page.ts";
import { viaHub } from "./hub-connection.ts";
import { askPassphrase } from "./passphrase.ts";
import { visible } from "./picker.ts";
import type { Submitted } from "./proposal-wait.ts";
import { isSession } from "./setup-run.ts";

/** An operation forwarded to the hub through cloud.control; its result. */
export type Control = (
  op: string,
  params?: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

export interface LanDevice {
  /** The directory of the registration it is there by, its confirm key in it (registrations.ts). */
  dir: string;
  networkId: string;
  /** This device's id (cloud.json's device_id). */
  deviceId: string;
  /** The hub certificate's, as cloud.json has it. */
  fingerprint: string | null;
  control: Control;
}

/**
 * This device as `command` needs it: an operator's, joined to a LAN hub, with a confirm key; and
 * cloud.control to its hub. Throws RequestError (not_allowed for a session, not_found otherwise).
 */
export async function lanDevice(
  ctx: CommandContext,
  command: string,
  needsKey = true,
): Promise<LanDevice> {
  if (await isSession(ctx, null)) {
    throw new RequestError({
      code: "not_allowed",
      message: `${command} is for operators: run it in your own terminal`,
    });
  }
  const home = prepareHome(resolveHome(ctx.env)).path;
  const { dir, cloud } = theRegistration(home);
  if (cloud.kind !== "present" || cloud.file.mode !== "lan" || !cloud.file.network_id) {
    throw new RequestError({
      code: "not_found",
      message:
        "this device has not joined a LAN hub: proposals are confirmed with a confirm key on a LAN hub only (on a public deployment, on its web page)",
    });
  }
  if (needsKey && readConfirmKey(dir) === null) {
    throw new RequestError({
      code: "not_found",
      message:
        "this device has no confirm key: it is made when the device joins a LAN hub (batolin device join --lan)",
    });
  }
  const client = await ctx.connect();
  const control: Control = async (op, params = {}) =>
    (await viaHub(ctx, client, "cloud.control", { operation: op, params })) as Record<
      string,
      unknown
    >;
  return {
    dir,
    networkId: cloud.file.network_id,
    deviceId: cloud.file.device_id,
    fingerprint: cloud.file.fingerprint ?? null,
    control,
  };
}

/**
 * 5.11: the second confirmation of a hand-over of the hub to this device is given only by taking
 * it over (batolin hub accept, batolin ui's hub.accept): confirmed any other way, the old hub
 * freezes while no new one starts here, and the hand-over fails 10 minutes later. Throws
 * RequestError not_allowed (nothing signed) when `content` is such a hand-over to `deviceId`;
 * rejecting it is not refused.
 */
export function refuseHandoverHere(
  content: Record<string, unknown>,
  deviceId: string,
  instead: string,
): void {
  const target = (content["params"] as { device?: unknown } | undefined)?.device;
  if (content["kind"] === "hub.handover" && target === deviceId) {
    throw new RequestError({
      code: "not_allowed",
      message: `a hand-over of the hub to this device is confirmed by taking it over: ${instead} (nothing signed)`,
    });
  }
}

/**
 * The content of pending proposal `id` as the hub gives it (proposal.show), checked to be that
 * proposal's (and of `kind` when given). Throws RequestError: nothing sent then.
 */
export async function pendingContent(
  control: Control,
  id: string,
  verb: string,
  kind?: string,
): Promise<Record<string, unknown>> {
  const shown = await control("proposal.show", { proposal_id: id });
  const content = shown["content"] as Record<string, unknown> | undefined;
  if (typeof content !== "object" || content === null) {
    throw new RequestError({ code: "internal", message: "the hub's proposal has no content" });
  }
  // The content signed must be the proposal asked for: another one's is refused, nothing sent.
  if (content["proposal_id"] !== id || (kind !== undefined && content["kind"] !== kind)) {
    throw new RequestError({
      code: "internal",
      message: `the hub gave another proposal's content than ${visible(id)}'s: nothing sent`,
    });
  }
  if (shown["state"] !== "pending") {
    throw new RequestError({
      code: "not_found",
      message: `proposal ${visible(id)} is ${visible(String(shown["state"]))}: nothing to ${verb}`,
    });
  }
  return content;
}

/**
 * Confirms or rejects proposal `id` whose `content` was just shown: the passphrase asked (or
 * read from `passphraseFile`), the key unlocked, the challenge signed and answered. The hub's
 * answer, or null when the person gave up (nothing sent).
 */
export async function decide(
  ctx: CommandContext,
  d: Pick<LanDevice, "dir" | "networkId" | "control">,
  o: {
    id: string;
    content: Record<string, unknown>;
    kind: ConfirmKind;
    passphraseFile: string | undefined;
    /** Tests only: the passphrase, in place of asking it. */
    passphrase?: () => Promise<string | null>;
    /** The passphrase is the whole answer: Enter alone is "not now" (confirmHere). */
    orNotNow?: boolean;
  },
): Promise<Record<string, unknown> | null> {
  // Said again right before the passphrase: a long page cannot push it off the screen.
  ctx.stderr.write(`To ${o.kind}: ${confirmSummary(o.content)}\n`);
  const passphrase = o.passphrase
    ? await o.passphrase()
    : await askPassphrase(ctx, {
        prompt: `Your batolin passphrase on this computer, to ${o.kind} it${o.orNotNow === true ? " (Enter alone: not now)" : ""}`,
        file: o.passphraseFile,
        option: "--passphrase-file",
      });
  if (passphrase === null || (o.orNotNow === true && passphrase === "")) return null;
  return decideWith(d, o.id, o.content, o.kind, passphrase);
}

/**
 * Proposal `id`, its `content` as it was just shown, decided with this device's confirm key, which
 * `passphrase` unlocks: the hub's answer.
 */
export async function decideWith(
  d: Pick<LanDevice, "dir" | "networkId" | "control">,
  id: string,
  content: Record<string, unknown>,
  kind: ConfirmKind,
  passphrase: string,
): Promise<Record<string, unknown>> {
  // Hashed here, from what is shown: never the hub's hash (5.11).
  const hash = createHash("sha256").update(canonicalize(content)).digest();
  let key: KeyObject;
  try {
    const file = readConfirmKey(d.dir);
    if (file === null) throw new ConfirmKeyError("this device's confirm key is gone");
    key = unlockConfirmKey(file, passphrase);
  } catch (e) {
    if (e instanceof ConfirmKeyError) {
      throw new RequestError({ code: "bad_request", message: `${e.message}: nothing sent` });
    }
    throw e;
  }
  return answerChallenge(d, { id, kind, hash, key });
}

/**
 * The decision sent with `key` unlocked (decide's, batolin ui's): the hub's challenge for
 * proposal `id` signed over `hash` (the content's, computed here) and answered; a challenge given
 * on a connection that changed since is asked again, once. The hub's answer.
 */
export async function answerChallenge(
  d: Pick<LanDevice, "networkId" | "control">,
  o: { id: string; kind: ConfirmKind; hash: Buffer; key: KeyObject },
): Promise<Record<string, unknown>> {
  for (let attempt = 0; ; attempt++) {
    const { nonce } = (await d.control("proposal.challenge", { proposal_id: o.id })) as {
      nonce: string;
    };
    let signature: string;
    try {
      signature = signConfirmation(o.key, o.kind, d.networkId, o.hash, nonce);
    } catch (e) {
      if (!(e instanceof ConfirmKeyError)) throw e;
      throw new RequestError({
        code: "bad_request",
        message: `cannot sign: ${e.message} (cloud.json's network_id, or the hub's nonce): nothing sent`,
      });
    }
    try {
      return await d.control(`proposal.${o.kind}`, { proposal_id: o.id, nonce, signature });
    } catch (e) {
      // The connection to the hub changed since the challenge: a new one, once.
      if (attempt === 0 && e instanceof RequestError && e.code === "bad_request") continue;
      throw e;
    }
  }
}

/** What the person chooses for a proposal they may confirm here: confirm, reject, or leave it. */
export type Choice = "confirm" | "reject" | "leave";

/**
 * 4.13 "局域网上交了就当场确认": after a command has submitted a proposal through cloud.propose,
 * confirm it right here when it went to a LAN hub and this device's account is the one that may
 * confirm it now (proposal.list says may_confirm for it: one listed only to be rejected, a
 * staged hand-over's to its administrator, is not confirmed here): the content fetched and checked
 * to be this proposal's and of `kind`, its page shown, then signed with this device's confirm key.
 * The person asked for this change in this very run: their passphrase, typed under its page, is the
 * confirmation, Enter alone "not now". With a passphrase file nothing is typed: in a terminal the
 * person is asked, out of one the file stands for it.
 * Otherwise only said: on a public deployment the page is the way (said already); another account
 * confirms (who, and how); out of a terminal with no passphrase file, `batolin confirm <id>`. What
 * was done.
 */
export async function confirmHere(
  ctx: CommandContext,
  o: {
    /** The command, for its refusals ("batolin rules push"). */
    command: string;
    submitted: Submitted;
    kind: string;
    passphraseFile: string | undefined;
    /**
     * Asks the person (in a terminal), when a passphrase file leaves nothing to type; tests give
     * their own. Null: not in a terminal.
     */
    ask: ((question: string) => Promise<Choice>) | null;
    /** Tests only: the passphrase typed, "" for Enter alone, null given up. */
    passphrase?: () => Promise<string | null>;
    /** Given the hub's answer to the decision: what a confirmation gives only there (5.11). */
    onAnswer?: (answer: Record<string, unknown>, content: Record<string, unknown>) => void;
  },
): Promise<
  "public" | "left" | "not_ours" | Choice | "confirmed" | "rejected" | "pending" | "sent" | "failed"
> {
  if (o.submitted.confirm_url !== null) return "public";
  const id = o.submitted.proposal_id;
  const idArg = id.startsWith("-") ? `-- ${id}` : id;
  const hint = `batolin confirm ${idArg}`;
  if (o.ask === null && o.passphraseFile === undefined) {
    // Most often a session's command: told at once who confirms it, so that it can go and say
    // so. Its expiry as reckoned here: submitted just now, valid for SUBMISSION_MAX_S at most
    // (proposal.list is for operators, which a session is not).
    const about = clock(Date.now() + SUBMISSION_MAX_S * 1000);
    ctx.stderr.write(
      "Not in a terminal and no --passphrase-file: submitted, not confirmed. " +
        `${whoConfirms(o.submitted.confirm_by ?? null)}: ${hint} (it expires at about ${about}; ` +
        "nothing changes until it is confirmed)\n",
    );
    return "left";
  }
  const d = await lanDevice(ctx, o.command);
  const listed = (await d.control("proposal.list")) as unknown as {
    proposal_id?: unknown;
    may_confirm?: unknown;
    expires_at?: unknown;
  }[];
  if (
    !Array.isArray(listed) ||
    !listed.some((p) => p?.proposal_id === id && p.may_confirm === true)
  ) {
    ctx.stderr.write(
      `${whoConfirms(o.submitted.confirm_by ?? null)}: ${hint}\nWaiting for it… (nothing changes until then)\n`,
    );
    return "not_ours";
  }
  // The proposal just submitted, and of its kind: never another pending one (as batolin confirm).
  const content = await pendingContent(d.control, id, "confirm", o.kind);
  ctx.stderr.write(`${confirmPage(content).join("\n")}\n`);
  let choice: Choice = "confirm";
  const typed = o.ask !== null && o.passphraseFile === undefined;
  if (o.ask !== null && !typed) {
    try {
      choice = await o.ask("Confirm it now with this device's confirm key?");
    } catch {
      // Interrupted while asked: left as it is.
      choice = "leave";
    }
  }
  const left = (): "leave" => {
    const expires = listed.find((p) => p?.proposal_id === id)?.expires_at;
    const until =
      typeof expires === "number" && Number.isFinite(expires)
        ? `it expires at ${clock(expires)}; `
        : "";
    ctx.stderr.write(
      `Left pending: confirm it later with: ${hint} (${until}nothing changes until it is ` +
        `confirmed), or reject it with: batolin confirm --reject ${idArg}\n`,
    );
    return "leave";
  };
  if (choice === "leave") return left();
  let decided: Record<string, unknown> | null;
  try {
    decided = await decide(ctx, d, {
      id,
      content,
      kind: choice,
      passphraseFile: o.passphraseFile,
      orNotNow: typed,
      ...(typed && o.passphrase !== undefined ? { passphrase: o.passphrase } : {}),
    });
  } catch (err) {
    // A passphrase typed wrong: the proposal is there all the same.
    if (typed && err instanceof RequestError && err.code === "bad_request") {
      throw new RequestError({
        code: err.code,
        message: `${err.message}. It is still pending: ${hint}`,
      });
    }
    // Sent, its answer lost with the connection: performing it can end this very connection (a
    // revocation of this device ends it, 5.10). Not a failure: the wait that follows tells
    // (device reset-key's confirmedWhenOffline, say).
    if (err instanceof RequestError && err.code === "offline" && err.details["sent"] === true) {
      ctx.stderr.write("Sent; its answer was lost with the connection: waiting for the result\n");
      return "sent";
    }
    throw err;
  }
  if (decided === null) return left();
  o.onAnswer?.(decided, content);
  const state = String(decided["state"]);
  // Confirmed here, another confirmation to come: only a hub.handover has one (its target's,
  // 5.11 confirm_by); pending after any other is not taken for done.
  if (state === "pending" && content["kind"] === "hub.handover") {
    const next = confirmByOf(decided["confirm_by"]);
    ctx.stderr.write(`Confirmed here. ${whoConfirms(next)}: batolin hub accept\n`);
    return "pending";
  }
  return state === "confirmed" || state === "rejected" ? state : "failed";
}

/** Who still confirms a proposal this account may not confirm now (5.11 confirm_by). */
/** A time as the person's clock shows it: HH:MM. */
function clock(ms: number): string {
  return new Date(ms).toTimeString().slice(0, 5);
}

export function whoConfirms(by: { account: string; device_name: string | null } | null): string {
  if (by === null) return "To be confirmed by the account that confirms it now, which runs";
  const where =
    by.device_name === null ? "on one of its devices" : `on the device ${quoted(by.device_name)}`;
  return `To be confirmed by ${by.account} ${where}, who runs`;
}

/** The person's choice in the terminal; left as it is unless they choose otherwise. */
export async function askInTerminal(ctx: CommandContext, question: string): Promise<Choice> {
  const all: [Choice, string, string][] = [
    ["confirm", "Confirm it", "yes"],
    ["reject", "Reject it", "reject"],
    ["leave", "Not now: leave it pending", "no"],
  ];
  const at = await drawn(
    ctx,
    { title: question },
    all.map(([, label, word]) => ({ label, word })),
    { cursor: 2, otherwise: 2 },
  );
  if (at !== "no_raw") return at === null ? "leave" : (all[at] as (typeof all)[number])[0];
  const answer = await readLine(
    ctx,
    `${question} y: confirm, r: reject, anything else: leave it pending [y/r/N] `,
    true,
  );
  if (answer !== null && /^y(es)?$/i.test(answer)) return "confirm";
  return answer !== null && /^r(eject)?$/i.test(answer) ? "reject" : "leave";
}

/**
 * Tells that `submitted` is pending. As text only when it is confirmed elsewhere: asked right here
 * (confirmHere), where to confirm it and that it is waited for would only stand in the way of its
 * page and the question.
 */
export function tellPending(
  ctx: CommandContext,
  submitted: Submitted,
  here: { ask: unknown; passphraseFile: string | undefined },
  text: () => string,
): void {
  const askedHere =
    submitted.confirm_url === null && (here.ask !== null || here.passphraseFile !== undefined);
  if (ctx.json || !askedHere) ctx.emit({ state: "pending", ...submitted }, text);
}

/** Whether standard input and output are both a terminal. */
export function inTerminal(ctx: CommandContext): boolean {
  return (
    (ctx.stdin as { isTTY?: boolean }).isTTY === true &&
    (ctx.stdout as { isTTY?: boolean }).isTTY === true
  );
}
