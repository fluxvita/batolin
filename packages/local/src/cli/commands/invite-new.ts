// `batolin invite new` and `invite cancel` (4.13; 5.11 "一段话加入", decision record 0063): one text
// for a colleague's agent, with which they ask to be let in. A seat's session runs `new` too, for its
// own line; everything it may not say is refused by the local process (local/invite-new.ts), not here.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { type Client, RequestError } from "../../client.ts";
import { LAN_NAME } from "../../hub/lan/account-name.ts";
import {
  type AdmissionListed,
  type AdmissionMatch,
  deskOf,
  type Invitation,
  writeInvite,
} from "../../protocol/admission.ts";
import { VERSION } from "../../version.ts";
import { pickOne, yesNoIn } from "../asking.ts";
import { prefixOf } from "../colleague-text.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { inTerminal, type LanDevice, lanDevice } from "../confirming.ts";
import { viaHub } from "../hub-connection.ts";
import { namesOpened, namesToOpen } from "../opened.ts";
import { personTime } from "../person-time.ts";
import { visible } from "../picker.ts";
import { takesPartIn } from "../proposal-wait.ts";
import { isSession } from "../setup-run.ts";
import type { Language } from "../words/catalogue.ts";
import { inviteNewWords } from "../words/invite-new.ts";
import { fromOldHub, ownSeats } from "./invites.ts";
import { lineShare } from "./line-share.ts";

/** For the colleague's agent: a paragraph a line, nothing broken, to be copied whole. */
export function inviteText(i: Invitation, language: Language): string {
  const say = inviteNewWords(language);
  const { from, line, name, prefix } = i;
  return [
    say("intro", { from, line }),
    "",
    say("keep"),
    "",
    say("step_check", { version: VERSION }),
    say("step_install", { version: VERSION }),
    say("step_start"),
    say("step_ask", { invitation: writeInvite(i) }),
    `   ${say("step_ask_says", { from })}`,
    say("step_wait", { from }),
    say("step_seat", { line, prefix, name, seats: namesOpened(i.open.match, language) }),
    "",
    say("afterwards"),
  ].join("\n");
}

/** What a test stands in for: the person's answers, and the sharing. */
export interface InviteNewDeps {
  yes?: (question: string) => Promise<boolean>;
  pick?: (question: string, seats: string[]) => Promise<number | null>;
  share?: (ctx: CommandContext, line: string) => Promise<number>;
}

const refusal = (code: string, message: string) => new RequestError({ code, message });

export function inviteNewCommand(deps: InviteNewDeps = {}): Command {
  return {
    name: "invite new",
    summary:
      "a text for a colleague's agent, with which they ask to join a line of yours (LAN hub)",
    usage:
      "batolin invite new <name> --line <line> [--prefix <prefix>] [--open <seat or prefix*>]...",
    options: { prefix: { type: "string" }, open: { type: "string", multiple: true } },
    chinese: true,
    async run(ctx, { values, positionals }) {
      const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
      const say = inviteNewWords(language);
      const [name] = positionals;
      if (positionals.length !== 1 || name === undefined || !LAN_NAME.test(name)) {
        throw new UsageError(say("one_name"));
      }
      const client = await ctx.connect();
      const line = ctx.line;
      let asked: Record<string, unknown>;
      if (await isSession(ctx, client)) {
        if (client.caller.kind !== "seat") throw refusal("not_allowed", ONLY_A_SEAT);
        // As it was given: the local process says what a seat may not ask.
        asked = { name, ...(line === undefined ? {} : { line }), ...values };
      } else {
        if (line === undefined || !isName(line)) throw new UsageError(say("which_line"));
        const prefix = values["prefix"] ?? prefixOf(name);
        if (!isName(prefix)) throw new UsageError(say("prefix_form"));
        const match = namesToOpen((values["open"] ?? []) as string[]);
        if (match === null) throw new UsageError(say("open_form"));
        if (!(await takesPartIn(client, line, ctx.signal))) {
          if (!(await sharedNow(ctx, line, name, language, deps))) return EXIT.error;
        }
        asked = {
          ...{ name, line },
          ...(values["prefix"] === undefined && match.length === 0 ? {} : { prefix }),
          ...(match.length === 0 ? {} : { open: opened(match, prefix) }),
        };
      }
      const invitation = await ask(ctx, client, asked, language, deps);
      const text = inviteText(invitation, out);
      ctx.emit({ ...invitation, invite: writeInvite(invitation), text }, () =>
        around(invitation, text, out),
      );
      return EXIT.ok;
    },
  };
}

const invitedAlready = (name: string) =>
  `${name} has an invitation from your user already, and somebody may be waiting with it. Ask your user to take it back, or to send it again themselves`;
const ONLY_A_SEAT =
  "only a seat asks for an invitation, to its own line: your user runs batolin invite new in their own terminal";

const opened = (match: AdmissionMatch[], prefix: string) => ({
  ...{ match, to: deskOf(prefix), wake: true },
});

/** What the owner reads around the text. */
function around(i: Invitation, text: string, language: Language): string {
  const say = inviteNewWords(language);
  const { name, prefix } = i;
  const seats = namesOpened(i.open.match, language);
  return [
    say("give", { name }),
    "",
    text,
    "",
    say("told", { name }),
    say("opens", { prefix, seats }),
  ].join("\n");
}

/** Asked of the person, and only of them: a line of their own goes onto the hub (as line share). */
async function sharedNow(
  ctx: CommandContext,
  line: string,
  name: string,
  language: Language,
  deps: InviteNewDeps,
): Promise<boolean> {
  const say = inviteNewWords(language);
  if (deps.yes === undefined && (ctx.json || !inTerminal(ctx))) {
    throw refusal("not_joined", say("share_yourself", { line }));
  }
  const question = say("share_first", { line, name });
  const yes = deps.yes ? await deps.yes(question) : await yesNoIn(language)(ctx, question);
  if (!yes) return false;
  const share =
    deps.share ?? ((c, l) => lineShare.run(c, { values: {}, positionals: [l] }) as Promise<number>);
  return (await share(ctx, line)) === EXIT.ok;
}

/** The hub's answer; a refusal of it in this command's words. */
async function ask(
  ctx: CommandContext,
  client: Client,
  asked: Record<string, unknown>,
  language: Language,
  deps: InviteNewDeps,
): Promise<Invitation> {
  const say = inviteNewWords(language);
  const { name, line } = asked as { name: string; line?: string };
  try {
    return (await viaHub(ctx, client, "invite.new", asked, language)) as Invitation;
  } catch (err) {
    if (!(err instanceof RequestError)) throw err;
    const { why, reason } = err.details;
    const command = `batolin hub user add ${name} --line ${line ?? "<line>"}`;
    if (fromOldHub(err)) throw refusal(err.code, say("old_hub", { command }));
    if (reason === "loopback") throw refusal(err.code, say("listens_here"));
    if (why === "address") throw refusal(err.code, say("not_near", { command }));
    // Of what else is taken (a prefix, say), the hub's own words.
    // Only a seat is told this: what a person asks for takes the place of the one before.
    if (why === "invited") throw refusal(err.code, invitedAlready(name));
    if (why === "has_account") {
      throw refusal(err.code, say("has_account", { name, line: line ?? "<line>" }));
    }
    if (why === "name_used") throw refusal(err.code, say("name_used", { name }));
    // No seat of theirs to open by itself: which one is the person's to say.
    if (why !== "no_desk" || line === undefined || client.caller.kind !== "operator") throw err;
    const prefix = (asked["prefix"] as string | undefined) ?? prefixOf(name);
    const seats = await ownSeats(ctx, client, line, prefix);
    const question = say("which_desk", { line, name });
    const at =
      seats.length === 0
        ? null
        : deps.pick
          ? await deps.pick(question, seats)
          : ctx.json || !inTerminal(ctx)
            ? null
            : await pickOne(
                ctx,
                { title: question },
                seats.map((label) => ({ label })),
                language,
              );
    const seat = at === null ? undefined : seats[at];
    if (seat === undefined) throw refusal(err.code, `${question} --open <seat>`);
    const again = { ...asked, prefix, open: opened([seat], prefix) };
    return (await viaHub(ctx, client, "invite.new", again, language)) as Invitation;
  }
}

export const inviteNew: Command = inviteNewCommand();

/** The invitations of this kind; null: none can be listed (an earlier hub, or not its administrator). */
export async function admissions(d: LanDevice): Promise<AdmissionListed[] | null> {
  let r: unknown;
  try {
    r = await d.control("admission.list");
  } catch (err) {
    if (err instanceof RequestError && (fromOldHub(err) || err.code === "not_allowed")) return null;
    throw err;
  }
  const list = Array.isArray(r) ? r : (r as { invitations?: unknown } | null)?.invitations;
  return Array.isArray(list) ? (list as AdmissionListed[]) : [];
}

/** A line for each, for `invite ls`; nothing when there is none. */
export function admissionLines(list: readonly AdmissionListed[], language: Language): string[] {
  const say = inviteNewWords(language);
  if (list.length === 0) return [];
  const one = (a: AdmissionListed) => {
    const [name, line] = [visible(a.name), visible(a.line)];
    const seat = typeof a.seat === "string" ? visible(a.seat) : null;
    return [
      `  ${say("listed", { name, line, time: personTime(a.expires / 1000) })}`,
      ...(a.by_session && seat !== null ? [`    ${say("by_seat", { seat })}`] : []),
      ...(a.asking > 0 ? [`    ${say("asking", { name })}`] : []),
    ];
  };
  return [say("listed_title"), ...list.flatMap(one)];
}

export const inviteCancel: Command = {
  name: "invite cancel",
  summary: "take back a text given to a colleague; whoever asked with it is not let in (LAN hub)",
  usage: "batolin invite cancel <name>",
  chinese: true,
  async run(ctx, { positionals }) {
    const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
    const say = inviteNewWords(language);
    const [name] = positionals;
    if (positionals.length !== 1 || name === undefined || !LAN_NAME.test(name)) {
      throw new UsageError(say("one_name"));
    }
    const device = await lanDevice(ctx, "batolin invite cancel", language, false);
    const found = (await admissions(device))?.filter((a) => a.name === name) ?? [];
    if (found.length === 0) throw refusal("not_found", say("none_to_cancel", { name }));
    for (const { id } of found) await device.control("admission.cancel", { invite: id });
    ctx.emit({ state: "cancelled", name }, () => inviteNewWords(out)("cancelled", { name }));
    return EXIT.ok;
  },
};
