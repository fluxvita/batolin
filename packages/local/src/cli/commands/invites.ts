// The invitations of a LAN hub (4.13, 5.11 "邀请", decision 0053): `invite create --to`, `invite
// revoke`, `invite ls`, `invite accept`, `invite decline` and `invite open`. To an account of the hub's, confirmed
// here with this device's confirm key; no link, and nothing to hand over. Operators only. On a
// public deployment `invite create` is the one in collaborators.ts.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { AbortedError, type Client, RequestError } from "../../client.ts";
import type { WaitingInvite, WaitingOpening } from "../../cloud/waiting-invites.ts";
import { LAN_NAME } from "../../hub/lan/account-name.ts";
import { table } from "../../render.ts";
import { readLine, terminalOf, yesNo } from "../asking.ts";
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
import { namesOpened, namesToOpen, waitingOpeningLine } from "../opened.ts";
import { personTime } from "../person-time.ts";
import { visible } from "../picker.ts";
import { type Submitted, showable, waitForProposal } from "../proposal-wait.ts";

const OLD_HUB = "the batolin on the hub's computer does not take invitations yet: upgrade it there";

/** What a hub of an earlier batolin answers: it knows neither the kinds nor the operations. */
export const fromOldHub = (e: RequestError) =>
  e.code === "unknown_op" || (e.code === "not_allowed" && /this kind of proposal/.test(e.message));

/** `ask`'s answer; a refusal said in this command's words when `words` has them. */
async function hubSays<T>(
  ask: Promise<T>,
  words: Partial<Record<string, string>> = {},
): Promise<T> {
  try {
    return await ask;
  } catch (err) {
    if (!(err instanceof RequestError)) throw err;
    const message = fromOldHub(err) ? OLD_HUB : words[err.code];
    if (message === undefined) throw err;
    throw new RequestError({ code: err.code, message });
  }
}

function lineArg(positionals: readonly string[]): string {
  const [line] = positionals;
  if (positionals.length !== 1 || line === undefined || !isName(line)) {
    throw new UsageError("takes one line");
  }
  return line;
}

/** --to: an account's name on this hub. */
function accountOf(to: unknown): string {
  if (typeof to === "string" && LAN_NAME.test(to)) return to;
  throw new UsageError("--to is required: the name of the person's account on this LAN hub");
}

/**
 * Submits a proposal and confirms it here, where this command may; the exit code. `failed`: the
 * words for a reason the hub gives when it could not be carried out.
 */
async function proposeHere(
  ctx: CommandContext,
  o: {
    command: string;
    kind: string;
    submitted: Submitted;
    passphraseFile: unknown;
    /** Said once it is confirmed; of the page that was, when it depends on what was on it. */
    done: string | ((content: Record<string, unknown>) => string);
    what: string;
    failed?: Partial<Record<string, string>>;
  },
): Promise<number> {
  if (!showable(o.submitted)) {
    throw new RequestError({ code: "internal", message: "cloud.propose gave no proposal id" });
  }
  const id = o.submitted.proposal_id;
  let reason: unknown;
  let page: Record<string, unknown> = {};
  const state = await confirmHere(ctx, {
    command: o.command,
    submitted: o.submitted,
    kind: o.kind,
    passphraseFile: typeof o.passphraseFile === "string" ? o.passphraseFile : undefined,
    ask: inTerminal(ctx) ? (q) => askInTerminal(ctx, q) : null,
    onAnswer: (answer, content) => {
      reason = answer["reason"];
      page = content;
    },
  });
  if (state === "sent") {
    const wait = { what: o.what, unchanged: `${o.what} is not done`, ms: 0 };
    await waitForProposal(ctx, await ctx.connect(), id, wait);
  } else if (state === "failed") {
    const said = o.failed?.[String(reason)];
    throw new RequestError({
      code: "not_allowed",
      message: said ?? `${o.what}: not done (${visible(String(reason))})`,
    });
  } else if (state === "rejected") {
    ctx.emit({ state, proposal_id: id }, () => `${o.what}: rejected`);
    return EXIT.error;
  } else if (state !== "confirmed") {
    // Left as it is: said already, with how to confirm it.
    ctx.emit({ state: "submitted", proposal_id: id }, () => `submitted: ${id}`);
    return EXIT.ok;
  }
  ctx.emit({ state: "confirmed", proposal_id: id }, () =>
    typeof o.done === "string" ? o.done : o.done(page),
  );
  return EXIT.ok;
}

/** What an invitation is asked for with, but whom and until when: --prefix, --open and --wake. */
export async function invitationAsked(
  ctx: CommandContext,
  line: string,
  name: string,
  values: Record<string, unknown>,
): Promise<{ client: Client; prefix: string; open: Opened | null }> {
  const given = (values["open"] ?? []) as string[];
  if (values["wake"] === true && given.length === 0) {
    throw new UsageError("--wake goes with --open");
  }
  const names = namesToOpen(given);
  if (names === null) {
    throw new UsageError("--open is a seat of yours, or the beginning of some and *: api, 'qa-*'");
  }
  const prefix = values["prefix"] ?? `${name.replaceAll(".", "-")}-`;
  if (!isName(prefix)) {
    throw new UsageError("--prefix is what their seats' names begin with ([a-z0-9_-]+)");
  }
  // On that line, whichever is the current one: whose seats are asked about.
  const client = await ctx.connect({ line });
  const open =
    names.length > 0
      ? { match: names, wake: values["wake"] === true }
      : inTerminal(ctx) && values["passphrase-file"] === undefined
        ? await askedToOpen(ctx, client, line, name, prefix)
        : null;
  return { client, prefix, open };
}

interface Opened {
  match: (string | { prefix: string })[];
  wake: boolean;
}

/** Said once it is made, when what was chosen waits for the owner. */
export const THEN_ASK_THEM =
  "You are told when they do. Then ask them whether that computer is theirs, and confirm it: until you have, no message passes.";

export const takenPrefix = (prefix: string, line: string) =>
  `names that begin with "${prefix}" are taken on ${line}: give another with --prefix`;

/** `invite create` on a LAN hub; its --expires in seconds. */
export async function inviteOnLan(
  ctx: CommandContext,
  line: string,
  values: Record<string, unknown>,
  expires_in: number,
): Promise<number> {
  if (values["bind"] !== undefined) {
    throw new UsageError("on a LAN hub, --to <name> says who it is for, not --bind");
  }
  const name = accountOf(values["to"]);
  const { client, prefix, open } = await invitationAsked(ctx, line, name, values);
  const params = {
    ...{ line, prefix, bind: `lan:${name}`, expires_in },
    ...(open === null ? {} : { open }),
  };
  const submitted = await hubSays(
    viaHub(ctx, client, "cloud.propose", { kind: "invite.create", params }),
    {
      not_found: `there is no account lan:${name} on this hub: its administrator adds it first (batolin hub user add ${name})`,
    },
  );
  return proposeHere(ctx, {
    command: "batolin invite create",
    kind: "invite.create",
    submitted: submitted as Submitted,
    passphraseFile: values["passphrase-file"],
    what: "the invitation",
    done: (content) => {
      const waits = open !== null && !hasDevices(content);
      return [
        `invited lan:${name} to ${line}. They see it on their computers, and accept it with: batolin invite accept ${line}`,
        open === null
          ? "You are told when they do. Their seats and yours cannot write to each other yet."
          : waits
            ? THEN_ASK_THEM
            : `Once they accept, your seats ${namesOpened(open.match)} and theirs can write to each other. You are told when they do.`,
      ].join("\n");
    },
    failed: {
      name_taken: takenPrefix(prefix, line),
      invite_invalid: `not invited: what was asked of lan:${name} for ${line} changed since. batolin invite ls shows what there is`,
      not_allowed: `not invited: lan:${name} takes part in ${line} already`,
    },
  });
}

export const inviteRevoke: Command = {
  name: "invite revoke",
  summary: "take back an invitation that was not accepted yet (LAN hub)",
  usage: "batolin invite revoke <line> --to <name> [--passphrase-file <file>]",
  options: { to: { type: "string" }, "passphrase-file": { type: "string" } },
  async run(ctx, { values, positionals }) {
    const line = lineArg(positionals);
    const name = accountOf(values["to"]);
    await lanDevice(ctx, "batolin invite revoke");
    const client = await ctx.connect();
    const params = { line, user: `lan:${name}` };
    const submitted = await hubSays(
      viaHub(ctx, client, "cloud.propose", { kind: "invite.revoke", params }),
      {
        not_found: `lan:${name} has no invitation to ${line} to take back: batolin invite ls shows those there are`,
      },
    );
    return proposeHere(ctx, {
      command: "batolin invite revoke",
      kind: "invite.revoke",
      submitted: submitted as Submitted,
      passphraseFile: values["passphrase-file"],
      what: "taking the invitation back",
      done: `the invitation of lan:${name} to ${line} is taken back`,
      failed: {
        invite_invalid: `not taken back: that invitation of lan:${name} to ${line} is not the one there is now. batolin invite ls shows what there is`,
      },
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

export async function listed(d: LanDevice): Promise<Listed> {
  const r = (await hubSays(d.control("invite.list"))) as Partial<Record<keyof Listed, unknown>>;
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  return { sent: list(r.sent), received: list(r.received), opening: list(r.opening) };
}

export const inviteLs: Command = {
  name: "invite ls",
  summary: "list the invitations you made and those to you (LAN hub)",
  usage: "batolin invite ls",
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const all = await listed(await lanDevice(ctx, "batolin invite ls", false));
    const rows = (who: string, of: (Sent | WaitingInvite)[]) =>
      table(
        ["LINE", who, "NAMES", "UNTIL"],
        of.map((i) => [
          visible(i.line),
          visible("user" in i ? i.user : i.inviter),
          `${visible(i.prefix)}…`,
          personTime(i.expires / 1000),
        ]),
      );
    ctx.emit(all, () =>
      [
        ...(all.received.length === 0
          ? ["no invitation to you"]
          : ["to you:", rows("FROM", all.received)]),
        ...(all.sent.length === 0 ? ["none made by you"] : ["made by you:", rows("TO", all.sent)]),
        ...all.opening.map(waitingOpeningLine),
      ].join("\n"),
    );
    return EXIT.ok;
  },
};

const noneFor = (line: string) =>
  `there is no invitation to ${line} for you: batolin invite ls shows those there are`;

export const inviteAccept: Command = {
  name: "invite accept",
  summary: "accept an invitation to a line, with this computer (LAN hub)",
  usage: "batolin invite accept <line> [--passphrase-file <file>]",
  options: { "passphrase-file": { type: "string" } },
  async run(ctx, { values, positionals }) {
    const line = lineArg(positionals);
    const d = await lanDevice(ctx, "batolin invite accept");
    // For what is said once it is done: whose it is, and which names.
    const invite = (await listed(d)).received.find((i) => i.line === line);
    if (invite === undefined) throw new RequestError({ code: "not_found", message: noneFor(line) });
    const { submitted, joins } = await askedToAccept(ctx, line);
    return proposeHere(ctx, {
      command: "batolin invite accept",
      kind: "invite.accept",
      submitted,
      passphraseFile: values["passphrase-file"],
      what: "accepting the invitation",
      done: joins ? takesPart(line, invite.prefix) : doesNot(line),
      failed: notAccepted(invite),
    });
  },
};

/** The proposal to accept, with this computer; without it when it has a line of that name. */
async function askedToAccept(
  ctx: CommandContext,
  line: string,
): Promise<{ submitted: Submitted; joins: boolean }> {
  const client = await ctx.connect();
  const ask = async (join: boolean) => ({
    submitted: (await hubSays(
      viaHub(ctx, client, "cloud.propose", { kind: "invite.accept", params: { line, join } }),
      { not_found: noneFor(line) },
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

const notAccepted = (i: WaitingInvite): Partial<Record<string, string>> => ({
  rules_changed: `not accepted: the rules of ${i.line} changed since ${visible(i.inviter)} invited you, and what they chose does not fit them any more. Ask them to invite you again`,
  invite_invalid: `not accepted: that invitation to ${i.line} is not there any more. batolin invite ls shows what there is`,
});

/**
 * The invitations of whoever has just joined with a pairing code (5.11 "一次做完"): each shown as the
 * hub has it and asked about by itself, none accepted unless they say so; confirmed with the
 * passphrase they set a moment ago in this command, which is kept nowhere but here. Whatever goes
 * wrong, this computer has joined: said, with the command for later, and never thrown.
 */
export async function askAboutInvites(
  ctx: CommandContext,
  passphrase: string,
  o: { terminal: boolean },
): Promise<void> {
  const say = (text: string) => ctx.stderr.write(`${text}\n`);
  let d: LanDevice;
  let received: WaitingInvite[];
  try {
    d = await lanDevice(ctx, "batolin device join");
    received = (await listed(d)).received.filter((i) => isName(i.line));
  } catch {
    say(
      "this computer has joined. Whether you are invited to a line could not be read just now: batolin invite ls",
    );
    return;
  }
  if (received.length === 0) return;
  const until = (i: WaitingInvite) => personTime(i.expires / 1000);
  if (!o.terminal) {
    for (const i of received) {
      say(
        `${visible(i.inviter)} invites you to the line ${i.line}, until ${until(i)}. Not accepted here, as nobody is there to ask: batolin invite accept ${i.line}, in a terminal`,
      );
    }
    return;
  }
  const lines = received.length === 1 ? "a line" : `${received.length} lines`;
  say(
    `You are invited to ${lines}. ${received.length === 1 ? "It is not" : "Each is asked about by itself; nothing is"} accepted unless you say so.`,
  );
  for (const [n, i] of received.entries()) {
    const left = `not accepted; the invitation is still there until ${until(i)}: batolin invite accept ${i.line}, or batolin invite decline ${i.line}`;
    try {
      const { submitted, joins } = await askedToAccept(ctx, i.line);
      const id = submitted.proposal_id;
      const content = await pendingContent(d.control, id, "confirm", "invite.accept");
      say(confirmPage(content).join("\n"));
      const yes = await yesNo(
        ctx,
        "Accept this invitation? Your passphrase of just now confirms it.",
      );
      const answer = await decideWith(d, id, content, yes ? "confirm" : "reject", passphrase);
      if (!yes) say(left);
      else if (answer["state"] === "confirmed") {
        say(joins ? takesPart(i.line, i.prefix) : doesNot(i.line));
      } else {
        const reason = String(answer["reason"]);
        throw new Error(notAccepted(i)[reason] ?? `not accepted (${visible(reason)})`);
      }
    } catch (err) {
      if (err instanceof AbortedError || ctx.signal.aborted) {
        for (const rest of received.slice(n)) {
          say(
            `not accepted: batolin invite accept ${rest.line}, or batolin invite decline ${rest.line}`,
          );
        }
        return;
      }
      say(
        `${(err as Error).message}\nthis computer has joined all the same; to try again: batolin invite accept ${i.line}`,
      );
    }
  }
}

const takesPart = (line: string, prefix: string) =>
  [
    `you take part in ${line}, with this computer. A session joins it with a name that begins with ${visible(prefix)}: batolin join ${line}:${visible(prefix)}<name>`,
    `To have batolin start one itself: btl seat add ${line}:${visible(prefix)}<name>`,
  ].join("\n");

const doesNot = (line: string) =>
  [
    `you take part in ${line}, but this computer does not: it has a line ${line} of its own.`,
    `See what is on that line: batolin line show ${line}. Once this computer has no line of that name any more: batolin device lines add ${line}. Or run that on another computer of yours.`,
  ].join("\n");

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
): Promise<{ match: (string | { prefix: string })[]; wake: boolean } | null> {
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
  const mine = [...new Set(seats)].sort();
  if (mine.length === 0) return null;
  const title = `Which of your seats on ${line} can write to ${name}'s, and ${name}'s to them?`;
  const term = terminalOf(ctx);
  // A terminal no list can be drawn on: typed.
  if (typeof term.input.setRawMode !== "function") {
    const typed = await readLine(
      ctx,
      `${title} (${mine.join(", ")}; Enter alone: nothing is opened) `,
    );
    const given = (typed ?? "").split(/[\s,]+/).filter((x) => x !== "");
    const match = namesToOpen(given);
    if (match === null || match.some((m) => typeof m === "string" && !mine.includes(m))) {
      throw new UsageError(`these are your seats on ${line}: ${mine.join(", ")}`);
    }
    return match.length === 0 ? null : { match, wake: await wakes(ctx) };
  }
  const choices = mine.map((label) => ({ label, selected: false }));
  const { ending } = await new Steps(term, ctx.env).some(
    { title, after: ["Later: in the line's rules"] },
    choices,
    { none: "nothing is opened" },
  );
  if (ending !== "done") throw new AbortedError("the question", ctx.signal.reason);
  const match = choices.filter((c) => c.selected).map((c) => c.label);
  return match.length === 0 ? null : { match, wake: await wakes(ctx) };
}

const wakes = (ctx: CommandContext) =>
  yesNo(
    ctx,
    "Can those messages wake sessions, on both sides? Each turn then uses the usage of whoever's session it is.",
  );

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
  async run(ctx, { values, positionals }) {
    const line = lineArg(positionals);
    const name = accountOf(values["to"]);
    await lanDevice(ctx, "batolin invite open");
    const client = await ctx.connect();
    const params = { line, user: `lan:${name}` };
    const nothing = `nothing is waiting to be opened for lan:${name} on ${line}: batolin invite ls shows what there is`;
    const submitted = await hubSays(
      viaHub(ctx, client, "cloud.propose", { kind: "invite.open", params }),
      { not_found: nothing },
    );
    return proposeHere(ctx, {
      command: "batolin invite open",
      kind: "invite.open",
      submitted: submitted as Submitted,
      passphraseFile: values["passphrase-file"],
      what: "opening the seats",
      done: (content) => {
        const { open } = (content["params"] ?? {}) as { open?: { match?: unknown } };
        return `done: your seats ${namesOpened(open?.match)} and lan:${name}'s on ${line} can write to each other`;
      },
      failed: {
        invite_invalid: nothing,
        devices_changed: `not opened: lan:${name} has another computer on this hub since. Run it again to see which`,
        rules_changed: `the line's rules changed, and what you chose does not fit them any more: nothing was opened. Look at them with: batolin rules pull ${line}`,
      },
    });
  },
};

export const inviteDecline: Command = {
  name: "invite decline",
  summary: "turn down an invitation to a line (LAN hub)",
  usage: "batolin invite decline <line>",
  async run(ctx, { positionals }) {
    const line = lineArg(positionals);
    const d = await lanDevice(ctx, "batolin invite decline", false);
    const invite = (await listed(d)).received.find((i) => i.line === line);
    if (invite === undefined) throw new RequestError({ code: "not_found", message: noneFor(line) });
    await hubSays(d.control("invite.decline", { line }), { not_found: noneFor(line) });
    ctx.emit(
      { line, declined: true },
      () => `declined: you do not take part in ${line}. ${visible(invite.inviter)} is told.`,
    );
    return EXIT.ok;
  },
};
