// `batolin stats [<line>]` (4.13; 4.14 log.stats, #897): how many messages the seats on this computer
// had, and how long they took, a wait on purpose told apart. A person's: who writes to whom tells
// who works with whom.

import { RequestError } from "../../client.ts";
import type { Otherwise, Party, SeatStats, Stats, Times } from "../../local/stats.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { olderProcess } from "../older-process.ts";
import { visible, width } from "../picker.ts";
import { isSession } from "../setup-run.ts";
import { str } from "../text.ts";
import { inARow, type Language, type Ours, ours } from "../words/catalogue.ts";
import { type StatsWords, statsWords } from "../words/stats.ts";

const MINUTE = 60_000;
const UNITS = { m: MINUTE, h: 60 * MINUTE, d: 24 * 60 * MINUTE } as const;
const SPANS = { m: "minutes", h: "hours", d: "days" } as const;

interface Since {
  ms: number;
  n: number;
  unit: keyof typeof UNITS;
}

function sinceOf(given: string | undefined, say: StatsWords): Since {
  const m = /^([1-9][0-9]{0,4})([mhd])$/.exec(given ?? "24h");
  if (m === null) throw new UsageError(say("since_form"));
  const unit = m[2] as keyof typeof UNITS;
  return { ms: Number(m[1]) * UNITS[unit], n: Number(m[1]), unit };
}

/** A length of time as two figures at most tell it. */
export function took(ms: number, say: StatsWords): string {
  const n = (v: number) => ({ n: v });
  if (ms < 9_950) return say("ms", n(Math.round(ms / 100) / 10));
  if (ms < 59_500) return say("s", n(Math.round(ms / 1000)));
  if (ms < 59.5 * MINUTE) return say("min", n(Math.round(ms / MINUTE)));
  if (ms < 47.5 * UNITS.h) return say("h", n(Math.round(ms / UNITS.h)));
  return say("d", n(Math.round(ms / UNITS.d)));
}

/** Columns two spaces apart, under headings that may each stand over several. */
function columns(over: readonly [string, number][], rows: readonly string[][]): string[] {
  const widths = (rows[0] ?? []).map((_, i) => Math.max(...rows.map((r) => width(r[i] ?? ""))));
  let at = 0;
  for (const [title, n] of over) {
    const last = at + n - 1;
    const have = widths.slice(at, at + n).reduce((sum, w) => sum + w, 2 * (n - 1));
    widths[last] = (widths[last] ?? 0) + Math.max(0, width(title) - have);
    at += n;
  }
  const pad = (text: string, w: number) => text + " ".repeat(Math.max(0, w - width(text)));
  let from = 0;
  const heading = over.map(([title, n]) => {
    const w = widths.slice(from, from + n).reduce((sum, x) => sum + x, 2 * (n - 1));
    from += n;
    return pad(title, w);
  });
  return [heading, ...rows.map((r) => r.map((c, i) => pad(c, widths[i] ?? 0)))].map((r) =>
    r.join("  ").trimEnd(),
  );
}

const NOT_TIMED = ["not_open", "failed", "limited", "urgent", "along", "unclear"] as const;
const LOST = ["rejected", "expired", "not_sent", "failed", "dropped"] as const;

export function statsPage(s: Stats, since: Since, language: Language): string[] {
  const say = statsWords(language);
  const span = ours(say(SPANS[since.unit], { n: since.n }));
  const seats = s.seats.filter((x) => x.received > 0 || x.sent > 0);
  // The log is kept for so long: what was asked for before that is not in it.
  const short = Date.parse(s.to) - Date.parse(s.from) < since.ms - MINUTE;
  const kept = short ? [say("kept", { time: localTime(s.from) })] : [];
  if (seats.length === 0) return [say("nothing", { line: s.line, span }), ...kept];

  const time = (ms: number | null) => (ms === null ? "-" : took(ms, say));
  const both = (t: Times) => [time(t.half), time(t.most)];
  const rows = seats.map((x) => [
    ...[x.seat, String(x.received), String(x.sent)],
    ...[...both(x.free), ...both(x.turn), time(x.answered.half)],
  ]);
  const under = [say("half"), say("most")];
  const over: [string, number][] = [
    ...[say("seat"), say("received"), say("sent")].map((t): [string, number] => [t, 1]),
    [say("free"), 2],
    [say("turn"), 2],
    [say("answered"), 1],
  ];
  const notes = seats.flatMap((x) => {
    const n = (k: (typeof NOT_TIMED)[number]) =>
      k in x.otherwise ? x.otherwise[k as Otherwise] : (x[k as keyof SeatStats] as number);
    const why = NOT_TIMED.filter((k) => n(k) > 0).map((k) => say(k, { n: n(k) }));
    const all = NOT_TIMED.reduce((sum, k) => sum + n(k), 0);
    return all === 0
      ? []
      : [say("not_timed", { seat: x.seat, n: all, why: listed(why, language) })];
  });
  const lost = LOST.filter((k) => s.not_delivered[k] > 0);
  const total = lost.reduce((sum, k) => sum + s.not_delivered[k], 0);
  const party = (p: Party): string =>
    p.kind === "others"
      ? say("others")
      : p.kind === "person"
        ? say("person")
        : p.kind === "source"
          ? say("source", { name: visible(p.name ?? "?") })
          : visible(p.name ?? "?");
  const list = listed(
    s.pairs.map((p) => `${party(p.from)} → ${party(p.to)} ${p.n}`),
    language,
  );
  return [
    say("head", { line: s.line, span }),
    ...kept,
    "",
    ...columns(over, [["", "", "", ...under, ...under, say("half")], ...rows]),
    "",
    say("speed", { time: ours(took(s.gather_ms, say)) }),
    ...(rows.some((r) => r.includes("-")) ? [say("few")] : []),
    ...notes,
    ...(total === 0
      ? []
      : [
          say("lost", {
            n: total,
            why: listed(
              lost.map((k) => say(`lost_${k}`, { n: s.not_delivered[k] })),
              language,
            ),
          }),
        ]),
    ...(s.pairs.length === 0
      ? []
      : [
          "",
          s.pairs_more === 0
            ? say("pairs", { list })
            : say("pairs_more", { list, n: s.pairs_more }),
        ]),
  ];
}

const listed = (texts: readonly string[], language: Language): Ours =>
  ours(inARow(texts, language));

/** A moment as this computer's clock has it, to the minute. */
function localTime(at: string): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

async function ask(ctx: CommandContext, named: string | undefined, since: Since): Promise<Stats> {
  const client = await ctx.connect(named === undefined ? {} : { line: named });
  const from = new Date(Date.now() - since.ms).toISOString();
  try {
    return (await client.request("log.stats", { from }, { signal: ctx.signal })) as Stats;
  } catch (err) {
    throw err instanceof RequestError ? olderProcess(err) : err;
  }
}

export const stats: Command = {
  name: "stats",
  summary: "how many messages the seats on this computer had, and how long they took",
  usage: "batolin stats [<line>] [--since <30m|24h|7d>]",
  options: { since: { type: "string" } },
  chinese: true,
  async run(ctx, { values, positionals }) {
    const say = statsWords(await ctx.language("stderr"));
    if (positionals.length > 1) throw new UsageError(say("one_line"));
    const named = positionals[0];
    if (named !== undefined && (ctx.line ?? named) !== named) {
      throw new UsageError(say("two_lines", { named, line: ctx.line as string }));
    }
    const since = sinceOf(str(values["since"]), say);
    if (await isSession(ctx, null)) {
      throw new RequestError({ code: "not_allowed", message: say("operators") });
    }
    const out = await ctx.language("stdout");
    const s = await ask(ctx, named, since);
    ctx.emit(s, () => statsPage(s, since, out).join("\n"));
    return EXIT.ok;
  },
};
