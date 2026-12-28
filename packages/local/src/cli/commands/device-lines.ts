// `batolin device lines`, `device lines add <line>...`, `device lines remove <line>` (4.13, 5.10
// device.lines, device.lines.leave): the lines on the cloud this device takes part in, listed;
// one added, confirmed by the person the device belongs to; or one left, here at once and without
// a passphrase, the hub told when it is reached (decision record 0035).

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { type Client, RequestError } from "../../client.ts";
import { upstreamForEnv } from "../../cloud/deployment.ts";
import { cloudLines, proposeAndWait, pulledHere, timeoutOf } from "../cloud-lines.ts";
import {
  type CameAlong,
  type ComingAlong,
  cameAlong,
  cameAlongText,
  comingAlong,
  type Whose,
  willComeAlong,
} from "../coming-along.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { viaHub } from "../hub-connection.ts";
import { isTheirs, notAsked, takeOwn } from "../own-lines.ts";
import type { WaitDeps } from "../proposal-wait.ts";
import { shownUpstream } from "../proposal-wait.ts";
import { inARow, type Language, ours } from "../words/catalogue.ts";
import { type LinesWords, linesWords } from "../words/lines.ts";
import { operator } from "./account.ts";

export const deviceLines: Command = {
  name: "device lines",
  summary: "list the lines on the cloud or LAN hub this device takes part in",
  usage: "batolin device lines",
  chinese: true,
  async run(ctx, { positionals }) {
    const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
    if (positionals.length > 0) throw new UsageError(linesWords(language)("no_arguments"));
    // Operators only: refused in a session from its environment first (4.13).
    const client = await operator(ctx, "batolin device lines");
    const { lines } = await cloudLines(ctx, client, language);
    ctx.emit({ lines }, () =>
      lines.length === 0
        ? linesWords(out)("in_none", { at: ours(shownUpstream(upstreamForEnv(ctx.env), out)) })
        : lines.join("\n"),
    );
    return EXIT.ok;
  },
};

/**
 * Whose each of the lines is that this account may take part in (5.11 `line.available`); a line not
 * in it, and all where it cannot be asked (the cloud, an older hub, no answer), is not known.
 */
export async function whoseLines(
  ctx: CommandContext,
  client: Client,
  language: Language,
): Promise<(line: string) => Whose> {
  const known = new Map<string, Whose>();
  try {
    const params = { operation: "line.available", params: {} };
    const r = await viaHub(ctx, client, "cloud.control", params, language);
    for (const l of (Array.isArray(r) ? r : []) as Record<string, unknown>[]) {
      const { line, view, prefix } = l;
      if (typeof line !== "string") continue;
      if (view === "owner") known.set(line, "own");
      if (view === "collaborator") {
        known.set(line, { prefix: typeof prefix === "string" ? prefix : null });
      }
    }
  } catch (err) {
    if (ctx.signal.aborted) throw err;
  }
  return (line) => known.get(line) ?? "unknown";
}

/** `device lines add`, its waits replaceable by tests (5.10 device.lines, confirmed). */
export function deviceLinesChangeCommand(change: "add", deps: WaitDeps = {}): Command {
  return {
    name: `device lines ${change}`,
    summary: "have this device take part in lines on the cloud or LAN hub",
    usage: `batolin device lines ${change} <line>... [--timeout <seconds>] [--passphrase-file <path>]`,
    options: { timeout: { type: "string" }, "passphrase-file": { type: "string" } },
    chinese: true,
    async run(ctx, { values, positionals }) {
      // What is asked and refused goes to the terminal by standard error, the result by the other.
      const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
      const [say, result] = [linesWords(language), linesWords(out)];
      if (positionals.length === 0) throw new UsageError(say("some_lines"));
      const wrong = positionals.find((l) => !isName(l));
      if (wrong !== undefined)
        throw new UsageError(say("bad_line", { given: JSON.stringify(wrong) }));
      // Several in one proposal: confirmed once.
      const line = inARow(positionals, language);
      const several = new Set(positionals).size > 1;
      timeoutOf(values, language);
      const client = await operator(ctx, `batolin device lines ${change}`);
      const { device, lines } = await cloudLines(ctx, client, language);
      const had = positionals.find((l) => lines.includes(l));
      if (had !== undefined) {
        throw new RequestError({
          code: "bad_request",
          message: say("takes_part", { line: had }),
        });
      }
      // On the hub's list already, and not taken part in, for this computer has one of its own (5.0):
      // the person says so here, and nothing is asked of the hub, which would find it there.
      const listed = await notAsked(ctx, client);
      const mine = positionals.filter((l) => listed.includes(l));
      if (mine.length > 0) {
        const file = values["passphrase-file"];
        return await addOwn(ctx, client, positionals, mine, {
          ...deps,
          file: typeof file === "string" ? file : undefined,
        });
      }
      // The whole list, with this line added (5.10 device.lines).
      const has = [...new Set([...lines, ...listed])].sort();
      const wanted = [...new Set([...has, ...positionals])].sort();
      const upstream = upstreamForEnv(ctx.env);
      const at = shownUpstream(upstream, language);
      const of = (l: string, text: string, words: LinesWords) =>
        several ? words("of_line", { line: l, text }) : text;
      // Of each line that is new; its rules are the hub's, not known here yet: not said which
      // sources they refuse.
      const along = new Map<string, ComingAlong | null>();
      const whose = await whoseLines(ctx, client, language);
      for (const l of positionals) along.set(l, await comingAlong(ctx, l));
      for (const [l, a] of along) {
        for (const text of willComeAlong(a, l, at, language, null, null, whose(l)))
          ctx.stderr.write(`${of(l, text, say)}\n`);
      }
      let id: string;
      try {
        id = await proposeAndWait(
          ctx,
          client,
          {
            command: `batolin device lines ${change}`,
            kind: "device.lines",
            // base: the lines as they are now (cloud.lines, 0029): changed before it is confirmed,
            // it fails (lines_changed) and is run again.
            params: { device, lines: wanted, base: has },
            toConfirm: result("part_at", { lines: inARow(positionals, out) }),
            language,
            what: say("taking_part", { lines: line }),
            unchanged: say("lines_stay"),
            values,
          },
          deps,
        );
      } catch (err) {
        // Its lines changed before it was confirmed (0029): nothing changed; run again, it is
        // then made against the lines as they are.
        if (err instanceof RequestError && err.details["reason"] === "lines_changed") {
          throw new RequestError({
            code: err.code,
            reason: "lines_changed",
            message: say("lines_changed", { lines: positionals.join(" ") }),
          });
        }
        throw err;
      }
      // Added: once its rules are pulled here (what is in effect on it then is the cloud's).
      let seen = true;
      const said: string[] = [];
      const came: CameAlong = { registered: [], not_registered: [] };
      for (const [l, a] of along) {
        const here = await pulledHere(ctx, client, l, language, deps);
        seen = here && seen;
        if (!here) continue;
        const c = await cameAlong(ctx, a, l, deps);
        const w = whose(l);
        const mine =
          typeof w !== "object" || w.prefix === null ? null : { line: l, prefix: w.prefix };
        said.push(
          ...cameAlongText(c, shownUpstream(upstream, out), out, mine).map((text) =>
            of(l, text, result),
          ),
        );
        // Several lines: each name with its line, for one may be on two of them.
        const named = (name: string) => (several ? `${l}:${name}` : name);
        came.registered.push(...c.registered.map(named));
        came.not_registered.push(...c.not_registered.map((x) => ({ ...x, name: named(x.name) })));
      }
      ctx.emit(
        { state: "confirmed", proposal_id: id, lines: wanted, seen, ...(seen ? came : {}) },
        () => [result("takes_part_now", { lines: inARow(positionals, out) }), ...said].join("\n"),
      );
      return EXIT.ok;
    },
  };
}

/** Those of `given` the hub lists already: taken part in now. Given with others: by themselves. */
async function addOwn(
  ctx: CommandContext,
  client: Client,
  given: readonly string[],
  mine: readonly string[],
  deps: WaitDeps & { file: string | undefined },
): Promise<number> {
  const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
  const rest = given.filter((l) => !mine.includes(l));
  if (rest.length > 0) {
    throw new RequestError({
      code: "bad_request",
      message: linesWords(language)("own_apart", {
        mine: inARow(mine, language),
        rest: inARow(rest, language),
        first: mine.join(" "),
        next: rest.join(" "),
      }),
    });
  }
  const whose = await whoseLines(ctx, client, language);
  const at = shownUpstream(upstreamForEnv(ctx.env), language);
  const said: string[] = [];
  const alongs = new Map<string, ComingAlong | null>();
  for (const line of mine) {
    const along = await comingAlong(ctx, line);
    alongs.set(line, along);
    for (const text of willComeAlong(along, line, at, language, null, null, whose(line)))
      ctx.stderr.write(`${text}\n`);
  }
  if (!(await isTheirs(ctx, language, deps.file))) return EXIT.error;
  for (const line of mine) {
    const along = alongs.get(line) ?? null;
    said.push(linesWords(out)("own_takes_part", { line }));
    said.push(...(await takeOwn(ctx, client, line, along, whose(line), { language, out }, deps)));
  }
  ctx.emit({ state: "taken", lines: mine }, () => said.join("\n"));
  return EXIT.ok;
}

export const deviceLinesAdd: Command = deviceLinesChangeCommand("add");
/**
 * `device lines remove <line>` (4.13, decision record 0035): left here at once, with no proposal
 * and no passphrase, the hub there or not; the hub is told now, or when it is reached.
 */
export const deviceLinesRemove: Command = {
  name: "device lines remove",
  summary: "have this device stop taking part in a line on the cloud or LAN hub, at once",
  usage: "batolin device lines remove <line>",
  // Taken and not used: what scripts written before 0035 pass (no passphrase is asked now, and
  // nothing is waited for).
  options: { timeout: { type: "string" }, "passphrase-file": { type: "string" } },
  async run(ctx, { positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes one line");
    const line = positionals[0] as string;
    if (!isName(line)) throw new UsageError(`${JSON.stringify(line)} is not a line name`);
    const client = await operator(ctx, "batolin device lines remove");
    const r = (await client.request("cloud.leave", { line }, { signal: ctx.signal })) as {
      told: boolean;
    };
    ctx.emit({ line, state: "left", told: r.told }, () =>
      r.told
        ? `this device no longer takes part in ${line}; its names there are released`
        : `this device no longer takes part in ${line} here; ${upstreamForEnv(ctx.env)} is told when it is reached, and releases its names there then`,
    );
    return EXIT.ok;
  },
};
