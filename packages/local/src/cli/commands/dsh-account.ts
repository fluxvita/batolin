// `batolin account add --host dsh [<DSH_HOME>] [--profile <name>]` and `account rm --host dsh`
// (4.11 "dsh", 4.13 "接入命令"): a dsh account under DSH_HOME (~/.dsh when none is given) taken in
// or out, and batolin's dsh plugin put into or taken out of the profiles named. The plugin goes in
// with dsh's own command, `dsh plugin --profile <name> add file:<dir>`, which writes that
// profile's package.json: the 4.13 exception for these commands. What will change is listed and
// asked once (or needs --yes outside a terminal, and always when a session runs it); each change
// is recorded before it is made.
//
// dsh is the one `--dsh` names, else `dsh` on PATH, and must be dsh 0.3: a person may keep
// another dsh first on PATH (a 0.2 for their own terminal app, say), whose plugin commands would
// not take this plugin.

import { spawn } from "node:child_process";
import { mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { PLUGIN_PACKAGE, pluginFiles } from "../../adapters/dsh/plugin-files.ts";
import { resolveHome } from "../../home.ts";
import { PROFILE_NAME } from "../../local/account-refs.ts";
import { VERSION } from "../../version.ts";
import { type CommandContext, EXIT, UsageError } from "../command.ts";
import { isSession, refuseSessionDir, SetupRecorder } from "../setup-run.ts";
import { confirm } from "./hook-setup.ts";

/** How long one `dsh` command may take before it is ended. */
const DSH_TIMEOUT_MS = 120_000;

/** After the time limit's SIGTERM, how long before its process group is killed. */
const KILL_AFTER_MS = 2_000;

/** The data directory a dsh account is: the one given, else ~/.dsh; as its real path. */
function dshHomeOf(ctx: CommandContext, positionals: string[]): string {
  if (positionals.length > 1) throw new UsageError("takes at most one DSH_HOME directory");
  const given = positionals[0] ?? join(ctx.env["HOME"] || homedir(), ".dsh");
  const dir = resolve(given);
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

/** Runs `dsh` with the account's DSH_HOME; never through a shell, its standard input empty. */
export function runDsh(
  ctx: CommandContext,
  exe: string,
  dshHome: string,
  args: string[],
  timeoutMs: number = DSH_TIMEOUT_MS,
): Promise<{ code: number | null; output: string }> {
  return new Promise((done) => {
    let output = "";
    let child: ReturnType<typeof spawn>;
    try {
      // A process group of its own: ended whole at the time limit, what it started with it.
      child = spawn(exe, args, {
        env: { ...ctx.env, DSH_HOME: dshHome },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
    } catch (error) {
      done({ code: null, output: (error as Error).message });
      return;
    }
    const keep = (d: Buffer) => {
      if (output.length < 8192) output += d.toString("utf8");
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    const group = (signal: NodeJS.Signals) => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, signal);
      } catch {
        // Gone already.
      }
    };
    let kill: NodeJS.Timeout | undefined;
    // At the limit: the group asked to end, then made to after KILL_AFTER_MS.
    const timer = setTimeout(() => {
      group("SIGTERM");
      kill = setTimeout(() => group("SIGKILL"), KILL_AFTER_MS);
      kill.unref();
    }, timeoutMs);
    timer.unref();
    child.on("error", (e) => {
      clearTimeout(timer);
      done({ code: null, output: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (kill !== undefined) {
        clearTimeout(kill);
        group("SIGKILL");
      }
      done({ code, output });
    });
  });
}

/** How long making a profile may take (4.13 "dsh 的专用 profile": 60 s, initial value). */
export const PROFILE_TIMEOUT_MS = 60_000;

/** Whether `<dshHome>/profiles/<profile>` is there. */
export function hasDshProfile(dshHome: string, profile: string): boolean {
  return isDir(join(dshHome, "profiles", profile));
}

/**
 * Makes dsh profile `profile` from dsh's `sdk` template (`dsh --profile <profile>
 * --from-default-profile sdk`, which makes it and exits): null, or what went wrong. Never for a
 * profile that is there (it would be replaced by the template, a person's changes lost): the
 * caller checks first (4.13).
 */
export async function createDshProfile(
  ctx: CommandContext,
  exe: string,
  dshHome: string,
  profile: string,
): Promise<string | null> {
  if (hasDshProfile(dshHome, profile)) return `profile ${profile} is there already: left as it is`;
  const r = await runDsh(
    ctx,
    exe,
    dshHome,
    ["--profile", profile, "--from-default-profile", "sdk"],
    PROFILE_TIMEOUT_MS,
  );
  if (r.code !== 0) {
    return `dsh did not make profile ${profile} (exit ${r.code ?? "none"}): ${r.output.trim().split("\n")[0] ?? ""}`;
  }
  return hasDshProfile(dshHome, profile)
    ? null
    : `dsh ran, but ${profile} is not in ${dshHome}/profiles`;
}

/** Whether `exe` is dsh 0.3, and what it says its version is. */
export async function dshVersion(
  ctx: CommandContext,
  exe: string,
  dshHome: string,
): Promise<{ ok: boolean; version: string }> {
  const v = await runDsh(ctx, exe, dshHome, ["--version"]);
  const version = v.output.trim().split("\n")[0] ?? "";
  return {
    ok: v.code === 0 && /^0\.3\./.test(version),
    version: v.code === 0 ? version : "it did not run",
  };
}

/** Takes batolin's plugin out of a profile with dsh's own command; null, or what went wrong. */
export async function removePlugin(
  ctx: CommandContext,
  exe: string,
  dshHome: string,
  profile: string,
): Promise<string | null> {
  const r = await runDsh(ctx, exe, dshHome, [
    "plugin",
    "--profile",
    profile,
    "remove",
    PLUGIN_PACKAGE,
  ]);
  return r.code === 0 ? null : r.output.trim().slice(0, 400) || `dsh exited ${r.code}`;
}

/** The command a person runs to take the plugin out by hand. */
export const removeCommand = (dshHome: string, profile: string) =>
  `DSH_HOME=${dshHome} dsh plugin --profile ${profile} remove ${PLUGIN_PACKAGE}`;

/** The dsh to run, checked to be 0.3 (the plugin's engines). */
async function dshOf(ctx: CommandContext, values: Record<string, unknown>, dshHome: string) {
  const exe = typeof values["dsh"] === "string" && values["dsh"] !== "" ? values["dsh"] : "dsh";
  const v = await dshVersion(ctx, exe, dshHome);
  if (!v.ok)
    throw new UsageError(`${exe} is not dsh 0.3 (${v.version}): name it with --dsh <path>`);
  return exe;
}

function profileOf(values: Record<string, unknown>): string | null {
  const p = values["profile"];
  if (p === undefined) return null;
  if (typeof p !== "string" || !PROFILE_NAME.test(p)) {
    throw new UsageError("--profile takes a dsh profile's name");
  }
  return p;
}

/** Asks once what was listed; --yes outside a terminal, and always in a session. */
async function agreed(
  ctx: CommandContext,
  values: Record<string, unknown>,
  session: boolean,
  command: string,
  question: string,
): Promise<boolean> {
  if (values["yes"] === true) return true;
  if (session) throw new UsageError(`${command} needs --yes when a session runs it`);
  if ((ctx.stdin as { isTTY?: boolean }).isTTY !== true) {
    throw new UsageError(`${command} needs --yes when not run in a terminal`);
  }
  return confirm(ctx, question);
}

export async function dshAccountAdd(
  ctx: CommandContext,
  values: Record<string, unknown>,
  positionals: string[],
): Promise<number> {
  const dshHome = dshHomeOf(ctx, positionals);
  const profile = profileOf(values);
  // Nothing written for a directory that is not there (a mistyped path stays out of scan).
  if (!isDir(dshHome)) {
    throw new UsageError(`this directory does not exist: ${dshHome}: run dsh once with it first`);
  }
  const profileDir = profile === null ? null : join(dshHome, "profiles", profile);
  if (profileDir !== null && !isDir(profileDir)) {
    throw new UsageError(`${dshHome} has no profile ${profile}: start dsh with it once first`);
  }
  const exe = profile === null ? null : await dshOf(ctx, values, dshHome);
  const client = await ctx.connect();
  const session = await isSession(ctx, client);
  if (session) refuseSessionDir(dshHome, "account add", "dsh");
  const config = join(resolveHome(ctx.env), "config.json");
  const pluginDir = join(resolveHome(ctx.env), "dsh-plugin");
  const out = (line: string) => {
    if (!ctx.json) ctx.stdout.write(`${line}\n`);
  };
  out(`${config}: take in the dsh account ${dshHome}`);
  if (profileDir !== null) {
    out(
      `${join(profileDir, "package.json")}: add batolin's dsh plugin (dsh plugin --profile ${profile} add)`,
    );
  }
  if (!(await agreed(ctx, values, session, "account add", "Make these changes?"))) {
    out("nothing changed: you said no");
    return EXIT.ok;
  }
  const recorder = new SetupRecorder(ctx, client, session, "account add");
  await recorder.before(
    profileDir === null ? [config] : [config, join(profileDir, "package.json")],
    [{ host: "dsh", config_dir: dshHome, action: "add" }],
  );
  const added = (await client.request(
    "account.add",
    {
      host: "dsh",
      env: { DSH_HOME: dshHome },
      ...(typeof values["label"] === "string" ? { label: values["label"] } : {}),
    },
    { signal: ctx.signal },
  )) as { changed: boolean };
  out(added.changed ? `batolin takes in ${dshHome} now` : `${dshHome} is taken in already`);
  if (profile === null || exe === null) return EXIT.ok;
  // The plugin's files, as this batolin's version writes them, then dsh's own install.
  mkdirSync(pluginDir, { recursive: true, mode: 0o700 });
  for (const [name, text] of Object.entries(pluginFiles(VERSION))) {
    writeFileSync(join(pluginDir, name), text, { mode: 0o600 });
  }
  const r = await runDsh(ctx, exe, dshHome, [
    "plugin",
    "--profile",
    profile,
    "add",
    `file:${pluginDir}`,
  ]);
  if (r.code !== 0) {
    await recorder.failed([join(profileDir as string, "package.json")], r.output.slice(0, 1024));
    ctx.stderr.write(
      `batolin: the account is taken in, the plugin is not in ${profile}: ${r.output.trim().slice(0, 400)}\n`,
    );
    return EXIT.error;
  }
  // Recorded once it is in, so account rm and uninstall take it out of this profile.
  await client.request(
    "account.add",
    { host: "dsh", env: { DSH_HOME: dshHome }, profile },
    { signal: ctx.signal },
  );
  out(`batolin's dsh plugin is in ${profile}: restart dsh with that profile to load it`);
  return EXIT.ok;
}

export async function dshAccountRm(
  ctx: CommandContext,
  values: Record<string, unknown>,
  positionals: string[],
): Promise<number> {
  const dshHome = dshHomeOf(ctx, positionals);
  const client = await ctx.connect();
  const session = await isSession(ctx, client);
  const config = join(resolveHome(ctx.env), "config.json");
  const out = (line: string) => {
    if (!ctx.json) ctx.stdout.write(`${line}\n`);
  };
  out(`${config}: take out the dsh account ${dshHome}`);
  out("and batolin's dsh plugin, from the profiles it was put in (dsh plugin remove)");
  if (!(await agreed(ctx, values, session, "account rm", "Make these changes?"))) {
    out("nothing changed: you said no");
    return EXIT.ok;
  }
  const recorder = new SetupRecorder(ctx, client, session, "account rm");
  await recorder.before([config], [{ host: "dsh", config_dir: dshHome, action: "remove" }]);
  const removed = (await client.request(
    "account.remove",
    { host: "dsh", env: { DSH_HOME: dshHome } },
    { signal: ctx.signal },
  )) as { changed: boolean; profiles?: string[] };
  out(removed.changed ? `batolin no longer takes in ${dshHome}` : `${dshHome} was not taken in`);
  const profiles = (removed.profiles ?? []).filter((p) => PROFILE_NAME.test(p));
  if (profiles.length === 0 || !isDir(dshHome)) return EXIT.ok;
  const exe = await dshOf(ctx, values, dshHome);
  let failed = false;
  for (const profile of profiles) {
    const pkg = join(dshHome, "profiles", profile, "package.json");
    await recorder.before([pkg]);
    const r = await runDsh(ctx, exe, dshHome, [
      "plugin",
      "--profile",
      profile,
      "remove",
      PLUGIN_PACKAGE,
    ]);
    if (r.code !== 0) {
      failed = true;
      await recorder.failed([pkg], r.output.slice(0, 1024));
      ctx.stderr.write(
        `batolin: the plugin is still in ${profile}: ${r.output.trim().slice(0, 400)}\n`,
      );
    } else {
      out(`batolin's dsh plugin is out of ${profile}`);
    }
  }
  return failed ? EXIT.error : EXIT.ok;
}
