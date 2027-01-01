// `batolin hub user add <name>` and `batolin hub user ls` (4.13, 5.11 "人", decision 0053): the
// administrator adds a person's account to the LAN hub, confirmed here with this device's confirm
// key, and is given the pairing code to hand to them, once; and lists the accounts. Operators only.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { AdvisedError, RequestError } from "../../client.ts";
import { ownHub, shownAddress } from "../../cloud/own-hub.ts";
import { theRegistration } from "../../cloud/registrations.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { LAN_NAME } from "../../hub/lan/account-name.ts";
import { DEFAULT_PORT } from "../../hub/lan/addresses.ts";
import type { ListedUser } from "../../hub/lan/pairing.ts";
import { colleagueText, type HubAt, withCode } from "../colleague-text.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { askInTerminal, confirmHere, inTerminal, lanDevice } from "../confirming.ts";
import { viaHub } from "../hub-connection.ts";
import { copyGoesToo } from "../kept-copy.ts";
import { localTime, personTime } from "../person-time.ts";
import { visible } from "../picker.ts";
import { type Submitted, showable } from "../proposal-wait.ts";
import { removedText } from "../user-remove-page.ts";
import { inARow, type Language, ours } from "../words/catalogue.ts";
import { confirmWords, whyFailed } from "../words/confirm.ts";
import { personWords } from "../words/person.ts";
import { expiresIn } from "./collaborators.ts";
import { fromOldHub, invitationAsked, listed } from "./invites.ts";

/** Where the hub is for another computer; no address when only this one's own is known. */
function hubAt(ctx: CommandContext): HubAt {
  const home = prepareHome(resolveHome(ctx.env)).path;
  const { cloud } = theRegistration(home);
  if (cloud.kind !== "present") return { host: null, port: DEFAULT_PORT, address: null };
  const own = ownHub(home, cloud.file);
  if (own === null) {
    const { hostname, port } = new URL(cloud.file.origin);
    return {
      host: hostname.replace(/^\[|\]$/g, ""),
      port: Number(port || 443),
      address: shownAddress(cloud.file.origin),
    };
  }
  // On the hub's own computer cloud.json has 127.0.0.1, which is nobody else's way to it.
  const { address } = own.file.listen;
  const { port } = own.file;
  if (address === null || address === "127.0.0.1") return { host: null, port, address: null };
  const host = address.includes(":") ? `[${address}]` : address;
  return { host: address, port, address: shownAddress(`https://${host}:${port}`) };
}

/** What the administrator reads with the code: it is shown this once. */
export function pairCodeText(
  name: string,
  code: string,
  address: string | null,
  language: Language,
): string {
  const say = confirmWords(language);
  const account = `lan:${name}`;
  return [
    say("code_added", { account }),
    "",
    `  ${code}`,
    "",
    say("code_give", { name, account }),
    `  batolin device join --lan ${address ?? say("code_address")} --pair -`,
    say("code_asks"),
    say("code_told", { name }),
  ].join("\n");
}

/** What the administrator reads with a reset code: it is shown this once. */
export function resetCodeText(name: string, code: string, language: Language): string {
  const say = confirmWords(language);
  return [
    say("reset_done", { account: `lan:${name}` }),
    "",
    `  ${code}`,
    "",
    say("reset_give", { name }),
    "  batolin device confirm-key reset --code -",
    say("code_asks"),
    say("reset_told", { name }),
  ].join("\n");
}

/**
 * `err`, and that nothing was done: its code, details and advice as they were. One that may have
 * gone out, its answer lost, is left as it is: what became of it is not known.
 */
function undone(err: RequestError, language: Language): RequestError {
  if (err.code === "offline" && err.details["sent"] !== false) return err;
  const why = err.message.replace(/[.。]$/, "");
  const message = personWords(language)("undone", { why });
  return err instanceof AdvisedError
    ? new AdvisedError(err.code, message, err.advice)
    : new RequestError({ ...err.details, code: err.code, message });
}

/** How to remove the account `name`, after what goes with it: `lines`, those it owns, as the hub said. */
function removeFirst(name: string, lines: unknown, language: Language): string {
  const say = personWords(language);
  if (!Array.isArray(lines)) return say("remove_unknown", { name });
  if (lines.length === 0) return say("remove_plain", { name });
  return say("remove_owner", { name, lines: inARow(lines, language) });
}

/** The hub's refusal in the person's language, by the word for it; null: as the hub says it. */
function hubSaid(err: RequestError, name: string, language: Language): string | null {
  const say = personWords(language);
  const { in_use: n, why, lines } = err.details;
  if (typeof n === "number") {
    const given = { account: `lan:${name}`, remove: removeFirst(name, lines, language) };
    return n === 0 ? say("in_use_none", given) : say("in_use", { ...given, n });
  }
  switch (why) {
    case "add_let_through":
      return Array.isArray(lines) ? say(why, { name, lines: inARow(lines, language) }) : null;
    case "add_admin":
    case "add_kept":
    case "remove_none":
    case "remove_admin":
    case "remove_hub_there":
    case "reset_none":
      return say(why, { name });
    case "reset_no_device":
      return say(why, { name, remove: removeFirst(name, lines, language) });
    case "admin_adds":
    case "admin_removes":
    case "admin_resets":
    case "reset_admin":
      return say(why);
    default:
      return null;
  }
}

/** What the hub of an earlier batolin cannot do (fromOldHub), and which computer to upgrade. */
const oldHub = (
  err: RequestError,
  what: "old_add" | "old_reset" | "old_remove" | "old_list",
  language: Language,
) => new RequestError({ code: err.code, message: personWords(language)(what) });

/**
 * A proposal of the administrator's whose confirmation gives a code, here at once: the code, or the
 * exit code when there is none (left pending, rejected, failed), said already.
 */
async function codeConfirmed(
  ctx: CommandContext,
  o: {
    command: string;
    kind: "user.add" | "user.reset";
    /** The answer's field with the code. */
    field: string;
    name: string;
    /** user.add's own: the invitation that goes along; and why it was not done, in words. */
    invite?: Record<string, unknown>;
    failed?: (reason: string) => string;
    /** What to say in place of a refusal when it is asked for: nothing is done by then. */
    refused?: (err: RequestError) => RequestError;
    passphraseFile: unknown;
    /** Confirmed, its answer lost with the connection: the code with it. */
    lost: string;
    /** What is asked and refused; the result. */
    language: Language;
    out: Language;
  },
): Promise<string | number> {
  const { language } = o;
  const [say, result] = [personWords(language), personWords(o.out)];
  const passphraseFile = typeof o.passphraseFile === "string" ? o.passphraseFile : undefined;
  // The code is shown to who confirms: not in a terminal, the passphrase file says who that is.
  if (!inTerminal(ctx) && passphraseFile === undefined) {
    throw new UsageError(say("no_terminal"));
  }
  const client = await ctx.connect();
  let submitted: Submitted;
  try {
    submitted = (await viaHub(
      ctx,
      client,
      "cloud.propose",
      {
        kind: o.kind,
        params: { name: o.name, ...(o.invite === undefined ? {} : { invite: o.invite }) },
      },
      language,
    )) as Submitted;
  } catch (err) {
    if (!(err instanceof RequestError)) throw err;
    if (fromOldHub(err))
      throw oldHub(err, o.kind === "user.add" ? "old_add" : "old_reset", language);
    const why = hubSaid(err, o.name, language);
    if (why !== null) {
      const message = o.invite === undefined ? why : say("undone", { why: ours(why) });
      throw new RequestError({ code: err.code, message });
    }
    throw o.refused === undefined ? err : o.refused(err);
  }
  if (!showable(submitted)) {
    throw new RequestError({
      code: "internal",
      message: confirmWords(language)("answer_not_shown"),
    });
  }
  let code: unknown;
  let reason: unknown;
  const done = await confirmHere(ctx, {
    command: o.command,
    submitted,
    kind: o.kind,
    passphraseFile,
    language,
    ask: inTerminal(ctx) ? (q) => askInTerminal(ctx, q, language) : null,
    onAnswer: (answer) => {
      code = answer[o.field];
      reason = answer["reason"];
    },
  });
  const id = submitted.proposal_id;
  if (done === "confirmed" && typeof code === "string") return visible(code);
  if (done === "leave") {
    ctx.emit({ state: "submitted", proposal_id: id }, () => result("submitted", { id }));
    return EXIT.ok;
  }
  // A new one is one command.
  if (done === "confirmed" || done === "sent") {
    throw new RequestError({ code: "internal", message: o.lost });
  }
  if (done === "failed" && o.failed !== undefined) {
    throw new RequestError({ code: "not_allowed", message: o.failed(String(reason)) });
  }
  // Only of one that is over: left to somebody else, it may still be confirmed.
  ctx.emit({ state: done, proposal_id: id }, () => {
    if (done !== "rejected") return result("account_state", { name: o.name, state: done });
    const why = result("account_rejected", { name: o.name });
    return o.invite === undefined ? why : result("undone", { why: ours(why) });
  });
  return EXIT.error;
}

/** `name`, when it can be an account's; else a usage error. */
function accountName(name: string, language: Language): string {
  if (LAN_NAME.test(name)) return name;
  throw new UsageError(personWords(language)("account_form"));
}

/** `batolin hub user reset <name>` without --local (5.11 "忘了口令"): a reset code for a person. */
export async function resetByAdministrator(
  ctx: CommandContext,
  given: string,
  passphraseFile: unknown,
): Promise<number> {
  const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
  const name = accountName(given, language);
  const code = await codeConfirmed(ctx, {
    ...{ command: "batolin hub user reset", kind: "user.reset", field: "reset_code" },
    ...{ name, passphraseFile, language, out },
    lost: personWords(language)("lost_reset", { name }),
  });
  if (typeof code === "number") return code;
  ctx.emit({ state: "reset", account: `lan:${name}`, reset_code: code }, () =>
    resetCodeText(name, code, out),
  );
  return EXIT.ok;
}

export const hubUserAdd: Command = {
  name: "hub user add",
  summary: "add a person's account to the LAN hub, and get the pairing code for their first device",
  usage:
    "batolin hub user add <name> [--passphrase-file <path>]\n" +
    "       batolin hub user add <name> --line <line> [--prefix <prefix>] [--expires <12h|7d>] [--open <seat or prefix*>]... [--wake] [--passphrase-file <path>]   (invited to a line of yours at the same time)",
  options: {
    "passphrase-file": { type: "string" },
    // --line is taken out before (command.ts): ctx.line.
    prefix: { type: "string" },
    expires: { type: "string" },
    open: { type: "string", multiple: true },
    wake: { type: "boolean" },
  },
  chinese: true,
  async run(ctx, { values, positionals }) {
    const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
    const say = personWords(language);
    if (positionals.length !== 1) throw new UsageError(say("one_account"));
    const name = accountName(positionals[0] as string, language);
    if (ctx.line !== undefined) return addAndInvite(ctx, name, ctx.line, values);
    if (["prefix", "expires", "open", "wake"].some((o) => values[o] !== undefined)) {
      throw new UsageError(say("with_line"));
    }
    const pair_code = await codeConfirmed(ctx, {
      ...{ command: "batolin hub user add", kind: "user.add", field: "pair_code" },
      ...{ name, passphraseFile: values["passphrase-file"], language, out },
      lost: say("lost_add", { name }),
    });
    if (typeof pair_code === "number") return pair_code;
    const { address } = hubAt(ctx);
    const still = await stillInvited(ctx, name, out);
    ctx.emit({ state: "added", account: `lan:${name}`, pair_code, address }, () =>
      [pairCodeText(name, pair_code, address, out), ...still].join("\n"),
    );
    return EXIT.ok;
  },
};

/** The invitations this account has to lines of one's own, made with a code before: still there. */
async function stillInvited(
  ctx: CommandContext,
  name: string,
  language: Language,
): Promise<string[]> {
  try {
    const { sent } = await listed(
      await lanDevice(ctx, "batolin hub user add", language, false),
      language,
    );
    return sent
      .filter((i) => i.user === `lan:${name}`)
      .map((i) =>
        personWords(language)("still_invited", {
          ...{ line: visible(i.line), time: personTime(i.expires / 1000) },
        }),
      );
  } catch {
    // The code is what matters here, and must be shown whatever this does.
    return [];
  }
}

/** `--line`: the account, its code and an invitation to a line of one's own, or none of them. */
async function addAndInvite(
  ctx: CommandContext,
  name: string,
  line: string,
  values: Record<string, unknown>,
): Promise<number> {
  const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
  const say = personWords(language);
  if (!isName(line)) throw new UsageError(say("line_form"));
  const expires_in = expiresIn(values["expires"] as string | undefined, language);
  await lanDevice(ctx, "batolin hub user add", language);
  const elsewhere = say("not_here", { line });
  const notYours = say("not_yours", { line, name });
  const refused = (message: string) => new RequestError({ code: "not_allowed", message });
  let view: unknown;
  try {
    const client = await ctx.connect();
    const r = await client.request("collaborator.list", { line }, { signal: ctx.signal });
    view = (r as { view?: unknown }).view;
  } catch (err) {
    if (err instanceof RequestError && err.code === "not_found") throw refused(elsewhere);
    throw err instanceof RequestError ? undone(err, language) : err;
  }
  if (view !== "owner") throw refused(notYours);
  const { prefix, open } = await invitationAsked(ctx, line, name, values, language);
  const invite = { line, prefix, expires_in, ...(open === null ? {} : { open }) };
  const none = (why: string) => say("undone", { why: ours(why) });
  const taken = say("prefix_taken", { prefix, line });
  const pair_code = await codeConfirmed(ctx, {
    ...{ command: "batolin hub user add", kind: "user.add", field: "pair_code" },
    ...{ name, invite, passphraseFile: values["passphrase-file"], language, out },
    lost: say("lost_both", { name, line }),
    failed: (reason) =>
      none(
        reason === "name_taken"
          ? taken
          : say("not_done", { why: ours(whyFailed(reason, language)) }),
      ),
    refused: (err) => {
      // Never again without the invitation: the account would be there and the invitation not.
      if (err.code === "bad_request" && /unknown params: invite/.test(err.message)) {
        return refused(say("old_both"));
      }
      if (err.code === "not_joined") return refused(elsewhere);
      return err.code === "name_taken" ? refused(none(taken)) : undone(err, language);
    },
  });
  if (typeof pair_code === "number") return pair_code;
  const colleague = { name, line, prefix, at: hubAt(ctx), open };
  const text = colleagueText(colleague, out);
  const { address } = colleague.at;
  const until = personTime(Date.now() / 1000 + expires_in);
  const account = `lan:${name}`;
  ctx.emit({ state: "added", account, pair_code, address, invited: line, text }, () =>
    withCode(colleague, pair_code, text, until, out),
  );
  return EXIT.ok;
}

export const hubUserLs: Command = {
  name: "hub user ls",
  summary: "list the LAN hub's accounts (its administrator)",
  usage: "batolin hub user ls",
  chinese: true,
  async run(ctx, { positionals }) {
    const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
    const result = personWords(out);
    if (positionals.length > 0) throw new UsageError(personWords(language)("no_arguments"));
    const d = await lanDevice(ctx, "batolin hub user ls", language, false);
    let users: ListedUser[];
    try {
      users = (await d.control("user.list")) as unknown as ListedUser[];
    } catch (err) {
      if (err instanceof RequestError && fromOldHub(err)) throw oldHub(err, "old_list", language);
      throw err;
    }
    ctx.emit(users, () =>
      users
        .map((u) =>
          [
            `lan:${visible(u.name)}`,
            u.admin ? result("administrator") : null,
            result("devices", { n: u.devices }),
            u.pairing_until === null
              ? null
              : result("code_unused", { time: localTime(u.pairing_until) }),
          ]
            .filter((x) => x !== null)
            .join("  "),
        )
        .join("\n"),
    );
    return EXIT.ok;
  },
};

export const hubUserRemove: Command = {
  name: "hub user remove",
  summary: "remove a person's account from your LAN hub, with its devices and its lines, for good",
  usage: "batolin hub user remove <name> [--passphrase-file <path>]",
  options: { "passphrase-file": { type: "string" } },
  chinese: true,
  async run(ctx, { values, positionals }) {
    const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
    const say = personWords(language);
    const result = personWords(out);
    if (positionals.length !== 1) throw new UsageError(say("one_account"));
    const name = accountName(positionals[0] as string, language);
    const file = values["passphrase-file"];
    const passphraseFile = typeof file === "string" ? file : undefined;
    const client = await ctx.connect();
    let submitted: Submitted;
    try {
      submitted = (await viaHub(
        ctx,
        client,
        "cloud.propose",
        {
          kind: "user.remove",
          params: { name },
        },
        language,
      )) as Submitted;
    } catch (err) {
      if (err instanceof RequestError && fromOldHub(err)) {
        throw oldHub(err, "old_remove", language);
      }
      const why = err instanceof RequestError ? hubSaid(err, name, language) : null;
      throw why === null
        ? err
        : new RequestError({ code: (err as RequestError).code, message: why });
    }
    if (!showable(submitted)) {
      throw new RequestError({
        code: "internal",
        message: confirmWords(language)("answer_not_shown"),
      });
    }
    const id = submitted.proposal_id;
    // Before the page, whose last line is the question.
    const too = await copyGoesToo(ctx, client, language);
    if (too !== null) ctx.stderr.write(`${too}\n`);
    let answer: Record<string, unknown> = {};
    let page: Record<string, unknown> = {};
    const ask = inTerminal(ctx) ? (q: string) => askInTerminal(ctx, q, language) : null;
    const done = await confirmHere(ctx, {
      ...{ command: "batolin hub user remove", submitted, kind: "user.remove" },
      ...{ passphraseFile, ask, language },
      onAnswer: (given, content) => {
        answer = given;
        page = (content["params"] ?? {}) as Record<string, unknown>;
      },
    });
    const removed = answer["removed"] as Parameters<typeof removedText>[1] | undefined;
    if (done === "confirmed" && removed !== undefined) {
      ctx.emit({ state: "removed", account: `lan:${name}`, ...removed }, () =>
        removedText(page, removed, out).map(visible).join("\n"),
      );
      return EXIT.ok;
    }
    if (done === "leave" || done === "left") {
      ctx.emit({ state: "submitted", proposal_id: id }, () => result("submitted", { id }));
      return EXIT.ok;
    }
    if (done === "confirmed" || done === "sent") {
      const message = say("lost_remove", { name });
      throw new RequestError({ code: "internal", message });
    }
    if (done === "failed") {
      const reason = String(answer["reason"]);
      throw new RequestError({
        code: "not_allowed",
        message: say("not_removed", {
          why: ours(
            Object.hasOwn(NOT_REMOVED, reason)
              ? say(NOT_REMOVED[reason] as WhyNot, { name })
              : whyFailed(reason, language),
          ),
        }),
      });
    }
    ctx.emit({ state: done, proposal_id: id }, () =>
      done === "rejected"
        ? result("account_rejected", { name: `lan:${name}` })
        : result("account_state", { name: `lan:${name}`, state: done }),
    );
    return EXIT.error;
  },
};

type WhyNot = "more_would_go" | "no_such_account" | "name_kept_now";
/** Why a removal that was confirmed was not carried out. */
const NOT_REMOVED: Record<string, WhyNot> = {
  lines_changed: "more_would_go",
  // Removed meanwhile, on another computer of the administrator's.
  not_found: "no_such_account",
  name_kept: "name_kept_now",
};
