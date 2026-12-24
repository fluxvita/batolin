// `batolin start` (4.13; decision record 0021): getting started is this one command, the first
// time, after an upgrade, after adding an account; run again it comes to the same. In order:
//
// 1. The local process: started if it is not running; one of another version than this command
//    line is replaced (the fixed hook entry pointed at this command line first, so a hook firing
//    between the stop and the start does not bring the old version back), and its version
//    checked once more (one a hook started meanwhile through the entry counts). The disabled
//    mark uninstall left is taken away once it is up.
// 2. The accounts: those taken in (the default one, scan) and new ones found (the accounts the
//    host's resident processes run as, directories under the home directory that look like the
//    host's account directories; no symbolic links, each once by its real path). Listed once,
//    confirmed once; taking one in is account add (scan) and hook install together.
// 3. The current line: asked for, its default rules file written when it is a line here without
//    one (line init), set as the current line (line use).
// 4. doctor.
// 5. What next: each session joins the line, or is renamed to <line>:<name>.
//
// Not in a terminal it asks nothing: --yes, --account, --line instead. Operators only.

import { existsSync, lstatSync, readdirSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { type Check, checkText, countLevels } from "../../checks.ts";
import { AbortedError, type Client, LocalUnavailable, RequestError } from "../../client.ts";
import { readOwnFile } from "../../files.ts";
import { DISABLED_FILE, isDisabled, prepareHome, resolveHome } from "../../home.ts";
import { CLI_ENTRY, hookEntryPath, writeHookEntry } from "../../hook-entry.ts";
import { hubDir } from "../../hub/lan/control.ts";
import { HUB_FILE } from "../../hub/lan/hub-data.ts";
import { AccountRefs, PROFILE_NAME } from "../../local/account-refs.ts";
import { BUILTIN_HOST_LOOKUP } from "../../local/builtin-adapters.ts";
import {
  fileThere,
  findHost,
  HOSTS_FILE,
  type FoundBy as HostFoundBy,
  readHosts,
  writeHost,
} from "../../local/host-exe.ts";
import { rulesFileOf } from "../../local/line-files.ts";
import { processAlive } from "../../local/lock.ts";
import { type CommandTable, ProcessSnapshots } from "../../local/proctree.ts";
import { type EnvReader, platformEnvReader } from "../../local/resident.ts";
import { DEFAULT_DSH_PROFILE } from "../../local/seat-defaults.ts";
import { LOCAL_STOP_WAIT_MS } from "../../local/stop.ts";
import { onPath } from "../../path-lookup.ts";
import { validateConfig } from "../../protocol/config.ts";
import { seen } from "../../seen.ts";
import { VERSION } from "../../version.ts";
import { workTreeOf } from "../../work-tree.ts";
import {
  type Command,
  type CommandContext,
  EXIT,
  type OptionValues,
  UsageError,
} from "../command.ts";
import { accountEnvOf, runningAccounts } from "../host-accounts.ts";
import { askWith, connectedWithin } from "../hub-connection.ts";
import { type Renewed, renewHub } from "../hub-renew.ts";
import { checklist, type Terminal, typeLine, visible } from "../picker.ts";
import {
  isSession,
  looksLikeAccount,
  NotRecorded,
  refuseExe,
  refuseSessionDir,
  SetupRecorder,
} from "../setup-run.ts";
import { geminiConfigDir, pluginBlocker, pluginStep } from "./antigravity-setup.ts";
import { doctor } from "./doctor.ts";
import {
  createDshProfile,
  hasDshProfile,
  isOlder,
  isUpdating,
  pluginVersion,
  profileNames,
  putBack,
  putPlugin,
  setUpdating,
} from "./dsh-account.ts";
import { ALLOW_MEANS, allowsBatolin, hookInstall, refuseAllow } from "./hook-setup.ts";
import { answeredLater, partOf, SEVERAL, type SeveralDeps, severalComputers } from "./several.ts";

/** How an account was found (4.13 start --json `found_by`). */
export type FoundBy = "default" | "scan" | "resident" | "env" | "home" | "given";

export interface Account {
  host: string;
  config_dir: string;
  found_by: FoundBy;
  selected: boolean;
  /** What taking it in did to scan: added, unchanged, absent, failed; null when not selected. */
  scan: string | null;
  /** hook install's result for its directory (or absent); null when not selected. */
  hook: string | null;
  /** hook install's result for batolin's skill in it (4.13); null when not selected. */
  skill: string | null;
  /** Whether batolin's commands are to be allowed in it too (4.13), and what that did. */
  allow: boolean;
  allowed: string | null;
}

/** What the command uses that tests replace. */
export interface StartDeps {
  /** How long to wait for an old local process to go (ms). */
  stopWaitMs?: number;
  /** The several-computers step's answers and commands. */
  several?: SeveralDeps;
  /** The process table and an environment reader, for the running hosts' accounts (tests). */
  processes?: () => Promise<CommandTable | null>;
  readEnv?: EnvReader;
  /** Reads the process table once, for whether there is a ps at all (tests). */
  snapshots?: () => ProcessSnapshots;
  /** Homebrew's and the system's bin directories to look in for the hosts (tests: none). */
  systemDirs?: readonly { dir: string; found_by: HostFoundBy }[];
  /** Points the fixed hook entry (writeHookEntry; tests). */
  writeEntry?: (home: string, target: { node: string; main: string }) => { unsafe: string | null };
}

const HOST = "claude-code";

/**
 * A host with one login in step 2 (4.13, 4.14 `accounts: single`): one item, named by its host,
 * no path. Listed when its data directories are found (or it is enabled already), selected only
 * when it is enabled already: taking it in writes into the host's own configuration, so a person
 * chooses it; --yes never takes it in (account add --host does).
 */
export interface SingleHost {
  host: string;
  /** What the list shows. */
  label: string;
  /** adapters.<host>.enabled in config.json as it is now. */
  enabled: boolean;
  selected: boolean;
  /** Why it cannot be chosen now, and what to do; listed all the same (decision record 0041). */
  blocked?: string;
  /** What taking it in did to config.json, and to its plugin; null when not selected. */
  scan: string | null;
  hook: string | null;
  /** dsh, Codex: the account's directory (DSH_HOME, CODEX_HOME); null for one login. */
  config_dir?: string | null;
  /** dsh: what became of the profile batolin's seats run in (0041); null when not offered. */
  seat_profile?: "made" | "skipped" | "failed" | null;
  /** dsh, Codex: how it was found (the default one, the environment, a running process). */
  found_by?: FoundBy;
}

/** Whether `path` is a directory, or a link to one. */
function leadsToDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Why Antigravity cannot be chosen: its configuration directory is not there, or is no directory. */
function noConfigDir(config: string): string {
  let there = true;
  try {
    lstatSync(config);
  } catch {
    there = false;
  }
  return there
    ? `cannot be taken in: ${config} is not a directory (a file, or a link that leads nowhere): put that right, then run batolin start again`
    : "cannot be taken in yet, as it has no ~/.gemini/config: open Antigravity (the app or agy) once, then run batolin start again";
}

/**
 * The hosts start lists that a person chooses (4.13): Antigravity, with one login, when found or
 * enabled; the accounts of those taken in explicitly, dsh and Codex.
 */
export function singleHosts(
  home: string,
  homeDir: string,
  path: string | undefined = undefined,
  dshHomes: readonly string[] = [],
  dshExe: string | null = null,
  codexHomes: readonly string[] = [],
  codexExe: string | null = null,
): SingleHost[] {
  let enabled = false;
  try {
    const text = readOwnFile(join(home, "config.json"));
    enabled =
      text !== null && validateConfig(text).config?.adapters.get("antigravity")?.enabled === true;
  } catch {
    // Not readable: not enabled, as far as start can tell.
  }
  const found =
    homeDir !== "" &&
    ["antigravity", "antigravity-cli"].some((d) => isDir(join(homeDir, ".gemini", d)));
  const config = join(homeDir, ".gemini", "config");
  const out: SingleHost[] =
    !found && !enabled
      ? []
      : [
          {
            host: "antigravity",
            label: "Antigravity (one login: the app and agy)",
            enabled,
            selected: enabled,
            // Its plugin goes in there, and only Antigravity makes it. A link that leads to a
            // directory is refused when it is chosen, with why (pluginBlocker).
            ...(enabled || leadsToDir(config) ? {} : { blocked: noConfigDir(config) }),
            scan: null,
            hook: null,
          },
        ];
  return [
    ...out,
    ...explicitHost(EXPLICIT_HOSTS.dsh, home, homeDir, path, dshHomes, dshExe),
    ...explicitHost(EXPLICIT_HOSTS.codex, home, homeDir, path, codexHomes, codexExe),
  ];
}

/** A host whose default account is taken in explicitly, as step 2 needs it (4.14). */
interface ExplicitHost {
  host: string;
  /** Its name as shown, and its command's. */
  label: string;
  command: string;
  /** The variable naming an account's directory, and the default one under the home directory. */
  variable: string;
  dir: string;
}

const EXPLICIT_HOSTS = {
  dsh: { host: "dsh", label: "dsh", command: "dsh", variable: "DSH_HOME", dir: ".dsh" },
  codex: { host: "codex", label: "Codex", command: "codex", variable: "CODEX_HOME", dir: ".codex" },
} as const satisfies Record<string, ExplicitHost>;

/**
 * Such a host in step 2 (4.13): its default account (~/.dsh, ~/.codex) when it is there or its
 * command was found, and each other directory set in this environment or used by a running
 * process; each selected only when taken in already (adapters.<host>: env for the default, scan
 * for the others). The default one is taken in only when a person says so (4.14
 * `default_account: explicit`), so none is selected otherwise, --yes neither.
 */
function explicitHost(
  h: ExplicitHost,
  home: string,
  homeDir: string,
  path: string | undefined,
  others: readonly string[],
  exe: string | null,
): SingleHost[] {
  let settings:
    | { env: Record<string, string>; envGiven?: boolean; scan: Record<string, string>[] }
    | undefined;
  try {
    const text = readOwnFile(join(home, "config.json"));
    settings = text === null ? undefined : validateConfig(text).config?.adapters.get(h.host);
  } catch {
    // Not readable: not taken in, as far as start can tell.
  }
  const defaultHome = homeDir === "" ? "" : join(homeDir, h.dir);
  const taken = (dir: string) =>
    settings !== undefined &&
    (dir === defaultHome
      ? settings.envGiven === true
      : settings.scan.some(
          (e) => e[h.variable] !== undefined && real(e[h.variable] as string) === real(dir),
        ));
  const out: SingleHost[] = [];
  const seen = new Set<string>();
  const item = (dir: string, found_by: FoundBy, label: string) => {
    if (dir === "" || seen.has(real(dir))) return;
    seen.add(real(dir));
    const enabled = taken(dir);
    out.push({
      host: h.host,
      label,
      enabled,
      selected: enabled,
      scan: null,
      hook: null,
      config_dir: dir,
      found_by,
    });
  };
  const found =
    (defaultHome !== "" && isDir(defaultHome)) || exe !== null || onPath(h.command, path);
  if (found || taken(defaultHome))
    item(defaultHome, "default", `${h.label} (its default account, ~/${h.dir})`);
  for (const dir of others) {
    if (isDir(dir))
      item(dir, dir === defaultHome ? "default" : "env", `${h.label} (the account at ${dir})`);
  }
  return out;
}

/** A path as compared: its real path, or as resolved when it is not there. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function isDir(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Directories under `home` that look like Claude Code account directories (4.13 start, as the
 * adapter declares: ~/.claude, directories whose name starts with .claude and those one level
 * below them, with projects/ or .claude.json). Symbolic links are not followed.
 */
export function homeAccounts(home: string): string[] {
  const out: string[] = [];
  let names: string[];
  try {
    names = readdirSync(home);
  } catch {
    return out;
  }
  for (const name of names.filter((n) => n.startsWith(".claude")).sort()) {
    const dir = join(home, name);
    if (!isDir(dir)) continue;
    if (looksLikeAccount(dir)) out.push(dir);
    let inner: string[];
    try {
      inner = readdirSync(dir);
    } catch {
      continue;
    }
    for (const sub of inner.sort()) {
      const child = join(dir, sub);
      if (isDir(child) && looksLikeAccount(child)) out.push(child);
    }
  }
  return out;
}

/** `~` and `~/…` made the home directory's (a path typed in a terminal). */
export function expandHome(path: string, home: string): string {
  if (home === "") return path;
  if (path === "~") return home;
  if (path.startsWith("~/")) return join(home, path.slice(2));
  return path;
}

/** What local.status says that step 2 uses. */
export interface StartStatus {
  configured_accounts?:
    | { host: string; env: Record<string, string>; config_dir?: string | null }[]
    | null;
  resident_processes?: { host: string; host_env: Record<string, string> | null }[];
}

/**
 * Step 2's list (4.13 start): those taken in (default, scan) and the accounts of the resident
 * processes, selected; with --account (`given`) those only instead of looking; else directories
 * under `homeDir` that look like accounts, not selected. Each once by real path. `add` adds one
 * more the same way.
 */
export function candidates(
  status: StartStatus,
  given: readonly string[],
  homeDir: string,
  found: readonly { dir: string; found_by: "env" | "resident"; selected: boolean }[] = [],
): { accounts: Account[]; add: (dir: string, found_by: FoundBy, selected: boolean) => void } {
  const dirOf = (env: Record<string, string>) =>
    env["CLAUDE_CONFIG_DIR"] ?? (homeDir === "" ? "" : join(homeDir, ".claude"));
  const accounts: Account[] = [];
  const seen = new Set<string>();
  const add = (dir: string, found_by: FoundBy, selected: boolean) => {
    if (dir === "") return;
    const key = real(dir);
    if (seen.has(key)) return;
    seen.add(key);
    accounts.push({
      host: HOST,
      config_dir: key,
      found_by,
      selected,
      scan: null,
      hook: null,
      skill: null,
      allow: false,
      allowed: null,
    });
  };
  const configured = (status.configured_accounts ?? []).filter((a) => a.host === HOST);
  // The directories the local process gives (4.14 config_dir: the default account by its home
  // directory, not this command line's).
  const listed: { env: Record<string, string>; config_dir?: string | null }[] =
    configured.length > 0 ? configured : [{ env: {} }];
  listed.forEach((a, i) => {
    add(a.config_dir ?? dirOf(a.env), i === 0 ? "default" : "scan", true);
  });
  if (given.length > 0) {
    for (const d of given) add(d, "given", true);
  } else {
    for (const r of (status.resident_processes ?? []).filter((p) => p.host === HOST)) {
      if (r.host_env !== null) add(dirOf(r.host_env), "resident", true);
    }
    // Set in start's own environment, or used by a running session (4.13 step 2).
    for (const f of found) add(f.dir, f.found_by, f.selected);
    if (homeDir !== "") for (const d of homeAccounts(homeDir)) add(d, "home", false);
  }
  return { accounts, add };
}

/** Runs `command` with its output taken: --json, results kept, nothing written. */
async function quietly(
  ctx: CommandContext,
  command: Command,
  values: OptionValues,
): Promise<{ code: number; result: unknown }> {
  let result: unknown = null;
  const sink = new PassThrough();
  sink.resume();
  const sub: CommandContext = {
    ...ctx,
    json: true,
    stdout: sink,
    emit: (r) => {
      result = r;
    },
  };
  const code = (await command.run(sub, { values, positionals: [] })) ?? EXIT.ok;
  return { code, result };
}

/**
 * Lines from standard input, one at a time: what comes after a line in the same chunk (pasted,
 * or piped) is kept for the next. Null at its end or on interruption.
 *
 * It listens only while a line is waited for, and starts the input again each time: the lists
 * (picker.ts) read the same input and pause it as they end, and one paused does not go on
 * because someone listens to it.
 */
class Lines {
  private buffer = "";
  private ended = false;

  private readonly ctx: CommandContext;

  constructor(ctx: CommandContext) {
    this.ctx = ctx;
  }

  /** More input into the buffer, or the end of it. */
  private more(): Promise<void> {
    const { stdin, signal } = this.ctx;
    return new Promise((done) => {
      const finish = () => {
        stdin.off("data", onData);
        stdin.off("end", onEnd);
        stdin.off("close", onEnd);
        signal.removeEventListener("abort", onEnd);
        stdin.pause();
        done();
      };
      const onData = (chunk: Buffer | string) => {
        this.buffer += chunk.toString();
        finish();
      };
      const onEnd = () => {
        this.ended = true;
        finish();
      };
      // Ended while nobody listened: its end is not told again.
      if (stdin.readableEnded || stdin.destroyed) return onEnd();
      stdin.on("data", onData);
      stdin.on("end", onEnd);
      stdin.on("close", onEnd);
      signal.addEventListener("abort", onEnd);
      stdin.resume();
    });
  }

  async next(): Promise<string | null> {
    for (;;) {
      const nl = this.buffer.indexOf("\n");
      if (nl >= 0) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        return line;
      }
      if (this.ended || this.ctx.signal.aborted) {
        if (this.buffer === "") return null;
        const rest = this.buffer.trim();
        this.buffer = "";
        return rest;
      }
      await this.more();
    }
  }

  /** Whether the input has ended with nothing left of it: nobody is there to answer. */
  get over(): boolean {
    return this.ended && this.buffer === "";
  }

  /** Stops reading (so the process can exit). */
  close(): void {
    this.ctx.stdin.pause();
  }
}

/**
 * A question whose answer is no unless it is y or yes; not asked, and no, once the input has
 * ended (Ctrl-D at an earlier one). Interrupted (Ctrl-C), it ends the command, so nothing chosen
 * otherwise is still done.
 */
async function askYes(ctx: CommandContext, lines: Lines, question: string): Promise<boolean> {
  if (lines.over) return false;
  ctx.stdout.write(seen(question));
  const answer = (await lines.next())?.toLowerCase();
  if (ctx.signal.aborted) throw new AbortedError("batolin start", ctx.signal.reason);
  return answer === "y" || answer === "yes";
}

/** The connection to a local process of this command line's version (step 1). */
export async function localProcess(
  ctx: CommandContext,
  home: string,
  deps: StartDeps,
  say: (text: string) => void,
): Promise<{ client: Client; replaced: boolean }> {
  let client = await ctx.connect({ ignoreDisabled: true });
  const status = async (c: Client) =>
    (await c.request("local.status", {}, { signal: ctx.signal })) as {
      version: string;
      pid: number;
    };
  const version = async (c: Client) => (await status(c)).version;
  const { version: was, pid } = await status(client);
  if (was === VERSION) return { client, replaced: false };
  say(`the local process runs version ${was}; replacing it with ${VERSION}`);
  // The fixed entry first: a hook firing before the new one is up starts this version.
  // Recorded first, as every change of a setup command (4.13): a session's that cannot be is not
  // made.
  const session = await isSession(ctx, client);
  await new SetupRecorder(ctx, client, session, "start").before([hookEntryPath(home)]);
  const entry = (deps.writeEntry ?? writeHookEntry)(home, {
    node: process.execPath,
    main: CLI_ENTRY,
  });
  if (entry.unsafe !== null) {
    say(
      `the hook entry was not pointed at this batolin (${entry.unsafe}): a hook may start the old version again; batolin doctor says more`,
    );
  }
  await client.request("local.stop", {}, { signal: ctx.signal });
  client.close();
  const deadline = Date.now() + (deps.stopWaitMs ?? LOCAL_STOP_WAIT_MS);
  for (;;) {
    let probe: Client | null = null;
    try {
      probe = await ctx.connect({ autospawn: false, ignoreDisabled: true, stoppingWaitMs: 0 });
    } catch (err) {
      // Its socket gone, its process may still have files to finish with: the next one waits.
      if (err instanceof LocalUnavailable && (pid === process.pid || !processAlive(pid))) break;
      // One that is stopping may refuse the connection: still there.
      if (!(err instanceof RequestError || err instanceof LocalUnavailable)) throw err;
    }
    if (probe !== null) {
      // A hook may have started this version already, through the entry pointed above.
      let now: string | null = null;
      try {
        now = await version(probe);
      } catch {
        // Stopping: still there.
      }
      if (now === VERSION) return { client: probe, replaced: true };
      probe.close();
    }
    if (Date.now() > deadline) {
      throw new RequestError({ code: "internal", message: "the old local process did not stop" });
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  client = await ctx.connect({ ignoreDisabled: true });
  const after = await version(client);
  if (after !== VERSION) {
    throw new RequestError({
      code: "internal",
      message: `the local process started runs version ${after}, not ${VERSION}${entry.unsafe === null ? "" : " (the hook entry was not pointed at this batolin: see above)"}`,
    });
  }
  return { client, replaced: true };
}

/** How long start waits for this computer to be connected to its hub again. */
const BACK_ON_HUB_MS = 8_000;

/** Waits a little until the local process is connected to the hub just started here. */
async function backOnHub(ctx: CommandContext, client: Client): Promise<void> {
  try {
    const { cloud } = (await client.request("local.status", {}, { signal: ctx.signal })) as {
      cloud?: { mode?: unknown } | null;
    };
    // A computer that runs a hub and is no member of any has nothing to wait for.
    if (cloud?.mode === "lan") {
      await connectedWithin(askWith(ctx, client), BACK_ON_HUB_MS, { stopped: true });
    }
  } catch (err) {
    if (ctx.signal.aborted) throw err;
    // The check that follows says how it stands.
  }
}

/** Why a hub is left as it is (renewHub's `busy`). */
const BUSY_WITH = {
  moving: "it is being handed over",
  accepting: "a hub is being taken over here",
  unread: "its storage is locked, so whether it is being handed over is not known",
};

/** Says what became of this computer's hub (renewHub); false when it needs seeing to. */
function hubRenewed(
  r: Renewed,
  say: (text: string) => void,
  warn: (text: string) => void,
): boolean {
  const was = "version" in r && r.version !== null ? `version ${r.version}` : "an older version";
  switch (r.state) {
    case "none":
    case "current":
      return true;
    case "restarted":
      say(
        `hub: from ${was} to ${VERSION} (pid ${r.pid}); the devices were cut for a few seconds and connect again by themselves`,
      );
      return true;
    case "newer":
      warn(
        `this computer's hub runs ${was} and its data is newer than this batolin (${VERSION}) knows: left as it is; update batolin here`,
      );
      return true;
    case "busy":
      warn(
        `this computer's hub runs ${was} and is left as it is: ${BUSY_WITH[r.what]}. Run batolin start again once that is done (batolin hub status)`,
      );
      return true;
    case "not_stopped":
      warn(
        `this computer's hub (pid ${r.pid}, ${was}) was told to stop and is still finishing: run batolin start again once it has`,
      );
      return false;
    case "not_started":
      warn(
        `this computer's hub is stopped now: it did not start with ${VERSION}: ${r.reason}; try batolin hub start`,
      );
      return false;
    case "not_answering":
      warn(
        `this computer's hub was started with ${VERSION} (pid ${r.pid}) and has not answered yet: see batolin hub status`,
      );
      return false;
    case "started":
      say(`hub: was not running, started (pid ${r.pid})`);
      return true;
    case "unanswered":
      warn(
        `this computer's hub (pid ${r.pid}) did not say which version it runs: left as it is; see batolin hub status, and if it still does not answer, batolin hub stop, then batolin hub start`,
      );
      return true;
  }
}

/**
 * Stops the local process this command started (by its pid from local.status: a session may
 * not ask it to stop, 4.14), waiting a little for it to go. Best effort.
 */
async function stopStarted(ctx: CommandContext, client: Client): Promise<void> {
  try {
    const { pid } = (await client.request("local.status", {}, { signal: ctx.signal })) as {
      pid: number;
    };
    client.close();
    process.kill(pid, "SIGTERM");
  } catch {
    // Gone, or not ours to stop.
  }
}

/** Whether line.init's not_allowed is a line on the cloud's (its rules are not written here). */
export async function onCloud(
  ctx: CommandContext,
  client: Client,
  line: string,
  err: RequestError,
): Promise<boolean> {
  if (err.code !== "not_allowed") return false;
  try {
    const shown = (await client.request("rules.show", { line }, { signal: ctx.signal })) as {
      source?: string;
    };
    return shown.source === "cloud" || shown.source === "view" || shown.source === "stale";
  } catch {
    return false;
  }
}

export function startCommand(deps: StartDeps = {}): Command {
  return {
    name: "start",
    summary: "get started: the local process, your accounts, the current line, a check",
    usage:
      "batolin start [--yes] [--account <config directory>]... [--exe <host>=<path>|<host>=auto]... [--dsh <path>] [--dsh-profile <name>]... [--dsh-seat-profile] [--allow-batolin] [--line <line>]\n" +
      "       batolin start --several",
    options: {
      yes: { type: "boolean" },
      account: { type: "string", multiple: true },
      exe: { type: "string", multiple: true },
      dsh: { type: "string" },
      "dsh-profile": { type: "string", multiple: true },
      "allow-batolin": { type: "boolean" },
      "dsh-seat-profile": { type: "boolean" },
      several: { type: "boolean" },
    },
    async run(ctx, { values, positionals }) {
      if (positionals.length > 0) throw new UsageError("takes no arguments");
      // Without ps every command would count as a session's (4.2, 4.13): said before anything.
      const ps = (deps.snapshots ?? (() => new ProcessSnapshots()))();
      if ((await ps.fresh()) === null && ps.failure === "missing") {
        throw new RequestError({
          code: "not_allowed",
          message:
            "batolin needs ps, which is not on this computer: install it (on Debian and Ubuntu the package procps), then run batolin start again; nothing was changed",
        });
      }
      // Sessions too (4.13 "接入命令"), as if not in a terminal. Told before anything is started
      // when this environment is a session's; again once connected, by the connection.
      const yes = values["yes"] === true;
      const several = values["several"] === true;
      // Who the caller is before anything is started: the running local process's
      // identification, or with none (as after uninstall) this environment and process tree.
      let running: Client | null = null;
      try {
        running = await ctx.connect({ autospawn: false, ignoreDisabled: true });
      } catch (e) {
        if (!(e instanceof LocalUnavailable)) throw e;
      }
      const preSession = await isSession(ctx, running);
      // batolin disabled by uninstall: a session may not undo that (a message could make it).
      const homePath = resolveHome(ctx.env);
      if (isDisabled(homePath) && preSession) {
        throw new RequestError({
          code: "not_allowed",
          message:
            "batolin was disabled on purpose (batolin uninstall): a session does not enable it again; the person who disabled it runs batolin start in a terminal",
        });
      }
      const allowGiven = values["allow-batolin"] === true;
      const sessionChecks = () => {
        if (allowGiven) throw refuseAllow("batolin start");
        // Starting a hub, joining, approving and confirming are a person's (4.13).
        if (several) {
          throw new RequestError({
            code: "not_allowed",
            message: `${SEVERAL} is for an operator: run it in your own terminal`,
          });
        }
        if (!yes) throw new UsageError("batolin start needs --yes when a session runs it");
      };
      if (preSession) sessionChecks();
      // A terminal: standard input and output both (4.13), and not a session's.
      const tty =
        (ctx.stdin as { isTTY?: boolean }).isTTY === true &&
        (ctx.stdout as { isTTY?: boolean }).isTTY === true;
      if (several && (!tty || yes || ctx.json)) {
        throw new UsageError(
          "--several asks in a terminal, without --yes or --json; elsewhere use the commands themselves: batolin hub start, batolin line share, batolin device join --lan, batolin device lines add",
        );
      }
      if (!tty && !yes) {
        throw new UsageError("batolin start needs --yes when not run in a terminal");
      }
      const homeDir = ctx.env["HOME"] ?? "";
      const given = ((values["account"] as string[] | undefined) ?? []).map((d) => {
        const dir = real(expandHome(d, homeDir));
        if (!isDir(dir)) {
          throw new UsageError(
            `--account: this directory does not exist: ${dir}: open Claude Code once with this account first`,
          );
        }
        return dir;
      });
      // A session's own directories: account directories outside any git working tree (4.13).
      const checkGiven = () => {
        for (const dir of given) refuseSessionDir(dir, "batolin start --account");
      };
      if (preSession) checkGiven();
      // --line is a global option (it also names the connection's line): taken from there.
      // --dsh-profile <name>: the dsh profiles to put batolin's plugin into (4.13 step 2).
      const dshProfilesGiven = ((values["dsh-profile"] as string[] | undefined) ?? []).map((n) => {
        if (!PROFILE_NAME.test(n))
          throw new UsageError(`--dsh-profile takes a dsh profile's name: ${n}`);
        return n;
      });
      let dshPlugin: DshPluginStep | null = null;
      // --exe <host>=<path> (and --dsh <path>, the same for dsh): checked alone (4.13 step 2).
      const exeGiven = parseExeGiven(
        (values["exe"] as string[] | undefined) ?? [],
        values["dsh"] as string | undefined,
        homeDir,
      );
      // What batolin runs from then on (hosts.json): never named by a session (8.3).
      const checkExe = () => {
        if (Object.keys(exeGiven).length > 0) throw refuseExe("batolin start");
      };
      if (preSession) checkExe();
      const lineGiven = ctx.line;
      if (lineGiven !== undefined && !isName(lineGiven)) {
        throw new UsageError("--line takes a line name: [a-z0-9_-]+, at most 64 bytes");
      }
      const lines = new Lines(ctx);
      const say = (text: string) => {
        if (!ctx.json) ctx.stdout.write(`${seen(text)}\n`);
      };
      const warn = (text: string) => ctx.stderr.write(`batolin: ${seen(text)}\n`);
      let failed = false;

      // 1. The local process (connected to past the disabled mark, which goes once it is up:
      // one that cannot be started leaves batolin disabled, not enabled with nothing running).
      const home = prepareHome(resolveHome(ctx.env)).path;
      const { client, replaced } = await localProcess(ctx, home, deps, say);
      const session = await isSession(ctx, client);
      if (session && !preSession) {
        sessionChecks();
        checkGiven();
        checkExe();
      }
      const interactive = tty && !session;
      const recorder = new SetupRecorder(ctx, client, session, "start");
      // A session not told by its environment, known only now: the mark stays all the same, and
      // the local process this run started goes again (uninstall left none running).
      if (session && isDisabled(home)) {
        if (running === null) await stopStarted(ctx, client);
        throw new RequestError({
          code: "not_allowed",
          message:
            "batolin was disabled on purpose (batolin uninstall): a session does not enable it again; the person who disabled it runs batolin start in a terminal",
        });
      }
      try {
        unlinkSync(join(home, DISABLED_FILE));
        say("batolin was disabled: enabled again");
      } catch {
        // Not there.
      }
      const status = (await client.request("local.status", {}, { signal: ctx.signal })) as {
        pid: number;
        version: string;
        current_line?: string | null;
        configured_accounts?:
          | { host: string; env: Record<string, string>; config_dir?: string | null }[]
          | null;
        resident_processes?: { host: string; host_env: Record<string, string> | null }[];
      };
      say(
        `local process: pid ${status.pid}, version ${status.version}${replaced ? " (replaced)" : ""}`,
      );

      // This computer's hub too, whether or not the local process was replaced now: an update of
      // batolin changes neither until it is restarted. The hub is a person's (5.11).
      const hub = session ? null : await renewHub(home, ctx.env);
      if (hub !== null && !hubRenewed(hub, say, warn)) failed = true;
      // This computer back on it before the check below: not said to be offline for that.
      if (hub?.state === "restarted" || hub?.state === "started") await backOnHub(ctx, client);
      if (session && replaced && existsSync(join(hubDir(home), HUB_FILE))) {
        warn(
          "this computer's hub is a person's: if it runs, batolin start in your own terminal has it run this version too",
        );
      }

      // 2. The hosts (their executables, hosts.json), then the accounts.
      // Looked for now, recorded only once the person has chosen (below).
      const hosts = await findHosts(ctx, exeGiven, say, deps.systemDirs);
      // Accounts beyond those taken in: the account variables of start's own environment and of
      // this user's running host processes (only those variables kept, 4.13 step 2).
      const runningHosts =
        given.length > 0
          ? []
          : await runningAccounts(
              await (deps.processes ?? (() => new ProcessSnapshots().full()))(),
              process.getuid?.() ?? -1,
              deps.readEnv ?? platformEnvReader(),
            );
      const claudeFound = [
        ...[accountEnvOf(ctx.env, ["CLAUDE_CONFIG_DIR"])].flatMap((e) =>
          e === null
            ? []
            : [
                {
                  dir: e["CLAUDE_CONFIG_DIR"] as string,
                  found_by: "env" as const,
                  selected: false,
                },
              ],
        ),
        ...runningHosts
          .filter((r) => r.host === HOST)
          .map((r) => ({
            dir: r.env["CLAUDE_CONFIG_DIR"] as string,
            found_by: "resident" as const,
            // Chosen by default only when read for certain, and not for a session: a process
            // named claude proves nothing (4.2), and ps's reading is a best effort.
            selected: r.certain && !session,
          })),
      ].filter((f) => !session || workTreeOf(f.dir) === null);
      const explicitFound = (h: ExplicitHost) =>
        [accountEnvOf(ctx.env, [h.variable])]
          .concat(runningHosts.filter((r) => r.host === h.host).map((r) => r.env))
          .flatMap((e) => (e === null ? [] : [e[h.variable] as string]))
          .filter((d) => !session || workTreeOf(d) === null);
      const { accounts, add } = candidates(status, given, homeDir, claudeFound);
      const allowAll = () => {
        if (allowGiven) for (const a of accounts) a.allow = true;
      };
      allowAll();
      const addPath: typeof add = (...a) => {
        add(...a);
        allowAll();
      };
      // With --account: those given, and those taken in already (4.13), an enabled host with one
      // login among them (its plugin updated as without --account).
      const singles = singleHosts(
        home,
        homeDir,
        ctx.env["PATH"],
        explicitFound(EXPLICIT_HOSTS.dsh),
        hosts["dsh"]?.exe ?? null,
        explicitFound(EXPLICIT_HOSTS.codex),
        hosts["codex"]?.exe ?? null,
      ).filter((s) => given.length === 0 || s.enabled);
      // dsh or Codex chosen: the account taken in (recorded first), as account add --host does.
      const takeIn = async (h: ExplicitHost, s: SingleHost, next: string) => {
        if (s.enabled) {
          s.scan = "unchanged";
          say(`${h.host}: in`);
          return;
        }
        const config = join(home, "config.json");
        const dir = s.config_dir ?? join(homeDir, h.dir);
        await recorder.before([config], [{ host: h.host, config_dir: dir, action: "add" }]);
        try {
          const r = (await client.request(
            "account.add",
            { host: h.host, env: { [h.variable]: dir } },
            { signal: ctx.signal },
          )) as { changed: boolean };
          s.scan = r.changed ? "added" : "unchanged";
          recorder.changed(`${h.host} taken in`);
          say(`${h.host}: taken in; ${next}`);
        } catch (err) {
          s.scan = "failed";
          failed = true;
          await recorder.failed([config], "config.json was not changed");
          say(`${h.host}: not taken in: ${(err as Error).message}`);
        }
      };
      const term: Terminal = {
        input: ctx.stdin as Terminal["input"],
        output: ctx.stdout,
        signal: ctx.signal,
      };
      if (several) {
        // Only what is taken in already (4.13): nothing new is taken in on the way.
        for (const a of accounts) a.selected = a.found_by === "default" || a.found_by === "scan";
        for (const s of singles) s.selected = s.enabled;
      } else if (interactive && !yes) {
        const picked = await pickAccounts(term, lines, accounts, addPath, homeDir, singles);
        if (picked === "aborted") {
          lines.close();
          say("nothing done: you gave up");
          return EXIT.ok;
        }
      }
      // The executables found, recorded first (4.13: a change that cannot be recorded is not made).
      const exes = Object.entries(hosts).flatMap(([host, h]) =>
        h.exe === null || h.version === null || h.found_by === null
          ? []
          : [{ host, exe: h.exe, version: h.version, found_by: h.found_by as HostFoundBy }],
      );
      // Chosen no more, and no other found: not left recorded as the person's choice.
      const forgotten = Object.keys(exeGiven).filter(
        (host) => exeGiven[host] === AUTO && hosts[host]?.exe === null,
      );
      if (exes.length > 0 || forgotten.length > 0) {
        await recorder.before([join(home, HOSTS_FILE)]);
        for (const host of forgotten) writeHost(home, host, null);
        for (const f of exes) {
          writeHost(home, f.host, { exe: f.exe, version: f.version, found_by: f.found_by });
        }
        recorder.changed("the hosts' executables recorded");
      }
      for (const a of accounts.filter((x) => x.selected)) {
        if (!isDir(a.config_dir)) {
          a.scan = "absent";
          a.hook = "absent";
          a.skill = "skipped";
          if (a.found_by === "default") {
            say(
              `${a.config_dir} is not used yet: open Claude Code once with this account, then run batolin start again`,
            );
          }
          continue;
        }
        if (a.found_by === "default" || a.found_by === "scan") {
          a.scan = "unchanged";
        } else {
          // Recorded first; a session's change that cannot be recorded is not made (4.13).
          const config = join(home, "config.json");
          await recorder.before(
            [config],
            [{ host: HOST, config_dir: a.config_dir, action: "add" }],
          );
          try {
            const r = (await client.request(
              "account.add",
              { host: HOST, env: { CLAUDE_CONFIG_DIR: a.config_dir } },
              { signal: ctx.signal },
            )) as { changed: boolean };
            a.scan = r.changed ? "added" : "unchanged";
            recorder.changed(`${a.config_dir} taken in`);
          } catch (err) {
            a.scan = "failed";
            failed = true;
            await recorder.failed([config], "config.json was not changed");
            say(`${a.config_dir}: not taken in: ${(err as Error).message}`);
            continue;
          }
        }
        // The directories --account names were checked above; the ones found are not named by
        // the caller, so not checked again (4.13: "它给出的任何目录").
        let hook: { code: number; result: unknown };
        try {
          hook = await quietly(ctx, hookInstall, {
            "config-dir": [a.config_dir],
            yes: true,
            "setup-command": "start",
            "setup-found": true,
            ...(a.allow ? { "allow-batolin": true } : {}),
          });
        } catch (err) {
          // A change that could not be recorded first stops start (4.13); anything else is
          // this account's failure, and start goes on to the summary.
          if (err instanceof NotRecorded) throw err;
          hook = { code: EXIT.error, result: null };
          say(`${a.config_dir}: hook not installed: ${(err as Error).message}`);
        }
        const results = Array.isArray(hook.result)
          ? (hook.result as { result: string; skill?: string; allowed?: string | null }[])
          : [];
        a.hook = results[0]?.result ?? (hook.code === EXIT.ok ? "unchanged" : "failed");
        a.skill = results[0]?.skill ?? (hook.code === EXIT.ok ? "unchanged" : "failed");
        a.allowed = results[0]?.allowed ?? null;
        if (a.hook === "failed" || a.hook === "skipped" || a.skill === "failed") failed = true;
        if (a.allowed === "failed") failed = true;
        const allowed =
          a.allowed === "added"
            ? "; batolin's commands allowed"
            : a.allowed === "failed"
              ? "; batolin's commands not allowed"
              : "";
        const odd = looksLikeAccount(a.config_dir)
          ? ""
          : " (does not look like an account directory)";
        say(
          `${a.config_dir}: ${a.scan === "added" ? "taken in" : "in"}; hook ${a.hook}; skill ${a.skill}${allowed}${odd}`,
        );
      }

      // A host with one login chosen (4.13): as account add --host, turned on (recorded first),
      // then its plugin put there or updated.
      for (const s of singles.filter((x) => x.selected)) {
        if (s.host === "codex") {
          await takeIn(
            EXPLICIT_HOSTS.codex,
            s,
            "for the seats batolin starts; the sessions you open are not seen yet",
          );
          continue;
        }
        if (s.host === "dsh") {
          await takeIn(
            EXPLICIT_HOSTS.dsh,
            s,
            "for the sessions you open, put batolin's plugin into a profile: batolin account add --host dsh --profile <name>",
          );
          if (s.scan !== "failed") {
            dshPlugin = await dshProfiles(ctx, {
              client,
              recorder,
              lines,
              ask: interactive && !yes,
              dshHome: s.config_dir ?? join(homeDir, ".dsh"),
              exe: hosts["dsh"]?.exe ?? null,
              version: hosts["dsh"]?.version ?? null,
              named: dshProfilesGiven,
              say,
            });
            if (dshPlugin.failed) failed = true;
            s.seat_profile = await dshSeatProfile(ctx, {
              recorder,
              lines,
              ask: interactive && !yes,
              chosen: values["dsh-seat-profile"] === true,
              dshHome: s.config_dir ?? join(homeDir, ".dsh"),
              exe: dshPlugin.dsh?.path ?? null,
              say,
            });
            if (s.seat_profile === "failed") failed = true;
          }
          continue;
        }
        // Not turned on when its plugin cannot be put there (as account add --host).
        const blocked = s.enabled ? null : pluginBlocker(ctx);
        if (blocked !== null) {
          s.scan = "failed";
          s.hook = blocked.result;
          failed = true;
          say(`${s.host}: not turned on: ${blocked.message}`);
          continue;
        }
        if (!s.enabled) {
          const config = join(home, "config.json");
          await recorder.before(
            [config],
            [{ host: s.host, config_dir: geminiConfigDir(ctx), action: "add" }],
          );
          try {
            const r = (await client.request(
              "account.add",
              { host: s.host },
              { signal: ctx.signal },
            )) as { changed: boolean };
            s.scan = r.changed ? "added" : "unchanged";
            recorder.changed(`${s.host} turned on`);
          } catch (err) {
            s.scan = "failed";
            failed = true;
            await recorder.failed([config], "config.json was not changed");
            say(`${s.host}: not turned on: ${(err as Error).message}`);
            continue;
          }
        } else s.scan = "unchanged";
        const plugin = await pluginStep({ ...ctx, json: true }, recorder, "install", true);
        s.hook = plugin.out.result;
        if (plugin.exit !== EXIT.ok) failed = true;
        say(
          `${s.host}: ${s.scan === "added" ? "turned on" : "on"}; plugin ${s.hook}${plugin.exit === EXIT.ok ? "" : `: ${plugin.out.message}`}`,
        );
      }

      // 3. The current line: asked only while it was never set (4.13); --line sets it any time;
      // with --yes or not in a terminal, never set becomes default.
      const current = status.current_line ?? null;
      let line: string;
      if (lineGiven !== undefined) line = lineGiven;
      else if (current !== null) line = current;
      else if (interactive && !yes && !several) {
        const asked = await askLine(term, lines);
        if (asked === null) {
          lines.close();
          say("the current line is not set: you gave up (batolin line use <line> sets it)");
          return EXIT.ok;
        }
        line = asked;
      } else line = "default";
      if (lineGiven !== undefined || current === null) {
        let rulesFile: string | null = null;
        const path = join(home, rulesFileOf(line));
        // A session leaves the file to the line's first seat, which gets the same one written.
        if (!session) {
          await recorder.before([path]);
          try {
            const init = (await client.request("line.init", { line }, { signal: ctx.signal })) as {
              path: string;
              reason?: string | null;
            };
            // adopted_missing: an adopted file gone, nothing written (rules forget goes back to
            // the default); its path is not shown as if it were there.
            if (init.reason === "adopted_missing") {
              say(
                `the rules file of ${line} was adopted and is gone: nothing written (batolin rules forget ${line} goes back to the default)`,
              );
            } else rulesFile = init.path;
          } catch (err) {
            // On the cloud its rules are the control plane's: nothing to write here. Only then;
            // any other refusal is a failure (4.13), told by the line's rules source.
            if (!(err instanceof RequestError && (await onCloud(ctx, client, line, err)))) {
              failed = true;
              await recorder.failed([path], "the rules file was not written");
              say(`the rules file of ${line} could not be written: ${(err as Error).message}`);
            }
          }
        }
        await recorder.before([]);
        await client.request("line.use", { line }, { signal: ctx.signal });
        const rules =
          session && !existsSync(path)
            ? " (its rules file is written with its first seat)"
            : rulesFile === null
              ? ""
              : ` (rules: ${rulesFile})`;
        say(`current line: ${line}${rules}`);
      } else {
        say(`current line: ${line} (batolin line use <line> changes it)`);
      }

      lines.close();

      // 4. doctor.
      const check = await quietly(ctx, doctor, {});
      const found = doctorFindings(check.result);
      if (found.length === 0) say("check: no problems");
      else for (const f of found) say(`check: ${f}`);

      // 5. Several computers: asked once, of a person in a terminal, nothing wrong here.
      let lineNow = line;
      let hint = false;
      // Stopped before it was done: what goes on is said there, and nothing is next here.
      let stopped = false;
      if (interactive && !yes && !ctx.json) {
        const before = (await partOf(client, home, ctx.signal)) !== null || answeredLater(home);
        const wrong = check.code !== EXIT.ok && check.code !== EXIT.problems;
        if (several || (!before && !wrong && check.code !== EXIT.problems)) {
          const r = await severalComputers(ctx, { home, line, say }, deps.several);
          if (r.failed) failed = true;
          const now = (await client.request("local.status", {}, { signal: ctx.signal })) as {
            current_line?: string | null;
          };
          stopped = r.stopped;
          lineNow = r.line ?? now.current_line ?? line;
        } else hint = before;
      }

      // 6. What next.
      if (hint) say(`Several computers used together: ${SEVERAL}`);
      if (!stopped)
        say(
          `Next: in each session (other accounts' too), say "join batolin's line ${lineNow} as <name>", or rename it to ${lineNow}:<name> (in Claude Code, /rename ${lineNow}:<name>); in a session, batolin guide shows how to use batolin.`,
        );
      const json = {
        local: { pid: status.pid, version: status.version, replaced },
        ...(hub === null || hub.state === "none" ? {} : { hub }),
        hosts,
        accounts: [
          ...accounts.map(({ allow: _allow, ...a }) => a),
          // A host with one login: named by host, no configuration directory (4.13).
          ...singles.map((s) => ({
            host: s.host,
            config_dir: s.config_dir ?? null,
            found_by: s.enabled ? "scan" : (s.found_by ?? "home"),
            selected: s.selected,
            scan: s.scan,
            hook: s.hook,
            skill: s.selected ? "skipped" : null,
            // dsh: the dsh used, and its profiles with the plugin (4.13 step 2).
            ...(s.host === "dsh" && dshPlugin !== null
              ? {
                  dsh: dshPlugin.dsh,
                  profiles: dshPlugin.profiles,
                  seat_profile: s.seat_profile ?? null,
                }
              : {}),
          })),
        ],
        line,
        doctor: check.result,
      };
      if (ctx.json) ctx.emit(json, () => "");
      if (failed) return EXIT.error;
      // doctor that could not run (not 0, not 5) is a step that failed.
      if (check.code !== EXIT.ok && check.code !== EXIT.problems) return EXIT.error;
      return check.code === EXIT.problems ? EXIT.problems : EXIT.ok;
    },
  };
}

export const start: Command = startCommand();

/**
 * doctor's errors and warnings, as lines; its info only counted (4.13 start step 4: the rest is
 * for batolin doctor).
 */
export function doctorFindings(result: unknown): string[] {
  if (result === null || typeof result !== "object") return [];
  const checks = ((result as { checks?: Check[] }).checks ?? []).filter(
    (c) => c !== null && typeof c === "object",
  );
  const shown = checks.filter((c) => c.level === "error" || c.level === "warning").map(checkText);
  const info = countLevels(checks).info;
  if (info > 0) {
    shown.push(
      `${info} more note${info === 1 ? "" : "s"}: batolin doctor shows ${info === 1 ? "it" : "them"}`,
    );
  }
  return shown;
}

/** How an account was found, in words for the list. */
const FOUND_BY: Record<FoundBy, string> = {
  // Locked in the list: the default account is always in (space does nothing on it).
  default: "the default account, always in",
  scan: "taken in before",
  resident: "a running session uses it",
  env: "set in this environment",
  home: "found under your home directory",
  given: "added by you",
};

/** The host's name as a list's group title. */
const HOST_TITLE = "Claude Code";

/**
 * Step 2 in a terminal (4.13): the accounts as a checklist grouped by host, with a last entry to
 * add a path; without raw mode, one [Y/n] question each. Selections are changed in place;
 * "aborted" when the person gave up (Ctrl-C, Ctrl-D, the input ending): nothing is written.
 * A signal ends it with AbortedError (the terminal restored first).
 */
async function pickAccounts(
  term: Terminal,
  lines: Lines,
  accounts: Account[],
  add: (dir: string, found_by: FoundBy, selected: boolean) => void,
  homeDir: string,
  singles: SingleHost[] = [],
): Promise<"done" | "aborted"> {
  let cursor = 0;
  for (;;) {
    const items = accounts.map((a) => ({
      label: `${a.config_dir}  (${FOUND_BY[a.found_by]}${isDir(a.config_dir) ? "" : ", not used yet"})`,
      selected: a.selected,
      locked: a.found_by === "default",
    }));
    // Each account's second entry (4.13): batolin's commands allowed in it too. Shown checked,
    // and not to be taken back here, when its settings allow them already.
    const allows = accounts.flatMap((a) => {
      if (!isDir(a.config_dir)) return [];
      const already = allowsBatolin(a.config_dir);
      const label = `  also allow batolin's commands${already ? "  (allowed already)" : ""}`;
      return [{ account: a, item: { label, selected: already || a.allow, locked: already } }];
    });
    const rows = accounts.flatMap((a, i) => [
      items[i] as (typeof items)[number],
      ...allows.filter((x) => x.account === a).map((x) => x.item),
    ]);
    // A host with one login: its own group of one item, named by host (4.13).
    const singleItems = singles.map((s) => ({
      label: s.blocked === undefined ? s.label : `${s.label}: ${s.blocked}`,
      selected: s.selected,
      locked: s.blocked !== undefined,
    }));
    const r = await checklist(
      term,
      [
        {
          title: HOST_TITLE,
          ...(allows.length > 0 ? { note: `also allow: ${ALLOW_MEANS}` } : {}),
          items: rows,
        },
        ...singles.map((s, i) => ({
          title: s.label,
          items: [singleItems[i] as (typeof singleItems)[number]],
        })),
      ],
      "Add a path…",
      cursor,
    );
    items.forEach((it, i) => {
      (accounts[i] as Account).selected = it.selected;
    });
    for (const x of allows) if (!x.item.locked) x.account.allow = x.item.selected;
    singleItems.forEach((it, i) => {
      (singles[i] as SingleHost).selected = it.selected;
    });
    cursor = r.cursor;
    if (r.ending === "no_raw") return askEach(term, lines, accounts, singles);
    if (r.ending === "interrupted") throw new AbortedError("batolin start", term.signal.reason);
    if (r.ending === "aborted" || r.ending === "eof") return "aborted";
    if (r.ending === "done") return "done";
    // Add a path: the host first (only one so far: not asked), then the path. Ctrl-C or Ctrl-D
    // here go back to the list; the input ending gives up.
    const typed = await typeLine(term, "The account's configuration directory: ");
    if (typed === "interrupted") throw new AbortedError("batolin start", term.signal.reason);
    if (typed === "eof") return "aborted";
    if (typed === null || typed === "no_raw" || typed === "") continue;
    const dir = real(expandHome(typed, homeDir));
    if (!isDir(dir)) {
      term.output.write(
        `${visible(dir)} does not exist: open Claude Code once with this account first\n`,
      );
    } else if (looksLikeAccount(dir)) {
      add(dir, "given", true);
    } else {
      const sure = await typeLine(
        term,
        `${dir} does not look like a Claude Code account directory (no projects/ or .claude.json): take it in anyway? [y/N] `,
      );
      if (sure === "interrupted") throw new AbortedError("batolin start", term.signal.reason);
      if (sure === "eof") return "aborted";
      if (sure === "y" || sure === "yes") add(dir, "given", true);
    }
  }
}

/** Without raw mode: one question each, its default the selection (Enter keeps it). */
async function askEach(
  term: Terminal,
  lines: Lines,
  accounts: Account[],
  singles: SingleHost[] = [],
): Promise<"done" | "aborted"> {
  for (const s of singles) {
    if (s.blocked !== undefined) {
      term.output.write(`${visible(`${s.label}: ${s.blocked}`)}\n`);
      continue;
    }
    term.output.write(`Take in ${s.label}? ${s.selected ? "[Y/n]" : "[y/N]"} `);
    const answer = await lines.next();
    if (answer === null) return "aborted";
    const v = answer.toLowerCase();
    if (v === "y" || v === "yes") s.selected = true;
    else if (v === "n" || v === "no") s.selected = false;
  }
  for (const a of accounts) {
    if (a.found_by !== "default") {
      term.output.write(
        `Take in ${visible(a.config_dir)} (${FOUND_BY[a.found_by]})? ${a.selected ? "[Y/n]" : "[y/N]"} `,
      );
      const answer = await lines.next();
      if (answer === null) return "aborted";
      const v = answer.toLowerCase();
      if (v === "y" || v === "yes") a.selected = true;
      else if (v === "n" || v === "no") a.selected = false;
    }
    if (!a.selected || !isDir(a.config_dir) || allowsBatolin(a.config_dir)) continue;
    term.output.write(
      `Also allow batolin's commands in ${visible(a.config_dir)}? ${ALLOW_MEANS}. ${a.allow ? "[Y/n]" : "[y/N]"} `,
    );
    const answer = await lines.next();
    if (answer === null) return "aborted";
    const v = answer.toLowerCase();
    if (v === "y" || v === "yes") a.allow = true;
    else if (v === "n" || v === "no") a.allow = false;
  }
  return "done";
}

/**
 * Step 3's question (4.13), asked once: the current line, which commands that name no line use;
 * not tied to a project or directory. Enter is default. Null when the person gave up.
 */
async function askLine(term: Terminal, lines: Lines): Promise<string | null> {
  const prompt =
    "The current line: commands that do not name a line use it, whatever directory you are in [default]: ";
  for (;;) {
    let answer = await typeLine(term, prompt);
    if (answer === "interrupted") throw new AbortedError("batolin start", term.signal.reason);
    if (answer === "no_raw") {
      term.output.write(prompt);
      answer = await lines.next();
    }
    if (answer === null || answer === "eof") return null;
    if (answer === "") return "default";
    if (isName(answer)) return answer;
    term.output.write("a line name is [a-z0-9_-]+, at most 64 bytes\n");
  }
}

/** `--exe <host>=auto`: the one chosen before is forgotten, the fixed places looked in again. */
const AUTO = "auto";

/**
 * --exe <host>=<path>, and --dsh <path>: by host, each an absolute path (usage error if not), or
 * AUTO (--exe only).
 */
export function parseExeGiven(
  exe: readonly string[],
  dsh: string | undefined,
  homeDir: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  const put = (host: string, path: string) => {
    if (!(host in BUILTIN_HOST_LOOKUP)) {
      throw new UsageError(
        `--exe: no host ${host} (${Object.keys(BUILTIN_HOST_LOOKUP).join(", ")})`,
      );
    }
    const full = path === AUTO ? AUTO : expandHome(path, homeDir);
    if (full !== AUTO && !full.startsWith("/"))
      throw new UsageError(`--exe ${host}: give an absolute path, not ${path}`);
    if (out[host] !== undefined && out[host] !== full) {
      throw new UsageError(`--exe ${host} is given twice`);
    }
    out[host] = full;
  };
  for (const e of exe) {
    const i = e.indexOf("=");
    if (i <= 0 || i === e.length - 1)
      throw new UsageError("--exe is <host>=<path>, or <host>=auto");
    put(e.slice(0, i), e.slice(i + 1));
  }
  if (dsh !== undefined) put("dsh", dsh === AUTO ? `./${dsh}` : dsh);
  return out;
}

/**
 * Step 2's hosts (4.13): each builtin host's executable, looked for in the fixed places (or the
 * one given, checked alone), recorded in hosts.json when one is taken; one line each, what was
 * used and why, or what was tried.
 */
async function findHosts(
  ctx: CommandContext,
  given: Record<string, string>,
  say: (text: string) => void,
  systemDirs?: readonly { dir: string; found_by: HostFoundBy }[],
): Promise<
  Record<
    string,
    {
      exe: string | null;
      version: string | null;
      found_by: string | null;
      tried: { path: string; version: string | null }[];
    }
  >
> {
  const out: Awaited<ReturnType<typeof findHosts>> = {};
  const home = resolveHome(ctx.env);
  const recorded = readHosts(home);
  for (const [host, lookup] of Object.entries(BUILTIN_HOST_LOOKUP)) {
    const places = systemDirs === undefined ? {} : { systemDirs };
    // One a person chose with --exe stays theirs while it is there and still fits.
    const chosen =
      recorded[host]?.found_by === "given" && given[host] !== AUTO ? recorded[host].exe : undefined;
    const named = given[host] === AUTO ? undefined : given[host];
    const alone = named ?? (chosen !== undefined && fileThere(chosen) ? chosen : undefined);
    let r = await findHost(lookup, ctx.env, {
      ...places,
      ...(alone === undefined ? {} : { given: alone }),
    });
    if (r.host === null && named === undefined && alone !== undefined) {
      const more = await findHost(lookup, ctx.env, places);
      r = { host: more.host, tried: [...r.tried, ...more.tried] };
    }
    const gone = recorded[host]?.exe;
    if (gone !== undefined && !fileThere(gone)) {
      say(`${lookup.command}: ${gone}, used until now, is not there any more: looked for again`);
    }
    out[host] = {
      exe: r.host?.exe ?? null,
      version: r.host?.version ?? null,
      found_by: r.host?.found_by ?? null,
      tried: r.tried,
    };
    const wants = lookup.range === null ? "" : ` (batolin needs ${lookup.range})`;
    if (r.host !== null) {
      const passed = r.tried.filter((x) => x.path !== r.host?.exe);
      const why =
        passed.length === 0
          ? ""
          : `; passed over: ${passed.map((x) => `${x.path} (${x.version ?? "no version"})`).join(", ")}${wants}`;
      const how =
        r.host.found_by === "given"
          ? `the one you chose; --exe ${host}=auto looks for one again`
          : r.host.found_by;
      say(`${lookup.command}: ${r.host.exe} (${r.host.version}, ${how})${why}`);
    } else if (r.tried.length > 0) {
      say(
        `${lookup.command}: none usable${wants}: tried ${r.tried.map((x) => `${x.path} (${x.version ?? "no version"})`).join(", ")}${INSTALL[host] ?? ""}`,
      );
    } else if (named !== undefined) {
      say(`${lookup.command}: ${named} is not there`);
    }
  }
  return out;
}

/** How to install a host batolin did not find (4.13 step 2). */
const INSTALL: Record<string, string> = {
  dsh: "; install it: npm install --global @deepseek-ai/dsh",
};

/** Step 2's dsh plugin (4.13): the dsh used, each profile and what became of the plugin in it. */
export interface DshPluginStep {
  dsh: { path: string; version: string } | null;
  profiles: { name: string; plugin: "installed" | "added" | "updated" | "skipped" | "failed" }[];
  failed: boolean;
}

/**
 * The profiles of a dsh account taken in, and batolin's plugin put into those chosen (4.13 step 2,
 * 4.11 "dsh"): asked one by one in a terminal (not chosen unless said), else only those named
 * with --dsh-profile. With no usable dsh, none listed, none put in; failed if some were named.
 * One that has the plugin of an older batolin gets this one's, asked or not: it was chosen once,
 * and nothing else brings it up to date after an upgrade.
 */
async function dshProfiles(
  ctx: CommandContext,
  o: {
    client: Client;
    recorder: SetupRecorder;
    lines: Lines;
    ask: boolean;
    dshHome: string;
    exe: string | null;
    version: string | null;
    named: readonly string[];
    say: (text: string) => void;
  },
): Promise<DshPluginStep> {
  const profilesDir = join(o.dshHome, "profiles");
  const names = profileNames(o.dshHome);
  for (const n of o.named) {
    if (!names.includes(n))
      throw new UsageError(`${o.dshHome} has no profile ${n}: start dsh with it once first`);
  }
  if (o.exe === null || o.version === null) {
    if (o.named.length > 0) {
      o.say(
        "dsh: no usable dsh found, so batolin's plugin is in no profile; install it: npm install --global @deepseek-ai/dsh",
      );
      return {
        dsh: null,
        profiles: o.named.map((name) => ({ name, plugin: "failed" })),
        failed: true,
      };
    }
    if (names.length > 0)
      o.say(
        "dsh: no usable dsh found; its profiles are not listed (npm install --global @deepseek-ai/dsh)",
      );
    return { dsh: null, profiles: [], failed: false };
  }
  const home = resolveHome(ctx.env);
  const installed = new Set(new AccountRefs(home).profilesOf("dsh", realOrSelf(o.dshHome)));
  const profiles: DshPluginStep["profiles"] = [];
  let failed = false;
  for (const name of names) {
    const has = installed.has(name);
    const before = has ? pluginVersion(o.dshHome, name) : null;
    // Not there, or half there, though an update was begun: that one goes on. Else not there: a
    // person took it out.
    const lost = has && typeof before !== "string" && isUpdating(home, o.dshHome, name);
    if (has && !lost && !isOlder(before)) {
      if (typeof before === "string") setUpdating(home, o.dshHome, name, false);
      profiles.push({ name, plugin: "installed" });
      continue;
    }
    let chosen = has || o.named.includes(name);
    if (!chosen && o.ask) {
      chosen = await askYes(
        ctx,
        o.lines,
        `Put batolin's plugin into the dsh profile ${name} (for the sessions you open there)? [y/N] `,
      );
    }
    if (!chosen) {
      profiles.push({ name, plugin: "skipped" });
      continue;
    }
    await o.recorder.before(
      [join(profilesDir, name, "package.json")],
      [{ host: "dsh", config_dir: o.dshHome, action: "add" }],
    );
    if (has) setUpdating(home, o.dshHome, name, true);
    const failure = await putPlugin(ctx, o.client, o.recorder, o.exe, o.dshHome, name);
    // An update is what is there afterwards, not what dsh says of it.
    const after = has ? pluginVersion(o.dshHome, name) : VERSION;
    if (has && typeof after === "string") setUpdating(home, o.dshHome, name, false);
    if (failure === null && after === VERSION) {
      o.recorder.changed(`batolin's dsh plugin put into ${name}`);
      const what =
        !has || typeof before !== "string"
          ? `is in ${name}`
          : `in ${name} is updated from ${before} to ${VERSION}`;
      o.say(`dsh: batolin's plugin ${what}: restart dsh with that profile to load it`);
      profiles.push({ name, plugin: has ? "updated" : "added" });
    } else {
      failed = true;
      const why = failure ?? "dsh reported no error";
      const what = !has
        ? `is not in ${name}: ${why}`
        : after === null
          ? `is no longer in ${name}: ${why}${putBack(o.dshHome, name)}`
          : after === undefined
            ? `in ${name} cannot be read after its update: ${why}${putBack(o.dshHome, name)}`
            : after === VERSION
              ? `in ${name} is that of ${VERSION} now, but dsh failed: ${why}`
              : `in ${name} is still that of ${after}: ${why}`;
      o.say(`dsh: batolin's plugin ${what}`);
      profiles.push({ name, plugin: "failed" });
    }
  }
  return { dsh: { path: o.exe, version: o.version }, profiles, failed };
}

/**
 * 4.13 step 2 "dsh 的专用 profile" (decision 0041): for a dsh account taken in whose
 * `profiles/batolin` is not there, that profile made from dsh's `sdk` template for the seats
 * batolin starts, if chosen: asked in a terminal (no by default), else only with
 * --dsh-seat-profile. One there is never offered nor made again (dsh would replace it, a
 * person's changes lost). Null: not offered.
 */
async function dshSeatProfile(
  ctx: CommandContext,
  o: {
    recorder: SetupRecorder;
    lines: Lines;
    ask: boolean;
    chosen: boolean;
    dshHome: string;
    exe: string | null;
    say: (text: string) => void;
  },
): Promise<"made" | "skipped" | "failed" | null> {
  const name = DEFAULT_DSH_PROFILE;
  if (hasDshProfile(o.dshHome, name)) return null;
  if (o.exe === null) {
    if (!o.chosen) return null;
    o.say(`dsh: no usable dsh found, so profile ${name} is not made`);
    return "failed";
  }
  let chosen = o.chosen;
  if (!chosen && o.ask) {
    chosen = await askYes(
      ctx,
      o.lines,
      `Make the dsh profile ${name} in ${o.dshHome}, for the seats batolin starts? [y/N] `,
    );
  }
  if (!chosen) return "skipped";
  const dir = join(o.dshHome, "profiles", name);
  await o.recorder.before([dir], [{ host: "dsh", config_dir: o.dshHome, action: "add" }]);
  const problem = await createDshProfile(ctx, o.exe, o.dshHome, name);
  if (problem !== null) {
    await o.recorder.failed([dir], problem);
    o.say(`dsh: profile ${name} is not made: ${problem}`);
    return "failed";
  }
  o.recorder.changed(`dsh profile ${name} made`);
  o.say(`dsh: profile ${name} is made, for the seats batolin starts (batolin seat add --host dsh)`);
  return "made";
}

/** A directory's real path, or itself when it is not there. */
function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}
