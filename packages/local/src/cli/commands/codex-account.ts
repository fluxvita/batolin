// `batolin account add --host codex [<CODEX_HOME>]` and `account rm --host codex` (4.13
// "接入命令"): a Codex account under CODEX_HOME (~/.codex when none is given) taken in or out.
// Only config.json changes: nothing is put into Codex's own files, and no Codex is run.

import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { resolveHome } from "../../home.ts";
import { seen } from "../../seen.ts";
import { yesNo } from "../asking.ts";
import { type CommandContext, EXIT, UsageError } from "../command.ts";
import { sayProgramMissing } from "../program-missing.ts";
import { isSession, refuseSessionDir, SetupRecorder } from "../setup-run.ts";
import { undecline } from "./several.ts";

export async function codexAccount(
  ctx: CommandContext,
  mode: "add" | "rm",
  values: Record<string, unknown>,
  positionals: string[],
): Promise<number> {
  const command = `account ${mode}`;
  const codexHome = codexHomeOf(ctx, positionals);
  // Nothing written for a directory that is not there (a mistyped path stays out of scan).
  if (mode === "add" && !isDir(codexHome)) {
    throw new UsageError(
      `this directory does not exist: ${codexHome}: run codex once with it first`,
    );
  }
  const client = await ctx.connect();
  const session = await isSession(ctx, client);
  if (session && mode === "add") refuseSessionDir(codexHome, command, "codex");
  const config = join(resolveHome(ctx.env), "config.json");
  const out = (line: string) => {
    if (!ctx.json) ctx.stdout.write(`${seen(line)}\n`);
  };
  out(`${config}: take ${mode === "add" ? "in" : "out"} the Codex account ${codexHome}`);
  if (values["yes"] !== true) {
    if (session) throw new UsageError(`${command} needs --yes when a session runs it`);
    if ((ctx.stdin as { isTTY?: boolean }).isTTY !== true) {
      throw new UsageError(`${command} needs --yes when not run in a terminal`);
    }
    if (!(await yesNo(ctx, "Make this change?"))) {
      out("nothing changed: you said no");
      return EXIT.ok;
    }
  }
  const recorder = new SetupRecorder(ctx, client, session, command);
  await recorder.before(
    [config],
    [{ host: "codex", config_dir: codexHome, action: mode === "add" ? "add" : "remove" }],
  );
  let r: { changed: boolean };
  try {
    r = (await client.request(
      mode === "add" ? "account.add" : "account.remove",
      {
        host: "codex",
        env: { CODEX_HOME: codexHome },
        ...(typeof values["label"] === "string" ? { label: values["label"] } : {}),
      },
      { signal: ctx.signal },
    )) as { changed: boolean };
  } catch (error) {
    await recorder.failed([config], "config.json was not changed");
    throw error;
  }
  if (mode === "add") undecline(resolveHome(ctx.env), { host: "codex", dir: codexHome });
  if (mode === "add") await sayProgramMissing(ctx, client, "codex", false);
  if (ctx.json) {
    ctx.emit({ host: "codex", config_dir: codexHome, changed: r.changed }, () => "");
  } else if (mode === "add") {
    out(r.changed ? `batolin takes in ${codexHome} now` : `${codexHome} is taken in already`);
  } else {
    out(r.changed ? `batolin no longer takes in ${codexHome}` : `${codexHome} was not taken in`);
  }
  return EXIT.ok;
}

/** The data directory a Codex account is: the one given, else ~/.codex; as its real path. */
function codexHomeOf(ctx: CommandContext, positionals: string[]): string {
  if (positionals.length > 1) throw new UsageError("takes at most one CODEX_HOME directory");
  const dir = resolve(positionals[0] ?? join(ctx.env["HOME"] || homedir(), ".codex"));
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
