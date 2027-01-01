// `batolin queue [<line>:]<seat>` (4.13; 4.14 queue.list): the seat's messages not finished, oldest
// first, with their stage and mode.

import type { Client } from "../../client.ts";
import { table } from "../../render.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { atSeat, seatHere } from "../no-seat.ts";
import { visible } from "../picker.ts";
import { type From, onLine } from "../text.ts";
import { type Language, ours } from "../words/catalogue.ts";
import { hoursWords } from "../words/hours.ts";
import { type QueueWords, queueWords } from "../words/queue.ts";

export interface Entry {
  message: { id: string; ts: string; subject: string; from?: From; body?: string };
  stage: "closed" | "queued" | "hold" | "handed" | "unconfirmed" | "failed";
  mode: string | null;
  /** The limit it waits for, how many that allows, and from when it goes in (4.14); else none. */
  limited_by?: string;
  /** What the session has to come to first (4.14); one not known here is not spoken of. */
  waits_for?: string;
  max?: number;
  resets_at?: string | null;
  /** Of those that wait as the seat takes no work now (0061): until when. */
  until?: string | null;
  /** The body is only its beginning, or nothing of it (#1152): the queue is too large for a reply. */
  cut?: true;
}

/** Who a message is from, in words. */
export function senderOf(from: From | undefined, say: QueueWords): string {
  if (from === undefined) return "-";
  if (from.kind === "seat") {
    const name = `${from.name}${from.instance ? ` (${from.instance})` : ""}`;
    return say("from_seat", { name });
  }
  if (from.kind === "source") return say("from_source", { name: from.name });
  if (from.kind !== "person") return "system";
  return from.user === null ? say("from_you") : say("from_person", { name: visible(from.user) });
}

/** What waits for the seat; that there is no such seat, when it is so (#956). */
export async function waitingFor(
  ctx: CommandContext,
  client: Client,
  name: string,
  again: (target: string) => string,
  words: { say: QueueWords; language: Language },
): Promise<Entry[]> {
  const r = (await client.request("queue.list", { seat: name }, { signal: ctx.signal })) as Entry[];
  // Nothing waits for a seat that is not there either: not the same to who asks.
  if (r.length === 0) await seatHere(ctx, client, name, again, words);
  return r;
}

const EXPLAINED = ["queued", "hold", "handed", "unconfirmed", "failed", "turn", "passive"] as const;

/** `HH:MM` as this computer's clock has it; on another day, that day before it. */
function clock(at: string, now: number): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return d.toDateString() === new Date(now).toDateString()
    ? time
    : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${time}`;
}

const LIMITED = {
  sender_seat_hour: "limited_sender",
  person_seat_hour: "limited_sender",
  seat_hour: "limited_seat",
  line_day: "limited_line",
  line_external_day: "limited_outside",
} as const;

/** Which messages a limit holds back (#999): whose, and from when the next goes in. */
function limitedLines(
  r: readonly Entry[],
  seat: string,
  now: number,
  language: Language,
): string[] {
  const say = queueWords(language);
  const groups = new Map<string, Entry[]>();
  for (const e of r) {
    // One of a later batolin's that is not known here: nothing is said of it.
    if (e.limited_by === undefined || !Object.hasOwn(LIMITED, e.limited_by)) continue;
    const { from } = e.message;
    // A limit of 0 is nobody's doing.
    const whose = e.max !== 0 && LIMITED[e.limited_by as keyof typeof LIMITED] === "limited_sender";
    const who =
      whose && from !== undefined && from.kind !== "system"
        ? { ...from, instance: undefined }
        : null;
    const key = JSON.stringify([e.limited_by, who]);
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  return [...groups.values()].flatMap((its) => {
    const [first] = its as [Entry];
    const kind = LIMITED[first.limited_by as keyof typeof LIMITED];
    const { from } = first.message;
    const what = {
      n: its.length,
      seat,
      max: String(first.max ?? "?"),
      limit: first.limited_by as string,
    };
    if (first.max === 0) return [say("limited_to_none", what)];
    const text =
      kind !== "limited_sender"
        ? say(kind, what)
        : from?.kind === "person" && from.user === null
          ? say("limited_you", what)
          : say(kind, { ...what, sender: ours(senderOf(bare(from), say)) });
    // One of a source's may wait for a limit more than the others: the next is whichever is first.
    const [at] = its.flatMap((e) => (e.resets_at == null ? [] : [e.resets_at])).sort();
    return [at === undefined ? text : say("next_from", { text: ours(text), time: clock(at, now) })];
  });
}

/** Without which session it was: the limit is the seat's. */
const bare = (from: From | undefined): From | undefined =>
  from?.kind === "seat" ? { kind: "seat", name: from.name } : from;

/** The table of what waits for `seat`. */
export function queuePage(
  r: readonly Entry[],
  seat: string,
  language: Language,
  now = Date.now(),
): string {
  const say = queueWords(language);
  if (r.length === 0) return say("empty");
  const heads = (["h_stage", "h_mode", "h_from", "h_subject", "h_time"] as const).map((k) =>
    say(k),
  );
  const rows = r.map((e) => [
    ...[e.message.id, e.stage, e.mode ?? "-"],
    ...[senderOf(e.message.from, say), e.message.subject, e.message.ts],
  ]);
  const there = EXPLAINED.filter((w) => r.some((e) => e.stage === w || e.mode === w));
  const meant = language === "zh" ? there.map((w) => `${say(`is_${w}`)}\n`) : [];
  const closed = r.find((e) => e.stage === "closed");
  const hours = hoursWords(language);
  const none =
    closed === undefined
      ? []
      : [
          closed.until == null
            ? hours("queue")
            : hours("queue_until", { time: clock(closed.until, now) }),
        ];
  const waits = (["opening", "first_words"] as const).filter((w) =>
    r.some((e) => e.waits_for === w),
  );
  const held = [
    ...none.map((text) => `closed: ${text}`),
    ...limitedLines(r, seat, now, language),
    ...waits.map((w) => say(`waits_${w}`)),
  ].map((l) => `${l}\n`);
  return [table(["ID", ...heads], rows), ...[held, meant].map((t) => t.join(""))]
    .filter((t) => t !== "")
    .join("\n");
}

export const queue: Command = {
  name: "queue",
  summary: "show a seat's queued, handed and failed messages",
  usage: "batolin queue [<line>:]<seat> [--line <line>]   (a seat named drop: <line>:drop)",
  chinese: true,
  async run(ctx, { positionals }) {
    const language = await ctx.language("stderr");
    const say = queueWords(language);
    if (positionals.length !== 1) throw new UsageError(say("one_seat"));
    const { client, name } = await atSeat(ctx, positionals[0] as string, say);
    const again = (target: string) => `batolin queue ${target}`;
    const r = await waitingFor(ctx, client, name, again, { say, language });
    const out = await ctx.language("stdout");
    ctx.emit(r, () => onLine(client, queuePage(r, name, out)));
    return EXIT.ok;
  },
};
