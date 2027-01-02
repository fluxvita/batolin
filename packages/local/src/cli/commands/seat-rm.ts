// `batolin seat rm` (4.13 "去掉一个声明", decision 0051): one declaration out of config.json's
// `seats`. What goes with it is said first, from the local process's own check; asked once; written
// only if config.json is still as it was then. The seat ends its turn before its name goes (4.8).

import { join } from "node:path";
import { RequestError } from "../../client.ts";
import { readOwnFile } from "../../files.ts";
import { resolveHome } from "../../home.ts";
import type { SeatNow } from "../../local/accounts.ts";
import { validateConfig } from "../../protocol/config.ts";
import { seen } from "../../seen.ts";
import { yesNoIn } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { isSession, SetupRecorder } from "../setup-run.ts";
import type { Language } from "../words/catalogue.ts";
import { seatRmWords } from "../words/seat-rm.ts";
import { interactive } from "./hub.ts";
import { seatTarget } from "./seat-register.ts";

/** What becomes of the seat, a line each, what is lost first (the page says it in its own words). */
export function whatGoes(
  line: string,
  name: string,
  now: SeatNow,
  language: Language = "en",
): string[] {
  const say = seatRmWords(language);
  const { running: state, queued, stays, session } = now;
  if (stays) return [say("stays"), ...(state === null ? [] : [say("stays_ends", { state })])];
  const said = [...(queued > 0 ? [say("dropped", { n: queued })] : []), say("refused")];
  if (state === "blocked") said.push(say("waits", { name, line }));
  else if (state !== null) said.push(say("ends", { state }));
  if (session !== null) {
    said.push(
      session.name === null ? say("session_now") : say("session", { name: session.name }),
      ...(session.comes_back ? [say("comes_back", { seat: `${line}:${name}` })] : []),
    );
  }
  return said;
}

/** What the local process refused, in the words of `language` where it is one known here. */
function inWords(err: unknown, seat: string, language: Language): unknown {
  if (!(err instanceof RequestError)) return err;
  const say = seatRmWords(language);
  const { code } = err;
  if (code === "file_changed") return new RequestError({ code, message: say("file_changed") });
  const message = say("not_declared", { seat });
  const same = err.message === seatRmWords("en")("not_declared", { seat });
  return code === "not_found" && same ? new RequestError({ code, message }) : err;
}

/** Where else the seat is named, which stays as it is: its line's star, and the board's list. */
async function alsoNamed(
  ctx: CommandContext,
  line: string,
  name: string,
  language: Language,
): Promise<string[]> {
  const say = seatRmWords(language);
  const said: string[] = [];
  try {
    const client = await ctx.connect();
    const shown = (await client.request("rules.show", { line }, { signal: ctx.signal })) as {
      rules?: { star?: { hub?: unknown } | null } | null;
    };
    if (shown.rules?.star?.hub === name) {
      said.push(say("star", { line }));
    }
  } catch (err) {
    if (!(err instanceof RequestError)) throw err;
  }
  try {
    const text = readOwnFile(join(resolveHome(ctx.env), "config.json"));
    const config = text === null ? null : validateConfig(text).config;
    if (config?.ui.primary.some((p) => p.line === line && p.seat === name)) {
      said.push(say("primary"));
    }
  } catch {
    // Not readable: the check says why.
  }
  return said;
}

export const seatRm: Command = {
  name: "seat rm",
  summary: "take a declared seat out of config.json; it ends its turn first",
  usage: "batolin seat rm [<line>:]<name> [--yes]",
  options: { yes: { type: "boolean" } },
  chinese: true,
  async run(ctx, { values, positionals }) {
    const language = await ctx.language("stderr");
    const say = seatRmWords(language);
    if (positionals.length !== 1) throw new UsageError(say("one_name"));
    const { line: named, name } = seatTarget(positionals[0] as string, say("bad_name"));
    const client = await ctx.connect();
    if (await isSession(ctx, client)) {
      throw new RequestError({ code: "not_allowed", message: say("not_a_session") });
    }
    const signal = ctx.signal;
    const status = (await client.request("local.status", {}, { signal })) as {
      current_line?: string | null;
    };
    const line = named ?? ctx.line ?? status.current_line ?? "default";
    const seat = `${line}:${name}`;
    const request = async (more: object) => {
      try {
        return (await client.request(
          "seat.remove",
          { line, name, ...more },
          { signal },
        )) as SeatNow & { changed: boolean; backup: string | null; sha256: string };
      } catch (err) {
        throw inWords(err, seat, language);
      }
    };
    const now = await request({ check: true });
    const config = join(resolveHome(ctx.env), "config.json");
    const tell = (text: string) => ctx.stderr.write(`${seen(text)}\n`);
    tell(say(now.drops_at === null ? "take_out" : "out_already", { file: config, seat }));
    const also = await alsoNamed(ctx, line, name, language);
    for (const t of [...whatGoes(line, name, now, language), ...also]) tell(`  ${t}`);
    if (values["yes"] !== true) {
      if (!interactive(ctx)) throw new UsageError(say("needs_yes"));
      if (!(await yesNoIn(language)(ctx, say("ask", { seat })))) {
        ctx.stderr.write(`${say("nothing_changed")}\n`);
        return EXIT.ok;
      }
    }
    const recorder = new SetupRecorder(ctx, client, false, "seat rm");
    await recorder.before([config]);
    let done: Awaited<ReturnType<typeof request>>;
    try {
      done = await request({ sha256: now.sha256 });
    } catch (e) {
      await recorder.failed([config], "config.json was not changed");
      throw e;
    }
    const out = seatRmWords(await ctx.language("stdout"));
    const { backup, running, queued } = done;
    ctx.emit({ seat, backup, running, queued }, () =>
      backup === null ? out("done", { seat }) : out("done_backup", { seat, path: backup }),
    );
    return EXIT.ok;
  },
};
