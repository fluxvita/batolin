// The invitations of a LAN hub (4.13, 5.11 "邀请", decision 0053): `invite create --to`, `invite
// revoke`, `invite ls`, `invite accept`, `invite decline` and `invite open`. To an account of the hub's, confirmed
// here with this device's confirm key; no link, and nothing to hand over. Operators only. On a
// public deployment `invite create` is the one in collaborators.ts.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { AbortedError, type Client, RequestError } from "../../client.ts";
import {
  receivedInvites,
  type WaitingInvite,
  type WaitingOpening,
} from "../../cloud/waiting-invites.ts";
import { checkCode } from "../../hub/device/register.ts";
import { LAN_NAME } from "../../hub/lan/account-name.ts";
import { table } from "../../render.ts";
import { readLine, terminalOf, yesNoIn } from "../asking.ts";
import { prefixOf } from "../colleague-text.ts";
import { comingAlong, withoutPrefix } from "../coming-along.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { confirmPage } from "../confirm-page.ts";
import {
  askInTerminal,
  confirmHere,
  decideWith,
  inTerminal,
  type LanDevice,
  lanDevice,
  pendingContent,
} from "../confirming.ts";
import { viaHub } from "../hub-connection.ts";
import { Steps } from "../look.ts";
import { noClaudeCode, noSeatThere } from "../next-step.ts";
import { namesOpened, namesToOpen, waitingOpeningLine } from "../opened.ts";
import { personTime } from "../person-time.ts";
import { visible } from "../picker.ts";
import { DoneByAnother, type Submitted, showable, waitForProposal } from "../proposal-wait.ts";
import { CONFIRM_HANG, lineBreaks, note } from "../window-lines.ts";
import { inARow, type Language, ours } from "../words/catalogue.ts";
import { confirmWords, whyFailed } from "../words/confirm.ts";
import { invitedWords } from "../words/invited.ts";
import { nextWords } from "../words/next-step.ts";
import { personWords } from "../words/person.ts";
import { admissionLines, admissions } from "./invite-new.ts";

/** What a hub of an earlier batolin answers: it knows neither the kinds nor the operations. */
export const fromOldHub = (e: RequestError) =>
  e.code === "unknown_op" || (e.code === "not_allowed" && /this kind of proposal/.test(e.message));

/** `ask`'s answer; a refusal said in this command's words when `words` has them. */
async function hubSays<T>(
  ask: Promise<T>,
  language: Language,
  words: Partial<Record<string, string>> = {},
): Promise<T> {
  try {
    return await ask;
  } catch (err) {
    if (!(err instanceof RequestError)) throw err;
    const message = fromOldHub(err) ? personWords(language)("old_invites") : words[err.code];
    if (message === undefined) throw err;
    throw new RequestError({ code: err.code, message });
  }
}

function lineArg(positionals: readonly string[], language: Language): string {
  const [line] = positionals;
  if (positionals.length !== 1 || line === undefined || !isName(line)) {
    throw new UsageError(personWords(language)("one_line"));
  }
  return line;
}

/** --to: an account's name on this hub. */
function accountOf(to: unknown, language: Language): string {
  if (typeof to === "string" && LAN_NAME.test(to)) return to;
  throw new UsageError(personWords(language)("to_required"));
}

/**
 * Submits a proposal and confirms it here, where this command may; the exit code. `failed`: the
 * words for a reason the hub gives when it could not be carried out.
 */
export async function proposeHere(
  ctx: CommandContext,
  o: {
    command: string;
    kind: string;
    submitted: Submitted;
    passphraseFile: unknown;
    /** Said once it is confirmed; of the page that was, when it depends on what was on it. */
    done: string | ((content: Record<string, unknown>) => string | Promise<string>);
    what: "the_invitation" | "taking_back" | "accepting" | "opening" | "taking_off" | "leaving";
    failed?: Partial<Record<string, string>>;
  },
): Promise<number> {
  const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
  const [say, result] = [personWords(language), personWords(out)];
  if (!showable(o.submitted)) {
    throw new RequestError({
      code: "internal",
      message: confirmWords(language)("answer_not_shown"),
    });
  }
  const id = o.submitted.proposal_id;
  let reason: unknown;
  let page: Record<string, unknown> = {};
  const state = await confirmHere(ctx, {
    command: o.command,
    submitted: o.submitted,
    kind: o.kind,
    passphraseFile: typeof o.passphraseFile === "string" ? o.passphraseFile : undefined,
    language,
    ask: inTerminal(ctx) ? (q) => askInTerminal(ctx, q, language) : null,
    onAnswer: (answer, content) => {
      reason = answer["reason"];
      page = content;
    },
  });
  if (state === "sent") {
    const what = say(o.what);
    const { bind, line } = (page["params"] ?? {}) as { bind?: unknown; line?: unknown };
    const wait = {
      ...{ what, unchanged: say("what_unchanged", { what: ours(what) }), ms: 0, language },
      ...{ kind: o.kind, who: typeof bind === "string" ? bind : undefined },
      line: typeof line === "string" ? line : undefined,
    };
    await waitForProposal(ctx, await ctx.connect(), id, wait);
  } else if (state === "failed") {
    const said = o.failed?.[String(reason)];
    throw new RequestError({
      code: "not_allowed",
      message:
        said ??
        say("what_failed", { what: ours(say(o.what)), why: ours(whyFailed(reason, language)) }),
      reason: String(reason),
    });
  } else if (state === "rejected") {
    ctx.emit({ state, proposal_id: id }, () =>
      result("what_rejected", { what: ours(result(o.what)) }),
    );
    return EXIT.error;
  } else if (state !== "confirmed") {
    // Left as it is: said already, with how to confirm it.
    ctx.emit({ state: "submitted", proposal_id: id }, () => result("submitted", { id }));
    return EXIT.ok;
  }
  const done = ctx.json ? "" : typeof o.done === "string" ? o.done : await o.done(page);
  ctx.emit({ state: "confirmed", proposal_id: id }, () => done);
  return EXIT.ok;
}

/** What an invitation is asked for with, but whom and until when: --prefix, --open and --wake. */
export async function invitationAsked(
  ctx: CommandContext,
  line: string,
  name: string,
  values: Record<string, unknown>,
  language: Language,
): Promise<{ client: Client; prefix: string; open: Opened | null }> {
  const say = personWords(language);
  const given = (values["open"] ?? []) as string[];
  if (values["wake"] === true && given.length === 0) {
    throw new UsageError(say("wake_with_open"));
  }
  const names = namesToOpen(given);
  if (names === null) {
    throw new UsageError(say("open_form"));
  }
  const prefix = values["prefix"] ?? prefixOf(name);
  if (!isName(prefix)) {
    throw new UsageError(say("prefix_form"));
  }
  // On that line, whichever is the current one: whose seats are asked about.
  const client = await ctx.connect({ line });
  const open =
    names.length > 0
      ? { match: names, wake: values["wake"] === true }
      : inTerminal(ctx) && values["passphrase-file"] === undefined
        ? await askedToOpen(ctx, client, line, name, prefix, language)
        : null;
  return { client, prefix, open };
}

interface Opened {
  match: (string | { prefix: string })[];
  wake: boolean;
}

/** `invite create` on a LAN hub; its --expires in seconds. */
export async function inviteOnLan(
  ctx: CommandContext,
  line: string,
  values: Record<string, unknown>,
  expires_in: number,
): Promise<number> {
  const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
  const [say, result] = [personWords(language), personWords(out)];
  if (values["bind"] !== undefined) throw new UsageError(say("to_not_bind"));
  const name = accountOf(values["to"], language);
  const { client, prefix, open } = await invitationAsked(ctx, line, name, values, language);
  const params = {
    ...{ line, prefix, bind: `lan:${name}`, expires_in },
    ...(open === null ? {} : { open }),
  };
  const submitted = await hubSays(
    viaHub(ctx, client, "cloud.propose", { kind: "invite.create", params }, language),
    language,
    { not_found: say("no_account", { name }) },
  );
  return proposeHere(ctx, {
    command: "batolin invite create",
    kind: "invite.create",
    submitted: submitted as Submitted,
    passphraseFile: values["passphrase-file"],
    what: "the_invitation",
    done: (content) => {
      const waits = open !== null && !hasDevices(content);
      return [
        result("invited", { name, line }),
        open === null
          ? result("told_shut")
          : waits
            ? result("told_then_ask")
            : result("told_open", { seats: namesOpened(open.match, out) }),
      ].join("\n");
    },
    failed: {
      name_taken: say("prefix_taken", { prefix, line }),
      invite_invalid: say("not_invited", { name, line }),
      not_allowed: say("already_there", { name, line }),
    },
  });
}

export const inviteRevoke: Command = {
  name: "invite revoke",
  summary: "take back an invitation that was not accepted yet (LAN hub)",
  usage: "batolin invite revoke <line> --to <name> [--passphrase-file <file>]",
  options: { to: { type: "string" }, "passphrase-file": { type: "string" } },
  chinese: true,
  async run(ctx, { values, positionals }) {
    const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
    const [say, result] = [personWords(language), personWords(out)];
    const line = lineArg(positionals, language);
    const name = accountOf(values["to"], language);
    await lanDevice(ctx, "batolin invite revoke", language);
    const client = await ctx.connect();
    const params = { line, user: `lan:${name}` };
    const submitted = await hubSays(
      viaHub(ctx, client, "cloud.propose", { kind: "invite.revoke", params }, language),
      language,
      { not_found: say("none_to_take_back", { name, line }) },
    );
    return proposeHere(ctx, {
      command: "batolin invite revoke",
      kind: "invite.revoke",
      submitted: submitted as Submitted,
      passphraseFile: values["passphrase-file"],
      what: "taking_back",
      done: result("taken_back", { name, line }),
      failed: { invite_invalid: say("not_taken_back", { name, line }) },
    });
  },
};

interface Sent {
  line: string;
  user: string;
  prefix: string;
  expires: number;
}

interface Listed {
  sent: Sent[];
  received: WaitingInvite[];
  opening: WaitingOpening[];
}

export async function listed(d: LanDevice, language: Language): Promise<Listed> {
  const r = (await hubSays(d.control("invite.list"), language)) as Partial<
    Record<keyof Listed, unknown>
  >;
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  return { sent: list(r.sent), received: receivedInvites(r.received), opening: list(r.opening) };
}

export const inviteLs: Command = {
  name: "invite ls",
  summary: "list the invitations you made and those to you (LAN hub)",
  usage: "batolin invite ls",
  chinese: true,
  async run(ctx, { positionals }) {
    const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
    const say = personWords(out);
    if (positionals.length > 0) throw new UsageError(personWords(language)("no_arguments"));
    const device = await lanDevice(ctx, "batolin invite ls", language, false);
    const all = await listed(device, language);
    const rows = (who: string, of: (Sent | WaitingInvite)[]) =>
      table(
        [say("h_line"), who, say("h_names"), say("h_until")],
        of.map((i) => [
          visible(i.line),
          visible("user" in i ? i.user : i.inviter),
          `${visible(i.prefix)}…`,
          personTime(i.expires / 1000),
        ]),
      );
    const invited = await admissions(device);
    ctx.emit({ ...all, ...(invited === null ? {} : { invited }) }, () =>
      [
        ...(all.received.length === 0
          ? [say("none_to_you")]
          : [say("to_you"), rows(say("h_from"), all.received)]),
        ...(all.sent.length === 0
          ? [say("none_by_you")]
          : [say("by_you"), rows(say("h_to"), all.sent)]),
        ...all.opening.map((o) => waitingOpeningLine(o, out)),
        ...admissionLines(invited ?? [], out),
      ].join("\n"),
    );
    return EXIT.ok;
  },
};

export const inviteAccept: Command = {
  name: "invite accept",
  summary: "accept an invitation to a line, with this computer (LAN hub)",
  usage: "batolin invite accept <line> [--passphrase-file <file>]",
  options: { "passphrase-file": { type: "string" } },
  chinese: true,
  async run(ctx, { values, positionals }) {
    const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
    const line = lineArg(positionals, language);
    const d = await lanDevice(ctx, "batolin invite accept", language);
    // For what is said once it is done: whose it is, and which names.
    const invite = (await listed(d, language)).received.find((i) => i.line === line);
    if (invite === undefined)
      throw new RequestError({
        code: "not_found",
        message: invitedWords(language)("none", { line }),
      });
    const { submitted, joins } = await askedToAccept(ctx, line, language);
    return proposeHere(ctx, {
      command: "batolin invite accept",
      kind: "invite.accept",
      submitted,
      passphraseFile: values["passphrase-file"],
      what: "accepting",
      done: joins
        ? (content) => takesPart(ctx, d, invite, content, out)
        : await doesNot(ctx, invite, out),
      failed: notAccepted(invite, language),
    });
  },
};

/** The proposal to accept, with this computer; without it when it has a line of that name. */
async function askedToAccept(
  ctx: CommandContext,
  line: string,
  language: Language,
): Promise<{ submitted: Submitted; joins: boolean }> {
  const client = await ctx.connect();
  const ask = async (join: boolean) => ({
    submitted: (await hubSays(
      viaHub(
        ctx,
        client,
        "cloud.propose",
        { kind: "invite.accept", params: { line, join } },
        language,
      ),
      language,
      { not_found: invitedWords(language)("none", { line }) },
    )) as Submitted,
    joins: join,
  });
  try {
    return await ask(true);
  } catch (err) {
    // A line of that name here: the person takes part, this computer does not.
    if (!(err instanceof RequestError) || err.details["line_here"] !== true) throw err;
    return ask(false);
  }
}

const notAccepted = (i: WaitingInvite, language: Language): Partial<Record<string, string>> => {
  const say = invitedWords(language);
  return {
    rules_changed: say("rules_changed", { line: i.line, who: visible(i.inviter) }),
    invite_invalid: say("gone", { line: i.line }),
  };
};

/** An account of a LAN hub as it is spoken of between people. */
export const accountName = (user: string): string => visible(user.replace(/^lan:/, ""));

/** Who invited whoever just joined, and the lines of theirs this computer takes part in now. */
export interface Asked {
  inviters: string[];
  joined: { line: string; prefix: string; inviter: string }[];
}

/**
 * The invitations of whoever has just joined with a pairing code (5.11 "一次做完"): each shown as the
 * hub has it and asked about by itself, none accepted unless they say so; confirmed with the
 * passphrase they set a moment ago in this command, which is kept nowhere but here. Whatever goes
 * wrong, this computer has joined: said, with the command for later, and never thrown.
 */
export async function askAboutInvites(
  ctx: CommandContext,
  passphrase: string,
  o: { terminal: boolean; language: Language },
): Promise<Asked> {
  const { language } = o;
  const say = invitedWords(language);
  const asked: Asked = { inviters: [], joined: [] };
  const broken = await lineBreaks(ctx, "stderr");
  const write = (text: string) => ctx.stderr.write(`${broken(text)}\n`);
  let d: LanDevice;
  let received: WaitingInvite[];
  try {
    d = await lanDevice(ctx, "batolin device join", language);
    received = (await listed(d, language)).received;
  } catch {
    write(say("not_read"));
    return asked;
  }
  if (received.length === 0) return asked;
  asked.inviters = [...new Set(received.map((i) => i.inviter))];
  const of = (i: WaitingInvite) => ({ line: i.line, time: personTime(i.expires / 1000) });
  if (!o.terminal) {
    for (const i of received) write(say("nobody_to_ask", { ...of(i), who: visible(i.inviter) }));
    return asked;
  }
  write(received.length === 1 ? say("one") : say("several", { count: String(received.length) }));
  for (const [n, i] of received.entries()) {
    try {
      const { submitted, joins } = await askedToAccept(ctx, i.line, language);
      const id = submitted.proposal_id;
      const content = await pendingContent(d.control, id, "confirm", language, "invite.accept");
      await note(ctx, confirmPage(content, language).join("\n"), CONFIRM_HANG);
      const yes = await yesNoIn(language)(ctx, say("accept"));
      const kind = yes ? "confirm" : "reject";
      const answer = await decideWith(d, id, content, kind, passphrase, language);
      if (!yes) write(say("left", of(i)));
      else if (answer["state"] === "confirmed") {
        // What is left to be done is said at the end, once (checkCodeLines).
        if (joins) asked.joined.push(i);
        write(joins ? say("joined", { line: i.line }) : await doesNot(ctx, i, language));
      } else {
        const reason = String(answer["reason"]);
        throw new Error(
          notAccepted(i, language)[reason] ??
            say("not_accepted", { why: ours(whyFailed(reason, language)) }),
        );
      }
    } catch (err) {
      if (err instanceof AbortedError || ctx.signal.aborted) {
        for (const rest of received.slice(n)) write(say("interrupted", { line: rest.line }));
        return asked;
      }
      // Accepted already, here or on another computer: it says what there is to do.
      const { reason } = err instanceof RequestError ? err.details : { reason: null };
      if (err instanceof DoneByAnother || reason === "superseded") {
        write((err as Error).message);
        continue;
      }
      write(`${(err as Error).message}\n${say("again", { line: i.line })}`);
    }
  }
  return asked;
}

/** Accepted, with this computer: what is left, and first of all the check when one is waited for. */
export async function takesPart(
  ctx: CommandContext,
  d: Pick<LanDevice, "deviceId">,
  i: WaitingInvite,
  content: Record<string, unknown>,
  language: Language,
): Promise<string> {
  const say = nextWords(language);
  const { open } = (content["params"] ?? {}) as { open?: { at_once?: unknown } | null };
  const given = { line: i.line, prefix: visible(i.prefix) };
  const any = await noClaudeCode(ctx.connect(), ctx.signal);
  if (open != null && open.at_once !== true) {
    const first = { ...given, user: accountName(i.inviter), code: checkCode(d.deviceId) };
    return any ? say("check_first_any", first) : say("check_first", first);
  }
  return [
    any ? say("one_left_any", given) : say("one_left", given),
    invitedWords(language)("to_start", given),
  ].join("\n");
}

/** With the seats that will not go along when it does: their names are not the person's there. */
async function doesNot(ctx: CommandContext, i: WaitingInvite, language: Language): Promise<string> {
  const say = invitedWords(language);
  const stay = withoutPrefix(await comingAlong(ctx, i.line), i.prefix, language);
  return [
    say("not_here", { line: i.line, user: visible(i.inviter) }),
    ...(stay === null ? [] : [say("later_not", { line: i.line, ...stay })]),
  ].join("\n");
}

/** This person's seats on a line, without those whose names begin as a collaborator's do. */
export async function ownSeats(
  ctx: CommandContext,
  client: Pick<Client, "request">,
  line: string,
  prefix: string,
): Promise<string[]> {
  const states = (await client.request("status.get", {}, { signal: ctx.signal })) as {
    line?: unknown;
    seat?: unknown;
  }[];
  const { collaborators } = (await client.request(
    "collaborator.list",
    { line },
    { signal: ctx.signal },
  )) as { collaborators: { prefix: string }[] };
  const theirs = [prefix, ...collaborators.map((c) => c.prefix)];
  const seats = states
    // A source has its name there too, and no `instance`; a seat has the key, null or not (4.14).
    .filter((s) => s.line === line && isName(s.seat) && "instance" in s)
    .map((s) => s.seat as string)
    .filter((s) => !theirs.some((p) => s.startsWith(p)));
  return [...new Set(seats)].sort();
}

/**
 * What an invitation opens, asked of a person at a terminal (4.13): none of their seats by default,
 * and not to wake. Null: nothing. Their seats on the line, without the names of collaborators'.
 */
export async function askedToOpen(
  ctx: CommandContext,
  client: Pick<Client, "request">,
  line: string,
  name: string,
  prefix: string,
  language: Language,
): Promise<{ match: (string | { prefix: string })[]; wake: boolean } | null> {
  const say = personWords(language);
  const mine = await ownSeats(ctx, client, line, prefix);
  if (mine.length === 0) return null;
  const title = say("which_open", { line, name });
  const term = terminalOf(ctx);
  // A terminal no list can be drawn on: typed.
  if (typeof term.input.setRawMode !== "function") {
    await note(ctx, say("which_note"));
    const typed = await readLine(
      ctx,
      say("which_typed", { question: ours(title), seats: inARow(mine, language) }),
    );
    const given = (typed ?? "").split(/[\s,]+/).filter((x) => x !== "");
    const match = namesToOpen(given);
    if (match === null || match.some((m) => typeof m === "string" && !mine.includes(m))) {
      throw new UsageError(say("your_seats", { line, seats: inARow(mine, language) }));
    }
    return match.length === 0 ? null : { match, wake: await wakes(ctx, language) };
  }
  const choices = mine.map((label) => ({ label, selected: false }));
  const { ending } = await new Steps(term, ctx.env, language).some(
    { title, before: [say("which_note")], after: [say("open_later")] },
    choices,
    { none: say("open_none") },
  );
  if (ending !== "done") throw new AbortedError("the question", ctx.signal.reason);
  const match = choices.filter((c) => c.selected).map((c) => c.label);
  return match.length === 0 ? null : { match, wake: await wakes(ctx, language) };
}

const wakes = (ctx: CommandContext, language: Language) => {
  const say = personWords(language);
  return yesNoIn(language)(ctx, say("open_wake"), false, [say("wake_note")]);
};

/** Whether the invitation's page had a computer of theirs on it: else it waits for the owner. */
const hasDevices = (content: Record<string, unknown>) => {
  const { devices } = (content["params"] ?? {}) as { devices?: unknown };
  return Array.isArray(devices) && devices.length > 0;
};

export const inviteOpen: Command = {
  name: "invite open",
  summary: "confirm whose computer it is, and open what the invitation said (LAN hub)",
  usage: "batolin invite open <line> --to <name> [--passphrase-file <file>]",
  options: { to: { type: "string" }, "passphrase-file": { type: "string" } },
  chinese: true,
  async run(ctx, { values, positionals }) {
    const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
    const [say, result] = [personWords(language), personWords(out)];
    const line = lineArg(positionals, language);
    const name = accountOf(values["to"], language);
    await lanDevice(ctx, "batolin invite open", language);
    const client = await ctx.connect();
    const params = { line, user: `lan:${name}` };
    const nothing = say("none_to_open", { name, line });
    const submitted = await hubSays(
      viaHub(ctx, client, "cloud.propose", { kind: "invite.open", params }, language),
      language,
      { not_found: nothing },
    );
    return proposeHere(ctx, {
      command: "batolin invite open",
      kind: "invite.open",
      submitted: submitted as Submitted,
      passphraseFile: values["passphrase-file"],
      what: "opening",
      done: async (content) => {
        const { open } = (content["params"] ?? {}) as { open?: { match?: unknown } };
        return [
          result("opened", { seats: namesOpened(open?.match, out), name, line }),
          ...(await noSeatThere(ctx.connect({ line }), line, `lan:${name}`, ctx.signal, out)),
        ].join("\n");
      },
      failed: {
        invite_invalid: nothing,
        devices_changed: say("another_computer", { name }),
        rules_changed: say("rules_moved", { line }),
      },
    });
  },
};

export const inviteDecline: Command = {
  name: "invite decline",
  summary: "turn down an invitation to a line (LAN hub)",
  usage: "batolin invite decline <line>",
  chinese: true,
  async run(ctx, { positionals }) {
    const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
    const result = personWords(out);
    const line = lineArg(positionals, language);
    const d = await lanDevice(ctx, "batolin invite decline", language, false);
    const invite = (await listed(d, language)).received.find((i) => i.line === line);
    if (invite === undefined)
      throw new RequestError({
        code: "not_found",
        message: invitedWords(language)("none", { line }),
      });
    await hubSays(d.control("invite.decline", { line }), language, {
      not_found: invitedWords(language)("none", { line }),
    });
    ctx.emit({ line, declined: true }, () =>
      result("declined", { line, who: visible(invite.inviter) }),
    );
    return EXIT.ok;
  },
};
