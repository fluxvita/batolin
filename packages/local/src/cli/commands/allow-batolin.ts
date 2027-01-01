// `batolin account allow-batolin [<config directory>…] [--undo] [--yes]` (4.13 "放行 batolin 的命令",
// decision record 0041): whether Claude Code asks before each batolin command a session of the account
// runs. Only that one entry of the settings, `Bash(batolin:*)`: neither the hooks nor the account.
// Taking it back takes out what batolin put there (allowed.json); one the person added is theirs.

import { join, resolve } from "node:path";
import { applyAllow, planAllow } from "../../adapters/claude-code/allow-batolin.ts";
import { realOrSame } from "../../adapters/claude-code/settings-write.ts";
import { ALLOWED_FILE, readAllowed } from "../../allowed-record.ts";
import { RequestError } from "../../client.ts";
import { resolveHome } from "../../home.ts";
import { seen } from "../../seen.ts";
import { yesNo } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { isSession, SetupRecorder, setupConnection } from "../setup-run.ts";
import { type ConfiguredAccounts, distinct, hookDirs } from "./hook-setup.ts";
import { answeredAllow } from "./several.ts";

const NAME = "account allow-batolin";

export const accountAllowBatolin: Command = {
  name: NAME,
  summary: "let an account's sessions run batolin's commands without Claude Code asking you",
  usage: "batolin account allow-batolin [<config directory>]... [--undo] [--yes]",
  options: { undo: { type: "boolean" }, yes: { type: "boolean" } },
  async run(ctx: CommandContext, { values, positionals }) {
    const undo = values["undo"] === true;
    // A session does not widen its own permissions (4.13); narrowing them it may, with --yes.
    const checkSession = () => {
      if (!undo) {
        throw new RequestError({
          code: "not_allowed",
          message: `${NAME} is for operators: a session does not widen its own permissions; the person runs it in a terminal`,
        });
      }
      if (values["yes"] !== true)
        throw new UsageError(`${NAME} needs --yes when a session runs it`);
    };
    if (await isSession(ctx, null)) checkSession();
    const { client, session } = await setupConnection(ctx);
    if (session) checkSession();
    const home = resolveHome(ctx.env);
    let dirs = positionals.map((d) => realOrSame(resolve(d)));
    if (dirs.length === 0) {
      const local =
        client === null
          ? undefined
          : ((await client.request("local.status")) as {
              configured_accounts?: ConfiguredAccounts;
            });
      const found = hookDirs(ctx, local?.configured_accounts);
      if (found.note !== null) ctx.stderr.write(`batolin: warning: ${found.note}\n`);
      dirs = found.dirs.map(realOrSame);
    }
    if (dirs.length === 0)
      throw new UsageError("HOME is not set: give the configuration directory");
    const allowedFile = join(home, ALLOWED_FILE);
    const recorded = readAllowed(home);
    if ("why" in recorded) {
      // Nothing would take it out again, nor is it known what batolin put there.
      ctx.stderr.write(
        `batolin: ${seen(allowedFile)} cannot be read (${seen(recorded.why)}): fix it, or delete it if it records nothing you need\n`,
      );
      return EXIT.error;
    }
    const all = distinct(dirs).map((d) => planAllow(d, undo, recorded.dirs.has(d)));
    const toWrite = all.filter((x) => x.plan !== null);
    const say = (text: string) => {
      if (!ctx.json) ctx.stdout.write(`${seen(text)}\n`);
    };
    for (const { row, plan } of all) {
      say(`${row.settings}: ${plan === null ? row.message : plan.changes.join("; ")}`);
    }
    if (toWrite.length > 0 && values["yes"] !== true) {
      if ((ctx.stdin as { isTTY?: boolean }).isTTY !== true) {
        throw new UsageError(`${NAME} needs --yes when not run in a terminal`);
      }
      const n = toWrite.length === 1 ? "this account" : `these ${toWrite.length} accounts`;
      const question = undo
        ? `Have Claude Code ask before batolin's commands again in ${n}?`
        : `Let sessions of ${n} run batolin's commands without asking you? They can then also message other sessions and set them to work before you see it.`;
      if (!(await yesNo(ctx, question, true))) {
        for (const x of toWrite) {
          x.plan = null;
          x.row.result = "declined";
          x.row.message = "nothing written: you said no";
        }
      }
    }
    const recorder = new SetupRecorder(ctx, client, session, NAME);
    await applyAllow(home, all, { undo, recorded: recorded.dirs }, recorder);
    // Taken back is an answer: batolin start does not ask of these again.
    if (undo) {
      answeredAllow(
        home,
        all.filter((x) => x.row.result === "taken_back").map((x) => x.row.config_dir),
      );
    }
    const rows = all.map((x) => x.row);
    ctx.emit(rows, () =>
      rows
        .flatMap((r) => [
          seen(`${r.config_dir}: ${r.message}`),
          ...(r.backup === null ? [] : [seen(`  the file as it was: ${r.backup}`)]),
        ])
        .join("\n"),
    );
    return rows.some((r) => r.result === "failed" || r.result === "skipped") ? EXIT.error : EXIT.ok;
  },
};
