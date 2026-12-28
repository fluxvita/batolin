// `batolin account allow-batolin [<config directory>…] [--undo] [--yes]` (4.13 "放行 batolin 的命令",
// decision record 0041): whether Claude Code asks before each batolin command a session of the account
// runs. Only that one entry of the settings, `Bash(batolin:*)`: neither the hooks nor the account.
// Taking it back takes out what batolin put there (allowed.json); one the person added is theirs.

import { lstatSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  ALLOW_RULE,
  hasAllowRule,
  planAllowAdd,
  planAllowRemove,
} from "../../adapters/claude-code/user-settings.ts";
import { RequestError } from "../../client.ts";
import { resolveHome } from "../../home.ts";
import { seen } from "../../seen.ts";
import { ALLOWED_FILE, readAllowed, recordAllowed } from "../allowed-record.ts";
import { yesNo } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { isSession, SetupRecorder, setupConnection } from "../setup-run.ts";
import {
  backupName,
  type ConfiguredAccounts,
  type DirPlan,
  distinct,
  hookDirs,
  realOrSame,
  writeDir,
} from "./hook-setup.ts";
import { answeredAllow } from "./several.ts";

const NAME = "account allow-batolin";

/** What it did in one account's settings. */
interface Row {
  config_dir: string;
  settings: string;
  /** kept: there, and not batolin's to take out. */
  result: "allowed" | "taken_back" | "unchanged" | "kept" | "skipped" | "failed" | "declined";
  message: string;
  backup: string | null;
}

/** What one account's settings get, read now; nothing is written here. */
function planFor(
  dir: string,
  undo: boolean,
  recorded: boolean,
): { row: Row; plan: DirPlan | null } {
  const settings = join(dir, "settings.json");
  const end = (result: Row["result"], message: string) => ({
    row: { config_dir: dir, settings, result, message, backup: null },
    plan: null,
  });
  try {
    if (!statSync(dir).isDirectory()) return end("failed", `${dir} is not a directory`);
  } catch {
    return end(undo ? "unchanged" : "skipped", `there is no directory ${dir}`);
  }
  let original: string | null = null;
  let mode = 0o600;
  try {
    const st = lstatSync(settings);
    if (st.isSymbolicLink()) {
      return end(
        "skipped",
        `it is a symbolic link; replacing it would break the link. ${undo ? "Take out" : "Add"} ${ALLOW_RULE} ${undo ? "of" : "in"} permissions.allow yourself`,
      );
    }
    if (!st.isFile()) return end("failed", "it is not a regular file");
    mode = st.mode & 0o777;
    original = readFileSync(settings, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return end("failed", (e as Error).message);
  }
  const there = hasAllowRule(original);
  if (undo && !there) return end("unchanged", "Claude Code asks before batolin's commands here");
  if (undo && !recorded) {
    return end(
      "kept",
      `${ALLOW_RULE} is in its permissions.allow, and batolin did not put it there: take it out yourself if you do not want it`,
    );
  }
  if (!undo && there) return end("unchanged", "batolin's commands run without asking here already");
  let change: { text: string | null; changes: string[] };
  try {
    change = undo ? planAllowRemove(original) : planAllowAdd(original);
  } catch (e) {
    return end("failed", (e as Error).message);
  }
  const row: Row = {
    ...{ config_dir: dir, settings, backup: null },
    result: undo ? "taken_back" : "allowed",
    message: undo
      ? "Claude Code asks before batolin's commands again"
      : "sessions run batolin's commands without asking",
  };
  const out = { config_dir: dir, settings, result: "added", message: "", backup: null } as const;
  return {
    row,
    plan: {
      out: { ...out, skill: "unchanged", allowed: undo ? "removed" : "added" },
      changes: change.changes,
      write: { original, mode, text: change.text as string },
      skill: null,
      byHand: `Change ${ALLOW_RULE} in permissions.allow yourself`,
    },
  };
}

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
    const all = distinct(dirs).map((d) => planFor(d, undo, recorded.dirs.has(d)));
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
    const remember = async (dir: string, allowed: boolean): Promise<string | null> => {
      await recorder.before([allowedFile]);
      try {
        recordAllowed(home, dir, allowed);
        recorder.changed(allowedFile);
        return null;
      } catch (e) {
        await recorder.failed([allowedFile], (e as Error).message);
        return (e as Error).message;
      }
    };
    for (const { row, plan } of all) {
      const dir = row.config_dir;
      if (plan === null) {
        // Recorded, and not there any more: taken out by hand, or a run cut short.
        if (undo && row.result === "unchanged" && recorded.dirs.has(dir))
          await remember(dir, false);
        continue;
      }
      // The record first: an entry nobody recorded would never be taken out (4.13).
      const why = undo ? null : await remember(dir, true);
      if (why !== null) {
        row.result = "failed";
        row.message = `nothing written: ${allowedFile} could not be written first (${why})`;
        continue;
      }
      const w = plan.write as NonNullable<DirPlan["write"]>;
      const backup = w.original === null ? null : backupName(row.settings, new Date());
      await recorder.before(backup === null ? [row.settings] : [row.settings, backup]);
      writeDir(plan, backup);
      if (plan.out.result === "failed") {
        row.result = "failed";
        row.message = plan.out.message;
        if (!undo) await remember(dir, false);
        await recorder.failed([row.settings], row.message);
        continue;
      }
      row.backup = plan.out.backup;
      recorder.changed(row.settings);
      if (undo) await remember(dir, false);
    }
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
