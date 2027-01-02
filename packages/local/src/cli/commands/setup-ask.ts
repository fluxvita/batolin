// `batolin setup ask` (4.13 "装好以后的一页", decision record 0067). For a session it has the local
// process open a page for its person, and waits for what they answer; what it writes is for the
// agent, in English. The person, in a terminal of their own, answers here what a session asked.

import { resolve } from "node:path";
import type { Client } from "../../client.ts";
import { abortableSleep } from "../../cloud/join.ts";
import {
  type ItemState,
  SETUP_ASK_MS,
  type SetupReply,
  type SetupView,
} from "../../local/setup-asks.ts";
import { quoted } from "../../names.ts";
import { pickOne, readLine } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { inTerminal } from "../confirming.ts";
import { personTime } from "../person-time.ts";
import { allowCommand, SEAT_ADD, type SetupPage, setupPageOf } from "../setup-page-text.ts";
import { isSession } from "../setup-run.ts";
import { note } from "../window-lines.ts";
import { setupPageWords } from "../words/setup-page.ts";

/** How long a person has to come to the page before the session is told to use a terminal. */
const PAGE_WAIT_MS = 60_000;
const LOOK_MS = 2000;

/** Replaced by tests. */
export const setupAskHooks = { now: Date.now, sleep: abortableSleep };

const ASKED =
  "A page is open in your user's browser. Tell them to look there and choose. Do not click for them.";
const TERMINAL =
  "Ask your user to run this in their own terminal, and answer there: batolin setup ask. Then run this command again to learn what they said.";
const NO_PAGE = "There is no page open in your user's browser.";
const NOBODY = "Nobody has come to the page yet.";

/** What the session has its user do in place of the page: of the permission alone, its command. */
function instead(ctx: CommandContext, r: SetupReply, nobody: boolean): string {
  const command = allowCommand(ctx.env["CLAUDE_CONFIG_DIR"] || null);
  const terminal =
    r.helper === "asked"
      ? TERMINAL
      : `What is left to decide is whether sessions of this account may run batolin's commands without asking. Tell your user that they can allow it in their own terminal: ${command}. Do not run that yourself; go on.`;
  return `${nobody ? NOBODY : NO_PAGE} ${terminal}`;
}

/** What came of the helper, or why it was not asked about. */
function said(r: SetupReply): string {
  switch (r.helper) {
    case "done":
      return `Your user agreed: ${r.name} is a helper on ${r.line}, and starts when a message comes. Send it work with batolin send ${r.name} - --line ${r.line}`;
    case "there":
      return `There is a helper already: ${r.line} has a seat of this account that starts when a message comes.`;
    case "failed":
      return "Your user agreed to a helper, and it could not be set up: the page says so. Do not declare one yourself.";
    case "unreadable":
      return "Your user is not asked: what they answered before cannot be read. Tell them to run batolin doctor, which says what to do. Do not declare a helper yourself.";
    default:
      return "Your user does not want a helper. Do not ask again, and do not declare one yourself.";
  }
}

/** Of the permission, where there is something to say. */
const ALLOWED: Partial<Record<ItemState, string>> = {
  done: "Your user let sessions of this account run batolin's commands without asking.",
  declined:
    "Sessions of this account go on asking before batolin's commands: your user wants it so. Do not change that yourself.",
};

/** What the session is told at the end, and what to do. */
function ended(ctx: CommandContext, r: SetupReply, nobody: boolean): string {
  switch (r.state) {
    case "asked":
      return r.opened === false || nobody
        ? instead(ctx, r, r.opened !== false)
        : "Your user has not answered yet. Run this command again to go on waiting.";
    case "answered":
    case "nothing":
      return [said(r), ALLOWED[r.allow]].filter((t) => t !== undefined).join("\n");
    case "expired":
      return "Nobody answered in time, and nothing was changed. Go on without a helper.";
  }
}

async function forSession(
  ctx: CommandContext,
  client: Client,
  params: Record<string, string>,
): Promise<number> {
  const began = setupAskHooks.now();
  let said = false;
  for (;;) {
    const r = (await client.request("setup.ask", params, {
      signal: ctx.signal,
    })) as unknown as SetupReply;
    const waited = setupAskHooks.now() - began;
    const none = r.state === "asked" && r.opened === false;
    const nobody = r.state === "asked" && r.page !== true && waited >= PAGE_WAIT_MS;
    if (r.state !== "asked" || none || nobody || waited >= SETUP_ASK_MS) {
      ctx.emit(r, () => ended(ctx, r, nobody));
      if (ctx.json && (none || nobody)) await note(ctx, instead(ctx, r, !none));
      return r.state === "asked" || r.state === "expired" ? EXIT.error : EXIT.ok;
    }
    if (!said) await note(ctx, ASKED);
    said = true;
    await setupAskHooks.sleep(LOOK_MS, ctx.signal);
  }
}

const textOf = (p: SetupPage) =>
  [
    ...(p.note === null ? [] : [p.note, ""]),
    ...[p.title, "", ...p.first],
    ...p.items.flatMap((x) => ["", x.label, ...x.items.map((i) => `  - ${i}`)]),
    ...(p.after.length === 0 ? [] : ["", ...p.after]),
  ].join("\n");

async function forPerson(ctx: CommandContext, client: Client): Promise<number> {
  const language = await ctx.language("stdout");
  const say = setupPageWords(language);
  const request = async <T>(more: Record<string, unknown>) =>
    (await client.request("setup.answer", more, { signal: ctx.signal })) as unknown as T;
  const { requests } = await request<{
    requests: { request: string; session: string | null; directory: string | null }[];
  }>({});
  if (requests.length === 0) {
    ctx.stdout.write(`${say("none", { n: SETUP_ASK_MS / 60_000, command: SEAT_ADD })}\n`);
    return EXIT.error;
  }
  const at =
    requests.length === 1
      ? 0
      : await pickOne(
          ctx,
          { title: say("which") },
          requests.map((r) => ({
            label: quoted(r.session ?? "?"),
            hint: quoted(r.directory ?? "?"),
          })),
          language,
        );
  const chosen = at === null ? undefined : requests[at];
  if (chosen === undefined) return EXIT.error;
  const { request: id } = chosen;
  let view = await request<SetupView>({ request: id });
  // Again when something changed, or it could not be done.
  while (view.state === "asked") {
    ctx.stdout.write(`${textOf(setupPageOf(view, language, true))}\n\n`);
    let yes: boolean | null = null;
    while (yes === null) {
      // A no is kept, so nothing but the letter is one: not Enter alone, not the input's end.
      const typed = await readLine(ctx, say("question"), true);
      if (typed === null || typed === "") {
        const time = personTime(view.until / 1000);
        ctx.stdout.write(`\n${say("unanswered", { time })}\n`);
        return EXIT.error;
      }
      yes = /^y(es)?$/i.test(typed) ? true : /^no?$/i.test(typed) ? false : null;
    }
    const answered = await request<SetupView>({ request: id, answer: yes, shown: view.shown });
    if (answered.state !== "asked") {
      ctx.stdout.write(`\n${textOf(setupPageOf(answered, language, true))}\n`);
      return EXIT.ok;
    }
    view = answered;
  }
  ctx.stdout.write(`${say("answered")}\n${textOf(setupPageOf(view, language, true))}\n`);
  return EXIT.ok;
}

export const setupAsk: Command = {
  name: "setup ask",
  summary: "after setup, have your user decide on one page what is theirs to decide",
  usage: "batolin setup ask [--name <name>] [--cwd <directory>]",
  options: { name: { type: "string" }, cwd: { type: "string" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("setup ask takes no arguments");
    const client = await ctx.connect();
    const name = values["name"] as string | undefined;
    const cwd = values["cwd"] as string | undefined;
    if (await isSession(ctx, client)) {
      const given = {
        ...(name === undefined ? {} : { name }),
        ...(cwd === undefined ? {} : { cwd: resolve(cwd) }),
      };
      return forSession(ctx, client, given);
    }
    if (name !== undefined || cwd !== undefined) {
      throw new UsageError("--name and --cwd are for the session that asks");
    }
    if (ctx.json || !inTerminal(ctx)) throw new UsageError("setup ask asks you in a terminal");
    return forPerson(ctx, client);
  },
};
