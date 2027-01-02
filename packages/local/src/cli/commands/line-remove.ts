// `batolin line remove <line>` and `batolin line keep <line>` (4.13 "删除一条 line", decision 0047):
// a line taken away whole, on this computer and, by its owner, on the hub. What goes is listed
// first and asked once: nobody is told afterwards what was still waiting. Operators only.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { AdvisedError, type Client, RequestError } from "../../client.ts";
import { quoted } from "../../names.ts";
import { drawn, yesNoIn } from "../asking.ts";
import { cloudLines, proposeAndWait, timeoutOf } from "../cloud-lines.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { viaHub } from "../hub-connection.ts";
import { copyGoesToo } from "../kept-copy.ts";
import { visible } from "../picker.ts";
import { LeftPending, type WaitDeps } from "../proposal-wait.ts";
import { inARow, type Language, ours } from "../words/catalogue.ts";
import { type LineRemoveWords, lineRemoveWords } from "../words/line-remove.ts";
import { operator } from "./account.ts";
import { interactive } from "./hub.ts";

/** line.remove with `check` (4.14): what is on the line here. */
interface Here {
  line: string;
  joined: boolean;
  view: "owner" | "collaborator" | null;
  current: boolean;
  seats: { seat: string; state: string; started: boolean; declared: boolean }[];
  sources: string[];
  queued: number;
  declared: number;
  rules_file: string | null;
}

/** line.contents (5.11): what is on it on the hub. */
interface OnHub {
  devices: { device_name: string; connected: boolean; seats: string[]; sources: string[] }[];
  collaborators: {
    user: string;
    name: string | null;
    devices: number;
    seats: string[];
    sources: string[];
  }[];
  queued: number;
}

/** line.remove's reply (4.14). */
interface Removed {
  line: string;
  seats: string[];
  sources: string[];
  dropped: number;
  moved_to: string | null;
  current: string | null;
}

/** Replaced by tests: whether there is a person, and what they answer and choose. */
export const lineRemoveHooks = {
  interactive,
  yes: (ctx: CommandContext, question: string, language: Language) =>
    yesNoIn(language)(ctx, question),
  choose: (ctx: CommandContext, title: string, options: readonly string[], language: Language) =>
    drawn(
      ctx,
      { title },
      options.map((label) => ({ label })),
      { language },
    ),
};

/** "seats a, b; sources c", or that there are none. */
function names(o: { seats: string[]; sources: string[] }, language: Language) {
  const say = lineRemoveWords(language);
  const row = (all: readonly string[]) => inARow(all.map(visible), language);
  const [seats, sources] = [{ names: row(o.seats) }, { names: row(o.sources) }];
  const of = {
    seats: ours(say(o.seats.length === 1 ? "a_seat" : "some_seats", seats)),
    sources: ours(say(o.sources.length === 1 ? "a_source" : "some_sources", sources)),
  };
  if (o.seats.length === 0) return o.sources.length === 0 ? ours(say("none")) : of.sources;
  return o.sources.length === 0 ? of.seats : ours(say("both", of));
}

/** What goes on this computer, a line each: what is lost first, what is not touched last. */
export function hereLines(h: Here, language: Language = "en"): string[] {
  const say = lineRemoveWords(language);
  const seat = (s: Here["seats"][number]) =>
    say(s.started ? "seat_started" : "seat", { seat: visible(s.seat), state: visible(s.state) });
  const open = h.seats.some((s) => !s.started && !["stopped", "failed"].includes(s.state));
  const n = h.seats.length;
  const seats = ours(h.seats.map(seat).join(language === "zh" ? "；" : "; "));
  const sources = inARow(h.sources.map(visible), language);
  return [
    say("here", { line: visible(h.line) }),
    h.queued === 0 ? say("none_waits") : say("lost", { n: h.queued }),
    n === 0 ? say("no_seats") : say("seats", { n, seats }),
    ...(h.sources.length === 0 ? [] : [say("sources", { n: h.sources.length, names: sources })]),
    ...(h.declared === 0 ? [] : [say("declared", { n: h.declared })]),
    ...(h.rules_file === null ? [] : [say("rules_file", { path: visible(h.rules_file) })]),
    ...(open ? [say("sessions")] : []),
  ];
}

/**
 * The owner's computers but this one, which goes by the name `own` there. Names may be alike: of
 * several, the one that is this is connected and has the seats and sources that are here; one is
 * left out at most, so that another is never missed.
 */
function otherComputers(h: OnHub, own: string | null, here: Here | null): OnHub["devices"] {
  const seats = new Set(here?.seats.map((s) => s.seat));
  const sources = new Set(here?.sources);
  const fits = (d: OnHub["devices"][number]) =>
    (d.connected ? 1 : 0) +
    (d.seats.length === seats.size && d.seats.every((s) => seats.has(s)) ? 2 : 0) +
    (d.sources.length === sources.size && d.sources.every((s) => sources.has(s)) ? 2 : 0);
  let mine = -1;
  h.devices.forEach((d, i) => {
    const best = h.devices[mine];
    if (d.device_name === own && (best === undefined || fits(d) > fits(best))) mine = i;
  });
  return h.devices.filter((_d, i) => i !== mine);
}

/**
 * What goes on the hub, and what becomes of the other computers. `own`: this one's name there, null
 * when it takes no part; `here`: what is on the line on it.
 */
export function hubLines(
  line: string,
  h: OnHub,
  own: string | null,
  here: Here | null = null,
  language: Language = "en",
): string[] {
  const say = lineRemoveWords(language);
  const others = otherComputers(h, own, here);
  const on = { line: visible(line) };
  return [
    say("on_hub", on),
    ...(h.queued === 0 ? [] : [say("lost_on_hub", { n: h.queued })]),
    ...(others.length === 0
      ? []
      : [
          say(others.length === 1 ? "other_computer" : "other_computers", on),
          ...others.map((d) =>
            say(d.connected ? "computer" : "computer_off", {
              ...{ name: quoted(d.device_name), what: names(d, language) },
            }),
          ),
        ]),
    ...(h.collaborators.length === 0
      ? []
      : [
          say("collaborators"),
          ...h.collaborators.map((c) =>
            say("collaborator", {
              name: c.name === null ? visible(c.user) : quoted(c.name),
              ...{ n: c.devices, what: names(c, language) },
            }),
          ),
        ]),
  ];
}

const contentsOf = (
  ctx: CommandContext,
  client: Client,
  line: string,
  wait: boolean,
  language: Language,
) => {
  const params = { operation: "line.contents", params: { line } };
  return (
    wait
      ? viaHub(ctx, client, "cloud.control", params, language)
      : client.request("cloud.control", params, { signal: ctx.signal })
  ) as Promise<OnHub>;
};

/** What is on it on the hub, for its owner; an old hub, or none reached, said with what to do. */
async function ownersContents(
  ctx: CommandContext,
  client: Client,
  line: string,
  onHubOnly: boolean,
  language: Language,
): Promise<OnHub> {
  const say = lineRemoveWords(language);
  try {
    return await contentsOf(ctx, client, line, true, language);
  } catch (err) {
    if (!(err instanceof RequestError)) throw err;
    if (err.code === "unknown_op") {
      throw new AdvisedError("unknown_op", say("old_hub"), [say("old_hub_then")]);
    }
    if (err.code === "offline") {
      throw new AdvisedError("offline", say("no_hub", { line }), [
        say("no_hub_then"),
        ...(onHubOnly ? [] : [say("no_hub_or", { line })]),
      ]);
    }
    throw err;
  }
}

/** Whether this user owns a line of that name on the hub, as far as can be told without waiting. */
async function ownsOnHub(ctx: CommandContext, client: Client, line: string): Promise<boolean> {
  try {
    await contentsOf(ctx, client, line, false, "en");
    return true;
  } catch (err) {
    if (err instanceof RequestError) return false;
    throw err;
  }
}

/** The person says yes; false when they do not. --yes says it for them. */
async function agreed(
  ctx: CommandContext,
  line: string,
  yes: boolean,
  language: Language,
): Promise<boolean> {
  const say = lineRemoveWords(language);
  if (yes) return true;
  if (!lineRemoveHooks.interactive(ctx)) throw new UsageError(say("needs_yes"));
  if (await lineRemoveHooks.yes(ctx, say("remove", { line }), language)) return true;
  ctx.stderr.write(`${say("nothing_changed")}\n`);
  return false;
}

/** The line to use after the one removed: --use's, or the person's choice; null: none needed. */
async function nextLine(
  ctx: CommandContext,
  client: Client,
  here: Here,
  given: string | undefined,
  language: Language,
): Promise<string | null | "none"> {
  const say = lineRemoveWords(language);
  const { line } = here;
  if (!here.current) {
    if (given !== undefined) {
      ctx.stderr.write(`${say("use_idle", { line })}\n`);
    }
    return null;
  }
  if (given !== undefined) return given;
  if (!lineRemoveHooks.interactive(ctx)) {
    throw new UsageError(say("name_next", { line }));
  }
  const listed = (await client.request("line.list", {}, { signal: ctx.signal })) as {
    line: string;
  }[];
  // default first: every computer has it, whatever else there is.
  const others = [
    "default",
    ...listed.map((l) => l.line).filter((l) => l !== here.line && l !== "default"),
  ];
  const at = await lineRemoveHooks.choose(ctx, say("which_next", { line }), others, language);
  if (typeof at === "number") return others[at] ?? "none";
  ctx.stderr.write(`${say("nothing_changed")}\n`);
  return "none";
}

/** Has the hub remove it: proposed, confirmed on the spot; the proposal's id. */
async function removeOnHub(
  ctx: CommandContext,
  client: Client,
  line: string,
  values: Record<string, unknown>,
  after: string | null,
  deps: WaitDeps,
  language: Language,
): Promise<string> {
  const say = lineRemoveWords(language);
  // The question was asked already, with the list: only the passphrase is left to give.
  const said =
    lineRemoveHooks.interactive(ctx) && deps.ask === undefined
      ? { ...deps, ask: async () => "confirm" as const }
      : deps;
  try {
    return await proposeAndWait(
      ctx,
      client,
      {
        command: "batolin line remove",
        kind: "line.remove",
        params: { line },
        toConfirm: say("confirm_at", { line }),
        language,
        what: say("removing", { line }),
        unchanged: say("stays", { line }),
        values,
      },
      said,
    );
  } catch (err) {
    if (!(err instanceof LeftPending) || after === null) throw err;
    const { proposalId: proposal_id, confirmBy } = err;
    throw new LeftPending({ proposal_id, confirm_url: null, confirm_by: confirmBy ?? null }, after);
  }
}

/** `line remove`, its waits replaceable by tests. */
export function lineRemoveCommand(deps: WaitDeps = {}): Command {
  return {
    name: "line remove",
    summary: "remove a line: its seats, queues and rules here, and on the hub when it is yours",
    usage:
      "batolin line remove <line> [--use <line>] [--yes] [--timeout <seconds>] [--passphrase-file <path>]\n" +
      "       batolin line remove <line> --on-hub [--yes] [--timeout <seconds>] [--passphrase-file <path>]",
    options: {
      use: { type: "string" },
      "on-hub": { type: "boolean" },
      yes: { type: "boolean" },
      timeout: { type: "string" },
      "passphrase-file": { type: "string" },
    },
    chinese: true,
    async run(ctx, { values, positionals }) {
      const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
      const say = lineRemoveWords(language);
      if (positionals.length !== 1) throw new UsageError(say("one_line"));
      const line = positionals[0] as string;
      const bad = (given: string) =>
        new UsageError(say("bad_line", { given: JSON.stringify(given) }));
      if (!isName(line)) throw bad(line);
      const use = typeof values["use"] === "string" ? values["use"] : undefined;
      if (use !== undefined && !isName(use)) throw bad(use);
      if (use === line) throw new UsageError(say("another"));
      timeoutOf(values, language);
      const yes = values["yes"] === true;
      const client = await operator(ctx, "batolin line remove");
      const tell = (lines: string[]) => ctx.stderr.write(`${lines.join("\n")}\n`);

      if (values["on-hub"] === true) {
        if (use !== undefined) throw new UsageError(say("no_use"));
        const { lines } = await cloudLines(ctx, client, language);
        if (lines.includes(line)) {
          throw new UsageError(say("takes_part", { line }));
        }
        let contents: OnHub;
        try {
          contents = await ownersContents(ctx, client, line, true, language);
        } catch (err) {
          if (err instanceof RequestError && err.code === "not_allowed") {
            throw new UsageError(say("none_of_yours", { line }));
          }
          throw err;
        }
        const too = await copyGoesToo(ctx, client, language);
        tell([
          ...hubLines(line, contents, null, null, language),
          ...(too === null ? [] : [`  ${too}`]),
        ]);
        if (!(await agreed(ctx, line, yes, language))) return EXIT.ok;
        await removeOnHub(ctx, client, line, values, null, deps, language);
        ctx.emit({ line, on_hub: true }, () => lineRemoveWords(out)("gone_hub", { line }));
        return EXIT.ok;
      }

      if (line === "default") {
        throw new RequestError({ code: "not_allowed", message: say("default_stays") });
      }
      if (use !== undefined && use !== "default") {
        const listed = (await client.request("line.list", {}, { signal: ctx.signal })) as {
          line: string;
        }[];
        if (!listed.some((l) => l.line === use)) {
          throw new RequestError({
            ...{ code: "bad_request", message: say("no_such_use", { line: use }) },
          });
        }
      }
      let here: Here;
      try {
        here = (await client.request(
          "line.remove",
          { line, check: true, ...(use === undefined ? {} : { use }) },
          { signal: ctx.signal },
        )) as Here;
      } catch (err) {
        const none = err instanceof RequestError && err.code === "not_found";
        if (!none) throw err;
        const onHub = await ownsOnHub(ctx, client, line);
        throw new AdvisedError(
          "not_found",
          say("no_such", { line }),
          onHub ? [say("yours_on_hub", { line })] : [],
        );
      }
      // Whose it is not known yet (null): the hub says, and refuses one that is not this user's.
      const owned = here.joined && here.view !== "collaborator";
      if (owned) {
        const contents = await ownersContents(ctx, client, line, false, language);
        // Which of them is this computer, by the hub's word: cloud.json may have an older name.
        const mine = (await viaHub(ctx, client, "cloud.devices", {}, language)) as {
          name?: unknown;
          self?: unknown;
        }[];
        const own = Array.isArray(mine) ? mine.find((d) => d.self === true)?.name : null;
        const too = await copyGoesToo(ctx, client, language);
        tell([
          ...hubLines(line, contents, typeof own === "string" ? own : null, here, language),
          ...hereLines(here, language),
          ...(too === null ? [] : [`  ${too}`]),
        ]);
      } else {
        tell([...hereLines(here, language), ...(here.joined ? [say("leaves", { line })] : [])]);
      }
      const next = await nextLine(ctx, client, here, use, language);
      if (next === "none") return EXIT.ok;
      // Whatever would stop it here (the line after it, config.json) is found before the question,
      // and before the hub is asked: what goes there does not come back.
      await client.request(
        "line.remove",
        { line, check: true, ...(next === null ? {} : { use: next }) },
        { signal: ctx.signal },
      );
      if (!(await agreed(ctx, line, yes, language))) return EXIT.ok;
      const id = owned
        ? await removeOnHub(ctx, client, line, values, say("by_itself", { line }), deps, language)
        : null;
      let r: Removed;
      try {
        r = (await client.request(
          "line.remove",
          {
            line,
            ...(next === null ? {} : { use: next }),
            ...(id === null ? {} : { proposal_id: id }),
          },
          { signal: ctx.signal },
        )) as Removed;
      } catch (err) {
        if (id !== null) {
          ctx.stderr.write(`${say("not_cleared", { line })}\n`);
        }
        throw err;
      }
      const elsewhere = !here.joined && (await ownsOnHub(ctx, client, line));
      ctx.emit(r, () => removedText(r, owned, elsewhere, out));
      return EXIT.ok;
    },
  };
}

function removedText(r: Removed, onHub: boolean, elsewhere: boolean, language: Language): string {
  const say: LineRemoveWords = lineRemoveWords(language);
  const { line } = r;
  const went = [
    say("n_seats", { n: r.seats.length }),
    ...(r.sources.length === 0 ? [] : [say("n_sources", { n: r.sources.length })]),
    ...(r.dropped === 0 ? [] : [say("n_lost", { n: r.dropped })]),
  ];
  const what = ours(went.join(language === "zh" ? "，" : ", "));
  return [
    say(onHub ? "gone_both" : "gone_here", { line, what }),
    ...(r.moved_to === null ? [] : [say("rules_kept", { path: r.moved_to })]),
    ...(r.current === null ? [] : [say("now_current", { line: r.current })]),
    ...(elsewhere ? [say("another_on_hub", { line })] : []),
  ].join("\n");
}

export const lineRemove: Command = lineRemoveCommand();

export const lineKeep: Command = {
  name: "line keep",
  summary:
    "keep a line that is gone from the hub, or that you are no longer on, as this computer's own",
  usage: "batolin line keep <line>",
  async run(ctx, { positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes one line");
    const line = positionals[0] as string;
    if (!isName(line)) throw new UsageError(`${JSON.stringify(line)} is not a line name`);
    const client = await operator(ctx, "batolin line keep");
    await client.request("line.keep", { line }, { signal: ctx.signal });
    ctx.emit(
      { line },
      () => `line ${line} stays, on this computer only: its seats and messages are kept`,
    );
    return EXIT.ok;
  },
};
