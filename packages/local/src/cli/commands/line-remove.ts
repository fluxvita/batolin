// `batolin line remove <line>` and `batolin line keep <line>` (4.13 "删除一条 line", decision 0047):
// a line taken away whole, on this computer and, by its owner, on the hub. What goes is listed
// first and asked once: nobody is told afterwards what was still waiting. Operators only.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { AdvisedError, type Client, RequestError } from "../../client.ts";
import { quoted } from "../../names.ts";
import { drawn, yesNo } from "../asking.ts";
import { cloudLines, proposeAndWait, timeoutOf } from "../cloud-lines.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { viaHub } from "../hub-connection.ts";
import { copyGoesToo } from "../kept-copy.ts";
import { visible } from "../picker.ts";
import { LeftPending, type WaitDeps } from "../proposal-wait.ts";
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
  yes: yesNo,
  choose: (ctx: CommandContext, title: string, options: readonly string[]) =>
    drawn(
      ctx,
      { title },
      options.map((label) => ({ label })),
      { language: "en" },
    ),
};

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (names: readonly string[]) => names.map(visible).join(", ");
/** "seats a, b; sources c", or that there are none. */
const names = (o: { seats: string[]; sources: string[] }) =>
  [
    ...(o.seats.length === 0
      ? []
      : [`${o.seats.length === 1 ? "seat" : "seats"} ${list(o.seats)}`]),
    ...(o.sources.length === 0
      ? []
      : [`${o.sources.length === 1 ? "source" : "sources"} ${list(o.sources)}`]),
  ].join("; ") || "no seats";

const lost = (n: number) =>
  n === 1
    ? "it is lost, and who sent it is not told"
    : "they are lost, and who sent them is not told";

/** What goes on this computer, a line each. */
export function hereLines(h: Here): string[] {
  const how = (s: Here["seats"][number]) =>
    [s.state, ...(s.started ? ["batolin started it, and stops it now"] : [])]
      .map(visible)
      .join(", ");
  const open = h.seats.some((s) => !s.started && !["stopped", "failed"].includes(s.state));
  return [
    `line ${visible(h.line)} is removed from this computer, for good:`,
    ...(h.seats.length === 0
      ? ["  no seats"]
      : [
          `  ${count(h.seats.length, "seat")}: ${h.seats.map((s) => `${visible(s.seat)} (${how(s)})`).join("; ")}`,
        ]),
    ...(open ? ["  sessions you opened go on, without a seat"] : []),
    ...(h.sources.length === 0
      ? []
      : [`  ${count(h.sources.length, "source")}: ${list(h.sources)}`]),
    h.queued === 0
      ? "  no message waits"
      : `  ${count(h.queued, "message")} not delivered yet: ${lost(h.queued)}`,
    ...(h.declared === 0
      ? []
      : [`  ${count(h.declared, "declaration")} in config.json (a backup is made)`]),
    ...(h.rules_file === null
      ? []
      : [`  its rules file, moved aside, not deleted: ${visible(h.rules_file)}`]),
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
): string[] {
  const others = otherComputers(h, own, here);
  return [
    `line ${visible(line)} is removed from the hub, for good: its rules and its names go, and the name can be used again`,
    ...(h.queued === 0
      ? []
      : [
          `  ${count(h.queued, "message")} on the hub, not delivered yet: ${h.queued === 1 ? "it is" : "they are"} lost`,
        ]),
    ...(others.length === 0
      ? []
      : [
          `  your other ${others.length === 1 ? "computer" : "computers"}, each clearing its own in 7 days unless you keep the line there (batolin line keep ${visible(line)}):`,
          ...others.map(
            (d) => `    ${quoted(d.device_name)}${d.connected ? "" : " (off now)"}: ${names(d)}`,
          ),
        ]),
    ...(h.collaborators.length === 0
      ? []
      : [
          "  collaborators, who only leave it; nothing is cleared on their computers:",
          ...h.collaborators.map(
            (c) =>
              `    ${c.name === null ? visible(c.user) : quoted(c.name)}: ${count(c.devices, "computer")}, ${names(c)}`,
          ),
        ]),
  ];
}

const contentsOf = (ctx: CommandContext, client: Client, line: string, wait: boolean) => {
  const params = { operation: "line.contents", params: { line } };
  return (
    wait
      ? viaHub(ctx, client, "cloud.control", params, "en")
      : client.request("cloud.control", params, { signal: ctx.signal })
  ) as Promise<OnHub>;
};

/** What is on it on the hub, for its owner; an old hub, or none reached, said with what to do. */
async function ownersContents(
  ctx: CommandContext,
  client: Client,
  line: string,
  onHubOnly: boolean,
): Promise<OnHub> {
  try {
    return await contentsOf(ctx, client, line, true);
  } catch (err) {
    if (!(err instanceof RequestError)) throw err;
    if (err.code === "unknown_op") {
      throw new AdvisedError(
        "unknown_op",
        `the hub runs a batolin that cannot remove a line: nothing changed`,
        ["Upgrade batolin on the hub's computer first (batolin start there), then this again"],
      );
    }
    if (err.code === "offline") {
      throw new AdvisedError(
        "offline",
        `the hub cannot be reached, and the line ${line} is removed there first: nothing changed`,
        [
          "Run this again once this computer is connected (batolin status)",
          ...(onHubOnly
            ? []
            : [
                `Or remove it here alone: batolin device lines remove ${line}, then this again; later batolin line remove ${line} --on-hub removes it from the hub`,
              ]),
        ],
      );
    }
    throw err;
  }
}

/** Whether this user owns a line of that name on the hub, as far as can be told without waiting. */
async function ownsOnHub(ctx: CommandContext, client: Client, line: string): Promise<boolean> {
  try {
    await contentsOf(ctx, client, line, false);
    return true;
  } catch (err) {
    if (err instanceof RequestError) return false;
    throw err;
  }
}

/** The person says yes; false when they do not. --yes says it for them. */
async function agreed(ctx: CommandContext, yes: boolean): Promise<boolean> {
  if (yes) return true;
  if (!lineRemoveHooks.interactive(ctx)) {
    throw new UsageError("not in a terminal: give --yes once you have read what goes");
  }
  if (await lineRemoveHooks.yes(ctx, "Remove it?")) return true;
  ctx.stderr.write("batolin: nothing changed\n");
  return false;
}

/** The line to use after the one removed: --use's, or the person's choice; null: none needed. */
async function nextLine(
  ctx: CommandContext,
  client: Client,
  here: Here,
  given: string | undefined,
): Promise<string | null | "none"> {
  if (!here.current) {
    if (given !== undefined) {
      ctx.stderr.write(`batolin: ${here.line} is not the current line: --use changes nothing\n`);
    }
    return null;
  }
  if (given !== undefined) return given;
  if (!lineRemoveHooks.interactive(ctx)) {
    throw new UsageError(
      `${here.line} is the current line: name the one commands act on after it with --use <line>`,
    );
  }
  const listed = (await client.request("line.list", {}, { signal: ctx.signal })) as {
    line: string;
  }[];
  // default first: every computer has it, whatever else there is.
  const others = [
    "default",
    ...listed.map((l) => l.line).filter((l) => l !== here.line && l !== "default"),
  ];
  const at = await lineRemoveHooks.choose(
    ctx,
    `${here.line} is the current line. Which one do commands act on after it?`,
    others,
  );
  if (typeof at === "number") return others[at] ?? "none";
  ctx.stderr.write("batolin: nothing changed\n");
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
): Promise<string> {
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
        toConfirm: `To remove ${line} from the hub, confirm at:`,
        language: "en",
        what: `removing ${line}`,
        unchanged: `${line} stays as it is`,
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
    async run(ctx, { values, positionals }) {
      if (positionals.length !== 1) throw new UsageError("takes one line");
      const line = positionals[0] as string;
      if (!isName(line)) throw new UsageError(`${JSON.stringify(line)} is not a line name`);
      const use = typeof values["use"] === "string" ? values["use"] : undefined;
      if (use !== undefined && !isName(use)) {
        throw new UsageError(`${JSON.stringify(use)} is not a line name`);
      }
      if (use === line) throw new UsageError("--use names another line than the one removed");
      timeoutOf(values, "en");
      const yes = values["yes"] === true;
      const client = await operator(ctx, "batolin line remove");
      const say = (lines: string[]) => ctx.stderr.write(`${lines.join("\n")}\n`);

      if (values["on-hub"] === true) {
        if (use !== undefined) throw new UsageError("--on-hub leaves this computer: no --use");
        const { lines } = await cloudLines(ctx, client, "en");
        if (lines.includes(line)) {
          throw new UsageError(
            `this computer takes part in ${line}: leave out --on-hub, and it goes from both`,
          );
        }
        let contents: OnHub;
        try {
          contents = await ownersContents(ctx, client, line, true);
        } catch (err) {
          if (err instanceof RequestError && err.code === "not_allowed") {
            throw new UsageError(`there is no line ${line} of yours on the hub`);
          }
          throw err;
        }
        const too = await copyGoesToo(ctx, client, "en");
        say([...hubLines(line, contents, null), ...(too === null ? [] : [`  ${too}`])]);
        if (!(await agreed(ctx, yes))) return EXIT.ok;
        await removeOnHub(ctx, client, line, values, null, deps);
        ctx.emit({ line, on_hub: true }, () => `line ${line} is removed from the hub`);
        return EXIT.ok;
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
        if (!none || !(await ownsOnHub(ctx, client, line))) throw err;
        throw new AdvisedError("not_found", `there is no line ${line} on this computer`, [
          `One of yours is on the hub: batolin line remove ${line} --on-hub removes it there`,
        ]);
      }
      // Whose it is not known yet (null): the hub says, and refuses one that is not this user's.
      const owned = here.joined && here.view !== "collaborator";
      if (owned) {
        const contents = await ownersContents(ctx, client, line, false);
        // Which of them is this computer, by the hub's word: cloud.json may have an older name.
        const mine = (await viaHub(ctx, client, "cloud.devices", {}, "en")) as {
          name?: unknown;
          self?: unknown;
        }[];
        const own = Array.isArray(mine) ? mine.find((d) => d.self === true)?.name : null;
        const too = await copyGoesToo(ctx, client, "en");
        say([
          ...hubLines(line, contents, typeof own === "string" ? own : null, here),
          ...hereLines(here),
          ...(too === null ? [] : [`  ${too}`]),
        ]);
      } else {
        say(hereLines(here));
        if (here.joined) {
          say([
            `  this computer leaves the line; it goes on on the hub for the others. To leave it with all your computers: batolin line leave ${line}`,
          ]);
        }
      }
      const next = await nextLine(ctx, client, here, use);
      if (next === "none") return EXIT.ok;
      // Whatever would stop it here (the line after it, config.json) is found before the question,
      // and before the hub is asked: what goes there does not come back.
      await client.request(
        "line.remove",
        { line, check: true, ...(next === null ? {} : { use: next }) },
        { signal: ctx.signal },
      );
      if (!(await agreed(ctx, yes))) return EXIT.ok;
      const id = owned
        ? await removeOnHub(
            ctx,
            client,
            line,
            values,
            `Once it is confirmed, ${line} goes from this computer too, by itself`,
            deps,
          )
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
          ctx.stderr.write(
            `batolin: ${line} is removed from the hub; what is left of it here is not cleared yet: batolin status and batolin doctor say how it stands\n`,
          );
        }
        throw err;
      }
      const elsewhere = !here.joined && (await ownsOnHub(ctx, client, line));
      ctx.emit(r, () => removedText(r, owned, elsewhere));
      return EXIT.ok;
    },
  };
}

function removedText(r: Removed, onHub: boolean, elsewhere: boolean): string {
  const went = [
    count(r.seats.length, "seat"),
    ...(r.sources.length === 0 ? [] : [count(r.sources.length, "source")]),
    ...(r.dropped === 0 ? [] : [`${count(r.dropped, "message")} not delivered`]),
  ];
  return [
    `line ${r.line} is removed from ${onHub ? "the hub and " : ""}this computer: ${went.join(", ")}`,
    ...(r.moved_to === null ? [] : [`its rules file is kept in ${r.moved_to}`]),
    ...(r.current === null ? [] : [`the current line is ${r.current} now`]),
    ...(elsewhere
      ? [
          `a line ${r.line} of yours is on the hub, which this computer took no part in: batolin line remove ${r.line} --on-hub removes it there`,
        ]
      : []),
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
