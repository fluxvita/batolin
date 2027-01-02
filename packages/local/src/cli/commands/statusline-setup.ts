// `batolin statusline install` and `statusline uninstall` (4.13; decision 0033): the optional
// switch that lets the Claude Code sessions a person opens report their context window and rate
// limits, off by default. A setup command of the same rank as hook install, and run as it is:
// by default into every account batolin looks for sessions in, or the --config-dir ones given;
// what each file gets is shown and asked once (or needs --yes outside a terminal); each file on
// its own, a copy kept beside it, a temporary file renamed over, everything else in it kept;
// every change recorded first (4.13 "接入命令").
//
// install replaces the settings' `statusLine` with batolin's (the data directory's fixed entry,
// `statusline run`), after recording the person's own in `<data directory>/statusline.json` by the
// account's real path; batolin's runs that one and shows its output (statusline.ts). uninstall
// puts the recorded one back; a `statusLine` the person changed since is left alone and said.

import { lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { backupName, realOrSame, writeDir } from "../../adapters/claude-code/settings-write.ts";
import {
  planStatusLineInstall,
  planStatusLineUninstall,
  readRecord,
  renderRecord,
  STATUSLINE_RECORD,
  type StatusLineRecord,
} from "../../adapters/claude-code/statusline-settings.ts";
import { SettingsShapeError } from "../../adapters/claude-code/user-settings.ts";
import { readOwnFile, replaceOwnFile } from "../../files.ts";
import { resolveHome } from "../../home.ts";
import { seen } from "../../seen.ts";
import { yesNo } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { isSession, refuseSessionDir, SetupRecorder, setupConnection } from "../setup-run.ts";
import {
  type ConfiguredAccounts,
  type DirPlan,
  distinct,
  entryNote,
  hookDirs,
  isDirectory,
  setupCommandOf,
  uninstallDirs,
} from "./hook-setup.ts";

type Mode = "install" | "uninstall";

const BY_HAND = "Set the status line yourself";

/** One directory's plan, with what the record gets once its file is written. */
interface Planned extends DirPlan {
  /** install: the person's statusLine to record (null: none was there; keep: recorded already). */
  previous: unknown | null | "keep";
}

function planDir(dir: string, mode: Mode, home: string, record: StatusLineRecord): Planned {
  const file = join(dir, "settings.json");
  const plan: Planned = {
    out: {
      config_dir: dir,
      settings: file,
      result: "failed",
      message: "",
      backup: null,
      skill: "unchanged",
      allowed: null,
    },
    changes: [],
    write: null,
    skill: null,
    byHand: `${BY_HAND}.`,
    previous: null,
  };
  const end = (result: DirPlan["out"]["result"], message: string): Planned => {
    plan.out.result = result;
    plan.out.message = message;
    return plan;
  };
  if (!isDirectory(dir)) {
    return end(
      "skipped",
      mode === "install"
        ? `there is no directory ${dir}: open Claude Code once with this account first`
        : `there is no directory ${dir}`,
    );
  }
  let original: string | null = null;
  let fileMode = 0o600;
  try {
    const st = lstatSync(file);
    if (st.isSymbolicLink()) {
      return end("skipped", `it is a symbolic link; replacing it would break the link. ${BY_HAND}`);
    }
    if (!st.isFile()) return end("failed", "it is not a regular file");
    fileMode = st.mode & 0o777;
    original = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      return end("failed", `it cannot be read: ${(e as Error).message}`);
    }
  }
  try {
    const planned =
      mode === "install"
        ? planStatusLineInstall(original, home)
        : planStatusLineUninstall(original, home, {
            found: record.has(dir),
            statusLine: record.get(dir) ?? null,
          });
    if (planned.kind === "unchanged") return end("unchanged", planned.message);
    if (planned.kind === "occupied") return end("skipped", planned.message);
    plan.changes = [planned.change];
    plan.previous = planned.previous;
    plan.write = { original, mode: fileMode, text: planned.text };
    return mode === "install"
      ? end(
          original === null ? "added" : "replaced",
          original === null
            ? "created with batolin's status line"
            : "batolin's status line written",
        )
      : end("removed", "batolin's status line taken out");
  } catch (e) {
    if (e instanceof SettingsShapeError) return end("failed", `${e.message}; fix it first`);
    throw e;
  }
}

async function run(ctx: CommandContext, mode: Mode, values: Record<string, unknown>) {
  const name = `statusline ${mode}`;
  const needsYes = () => new UsageError(`${name} needs --yes when a session runs it`);
  if ((await isSession(ctx, null)) && values["yes"] !== true) throw needsYes();
  const { client, session } = await setupConnection(ctx);
  if (session && values["yes"] !== true) throw needsYes();
  const recorder = new SetupRecorder(ctx, client, session, setupCommandOf(values, name));
  const home = resolveHome(ctx.env);
  if (mode === "install") {
    const note = entryNote(home);
    if (note !== null) ctx.stderr.write(`batolin: warning: ${note}\n`);
  }

  // The directories: as hook install and hook uninstall choose them.
  const given = (values["config-dir"] as string[] | undefined) ?? [];
  let dirs: string[];
  if (given.length > 0) {
    dirs = distinct(given.map((d) => realOrSame(resolve(d))));
    // A session writing into directories it names: account directories only, never in a
    // version-controlled working tree (4.13); taking out is not checked.
    if (session && mode === "install") for (const d of dirs) refuseSessionDir(d, name);
  } else {
    let found: { dirs: string[]; note: string | null };
    if (mode === "install") {
      const local =
        client === null
          ? null
          : ((await client.request("local.status")) as {
              configured_accounts?: ConfiguredAccounts;
            });
      found =
        local === null
          ? hookDirs(ctx, undefined, "the local process is not running")
          : hookDirs(ctx, local.configured_accounts);
    } else {
      found = uninstallDirs(ctx, home);
    }
    if (found.note !== null) ctx.stderr.write(`batolin: warning: ${found.note}\n`);
    dirs = found.dirs;
    if (dirs.length === 0) {
      throw new UsageError("HOME is not set: give the configuration directory with --config-dir");
    }
  }

  const recordFile = join(home, STATUSLINE_RECORD);
  // A record that is there and cannot be read is never taken for none: writing over it would
  // lose the status lines of the other accounts, and uninstall would find nothing to put back.
  const read = (): StatusLineRecord => {
    const r = readRecord(readOwnFile(recordFile));
    if (r.state === "unreadable") {
      throw new UsageError(
        `${recordFile} cannot be read (${r.why}): fix it, or move it away if no status line was recorded`,
      );
    }
    return r.record;
  };
  const record = read();
  const plans = distinct(dirs.map(realOrSame)).map((d) => planDir(d, mode, home, record));

  const out = (text: string) => {
    if (!ctx.json) ctx.stdout.write(`${seen(text)}\n`);
  };
  for (const p of plans) {
    const what =
      p.write === null
        ? p.out.result === "unchanged"
          ? `nothing to write: ${p.out.message}`
          : `${p.out.result === "skipped" ? "skip" : "cannot"}: ${p.out.message}`
        : p.write.original === null
          ? "create"
          : "change";
    out(`${p.out.settings}: ${what}`);
    if (p.write !== null) for (const c of p.changes) out(`  ${c}`);
  }
  const toWrite = plans.filter((p) => p.write !== null);
  if (mode === "install" && toWrite.length > 0) {
    out(`the status line each had is kept in ${recordFile}, and put back by statusline uninstall`);
  }
  if (toWrite.length > 0 && values["yes"] !== true) {
    if ((ctx.stdin as { isTTY?: boolean }).isTTY !== true) {
      throw new UsageError(`${name} needs --yes when not run in a terminal`);
    }
    const n = toWrite.length === 1 ? "1 file" : `${toWrite.length} files`;
    const question =
      mode === "install" ? `Put batolin's status line in (${n})?` : `Take it out (${n})?`;
    if (!(await yesNo(ctx, question, true))) {
      for (const p of toWrite) {
        p.write = null;
        p.out.result = "declined";
        p.out.message = "nothing written: you said no";
      }
    }
  }

  for (const p of plans) {
    if (p.write === null) continue;
    const dir = p.out.config_dir;
    // install: the person's own recorded before batolin's replaces it, so `statusline run` finds
    // it from the first refresh; and kept if the settings could not be written (harmless).
    // Read again just before it is written: another install may have recorded since.
    if (mode === "install" && p.previous !== "keep") {
      await recorder.before([recordFile]);
      const now = read();
      now.set(dir, p.previous);
      replaceOwnFile(home, STATUSLINE_RECORD, renderRecord(now));
      recorder.changed(recordFile);
    }
    const backup = p.write.original === null ? null : backupName(p.out.settings, new Date());
    await recorder.before(backup === null ? [p.out.settings] : [p.out.settings, backup]);
    writeDir(p, backup);
    if (p.out.result === "failed") {
      await recorder.failed([p.out.settings], p.out.message);
      continue;
    }
    recorder.changed(p.out.settings);
    // uninstall: put back, so the record of this account goes.
    if (mode === "uninstall" && record.has(dir)) {
      await recorder.before([recordFile]);
      const now = read();
      now.delete(dir);
      replaceOwnFile(home, STATUSLINE_RECORD, renderRecord(now));
      recorder.changed(recordFile);
    }
  }

  const results = plans.map((p) => p.out);
  ctx.emit(
    results.map(({ skill: _skill, allowed: _allowed, ...r }) => r),
    () =>
      results
        .map((r) =>
          [
            seen(`${r.settings}: ${r.result}: ${r.message}`),
            ...(r.backup === null ? [] : [seen(`  the file as it was: ${r.backup}`)]),
          ].join("\n"),
        )
        .join("\n"),
  );
  return results.some((r) => r.result === "failed" || r.result === "skipped")
    ? EXIT.error
    : EXIT.ok;
}

export const statuslineInstall: Command = {
  name: "statusline install",
  summary:
    "let the Claude Code sessions you open report their context and rate limits (your status line kept)",
  usage: "batolin statusline install [--config-dir <directory>]... [--yes]",
  options: { "config-dir": { type: "string", multiple: true }, yes: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    return run(ctx, "install", values);
  },
};

export const statuslineUninstall: Command = {
  name: "statusline uninstall",
  summary: "put your own Claude Code status line back",
  usage: "batolin statusline uninstall [--config-dir <directory>]... [--yes]",
  options: { "config-dir": { type: "string", multiple: true }, yes: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    return run(ctx, "uninstall", values);
  },
};
