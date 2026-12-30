// `batolin device join --invite <invitation>` (4.13, 5.11 "一段话加入", decision record 0063): the
// one form of `device join` that a session runs too. For a session it hands the invitation to the
// local process, which opens the page, and waits for what becomes of it; what it writes is for the
// agent, in English, and never the check code. The person, in a terminal of their own, is asked here
// what the page asks, and is shown the check code.

import { type Client, RequestError } from "../../client.ts";
import { abortableSleep } from "../../cloud/join.ts";
import {
  type AskReply,
  JOIN_FAILURES,
  type JoinView,
  PAGE_WAIT_MS,
} from "../../local/join-asks.ts";
import { InviteError, readInvite } from "../../protocol/admission.ts";
import { pickOne, yesNoIn } from "../asking.ts";
import { type CommandContext, EXIT, UsageError } from "../command.ts";
import { inTerminal } from "../confirming.ts";
import { type JoinPage, joinPageOf } from "../join-page-text.ts";
import { isSession } from "../setup-run.ts";
import { note } from "../window-lines.ts";
import type { Language } from "../words/catalogue.ts";

/** How long a session's command waits for the owner at most: then its user is told. */
export const INVITE_WAIT_MS = 15 * 60_000;
const LOOK_MS = 2000;
/** Let in, how long the command waits for this computer to be on the hub (initial value). */
export const HERE_WAIT_MS = 2 * 60_000;

export interface InviteDeps {
  now?: () => number;
  sleep?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined;
  /** Tests only: the person's choice and their tick, in a terminal by default. */
  pick?: (labels: string[], at: number) => Promise<number | null>;
  sure?: () => Promise<boolean>;
}

export async function joinInvited(
  ctx: CommandContext,
  invite: string,
  /** Whether nothing else was given: the other forms are not a session's. */
  alone: boolean,
  /** The person closed the page and wants to see it again. */
  show: boolean,
  deps: InviteDeps = {},
): Promise<number> {
  if (!alone)
    throw new UsageError("--invite takes the invitation, and --show, with no other option");
  try {
    readInvite(invite);
  } catch (err) {
    // Not repeated: whatever was given in its place.
    if (err instanceof InviteError) {
      throw new UsageError("--invite takes the invitation as it was sent, whole and unchanged");
    }
    throw err;
  }
  const client = await ctx.connect();
  if (await isSession(ctx, client)) return forSession(ctx, client, invite, show, deps);
  return forPerson(ctx, client, invite, deps);
}

async function forSession(
  ctx: CommandContext,
  client: Client,
  invite: string,
  show: boolean,
  deps: InviteDeps,
): Promise<number> {
  if (show) {
    const params = { invite, show };
    const r = (await client.request("join.ask", params, {
      signal: ctx.signal,
    })) as unknown as AskReply;
    if (r.state === "waiting") {
      ctx.emit(r, () => (r.page === true ? SHOWN : notShown(invite)));
      return r.page === true ? EXIT.ok : EXIT.error;
    }
  }
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? abortableSleep;
  const began = now();
  const ask = async () =>
    (await client.request("join.ask", { invite }, { signal: ctx.signal })) as unknown as AskReply;
  let said = "";
  let since: number | null = null;
  for (;;) {
    const r = await ask();
    if (r.state === "admitted" && r.place === "coming") {
      since ??= now();
      if (now() - since < HERE_WAIT_MS) {
        await sleep(LOOK_MS, ctx.signal);
        continue;
      }
    }
    const waited = now() - began;
    const over = waited >= INVITE_WAIT_MS;
    const nobody = r.state === "asked" && r.page !== true && waited >= PAGE_WAIT_MS;
    if ((r.state !== "asked" && r.state !== "waiting") || over || nobody) {
      ctx.emit(r, () => ended(r, invite, nobody));
      if (r.state === "admitted" && (r.place ?? "here") === "here") return EXIT.ok;
      if (r.place === "coming") return EXIT.timeout;
      return r.state === "asked" || r.state === "waiting" ? EXIT.timeout : EXIT.error;
    }
    if (said !== r.state) {
      said = r.state;
      await note(ctx, r.state === "asked" ? ASKED : WAITING);
    }
    await sleep(LOOK_MS, ctx.signal);
  }
}

const SHOWN =
  "The page is open in your user's browser, with the check code. Tell them. batolin goes on waiting by itself.";
const notShown = (invite: string) =>
  `The page was not opened again: it is open already, it was opened less than a minute ago, or this is not the session that asked to join. To see the check code, your user can run this in their own terminal: batolin device join --invite ${invite}`;
const ASKED =
  "A page is open in your user's browser. Tell them: see whose hub it is and what they can do, and choose there. Do not click for them.";
const WAITING =
  "Your user agreed. Tell them to read the check code on the page to the person who invited them, in person or by phone. Waiting to be let in.";

/** What the session is told at the end, and what to do. */
function ended(r: AskReply, invite: string, nobody: boolean): string {
  const again = "Run this command again once your user says that they are in.";
  switch (r.state) {
    case "asked":
      return nobody
        ? `Nobody came to the page: no browser could be opened, or it was not looked at. Ask your user to run this in their own terminal: batolin device join --invite ${invite}`
        : `Your user has not chosen yet. Tell them that the page waits for them. ${again}`;
    case "waiting":
      return `Not let in yet. Batolin goes on waiting by itself, also when this session is closed. Tell your user. ${again}`;
    case "admitted":
      if (r.place === "coming") {
        return `Let in to ${r.line} as ${r.name}, but the line has not come from the hub to this computer yet. Do not run batolin join now. Batolin goes on trying by itself: once the line is here, it gives this session its seat and tells it so. Tell your user, and stop here.`;
      }
      if (r.place === "off") {
        return `Let in to ${r.line} as ${r.name}, but this computer is off that hub again. Do not take a seat. Tell your user.`;
      }
      return r.seat === true
        ? `Let in to ${r.line} as ${r.name}. Your user lets this session get the messages: take the seat with batolin join.`
        : `Let in to ${r.line} as ${r.name}. Your user did not choose this session for the messages: do not take a seat unless they say so.`;
    case "declined":
      return "Your user chose not to join. Stop here, and do not ask again by yourself.";
    case "expired":
      return "The invitation or the request has expired. Tell your user to have a new text sent.";
    case "refused":
      return `Not let in (${r.reason ?? "no reason given"}). Tell your user: the page says what to do.`;
  }
}

async function forPerson(
  ctx: CommandContext,
  client: Client,
  invite: string,
  deps: InviteDeps,
): Promise<number> {
  const language = await ctx.language("stdout");
  const request = async (more: Record<string, unknown>) =>
    (await client.request(
      "join.answer",
      { invite, ...more },
      { signal: ctx.signal },
    )) as unknown as JoinView;
  let view = await request({});
  if (ctx.json) {
    ctx.emit(view, () => "");
    return EXIT.ok;
  }
  let page = joinPageOf(view, language, { terminal: true });
  // Once for the invitation, and once more for what its owner changed; again when it did not work.
  while (page.buttons.length > 0) {
    ctx.emit(view, () => textOf(page));
    const chosen = await choose(ctx, page, language, deps);
    if (chosen === null) return EXIT.error;
    try {
      view = await request({ ...chosen, shown: view.shown });
      page = joinPageOf(view, language, { terminal: true });
    } catch (err) {
      if (!(err instanceof RequestError)) throw err;
      const failure = JOIN_FAILURES.find((f) => f === err.details["reason"]);
      if (failure === undefined) throw err;
      view = await request({});
      page = joinPageOf(view, language, { terminal: true, failure });
    }
  }
  ctx.emit(view, () => textOf(page));
  return view.ask?.state === "waiting" || view.ask?.state === "admitted" ? EXIT.ok : EXIT.error;
}

const textOf = (p: JoinPage) =>
  [
    ...(p.code === null && p.sections.length > 0 ? [p.title, ""] : []),
    ...p.first,
    ...(p.code === null ? [] : ["", `  ${p.code}`, ""]),
    ...p.sections.flatMap((s) => ["", s.heading, ...s.items.map((i) => `  - ${i}`)]),
    ...(p.session === null ? [] : ["", p.session]),
    ...p.after,
  ].join("\n");

/** The answer to send; null: none given. It stands at the last one, which joins nothing. */
async function choose(
  ctx: CommandContext,
  page: JoinPage,
  language: Language,
  deps: InviteDeps,
): Promise<Record<string, unknown> | null> {
  const last = page.buttons.length - 1;
  const labels = page.buttons.map((b) => b.label);
  const at =
    deps.pick !== undefined
      ? await deps.pick(labels, last)
      : inTerminal(ctx)
        ? await pickOne(
            ctx,
            { title: page.title },
            labels.map((label) => ({ label })),
            language,
            last,
          )
        : null;
  const button = at === null ? undefined : page.buttons[at];
  if (button === undefined) return null;
  const { needsSure, label: _, ...answer } = button;
  if (needsSure !== true || page.sure === null) return { ...answer };
  const sure =
    deps.sure !== undefined
      ? await deps.sure()
      : await yesNoIn(language)(ctx, page.sure, false, [page.session ?? ""]);
  return sure ? { ...answer, sure } : null;
}
