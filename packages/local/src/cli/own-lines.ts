// A line of this computer's own that the hub lists for it (5.0): it does not take part in one its
// person did not ask for here. Asked about as this computer joins the hub, where another of the
// person's computers chose its lines (device join); and by `device lines add` at any time.

import { AbortedError, type Client, RequestError } from "../client.ts";
import { upstreamForEnv } from "../cloud/deployment.ts";
import { theRegistration } from "../cloud/registrations.ts";
import { ConfirmKeyError, readConfirmKey, unlockConfirmKey } from "../confirm-key.ts";
import { resolveHome } from "../home.ts";
import { yesNoIn } from "./asking.ts";
import { pulledHere } from "./cloud-lines.ts";
import {
  type ComingAlong,
  cameAlong,
  cameAlongText,
  comingAlong,
  type Whose,
  willComeAlong,
} from "./coming-along.ts";
import type { CommandContext } from "./command.ts";
import { whyNoKey } from "./no-confirm-key.ts";
import { askPassphrase, keyTrouble } from "./passphrase.ts";
import { visible } from "./picker.ts";
import { shownUpstream, type WaitDeps } from "./proposal-wait.ts";
import { lineBreaks } from "./window-lines.ts";
import { inARow, type Language, ours } from "./words/catalogue.ts";
import { confirmWords } from "./words/confirm.ts";
import { linesWords } from "./words/lines.ts";

/** At most this many of its seats named in the question. */
const SEATS_NAMED = 5;
/** The hub's list comes with the connection: looked for this often, this many times. */
const LOOKS = 5;
const LOOK_EVERY_MS = 100;

/**
 * Whether who says so is the person of this computer: their passphrase opens its confirm key. The
 * hub is sent nothing. A guardrail: what runs as the same user could ask the local process itself.
 * The cloud has none (its page confirms), and none is asked; a LAN hub's gone is not passed over.
 */
export async function isTheirs(
  ctx: CommandContext,
  language: Language,
  file?: string,
): Promise<boolean> {
  try {
    const { dir, cloud } = theRegistration(resolveHome(ctx.env));
    if (cloud.kind === "present" && cloud.file.mode !== "lan") return true;
    const key = readConfirmKey(dir);
    if (key === null) {
      const message = whyNoKey(dir, language, linesWords(language)("own_no_key"));
      throw new RequestError({ code: "not_found", message });
    }
    const given = await askPassphrase(ctx, {
      ...{ prompt: confirmWords(language)("ask_confirm"), language, option: "--passphrase-file" },
      ...(file === undefined ? {} : { file }),
    });
    if (given === null) return false;
    unlockConfirmKey(key, given);
    return true;
  } catch (e) {
    if (!(e instanceof ConfirmKeyError)) throw e;
    throw new RequestError({ code: "bad_request", message: keyTrouble(e, language) });
  }
}

/** The hub's lines for this computer that it has of its own, and does not take part in. */
export async function notAsked(ctx: CommandContext, client: Client): Promise<string[]> {
  const s = (await client.request("local.status", {}, { signal: ctx.signal })) as {
    cloud?: { not_asked?: unknown } | null;
  };
  const lines = s.cloud?.not_asked;
  return Array.isArray(lines) ? lines.filter((l): l is string => typeof l === "string") : [];
}

/** `line`, as its person said here: takes part, its seats there; what came of them, in words. */
export async function takeOwn(
  ctx: CommandContext,
  client: Client,
  line: string,
  along: ComingAlong | null,
  whose: Whose,
  o: { language: Language; out: Language },
  deps: WaitDeps,
): Promise<string[]> {
  await client.request("cloud.take", { line }, { signal: ctx.signal });
  if (!(await pulledHere(ctx, client, line, o.language, deps))) return [];
  const mine =
    typeof whose !== "object" || whose.prefix === null ? null : { line, prefix: whose.prefix };
  const at = shownUpstream(upstreamForEnv(ctx.env), o.out);
  return cameAlongText(await cameAlong(ctx, along, line, deps), at, o.out, mine);
}

const seatsOf = (along: ComingAlong | null) =>
  (along?.names ?? []).filter((n) => n.kind === "seat").map((n) => visible(n.name));

/**
 * Each of them, as this computer has just joined: whether it is to take part, with what is on it; it
 * is not unless its person says so. Without a terminal it is said, with the command for later.
 * Whatever goes wrong, this computer has joined, and doctor says it again: never thrown.
 */
export async function askAboutOwnLines(
  ctx: CommandContext,
  o: {
    terminal: boolean;
    language: Language;
    /** Whose each line is, asked of the hub: only when there is one to ask about. */
    whose: (client: Client) => Promise<(line: string) => Whose>;
    /** Whether it is the person of this computer (isTheirs); absent: they said so just now. */
    sure?: () => Promise<boolean>;
  },
  /** Tests only: `yes`, in place of the question in a terminal (its default is no). */
  deps: WaitDeps & { yes?: (question: string) => Promise<boolean> } = {},
): Promise<void> {
  const { language } = o;
  const say = linesWords(language);
  const broken = await lineBreaks(ctx, "stderr");
  const write = (text: string) => ctx.stderr.write(`${broken(text)}\n`);
  try {
    const client = await ctx.connect();
    let lines = await notAsked(ctx, client);
    for (let i = 1; i < LOOKS && lines.length === 0; i++) {
      await new Promise((r) => setTimeout(r, LOOK_EVERY_MS));
      lines = await notAsked(ctx, client);
    }
    if (lines.length === 0) return;
    const at = shownUpstream(upstreamForEnv(ctx.env), language);
    let sure = false;
    const whoseIs = o.terminal ? await o.whose(client) : null;
    for (const line of lines) {
      const along = await comingAlong(ctx, line);
      const names = seatsOf(along).slice(0, SEATS_NAMED);
      const seats =
        names.length === 0 ? "" : ours(say("own_seats", { names: inARow(names, language) }));
      write(say("own_here", { line, seats }));
      if (whoseIs !== null) {
        const whose = whoseIs(line);
        for (const text of willComeAlong(along, line, at, language, null, null, whose)) write(text);
        const yes = deps.yes ?? ((q: string) => yesNoIn(language)(ctx, q));
        const wanted = await yes(say("own_ask"));
        // Once, for them all.
        if (wanted && !sure) sure = (await o.sure?.()) ?? true;
        if (wanted && sure) {
          const came = await takeOwn(
            ctx,
            client,
            line,
            along,
            whose,
            { language, out: language },
            deps,
          );
          write([say("own_takes_part", { line }), ...came].join("\n"));
          continue;
        }
      }
      write(say("own_stays", { line }));
    }
  } catch (err) {
    if (err instanceof AbortedError || ctx.signal.aborted) return;
    if (!(err instanceof RequestError)) throw err;
    write(err.message);
  }
}
