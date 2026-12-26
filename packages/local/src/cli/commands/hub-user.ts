// `batolin hub user add <name>` and `batolin hub user ls` (4.13, 5.11 "人", decision 0053): the
// administrator adds a person's account to the LAN hub, confirmed here with this device's confirm
// key, and is given the pairing code to hand to them, once; and lists the accounts. Operators only.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { AdvisedError, RequestError } from "../../client.ts";
import { ownHub, shownAddress } from "../../cloud/own-hub.ts";
import { theRegistration } from "../../cloud/registrations.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { LAN_NAME } from "../../hub/lan/account-name.ts";
import type { ListedUser } from "../../hub/lan/pairing.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { askInTerminal, confirmHere, inTerminal, lanDevice } from "../confirming.ts";
import { viaHub } from "../hub-connection.ts";
import { personTime } from "../person-time.ts";
import { visible } from "../picker.ts";
import { type Submitted, showable } from "../proposal-wait.ts";
import { removedText } from "../user-remove-page.ts";
import type { Language } from "../words/catalogue.ts";
import { confirmWords } from "../words/confirm.ts";
import { expiresIn } from "./collaborators.ts";
import { fromOldHub, invitationAsked, listed, THEN_ASK_THEM, takenPrefix } from "./invites.ts";

/** The hub's address as another computer gives it; null when only this one's own is known. */
function addressOf(ctx: CommandContext): string | null {
  const home = prepareHome(resolveHome(ctx.env)).path;
  const { cloud } = theRegistration(home);
  if (cloud.kind !== "present") return null;
  const own = ownHub(home, cloud.file);
  if (own === null) return shownAddress(cloud.file.origin);
  // On the hub's own computer cloud.json has 127.0.0.1, which is nobody else's way to it.
  const { address } = own.file.listen;
  if (address === null || address === "127.0.0.1") return null;
  const host = address.includes(":") ? `[${address}]` : address;
  return shownAddress(`https://${host}:${own.file.port}`);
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

const NOTHING_DONE = "Nothing was done, and no account was added";

/**
 * `err`, and that nothing was done: its code, details and advice as they were. One that may have
 * gone out, its answer lost, is left as it is: what became of it is not known.
 */
function undone(err: RequestError): RequestError {
  if (err.code === "offline" && err.details["sent"] !== false) return err;
  const message = `${err.message.replace(/\.$/, "")}. ${NOTHING_DONE}`;
  return err instanceof AdvisedError
    ? new AdvisedError(err.code, message, err.advice)
    : new RequestError({ ...err.details, code: err.code, message });
}

/** What the hub of an earlier batolin cannot do (fromOldHub), and which computer to upgrade. */
const OLD_HUB_CANNOT = {
  "user.add": `the batolin on the hub's computer cannot add an account yet: upgrade it there. ${NOTHING_DONE}`,
  "user.reset":
    "the batolin on the hub's computer cannot give a reset code yet: upgrade it there. Nothing was done",
  "user.remove":
    "the batolin on the hub's computer cannot remove an account yet: upgrade it there. Nothing was removed",
  list: "the batolin on the hub's computer cannot list its accounts yet: upgrade it there",
} as const;
const oldHub = (err: RequestError, message: string) =>
  new RequestError({ code: err.code, message });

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
  },
): Promise<string | number> {
  const passphraseFile = typeof o.passphraseFile === "string" ? o.passphraseFile : undefined;
  // The code is shown to who confirms: not in a terminal, the passphrase file says who that is.
  if (!inTerminal(ctx) && passphraseFile === undefined) {
    throw new UsageError(
      "not in a terminal: the code is shown to who confirms, so give --passphrase-file",
    );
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
      "en",
    )) as Submitted;
  } catch (err) {
    if (!(err instanceof RequestError)) throw err;
    if (fromOldHub(err)) throw oldHub(err, OLD_HUB_CANNOT[o.kind]);
    throw o.refused === undefined ? err : o.refused(err);
  }
  if (!showable(submitted)) {
    throw new RequestError({ code: "internal", message: "cloud.propose gave no proposal id" });
  }
  let code: unknown;
  let reason: unknown;
  const done = await confirmHere(ctx, {
    command: o.command,
    submitted,
    kind: o.kind,
    passphraseFile,
    language: "en",
    ask: inTerminal(ctx) ? (q) => askInTerminal(ctx, q, "en") : null,
    onAnswer: (answer) => {
      code = answer[o.field];
      reason = answer["reason"];
    },
  });
  const id = submitted.proposal_id;
  if (done === "confirmed" && typeof code === "string") return visible(code);
  if (done === "leave") {
    ctx.emit({ state: "submitted", proposal_id: id }, () => `submitted: ${id}`);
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
  const nothing = o.invite !== undefined && done === "rejected" ? `. ${NOTHING_DONE}` : "";
  ctx.emit({ state: done, proposal_id: id }, () => `the account ${o.name}: ${done}${nothing}`);
  return EXIT.error;
}

/** `name`, when it can be an account's; else a usage error. */
function accountName(name: string): string {
  if (LAN_NAME.test(name)) return name;
  throw new UsageError(
    'an account\'s name is 1 to 32 of a-z, 0-9, ".", "_", "-", a letter or digit first',
  );
}

/** `batolin hub user reset <name>` without --local (5.11 "忘了口令"): a reset code for a person. */
export async function resetByAdministrator(
  ctx: CommandContext,
  given: string,
  passphraseFile: unknown,
): Promise<number> {
  const name = accountName(given);
  const code = await codeConfirmed(ctx, {
    ...{ command: "batolin hub user reset", kind: "user.reset", field: "reset_code" },
    ...{ name, passphraseFile },
    lost: `the account may have been reset, but its code did not arrive: batolin hub user reset ${name} gives a new one`,
  });
  if (typeof code === "number") return code;
  ctx.emit({ state: "reset", account: `lan:${name}`, reset_code: code }, () =>
    resetCodeText(name, code, "en"),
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
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes the account's name");
    const name = accountName(positionals[0] as string);
    if (ctx.line !== undefined) return addAndInvite(ctx, name, ctx.line, values);
    if (["prefix", "expires", "open", "wake"].some((o) => values[o] !== undefined)) {
      throw new UsageError(
        "--prefix, --expires, --open and --wake are about an invitation: they go with --line",
      );
    }
    const pair_code = await codeConfirmed(ctx, {
      ...{ command: "batolin hub user add", kind: "user.add", field: "pair_code" },
      ...{ name, passphraseFile: values["passphrase-file"] },
      lost: `the account may have been added, but its pairing code did not arrive: batolin hub user add ${name} gives a new one`,
    });
    if (typeof pair_code === "number") return pair_code;
    const address = addressOf(ctx);
    const still = await stillInvited(ctx, name);
    ctx.emit({ state: "added", account: `lan:${name}`, pair_code, address }, () =>
      [pairCodeText(name, pair_code, address, "en"), ...still].join("\n"),
    );
    return EXIT.ok;
  },
};

/** The invitations this account has to lines of one's own, made with a code before: still there. */
async function stillInvited(ctx: CommandContext, name: string): Promise<string[]> {
  try {
    const { sent } = await listed(await lanDevice(ctx, "batolin hub user add", "en", false));
    return sent
      .filter((i) => i.user === `lan:${name}`)
      .map(
        (i) =>
          `Their invitation to ${visible(i.line)} is still there, until ${personTime(i.expires / 1000)}.`,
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
  if (!isName(line)) throw new UsageError("--line is a line's name");
  const expires_in = expiresIn(values["expires"] as string | undefined);
  await lanDevice(ctx, "batolin hub user add", "en");
  const elsewhere = `this computer does not take part in ${line}: nothing was done. Run this on one that does, or: batolin device lines add ${line}`;
  const notYours = `${line} is not yours, so you cannot invite to it: nothing was done, and no account was added. Add the account alone (batolin hub user add ${name}); the line's owner invites them`;
  const refused = (message: string) => new RequestError({ code: "not_allowed", message });
  let view: unknown;
  try {
    const client = await ctx.connect();
    const r = await client.request("collaborator.list", { line }, { signal: ctx.signal });
    view = (r as { view?: unknown }).view;
  } catch (err) {
    if (err instanceof RequestError && err.code === "not_found") throw refused(elsewhere);
    throw err instanceof RequestError ? undone(err) : err;
  }
  if (view !== "owner") throw refused(notYours);
  const { prefix, open } = await invitationAsked(ctx, line, name, values);
  const invite = { line, prefix, expires_in, ...(open === null ? {} : { open }) };
  const none = (why: string) => `${why}. ${NOTHING_DONE}`;
  const pair_code = await codeConfirmed(ctx, {
    ...{ command: "batolin hub user add", kind: "user.add", field: "pair_code" },
    ...{ name, invite, passphraseFile: values["passphrase-file"] },
    lost: `the account may have been added, and invited to ${line}, but its pairing code did not arrive: batolin hub user add ${name} gives a new one`,
    failed: (reason) =>
      none(reason === "name_taken" ? takenPrefix(prefix, line) : `not done (${visible(reason)})`),
    refused: (err) => {
      // Never again without the invitation: the account would be there and the invitation not.
      if (err.code === "bad_request" && /unknown params: invite/.test(err.message)) {
        return refused(
          none("the batolin on the hub's computer cannot do both at once: upgrade it there"),
        );
      }
      if (err.code === "not_joined") return refused(elsewhere);
      return err.code === "name_taken" ? refused(none(takenPrefix(prefix, line))) : undone(err);
    },
  });
  if (typeof pair_code === "number") return pair_code;
  const address = addressOf(ctx);
  const until = personTime(Date.now() / 1000 + expires_in);
  ctx.emit({ state: "added", account: `lan:${name}`, pair_code, address, invited: line }, () =>
    [
      pairCodeText(name, pair_code, address, "en"),
      `They are invited to ${line}, too: once they have joined with this code, the same command asks them whether they accept, until ${until}.`,
      ...(open === null ? [] : [THEN_ASK_THEM]),
    ].join("\n"),
  );
  return EXIT.ok;
}

export const hubUserLs: Command = {
  name: "hub user ls",
  summary: "list the LAN hub's accounts (its administrator)",
  usage: "batolin hub user ls",
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const d = await lanDevice(ctx, "batolin hub user ls", "en", false);
    let users: ListedUser[];
    try {
      users = (await d.control("user.list")) as unknown as ListedUser[];
    } catch (err) {
      if (err instanceof RequestError && fromOldHub(err)) throw oldHub(err, OLD_HUB_CANNOT.list);
      throw err;
    }
    ctx.emit(users, () =>
      users
        .map((u) =>
          [
            `lan:${visible(u.name)}`,
            u.admin ? "administrator" : null,
            `${u.devices} ${u.devices === 1 ? "device" : "devices"}`,
            u.pairing_until === null
              ? null
              : `pairing code not used yet, until ${new Date(u.pairing_until).toISOString()}`,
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
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes the account's name");
    const name = accountName(positionals[0] as string);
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
        "en",
      )) as Submitted;
    } catch (err) {
      if (err instanceof RequestError && fromOldHub(err)) {
        throw oldHub(err, OLD_HUB_CANNOT["user.remove"]);
      }
      throw err;
    }
    if (!showable(submitted)) {
      throw new RequestError({ code: "internal", message: "cloud.propose gave no proposal id" });
    }
    const id = submitted.proposal_id;
    let answer: Record<string, unknown> = {};
    let page: Record<string, unknown> = {};
    const ask = inTerminal(ctx) ? (q: string) => askInTerminal(ctx, q, "en") : null;
    const done = await confirmHere(ctx, {
      ...{ command: "batolin hub user remove", submitted, kind: "user.remove" },
      ...{ passphraseFile, ask, language: "en" },
      onAnswer: (given, content) => {
        answer = given;
        page = (content["params"] ?? {}) as Record<string, unknown>;
      },
    });
    const removed = answer["removed"] as Parameters<typeof removedText>[1] | undefined;
    if (done === "confirmed" && removed !== undefined) {
      ctx.emit({ state: "removed", account: `lan:${name}`, ...removed }, () =>
        removedText(page, removed).map(visible).join("\n"),
      );
      return EXIT.ok;
    }
    if (done === "leave" || done === "left") {
      ctx.emit({ state: "submitted", proposal_id: id }, () => `submitted: ${id}`);
      return EXIT.ok;
    }
    if (done === "confirmed" || done === "sent") {
      const message = `the account lan:${name} may be removed, but the hub's answer did not arrive: batolin hub user ls shows whether it is there still`;
      throw new RequestError({ code: "internal", message });
    }
    if (done === "failed") {
      const reason = String(answer["reason"]);
      throw new RequestError({
        code: "not_allowed",
        message: `nothing was removed: ${NOT_REMOVED[reason]?.(name) ?? visible(reason)}`,
      });
    }
    ctx.emit({ state: done, proposal_id: id }, () => `the account lan:${name}: ${done}`);
    return EXIT.error;
  },
};

/** Why a removal that was confirmed was not carried out. */
const NOT_REMOVED: Record<string, (name: string) => string> = {
  lines_changed: (name) =>
    `more of what is other people's would go with lan:${name} than the page showed. Run it again to see it`,
  // Removed meanwhile, on another computer of the administrator's.
  not_found: (name) => `there is no account lan:${name} on this hub any more`,
  name_kept: (name) =>
    `the name "${name}" can no longer be given to an account again, which the page did not say. Run it again to see it`,
};
