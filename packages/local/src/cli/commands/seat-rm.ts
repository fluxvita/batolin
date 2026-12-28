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
import { yesNo } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { isSession, SetupRecorder } from "../setup-run.ts";
import { interactive } from "./hub.ts";
import { seatTarget } from "./seat-register.ts";

/** What becomes of the seat, a line each (also what the page says of it, in its own words). */
export function whatGoes(line: string, name: string, now: SeatNow): string[] {
  const { running, queued, stays, session } = now;
  if (stays) {
    const its =
      "it stays a seat, with its name and its messages: it was registered as well, or a session joined it by itself. batolin does not start it any more; batolin seat unregister gives its name up";
    return running === null
      ? [its]
      : [
          its,
          `what batolin started for it (${running}) ends its turn, then stops; messages wait for the next session that is the seat`,
        ];
  }
  const said = ["new messages to it are refused at once"];
  if (running === "blocked") {
    said.push(
      `it waits for an answer: until it has one it does not stop, and its name and its messages stay. To stop it now, first: batolin seat stop ${name} --line ${line}`,
    );
  } else if (running !== null) {
    said.push(`what batolin started for it (${running}) ends its turn, then stops`);
  }
  if (session !== null) {
    const which =
      session.name === null ? "the session that is it now" : `the session ${session.name}`;
    said.push(`${which} goes on, and is the seat until it is idle`);
    if (session.comes_back) {
      said.push(
        `the session named ${line}:${name} comes back as that seat, one that is not declared; rename it, or run batolin leave in it`,
      );
    }
  }
  if (queued > 0) {
    said.push(
      queued === 1
        ? "1 message not delivered is dropped, and its sender told"
        : `${queued} messages not delivered are dropped, and their senders told`,
    );
  }
  return said;
}

/** Where else the seat is named, which stays as it is: its line's star, and the board's list. */
async function alsoNamed(ctx: CommandContext, line: string, name: string): Promise<string[]> {
  const said: string[] = [];
  try {
    const client = await ctx.connect();
    const shown = (await client.request("rules.show", { line }, { signal: ctx.signal })) as {
      rules?: { star?: { hub?: unknown } | null } | null;
    };
    if (shown.rules?.star?.hub === name) {
      said.push(`it is the seat every other writes to on line ${line} (star, in its rules)`);
    }
  } catch (err) {
    if (!(err instanceof RequestError)) throw err;
  }
  try {
    const text = readOwnFile(join(resolveHome(ctx.env), "config.json"));
    const config = text === null ? null : validateConfig(text).config;
    if (config?.ui.primary.some((p) => p.line === line && p.seat === name)) {
      said.push("it is among those batolin ui puts first (ui.primary in config.json)");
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
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes the seat's name, [<line>:]<name>");
    const { line: named, name } = seatTarget(positionals[0] as string);
    const client = await ctx.connect();
    if (await isSession(ctx, client)) {
      throw new RequestError({
        code: "not_allowed",
        message:
          "a session does not take a declared seat away: run batolin seat rm in your own terminal",
      });
    }
    const signal = ctx.signal;
    const status = (await client.request("local.status", {}, { signal })) as {
      current_line?: string | null;
    };
    const line = named ?? ctx.line ?? status.current_line ?? "default";
    const request = async (more: object) =>
      (await client.request("seat.remove", { line, name, ...more }, { signal })) as SeatNow & {
        changed: boolean;
        backup: string | null;
        sha256: string;
      };
    const now = await request({ check: true });
    const config = join(resolveHome(ctx.env), "config.json");
    const say = (text: string) => ctx.stderr.write(`${seen(text)}\n`);
    say(
      now.drops_at === null
        ? `${config}: take out the declared seat ${line}:${name}`
        : `${line}:${name} is out of ${config} already; its name and what waits for it go now, not only later`,
    );
    for (const t of [...whatGoes(line, name, now), ...(await alsoNamed(ctx, line, name))]) {
      say(`  ${t}`);
    }
    if (values["yes"] !== true) {
      if (!interactive(ctx)) throw new UsageError("seat rm needs --yes when not run in a terminal");
      if (!(await yesNo(ctx, `Take ${line}:${name} out?`))) {
        ctx.stderr.write("batolin: nothing changed\n");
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
    ctx.emit(
      { seat: `${line}:${name}`, backup: done.backup, running: done.running, queued: done.queued },
      () =>
        `${line}:${name} is no longer declared${done.backup === null ? "" : ` (config.json as it was: ${done.backup})`}`,
    );
    return EXIT.ok;
  },
};
