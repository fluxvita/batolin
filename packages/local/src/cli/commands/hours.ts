// `batolin hours` (4.13 "接活时间", decision 0061): when this computer, or one of its seats, takes no
// work: shown, set for good (`closed`, `clear`), and for now (`close`, `open`, `normal`).

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { type Client, RequestError } from "../../client.ts";
import { ownHub } from "../../cloud/own-hub.ts";
import { theRegistration } from "../../cloud/registrations.ts";
import { resolveHome } from "../../home.ts";
import type { HoursView } from "../../local/hours-requests.ts";
import { DAYS, type Day, type Span } from "../../protocol/hours.ts";
import { untilText } from "../closed-seat.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { olderProcess } from "../older-process.ts";
import { visible } from "../picker.ts";
import { type Language, ours } from "../words/catalogue.ts";
import { type HoursWords, hoursWords } from "../words/hours.ts";

const WEEKDAYS: readonly Day[] = ["mon", "tue", "wed", "thu", "fri"];
const WEEKEND: readonly Day[] = ["sat", "sun"];
const same = (a: readonly Day[], b: readonly Day[]) =>
  a.length === b.length && a.every((d) => b.includes(d));

type Said = ReturnType<HoursWords>;
const joined = (all: readonly Said[], say: HoursWords): Said =>
  all.reduce((one, two) => say("and", { one: ours(one), two: ours(two) }));

function daysText(days: readonly Day[], say: HoursWords): Said {
  if (same(days, DAYS)) return say("daily");
  if (same(days, WEEKDAYS)) return say("weekdays");
  if (same(days, WEEKEND)) return say("weekend");
  return say("on_days", {
    days: ours(
      joined(
        days.map((d) => say(d)),
        say,
      ),
    ),
  });
}

function spansText(spans: readonly Span[], say: HoursWords): Said {
  const each = spans.map(({ days, from, to }) =>
    say("span", { days: ours(daysText(days, say)), from, to }),
  );
  return joined(each, say);
}

/** The page: now first, then the usual hours, then the seats with hours of their own. */
export function hoursPage(
  h: HoursView,
  sources: boolean,
  language: Language,
  hubAway = false,
): string {
  const say = hoursWords(language);
  const until = untilText(h.until, say);
  const out: string[] = ignoredHours(h, language);
  if (h.closed) out.push(say("now_closed", { until, n: h.waiting }));
  else if (h.why === "now") out.push(say("now_open", { until }));
  if (h.spans.length > 0) {
    const spans = ours(say("one", { when: ours(spansText(h.spans, say)) }));
    out.push(say(h.own_seats ? "own" : h.sources ? "others_sources" : "others", { spans }));
  } else out.push(h.closed || h.seats.length > 0 ? say("no_usual") : say("none"));
  for (const s of h.seats) {
    const seat = `${s.line}:${s.seat}`;
    out.push(say("of_seat", { seat, when: ours(spansText(s.spans, say)) }));
    if (s.closed && !h.closed) {
      out.push(say("of_seat_now", { seat, until: untilText(s.until, say) }));
    }
  }
  const any = h.closed || h.spans.length > 0 || h.seats.length > 0;
  if (any && h.tell_others) out.push(say("told"));
  else if (any && hubAway) out.push(say("hub_away"));
  // Said too where there are none, when they are not as the seats: somebody chose that.
  const saidAbove = h.spans.length > 0 && h.sources && !h.own_seats;
  if (any && !saidAbove && (sources || h.sources !== h.own_seats)) {
    out.push(say(h.sources ? "sources_wait" : "sources"));
  }
  return out.join("\n");
}

const SPAN = /^([01]?[0-9]|2[0-3]):([0-5][0-9])-([01]?[0-9]|2[0-3]):([0-5][0-9])$/;

function spanOf(text: string, days: string | undefined, say: HoursWords): Span {
  const m = SPAN.exec(text);
  if (m === null) throw new UsageError(say("bad_span"));
  const [, h1 = "", m1 = "", h2 = "", m2 = ""] = m;
  const span = {
    from: `${h1.padStart(2, "0")}:${m1}`,
    to: `${h2.padStart(2, "0")}:${m2}`,
  };
  if (span.from === span.to) throw new UsageError(say("bad_span"));
  return { days: daysOf(days ?? "daily", say), ...span };
}

function daysOf(text: string, say: HoursWords): readonly Day[] {
  if (text === "daily") return DAYS;
  if (text === "weekdays") return WEEKDAYS;
  if (text === "weekend") return WEEKEND;
  const given = text.split(",");
  if (!given.every((d) => (DAYS as readonly string[]).includes(d))) {
    throw new UsageError(say("bad_days"));
  }
  return DAYS.filter((d) => given.includes(d));
}

function seatsOf(given: unknown, say: HoursWords): { line: string; seat: string }[] {
  return ((given ?? []) as string[]).map((text) => {
    const [line, seat, ...rest] = text.split(":");
    if (!isName(line) || !isName(seat) || rest.length > 0) throw new UsageError(say("bad_seat"));
    return { line: line as string, seat: seat as string };
  });
}

/** `--until`: a time of day, the next there is of it by this computer's clock, or how long. */
export function untilOf(text: string, say: HoursWords, now = Date.now()): string {
  const long = /^([1-9][0-9]{0,4})(m|h)$/.exec(text);
  if (long !== null) {
    const ms = Number(long[1]) * (long[2] === "h" ? 3_600_000 : 60_000);
    return new Date(now + ms).toISOString();
  }
  const time = /^([01]?[0-9]|2[0-3]):([0-5][0-9])$/.exec(text);
  if (time === null) throw new UsageError(say("bad_until"));
  const at = new Date(now);
  at.setHours(Number(time[1]), Number(time[2]), 0, 0);
  if (at.getTime() <= now) {
    at.setDate(at.getDate() + 1);
    at.setHours(Number(time[1]), Number(time[2]), 0, 0);
  }
  return at.toISOString();
}

async function ask(
  ctx: CommandContext,
  op: "hours.get" | "hours.set" | "hours.now",
  params: Record<string, unknown> = {},
  client?: Client,
): Promise<HoursView> {
  const connected = client ?? (await ctx.connect());
  if (connected.caller.kind !== "operator") {
    const message = hoursWords(await ctx.language("stderr"))("operators");
    throw new RequestError({ code: "not_allowed", message });
  }
  try {
    return (await connected.request(op, params, { signal: ctx.signal })) as HoursView;
  } catch (err) {
    throw err instanceof RequestError ? olderProcess(err) : err;
  }
}

/** Whether this computer is of a hub that does not run on it: it is not told until when (5.10). */
function hubAway(env: CommandContext["env"]): boolean {
  try {
    const home = resolveHome(env);
    const { cloud } = theRegistration(home);
    return cloud.kind === "present" && ownHub(home, cloud.file) === null;
  } catch {
    return false;
  }
}

/** Whether a source is on any line here: only then is there something to say of them. */
async function hasSources(ctx: CommandContext, client: Client): Promise<boolean> {
  const lines = (await client.request("line.list", {}, { signal: ctx.signal })) as {
    sources?: number;
  }[];
  return lines.some((l) => (l.sources ?? 0) > 0);
}

export const hours: Command = {
  name: "hours",
  summary: "show when this computer takes no work, and whether it does now",
  usage: "batolin hours   (to change them: batolin hours closed, clear, close, open, normal)",
  chinese: true,
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw new UsageError(this.usage);
    const client = await ctx.connect();
    const h = await ask(ctx, "hours.get", {}, client);
    const sources = ctx.json ? false : await hasSources(ctx, client);
    const out = await ctx.language("stdout");
    const away = !ctx.json && hubAway(ctx.env);
    ctx.emit(h, () => hoursPage(h, sources, out, away));
    return EXIT.ok;
  },
};

export const hoursClosed: Command = {
  name: "hours closed",
  summary: "set the hours in which this computer, or a seat, takes no work",
  usage:
    "batolin hours closed <from>-<to> [--days daily|weekdays|weekend|mon,wed,…] [--add] [--seat <line>:<seat>]… [--own-seats] [--sources|--no-sources] [--tell-others]",
  chinese: true,
  options: {
    days: { type: "string" },
    add: { type: "boolean" },
    seat: { type: "string", multiple: true },
    "own-seats": { type: "boolean" },
    sources: { type: "boolean" },
    "no-sources": { type: "boolean" },
    "tell-others": { type: "boolean" },
  },
  async run(ctx, { values, positionals }) {
    const say = hoursWords(await ctx.language("stderr"));
    if (positionals.length !== 1) throw new UsageError(say("bad_span"));
    const span = spanOf(positionals[0] as string, values["days"] as string | undefined, say);
    const seats = seatsOf(values["seat"], say);
    for (const option of ["own-seats", "sources", "no-sources", "tell-others"]) {
      if (seats.length > 0 && values[option] === true) {
        throw new UsageError(say("whole_only", { option: `--${option}` }));
      }
    }
    const [held, through] = [values["sources"] === true, values["no-sources"] === true];
    if (held && through) throw new UsageError(say("sources_both"));
    const add = values["add"] === true;
    const client = await ctx.connect();
    let h = await ask(ctx, "hours.get", {}, client);
    const flag = (option: string, was: boolean) => values[option] === true || (add && was);
    if (seats.length === 0) {
      h = await ask(
        ctx,
        "hours.set",
        {
          spans: [...(add ? h.spans : []), span],
          own_seats: flag("own-seats", h.own_seats),
          // Not said: as the seats; with --add, as it was.
          ...(held || through ? { sources: held } : add ? {} : { sources: null }),
          tell_others: flag("tell-others", h.tell_others),
        },
        client,
      );
    }
    for (const { line, seat } of seats) {
      const its = h.seats.find((s) => s.line === line && s.seat === seat)?.spans ?? [];
      const spans = [...(add ? its : []), span];
      h = await ask(ctx, "hours.set", { line, seat, spans }, client);
    }
    const out = await ctx.language("stdout");
    ctx.emit(h, () =>
      [hoursWords(out)("set", { time: span.to }), hoursPage(h, false, out)].join("\n"),
    );
    return EXIT.ok;
  },
};

export const hoursClear: Command = {
  name: "hours clear",
  summary: "take the hours without work away: work is taken at any time again",
  usage: "batolin hours clear [--seat <line>:<seat>]…",
  chinese: true,
  options: { seat: { type: "string", multiple: true } },
  async run(ctx, { values, positionals }) {
    const say = hoursWords(await ctx.language("stderr"));
    if (positionals.length > 0) throw new UsageError(this.usage);
    const seats = seatsOf(values["seat"], say);
    const client = await ctx.connect();
    let h: HoursView | null = null;
    for (const of of seats) h = await ask(ctx, "hours.set", { ...of, spans: [] }, client);
    h ??= await ask(
      ctx,
      "hours.set",
      { spans: [], own_seats: false, sources: null, tell_others: false },
      client,
    );
    const done = h;
    const out = await ctx.language("stdout");
    const its = hoursWords(out);
    ctx.emit(done, () =>
      seats.length > 0
        ? seats.map((s) => its("cleared_seat", { seat: `${s.line}:${s.seat}` })).join("\n")
        : done.closed || done.seats.length > 0
          ? hoursPage(done, false, out)
          : its("cleared"),
    );
    return EXIT.ok;
  },
};

function forNow(name: "close" | "open"): Command {
  return {
    name: `hours ${name}`,
    summary:
      name === "close"
        ? "take no work from now on, until a time or until the usual hours next take it"
        : "take work now, until a time or until the usual hours next begin",
    usage: `batolin hours ${name} [--until <time or how long>]`,
    chinese: true,
    options: { until: { type: "string" } },
    async run(ctx, { values, positionals }) {
      const say = hoursWords(await ctx.language("stderr"));
      if (positionals.length > 0) throw new UsageError(this.usage);
      const until = values["until"];
      const h = await ask(ctx, "hours.now", {
        state: name === "close" ? "closed" : "open",
        ...(typeof until === "string" ? { until: untilOf(until, say) } : {}),
      });
      const its = hoursWords(await ctx.language("stdout"));
      ctx.emit(h, () => {
        const till = untilText(h.until, its);
        if (name === "close") return its("close", { until: till });
        const open = h.until === null ? its("open_always") : its("open", { until: till });
        const still = h.seats.filter((s) => s.closed).map((s) => `${s.line}:${s.seat}`);
        if (still.length === 0) return open;
        const those = { seats: still.join(", "), seat: still.join(" --seat ") };
        return [open, its("still", those)].join("\n");
      });
      return EXIT.ok;
    },
  };
}

export const hoursClose = forNow("close");
export const hoursOpen = forNow("open");

export const hoursNormal: Command = {
  name: "hours normal",
  summary: "back to the usual hours at once",
  usage: "batolin hours normal",
  chinese: true,
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw new UsageError(this.usage);
    const h = await ask(ctx, "hours.now", { state: "normal" });
    const out = await ctx.language("stdout");
    ctx.emit(h, () => [hoursWords(out)("normal"), hoursPage(h, false, out)].join("\n"));
    return EXIT.ok;
  },
};

/** The seats whose messages have waited long, a sentence each (status, doctor). */
export function longWaits(h: HoursView, language: Language): string[] {
  const say = hoursWords(language);
  return h.waiting_long.map(({ line, seat, count }) =>
    say("long", { seat: `${line}:${seat}`, n: count }),
  );
}

/** What is written of the hours and is not in effect, a sentence each (hours, doctor). */
export function ignoredHours(h: HoursView, language: Language): string[] {
  const say = hoursWords(language);
  return h.ignored.map((what) => say("ignored", { what: visible(what) }));
}

/** Before status's table: that this computer takes no work now (4.13); null while it does. */
export async function closedLine(
  ctx: Pick<CommandContext, "signal">,
  client: Client,
  language: Language,
): Promise<{ closed: boolean; lines: string[] } | null> {
  if (client.caller.kind !== "operator") return null;
  let h: HoursView;
  try {
    h = (await client.request("hours.get", {}, { signal: ctx.signal })) as HoursView;
  } catch (err) {
    // An earlier batolin runs, which has none.
    if (err instanceof RequestError) return null;
    throw err;
  }
  const say = hoursWords(language);
  const lines = longWaits(h, language);
  if (h.closed) lines.unshift(say("status", { until: untilText(h.until, say), n: h.waiting }));
  return lines.length === 0 ? null : { closed: h.closed, lines };
}
