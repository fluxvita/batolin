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
import { confirmPage, confirmSummary, isKnownKind } from "./confirm-page.ts";
import { viaHub } from "./hub-connection.ts";
import { whyNoKey } from "./no-confirm-key.ts";
import { askPassphrase, keyTrouble } from "./passphrase.ts";
import { visible } from "./picker.ts";
import {
  type About,
  type Submitted,
  type TakesPart,
  takesPartIn,
  voided,
} from "./proposal-wait.ts";
import { isSession } from "./setup-run.ts";
import { CONFIRM_HANG, note } from "./window-lines.ts";
import type { Language } from "./words/catalogue.ts";
import { confirmWords } from "./words/confirm.ts";

/** An operation forwarded to the hub through cloud.control; its result. */
export interface Control {
  (op: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Whether this computer takes part in a line; absent, it is taken not to. */
  takesPart?: TakesPart;
}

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
  language: Language,
  needsKey = true,
): Promise<LanDevice> {
  const say = confirmWords(language);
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
      message: say("not_lan"),
    });
  }
  if (needsKey && readConfirmKey(dir) === null) {
    throw new RequestError({
      code: "not_found",
      message: whyNoKey(dir, language, say("no_key")),
    });
  }
  const client = await ctx.connect();
  const control: Control = async (op, params = {}) =>
    (await viaHub(ctx, client, "cloud.control", { operation: op, params }, language)) as Record<
      string,
      unknown
    >;
  control.takesPart = (line) => takesPartIn(client, line, ctx.signal);
  return {
    dir,
    networkId: cloud.file.network_id,
    deviceId: cloud.file.device_id,
    fingerprint: cloud.file.fingerprint ?? null,
    control,
  };
}

/**
 * Never signed by a version that cannot say what it does (5.11): a newer hub's kind. Refusing one is
 * always possible.
 */
export function refuseUnknown(content: Record<string, unknown>, language: Language): void {
  if (isKnownKind(content)) return;
  throw new RequestError({
    code: "not_allowed",
    message: confirmWords(language)("unknown_kind", {
      kind: visible(String(content["kind"])),
      id: visible(String(content["proposal_id"])),
    }),
  });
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
  language: Language,
): void {
  const target = (content["params"] as { device?: unknown } | undefined)?.device;
  if (content["kind"] === "hub.handover" && target === deviceId) {
    throw new RequestError({
      code: "not_allowed",
      message: confirmWords(language)("handover_here", { command: instead }),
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
  verb: "confirm" | "reject" | "show" | "approve",
  language: Language,
  kind?: string,
): Promise<Record<string, unknown>> {
  const say = confirmWords(language);
  const shown = await control("proposal.show", { proposal_id: id });
  const content = shown["content"] as Record<string, unknown> | undefined;
  if (typeof content !== "object" || content === null) {
    throw new RequestError({ code: "internal", message: say("no_content") });
  }
  // The content signed must be the proposal asked for: another one's is refused, nothing sent.
  if (content["proposal_id"] !== id || (kind !== undefined && content["kind"] !== kind)) {
    throw new RequestError({
      code: "internal",
      message: say("other_content", { id: visible(id) }),
    });
  }
  const over = await voided(shown, about(id, content), language, partOf(control));
  if (over !== null) throw over;
  if (shown["state"] !== "pending") {
    throw new RequestError({
      code: "not_found",
      message: say(`decided_${verb}`, { id: visible(id), state: visible(String(shown["state"])) }),
    });
  }
  return content;
}

/** Of a list of proposals, how many are asked for by content, and how long each is waited for. */
export const LISTED_MAX = 20;
const LISTED_WAIT_MS = 3_000;

/**
 * pendingContent for a list, which is not to wait for one the hub is slow with, or never gives: null
 * for that, and for one that is not to be had (decided meanwhile, the connection lost).
 */
export async function listedContent(
  control: Control,
  id: string,
  verb: "confirm" | "reject" | "show",
  language: Language,
): Promise<Record<string, unknown> | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((done) => {
    timer = setTimeout(() => done(null), LISTED_WAIT_MS);
  });
  const content = pendingContent(control, id, verb, language).catch(() => null);
  return Promise.race([content, late]).finally(() => clearTimeout(timer));
}

/** What proposal `id` is for, by its content. */
function about(id: string, content: Record<string, unknown>): About {
  const { bind, name, line } = (content["params"] ?? {}) as Record<string, unknown>;
  const who = bind ?? name;
  return {
    ...{ id, kind: String(content["kind"]) },
    ...(typeof who === "string" ? { who } : {}),
    ...(typeof line === "string" ? { line } : {}),
  };
}

const partOf = (control: Control): TakesPart => control.takesPart ?? (async () => false);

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
    /** The command's: English until it is said in Chinese whole (decision 0054). */
    language: Language;
    /** Tests only: the passphrase, in place of asking it. */
    passphrase?: () => Promise<string | null>;
    /** The passphrase is the whole answer: Enter alone is "not now" (confirmHere). */
    orNotNow?: boolean;
  },
): Promise<Record<string, unknown> | null> {
  // Before the passphrase is asked: it is for nothing that cannot be said.
  if (o.kind === "confirm") refuseUnknown(o.content, o.language);
  // Said again right before the passphrase: a long page cannot push it off the screen.
  const say = confirmWords(o.language);
  const summary = confirmSummary(o.content, o.language);
  await note(ctx, say(`to_${o.kind}`, { summary }));
  const passphrase = o.passphrase
    ? await o.passphrase()
    : await askPassphrase(ctx, {
        prompt: say(o.orNotNow === true ? `ask_${o.kind}_or_not` : `ask_${o.kind}`),
        language: o.language,
        file: o.passphraseFile,
        option: "--passphrase-file",
      });
  if (passphrase === null || (o.orNotNow === true && passphrase === "")) return null;
  return decideWith(d, o.id, o.content, o.kind, passphrase, o.language);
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
  language: Language,
): Promise<Record<string, unknown>> {
  if (kind === "confirm") refuseUnknown(content, language);
  // Hashed here, from what is shown: never the hub's hash (5.11).
  const hash = createHash("sha256").update(canonicalize(content)).digest();
  let key: KeyObject;
  try {
    const file = readConfirmKey(d.dir);
    if (file === null) {
      throw new ConfirmKeyError("this device's confirm key is gone", { is: "key_gone" });
    }
    key = unlockConfirmKey(file, passphrase);
  } catch (e) {
    if (e instanceof ConfirmKeyError) {
      throw new RequestError({
        code: "bad_request",
        message: confirmWords(language)("not_sent", { why: keyTrouble(e, language) }),
      });
    }
    throw e;
  }
  const over = async () => {
    // Void while the passphrase was typed: whether because another did the same is asked.
    const now = await d.control("proposal.show", { proposal_id: id }).catch(() => null);
    const why =
      now === null ? null : await voided(now, about(id, content), language, partOf(d.control));
    if (why !== null) throw why;
  };
  let answer: Record<string, unknown>;
  try {
    answer = await answerChallenge(d, { id, kind, hash, key, language });
  } catch (err) {
    const { code } = err instanceof RequestError ? err : { code: "" };
    if (code === "not_found" || code === "not_allowed") await over();
    throw err;
  }
  if (answer["state"] === "not_pending") await over();
  return answer;
}

/**
 * The decision sent with `key` unlocked (decide's, batolin ui's): the hub's challenge for
 * proposal `id` signed over `hash` (the content's, computed here) and answered; a challenge given
 * on a connection that changed since is asked again, once. The hub's answer.
 */
export async function answerChallenge(
  d: Pick<LanDevice, "networkId" | "control">,
  o: { id: string; kind: ConfirmKind; hash: Buffer; key: KeyObject; language: Language },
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
        message: confirmWords(o.language)("cannot_sign", { why: e.message }),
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
    /** The command's: English until it is said in Chinese whole (decision 0054). */
    language: Language;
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
  const { language } = o;
  const say = confirmWords(language);
  const id = o.submitted.proposal_id;
  const idArg = id.startsWith("-") ? `-- ${id}` : id;
  const hint = `batolin confirm ${idArg}`;
  if (o.ask === null && o.passphraseFile === undefined) {
    // Most often a session's command: told at once who confirms it, so that it can go and say
    // so. Its expiry as reckoned here: submitted just now, valid for SUBMISSION_MAX_S at most
    // (proposal.list is for operators, which a session is not).
    const about = clock(Date.now() + SUBMISSION_MAX_S * 1000);
    const who = whoConfirms(o.submitted.confirm_by ?? null, hint, language);
    await note(ctx, say("no_terminal_left", { who, time: about }));
    return "left";
  }
  const d = await lanDevice(ctx, o.command, language);
  const listed = (await d.control("proposal.list")) as unknown as {
    proposal_id?: unknown;
    may_confirm?: unknown;
    expires_at?: unknown;
  }[];
  if (
    !Array.isArray(listed) ||
    !listed.some((p) => p?.proposal_id === id && p.may_confirm === true)
  ) {
    await note(
      ctx,
      `${whoConfirms(o.submitted.confirm_by ?? null, hint, language)}\n${say("waiting_for_it")}`,
    );
    return "not_ours";
  }
  // The proposal just submitted, and of its kind: never another pending one (as batolin confirm).
  const content = await pendingContent(d.control, id, "confirm", language, o.kind);
  await note(ctx, confirmPage(content, language).join("\n"), CONFIRM_HANG);
  let choice: Choice = "confirm";
  const typed = o.ask !== null && o.passphraseFile === undefined;
  if (o.ask !== null && !typed) {
    try {
      choice = await o.ask(say("confirm_now"));
    } catch {
      // Interrupted while asked: left as it is.
      choice = "leave";
    }
  }
  const left = async (): Promise<"leave"> => {
    const expires = listed.find((p) => p?.proposal_id === id)?.expires_at;
    const its = { command: hint, reject: `batolin confirm --reject ${idArg}` };
    await note(
      ctx,
      typeof expires === "number" && Number.isFinite(expires)
        ? say("left_until", { ...its, time: clock(expires) })
        : say("left", its),
    );
    return "leave";
  };
  if (choice === "leave") return await left();
  let decided: Record<string, unknown> | null;
  try {
    decided = await decide(ctx, d, {
      id,
      content,
      kind: choice,
      passphraseFile: o.passphraseFile,
      orNotNow: typed,
      language,
      ...(typed && o.passphrase !== undefined ? { passphrase: o.passphrase } : {}),
    });
  } catch (err) {
    // A passphrase typed wrong: the proposal is there all the same.
    if (typed && err instanceof RequestError && err.code === "bad_request") {
      throw new RequestError({
        code: err.code,
        message: say("still_pending", { why: err.message, command: hint }),
      });
    }
    // Sent, its answer lost with the connection: performing it can end this very connection (a
    // revocation of this device ends it, 5.10). Not a failure: the wait that follows tells
    // (device reset-key's confirmedWhenOffline, say).
    if (err instanceof RequestError && err.code === "offline" && err.details["sent"] === true) {
      await note(ctx, say("sent_lost"));
      return "sent";
    }
    throw err;
  }
  if (decided === null) return await left();
  o.onAnswer?.(decided, content);
  const state = String(decided["state"]);
  // Confirmed here, another confirmation to come: only a hub.handover has one (its target's,
  // 5.11 confirm_by); pending after any other is not taken for done.
  if (state === "pending" && content["kind"] === "hub.handover") {
    const next = confirmByOf(decided["confirm_by"]);
    await note(
      ctx,
      say("confirmed_then", { who: whoConfirms(next, "batolin hub accept", language) }),
    );
    return "pending";
  }
  return state === "confirmed" || state === "rejected" ? state : "failed";
}

/** A time as the person's clock shows it: HH:MM. */
function clock(ms: number): string {
  return new Date(ms).toTimeString().slice(0, 5);
}

/**
 * Who still confirms a proposal this account may not confirm now (5.11 confirm_by), and with which
 * command.
 */
export function whoConfirms(
  by: { account: string; device_name: string | null } | null,
  command: string,
  language: Language,
): string {
  const say = confirmWords(language);
  if (by === null) return say("who_unknown", { command });
  const { account, device_name: name } = by;
  return name === null
    ? say("who", { account, command })
    : say("who_on", { account, device: quoted(name), command });
}

/** The person's choice in the terminal; left as it is unless they choose otherwise. */
export async function askInTerminal(
  ctx: CommandContext,
  question: string,
  language: Language,
): Promise<Choice> {
  const say = confirmWords(language);
  const all: [Choice, string, string][] = [
    ["confirm", say("pick_confirm"), "yes"],
    ["reject", say("pick_reject"), "reject"],
    ["leave", say("pick_leave"), "no"],
  ];
  const at = await drawn(
    ctx,
    { title: question },
    all.map(([, label, word]) => ({ label, word })),
    { cursor: 2, otherwise: 2, language },
  );
  if (at !== "no_raw") return at === null ? "leave" : (all[at] as (typeof all)[number])[0];
  const answer = await readLine(ctx, say("typed_choice", { question }), true);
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
