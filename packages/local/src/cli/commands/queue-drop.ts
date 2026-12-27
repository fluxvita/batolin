// `batolin queue drop [<line>:]<seat> <id>...` (4.13; 4.14 queue.drop, #951): a person takes messages
// that have not gone to the seat's session out of its queue. Only that they go there ends: the
// messages stay in the record. Which of them went is what the local process answers, not what was
// listed before the question: one may have gone to the session meanwhile.

import { RequestError } from "../../client.ts";
import type { Kept } from "../../local/delivery.ts";
import type { Dropped } from "../../local/messages.ts";
import { yesNoIn } from "../asking.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { atSeat } from "../no-seat.ts";
import { olderProcess } from "../older-process.ts";
import { visible } from "../picker.ts";
import { isSession } from "../setup-run.ts";
import { type Language, ours } from "../words/catalogue.ts";
import { type QueueWords, queueWords } from "../words/queue.ts";
import { statsWords } from "../words/stats.ts";
import { interactive } from "./hub.ts";
import { type Entry, senderOf, waitingFor } from "./queue.ts";
import { took } from "./stats.ts";

/** As many are taken out in one request (queue.drop). */
const AT_ONCE = 200;
/** Of a message's first line. */
const TEXT_MAX = 60;
/** The fewest characters of an id that stand for it (4.6). */
const PART_MIN = 4;

const canGo = (e: Entry) => e.stage === "queued" || e.stage === "hold" || e.stage === "failed";

/** The entries `given` stands for: a whole id, or its beginning or end. */
function meant(given: string, all: readonly Entry[]): Entry[] {
  const part = given.toUpperCase();
  if (part.length < PART_MIN) return [];
  return all.filter(({ message: { id } }) => id.startsWith(part) || id.endsWith(part));
}

function firstLine(body: string | undefined): string {
  const text = visible((body ?? "").trim().split("\n", 1)[0] ?? "");
  const cut = [...text];
  return `"${cut.length > TEXT_MAX ? `${cut.slice(0, TEXT_MAX - 1).join("")}…` : text}"`;
}

export const whyKept = ({ id, stage }: Kept, seat: string, say: QueueWords): string =>
  stage === "gone"
    ? say("not_there", { id, seat })
    : say(stage === "unconfirmed" ? "may_be_in" : "is_in", { id });

/** How it went. */
export function result(dropped: readonly Dropped[], say: QueueWords): string {
  const away = dropped.flatMap((d) => (d.sender !== null && !d.told ? [d.sender] : []));
  return [
    say("done", { n: dropped.length }),
    ...(dropped.some((d) => d.told) ? [say("told")] : []),
    ...[...new Set(away)].map((sender) => say("not_told", { sender })),
  ].join("\n");
}

/** What is about to be taken out, before the question. */
export function goingText(
  going: readonly Entry[],
  seat: string,
  now: number,
  language: Language,
): string {
  const say = queueWords(language);
  return [
    say("going", { n: going.length, seat }),
    ...going.map(({ message: m }) => {
      const age = took(Math.max(0, now - Date.parse(m.ts)), statsWords(language));
      const ago = ours(say("ago", { time: ours(age) }));
      return say("row", {
        id: m.id,
        ago,
        from: ours(senderOf(m.from, say)),
        text: firstLine(m.body),
      });
    }),
  ].join("\n");
}

export const queueDrop: Command = {
  name: "queue drop",
  summary: "take messages that have not gone to the session yet out of a seat's queue",
  usage: "batolin queue drop [<line>:]<seat> <id>... [--all] [--yes] [--line <line>]",
  options: { all: { type: "boolean" }, yes: { type: "boolean" } },
  chinese: true,
  async run(ctx, { values, positionals }) {
    const language = await ctx.language("stderr");
    const say = queueWords(language);
    const [target, ...ids] = positionals;
    const everything = values["all"] === true;
    if (target === undefined || (ids.length === 0 && !everything))
      throw new UsageError(say("which"));
    if (ids.length > 0 && everything) throw new UsageError(say("not_both"));
    const { client, name: seat } = await atSeat(ctx, target, say);
    if (await isSession(ctx, client)) {
      throw new RequestError({ code: "not_allowed", message: say("operators") });
    }
    const again = (t: string) =>
      ["batolin queue drop", t, ...(everything ? ["--all"] : ids)].join(" ");
    const all = await waitingFor(ctx, client, seat, again, { say, language });

    const chosen = new Set<Entry>(everything ? all.filter(canGo) : []);
    const kept: Kept[] = [];
    for (const given of ids) {
      const found = meant(given, all);
      if (found.length > 1) throw new UsageError(say("many", { id: visible(given) }));
      const [one] = found;
      if (one === undefined) kept.push({ id: visible(given), stage: "gone" });
      else if (canGo(one)) chosen.add(one);
      else {
        const stage = one.stage === "unconfirmed" ? "unconfirmed" : "handed";
        kept.push({ id: one.message.id, stage });
      }
    }
    const note = (text: string) => ctx.stderr.write(`${text}\n`);
    for (const k of kept) note(whyKept(k, seat, say));

    const dropped: Dropped[] = [];
    const going = [...chosen];
    if (going.length > 0 && values["yes"] !== true) {
      if (!interactive(ctx)) throw new UsageError(say("needs_yes"));
      note(goingText(going, seat, Date.now(), language));
      if (!(await yesNoIn(language)(ctx, say("sure")))) {
        note(`batolin: ${say("unchanged")}`);
        return EXIT.ok;
      }
    }
    for (let i = 0; i < going.length; i += AT_ONCE) {
      const message_ids = going.slice(i, i + AT_ONCE).map((e) => e.message.id);
      let r: { dropped: Dropped[]; kept: Kept[] };
      try {
        r = (await client.request(
          "queue.drop",
          { seat, message_ids },
          { signal: ctx.signal },
        )) as typeof r;
      } catch (err) {
        throw err instanceof RequestError ? olderProcess(err) : err;
      }
      dropped.push(...r.dropped);
      // Gone to the session since it was listed, or finished with.
      for (const k of r.kept) note(whyKept(k, seat, say));
      kept.push(...r.kept);
    }
    const out = queueWords(await ctx.language("stdout"));
    // Why each stays is said already.
    if (ctx.json || dropped.length > 0 || kept.length === 0) {
      ctx.emit({ dropped, kept }, () =>
        dropped.length > 0 ? result(dropped, out) : out("nothing", { seat }),
      );
    }
    // Asked for by name, and still there.
    return kept.length > 0 && !everything ? EXIT.error : EXIT.ok;
  },
};
