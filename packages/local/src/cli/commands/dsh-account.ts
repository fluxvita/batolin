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
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { PLUGIN_PACKAGE, pluginFiles } from "../../adapters/dsh/plugin-files.ts";
import type { Client } from "../../client.ts";
import { readOwnFile, replaceOwnFile } from "../../files.ts";
import { resolveHome } from "../../home.ts";
import { PROFILE_NAME } from "../../local/account-refs.ts";
import { BUILTIN_HOST_LOOKUP } from "../../local/builtin-adapters.ts";
import {
  currentHosts,
  findHost,
  givenPath,
  HOSTS_FILE,
  stablePath,
  withScratchDir,
  writeHost,
} from "../../local/host-exe.ts";
import { allSeen, seen } from "../../seen.ts";
import { compareVersions } from "../../semver.ts";
import { quoteWord } from "../../ui/shell.ts";
import { VERSION } from "../../version.ts";
import { yesNo } from "../asking.ts";
import { type CommandContext, EXIT, UsageError } from "../command.ts";
import { isSession, refuseExe, refuseSessionDir, SetupRecorder } from "../setup-run.ts";
import { undecline } from "./several.ts";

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
      // A path: its own directory first on PATH, so npm's script finds its install's node.
      const path = exe.startsWith("/")
        ? `${dirname(exe)}${delimiter}${ctx.env["PATH"] ?? ""}`
        : (ctx.env["PATH"] ?? "");
      // A process group of its own: ended whole at the time limit, what it started with it.
      child = spawn(exe, args, {
        env: { ...ctx.env, PATH: path, DSH_HOME: dshHome },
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

/**
 * The profiles of a dsh account, by dsh's own rule: a directory with a package.json (dsh writes it
 * when it makes one), node_modules, which dsh links its packages in, never.
 */
export function profileNames(dshHome: string): string[] {
  const dir = join(dshHome, "profiles");
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return []; // None yet.
  }
  return names
    .filter((n) => PROFILE_NAME.test(n))
    .filter((n) => {
      try {
        return lstatSync(join(dir, n)).isDirectory() && existsSync(join(dir, n, "package.json"));
      } catch {
        return false;
      }
    })
    .sort();
}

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
    return `dsh did not make profile ${profile} (exit ${r.code ?? "none"}): ${lastSaid(r.output)}`;
  }
  return hasDshProfile(dshHome, profile)
    ? null
    : `dsh ran, but ${profile} is not in ${dshHome}/profiles`;
}

/**
 * Whether `exe` is dsh 0.3, and what it says its version is. Asked with a DSH_HOME of its own: no
 * account is touched for it.
 */
export async function dshVersion(
  ctx: CommandContext,
  exe: string,
): Promise<{ ok: boolean; version: string }> {
  const v = await withScratchDir((dir) => runDsh(ctx, exe, dir, ["--version"]));
  const version = v.output.trim().split("\n")[0] ?? "";
  return {
    ok: v.code === 0 && /^0\.3\./.test(version),
    version: v.code === 0 ? version : "it did not run",
  };
}

/**
 * The sentence for a person in what a program printed as it failed: the last error's message, when
 * Node.js printed it with its source and stack; else all of it, on one line. Empty when it said
 * nothing.
 */
export function lastSaid(output: string): string {
  const lines = output
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !/^at .+(:\d+:\d+\)?|\(native\)|<anonymous>\)?)$/.test(l));
  const errors = lines.flatMap((l) => {
    const m = /^(?:Uncaught |\[cause\]: )?(?:\w*Error|AggregateError)(?: \[\w+\])?: (.+)$/.exec(l);
    return m === null ? [] : [(m[1] as string).replace(/ \{$/, "")];
  });
  const plain = lines.filter((l) => !/^Node\.js v\d|^[\^~{}[\],;]+$/.test(l));
  return (errors.at(-1) ?? plain.join(" ")).slice(0, 400);
}

/** What dsh said of its failure: it goes into a line of ours. */
const saidBy = (r: { code: number | null; output: string }) =>
  lastSaid(r.output) || `dsh exited ${r.code}`;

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
  return r.code === 0 ? null : saidBy(r);
}

/** The command a person runs to take the plugin out by hand. */
export const removeCommand = (dshHome: string, profile: string) =>
  `DSH_HOME=${dshHome} dsh plugin --profile ${profile} remove ${PLUGIN_PACKAGE}`;

/**
 * The dsh to run, checked to be 0.3 (the plugin's engines), 4.13 step 2: --dsh alone when given;
 * else the one recorded for the account (the one that put the plugin there), then the one
 * batolin start found (hosts.json), then the fixed places looked in again. Either its path, or
 * why none is usable.
 */
export async function findDsh(
  ctx: CommandContext,
  given: unknown,
  recorded: string | null = null,
): Promise<{ exe: string } | { problem: string }> {
  if (typeof given === "string" && given !== "") {
    const v = await dshVersion(ctx, given);
    return v.ok
      ? { exe: givenPath(resolve(given)) }
      : { problem: `${given} is not dsh 0.3 (${v.version})` };
  }
  const tried: string[] = [];
  // Only a file named dsh (8.3): another name recorded is taken as none.
  const named = recorded !== null && basename(recorded) === "dsh" ? givenPath(recorded) : null;
  const known = [named, currentHosts(resolveHome(ctx.env))["dsh"]?.exe ?? null];
  for (const exe of known) {
    if (exe === null || tried.includes(exe)) continue;
    tried.push(exe);
    if ((await dshVersion(ctx, exe)).ok) return { exe };
  }
  const lookup = BUILTIN_HOST_LOOKUP["dsh"];
  const found = lookup === undefined ? null : (await findHost(lookup, ctx.env)).host;
  if (found !== null && !tried.includes(found.exe)) return { exe: found.exe };
  return { problem: "no dsh 0.3 found" };
}

const givenDsh = (values: Record<string, unknown>) =>
  typeof values["dsh"] === "string" && values["dsh"] !== "";

async function dshOf(
  ctx: CommandContext,
  values: Record<string, unknown>,
  recorded: string | null = null,
) {
  const r = await findDsh(ctx, values["dsh"], recorded);
  if ("problem" in r) throw new UsageError(`${r.problem}: name it with --dsh <path>`);
  return r.exe;
}

/**
 * An executable's absolute path, as hosts.json's (4.13 step 2): one given as a path as given, a
 * bare name as found on PATH with its directory resolved; the file itself is never followed, as
 * it is run with that directory first on PATH. Null when not found.
 */
export function foundExe(exe: string, path: string | undefined): string | null {
  const dirs = exe.includes("/") ? [""] : (path ?? "").split(delimiter).filter((d) => d !== "");
  for (const d of dirs) {
    const p = d === "" ? resolve(exe) : resolve(d, exe);
    try {
      if (statSync(p).isFile()) return d === "" ? givenPath(p) : stablePath(p);
    } catch {
      // Not there: the next.
    }
  }
  return null;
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
  return yesNo(ctx, question, true);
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
  const client = await ctx.connect();
  const session = await isSession(ctx, client);
  // Before anything is run: --dsh names a program, never a session's to name (8.3).
  if (session && givenDsh(values)) throw refuseExe("account add");
  if (session) refuseSessionDir(dshHome, "account add", "dsh");
  const exe = profile === null && !givenDsh(values) ? null : await dshOf(ctx, values);
  const home = resolveHome(ctx.env);
  // The one named is what batolin runs from then on too, when it has none of its own (hosts.json):
  // else the adapter would look on PATH, and find none, or the older one --dsh was given for.
  const wanted = givenDsh(values) && currentHosts(home)["dsh"] === undefined ? exe : null;
  const program =
    wanted !== null && basename(wanted) === "dsh"
      ? {
          exe: wanted,
          version: (await dshVersion(ctx, wanted)).version,
          found_by: "given" as const,
        }
      : null;
  const hosts = join(home, HOSTS_FILE);
  const config = join(home, "config.json");
  const out = (line: string) => {
    if (!ctx.json) ctx.stdout.write(`${seen(line)}\n`);
  };
  out(`${config}: take in the dsh account ${dshHome}`);
  if (program !== null) out(`${hosts}: run dsh from ${program.exe}`);
  else if (wanted !== null) {
    out(
      `not kept as the dsh batolin runs, which has to be a file named dsh: ${wanted}. Until there is one on PATH, or given with batolin start --exe dsh=<path>, no dsh session is seen`,
    );
  }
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
    [
      config,
      ...(program === null ? [] : [hosts]),
      ...(profileDir === null ? [] : [join(profileDir, "package.json")]),
    ],
    [{ host: "dsh", config_dir: dshHome, action: "add" }],
  );
  // Before the account: taking it in has the local process look for dsh.
  if (program !== null) writeHost(home, "dsh", program);
  const added = (await client.request(
    "account.add",
    {
      host: "dsh",
      env: { DSH_HOME: dshHome },
      ...(typeof values["label"] === "string" ? { label: values["label"] } : {}),
    },
    { signal: ctx.signal },
  )) as { changed: boolean };
  undecline(resolveHome(ctx.env), { host: "dsh", dir: dshHome });
  out(added.changed ? `batolin takes in ${dshHome} now` : `${dshHome} is taken in already`);
  if (profile === null || exe === null) return EXIT.ok;
  const failure = await putPlugin(ctx, client, recorder, exe, dshHome, profile);
  if (failure !== null) {
    ctx.stderr.write(
      `batolin: the account is taken in, the plugin is not in ${profile}: ${seen(failure.replaceAll("\n", " "))}\n`,
    );
    return EXIT.error;
  }
  out(
    `batolin's dsh plugin is in ${profile}: a dsh that is open with it loads it once you restart it`,
  );
  return EXIT.ok;
}

/**
 * The version of batolin's plugin in a profile, from the plugin's own package.json there: null
 * when it is not there, undefined when that cannot be read.
 */
export function pluginVersion(dshHome: string, profile: string): string | null | undefined {
  const file = join(dshHome, "profiles", profile, "node_modules", PLUGIN_PACKAGE, "package.json");
  try {
    const { version } = JSON.parse(readFileSync(file, "utf8")) as { version?: unknown };
    return typeof version === "string" ? version : undefined;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
  }
}

/** Whether that version is of an older batolin than this one (one not a version is not). */
export function isOlder(version: string | null | undefined): version is string {
  const order = compareVersions(version, VERSION);
  return order !== null && order < 0;
}

/**
 * The profiles whose plugin is being updated (`<data dir>/dsh-plugin-updating.json`), written
 * before and cleared once the plugin is seen there: dsh's package manager may take the old one out
 * and fail before the new one is in, which would else look like one a person took out.
 */
const UPDATING = "dsh-plugin-updating.json";

function updatingOf(home: string): [string, string][] {
  try {
    const doc = JSON.parse(readOwnFile(join(home, UPDATING)) ?? "[]") as unknown;
    if (!Array.isArray(doc)) return [];
    return doc.filter(
      (e): e is [string, string] =>
        Array.isArray(e) && e.length === 2 && e.every((x) => typeof x === "string"),
    );
  } catch {
    return [];
  }
}

/** Whether an update of the plugin in this profile was begun and not seen done. */
export function isUpdating(home: string, dshHome: string, profile: string): boolean {
  return updatingOf(home).some(([h, p]) => h === dshHome && p === profile);
}

export function setUpdating(home: string, dshHome: string, profile: string, on: boolean): void {
  if (isUpdating(home, dshHome, profile) === on) return;
  const others = updatingOf(home).filter(([h, p]) => h !== dshHome || p !== profile);
  const all = on ? [...others, [dshHome, profile]] : others;
  replaceOwnFile(home, UPDATING, `${JSON.stringify(all)}\n`);
}

/**
 * Puts batolin's plugin into a profile of a dsh account taken in (4.11 "dsh"): its files as this
 * batolin writes them, dsh's own `plugin add`, then the profile recorded (accounts.json
 * `profiles`), so account rm and uninstall take it out again. The failure's text, or null.
 * Shared by account add --host dsh --profile and start (4.13 step 2).
 */
export async function putPlugin(
  ctx: CommandContext,
  client: Client,
  recorder: SetupRecorder,
  exe: string,
  dshHome: string,
  profile: string,
): Promise<string | null> {
  const pluginDir = join(resolveHome(ctx.env), "dsh-plugin");
  mkdirSync(pluginDir, { recursive: true, mode: 0o700 });
  // Each a new file, never written in place: a profile's copies are hard links to these (pnpm's
  // way with a directory), and would change with them, unasked and before dsh is run.
  for (const [name, text] of Object.entries(pluginFiles(VERSION))) {
    replaceOwnFile(pluginDir, name, text);
  }
  const r = await runDsh(ctx, exe, dshHome, [
    "plugin",
    "--profile",
    profile,
    "add",
    `file:${pluginDir}`,
  ]);
  if (r.code !== 0) {
    const packageJson = join(dshHome, "profiles", profile, "package.json");
    await recorder.failed([packageJson], r.output.slice(0, 1024));
    return saidBy(r);
  }
  // The dsh that put it there, as found, for account rm and uninstall (4.13 step 2). Not sent
  // by a session: it is a program those run later, and a session may not name it (5).
  const dsh = recorder.session ? null : foundExe(exe, ctx.env["PATH"]);
  await client.request(
    "account.add",
    { host: "dsh", env: { DSH_HOME: dshHome }, profile, ...(dsh === null ? {} : { dsh }) },
    { signal: ctx.signal },
  );
  return null;
}

export async function dshAccountRm(
  ctx: CommandContext,
  values: Record<string, unknown>,
  positionals: string[],
): Promise<number> {
  const dshHome = dshHomeOf(ctx, positionals);
  const client = await ctx.connect();
  const session = await isSession(ctx, client);
  if (session && givenDsh(values)) throw refuseExe("account rm");
  const config = join(resolveHome(ctx.env), "config.json");
  const out = (line: string) => {
    if (!ctx.json) ctx.stdout.write(`${seen(line)}\n`);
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
  )) as { changed: boolean; profiles?: string[]; dsh?: unknown };
  out(removed.changed ? `batolin no longer takes in ${dshHome}` : `${dshHome} was not taken in`);
  const profiles = (removed.profiles ?? []).filter((p) => PROFILE_NAME.test(p));
  if (profiles.length === 0 || !isDir(dshHome)) return EXIT.ok;
  const recorded = typeof removed.dsh === "string" && isAbsolute(removed.dsh) ? removed.dsh : null;
  const exe = await dshOf(ctx, values, recorded);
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
        `batolin: the plugin is still in ${profile}: ${seen(r.output.trim().slice(0, 400).replaceAll("\n", " "))}\n`,
      );
    } else {
      out(`batolin's dsh plugin is out of ${profile}`);
    }
  }
  return failed ? EXIT.error : EXIT.ok;
}
