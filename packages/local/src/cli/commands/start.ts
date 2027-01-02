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
// 5. What next: each session takes part when it is told to.
//
// Not in a terminal it asks nothing: --yes, --account, --line instead. Operators only.

import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { allowsBatolin } from "../../adapters/claude-code/allow-batolin.ts";
import { HOST_PROCESS as DSH_PROCESS } from "../../adapters/dsh/declaration.ts";
import { isSamePlugin } from "../../adapters/dsh/plugin-files.ts";
import { copyFailed } from "../../before-upgrade.ts";
import { type Check, countLevels } from "../../checks.ts";
import { AbortedError, type Client, LocalUnavailable, RequestError } from "../../client.ts";
import { readOwnFile } from "../../files.ts";
import { DISABLED_FILE, isDisabled, prepareHome, resolveHome } from "../../home.ts";
import {
  CLI_ENTRY,
  hookEntryPath,
  type Unsafe,
  unsafeText,
  writeHookEntry,
} from "../../hook-entry.ts";
import { hubDir, hubStatus } from "../../hub/lan/control.ts";
import { HUB_FILE, readHub } from "../../hub/lan/hub-data.ts";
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
import { allSeen, seen } from "../../seen.ts";
import { quoteWord } from "../../ui/shell.ts";
import { VERSION } from "../../version.ts";
import { workTreeOf } from "../../work-tree.ts";
import {
  type Command,
  type CommandContext,
  EXIT,
  type OptionValues,
  UsageError,
} from "../command.ts";
import { hubWaits } from "../doctor-lan.ts";
import { accountEnvOf, runningAccounts } from "../host-accounts.ts";
import { askWith, connectedWithin } from "../hub-connection.ts";
import { RENEW_WAIT_MS, type Renewed, renewHub, SLOW_STOP_MS, startAgain } from "../hub-renew.ts";
import { asideLeftOnce, copyKeptOnce, noCopyMade } from "../kept-copy.ts";
import { notUtf8 } from "../language.ts";
import { OPEN_AGAIN_MS, openDshs, pluginsAtEnd } from "../loaded-plugins.ts";
import { Steps, tilde } from "../look.ts";
import { noClaudeCode } from "../next-step.ts";
import type { Terminal } from "../picker.ts";
import { visible } from "../picker.ts";
import {
  isSession,
  looksLikeAccount,
  NotRecorded,
  openCodeDir,
  refuseExe,
  refuseSessionDir,
  SetupRecorder,
} from "../setup-run.ts";
import { type Answers, askAll, type DshOffer, GaveUp } from "../start-questions.ts";
import { markOf, personLooks, waiting } from "../waiting.ts";
import type { Language } from "../words/catalogue.ts";
import { ours } from "../words/catalogue.ts";
import { nextWords } from "../words/next-step.ts";
import { type StartWords, startWords } from "../words/start.ts";
import { geminiConfigDir, pluginBlocker, pluginStep } from "./antigravity-setup.ts";
import { doctorReport, findingLine } from "./doctor.ts";
import {
  createDshProfile,
  hasDshProfile,
  isOlder,
  isUpdating,
  pluginVersion,
  profileNames,
  putPlugin,
  setUpdating,
} from "./dsh-account.ts";
import { hookInstall, refuseAllow } from "./hook-setup.ts";
import { accountName } from "./invites.ts";
import {
  allowAnswered,
  answeredAllow,
  answeredLater,
  decline,
  isDeclined,
  keepProfilesDeclined,
  partOf,
  profilesDeclined,
  SEVERAL,
  type SeveralDeps,
  severalComputers,
  sharesLine,
  tellsLanguage,
  undecline,
} from "./several.ts";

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
  /** How long an open dsh is waited for after an upgrade (ms). */
  openAgainMs?: number;
  /** Reads the process table once, for whether there is a ps at all (tests). */
  snapshots?: () => ProcessSnapshots;
  /** Homebrew's and the system's bin directories to look in for the hosts (tests: none). */
  systemDirs?: readonly { dir: string; found_by: HostFoundBy }[];
  /** Points the fixed hook entry (writeHookEntry; tests). */
  writeEntry?: (home: string, target: { node: string; main: string }) => { unsafe: Unsafe | null };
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
function noConfigDir(config: string, w: StartWords): string {
  let there = true;
  try {
    lstatSync(config);
  } catch {
    there = false;
  }
  return there ? w("no_directory_antigravity", { path: config }) : w("no_config_antigravity");
}

/**
 * The hosts start lists that a person chooses (4.13): Antigravity and OpenCode, with one login,
 * when found or enabled; the accounts of those taken in explicitly, dsh and Codex.
 */
export function singleHosts(
  w: StartWords,
  home: string,
  homeDir: string,
  path: string | undefined = undefined,
  dshHomes: readonly string[] = [],
  dshExe: string | null = null,
  codexHomes: readonly string[] = [],
  codexExe: string | null = null,
  openCodeExe: string | null = null,
): SingleHost[] {
  let adapters: ReadonlyMap<string, { enabled?: boolean | undefined }> | undefined;
  try {
    const text = readOwnFile(join(home, "config.json"));
    adapters = text === null ? undefined : validateConfig(text).config?.adapters;
  } catch {
    // Not readable: not enabled, as far as start can tell.
  }
  const enabled = adapters?.get("antigravity")?.enabled === true;
  const openCode = adapters?.get("opencode")?.enabled === true;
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
            label: "Antigravity",
            enabled,
            selected: enabled,
            // Its plugin goes in there, and only Antigravity makes it. A link that leads to a
            // directory is refused when it is chosen, with why (pluginBlocker).
            ...(enabled || leadsToDir(config) ? {} : { blocked: noConfigDir(config, w) }),
            scan: null,
            hook: null,
          },
        ];
  return [
    ...out,
    ...explicitHost(EXPLICIT_HOSTS.dsh, home, homeDir, path, dshHomes, dshExe),
    ...explicitHost(EXPLICIT_HOSTS.codex, home, homeDir, path, codexHomes, codexExe),
    ...(openCode || openCodeExe !== null || onPath("opencode", path)
      ? [
          {
            ...{ host: "opencode", label: "OpenCode" },
            ...{ enabled: openCode, selected: openCode, scan: null, hook: null },
          },
        ]
      : []),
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
  if (found || taken(defaultHome)) item(defaultHome, "default", h.label);
  for (const dir of others) {
    if (isDir(dir)) item(dir, dir === defaultHome ? "default" : "env", h.label);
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
  /** Given others only, the host's own directory is not taken in with them (4.13, #1278). */
  withoutDefault = false,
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
    configured.length > 0 ? [...configured] : [{ env: {} }];
  if (withoutDefault) listed.length = 0;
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

/**
 * Whether `dir`, the first of --account, is taken in instead of the host's own directory: the local
 * process says so, where nothing was taken in before. When it cannot be told, that one is not
 * touched either in this run.
 */
async function leavesDefault(client: Client, dir: string, signal: AbortSignal): Promise<boolean> {
  try {
    const r = (await client.request(
      "account.add",
      {
        ...{ host: HOST, env: { CLAUDE_CONFIG_DIR: dir } },
        ...{ instead_of_default: true, check: true },
      },
      { signal },
    )) as { default_out?: boolean };
    return r.default_out === true;
  } catch {
    return true;
  }
}

/** What batolin writes in an account's directory, as it is now: the settings and the skill. */
function writtenIn(dir: string): string {
  const text = (path: string) => {
    try {
      return readFileSync(path, "utf8");
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code === undefined) throw err;
      return { code };
    }
  };
  return JSON.stringify(
    [join("skills", "batolin", "SKILL.md"), "settings.json"].map((f) => text(join(dir, f))),
  );
}

/** The Claude Code accounts taken in, by the local process as it is now. */
async function takenInNow(client: Client, signal: AbortSignal): Promise<(string | null)[]> {
  const now = (await client.request("local.status", {}, { signal })) as StartStatus;
  return (now.configured_accounts ?? [])
    .filter((a) => a.host === HOST)
    .map((a) => a.config_dir ?? null);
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

  /** Stops reading (so the process can exit). */
  close(): void {
    this.ctx.stdin.pause();
  }
}

/** The connection to a local process of this command line's version (step 1). */
export async function localProcess(
  ctx: CommandContext,
  home: string,
  deps: StartDeps,
  say: (text: string) => void,
  /** Of what is said, in `out`, and of an error. */
  { w, x, out }: { w: StartWords; x: StartWords; out: Language },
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
  say(w("replacing", { was, version: VERSION }));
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
    say(w("entry_unsafe", { why: ours(unsafeText(entry.unsafe, out)) }));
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
      throw new RequestError({ code: "internal", message: x("not_stopped") });
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  client = await ctx.connect({ ignoreDisabled: true });
  const after = await version(client);
  if (after !== VERSION) {
    throw new RequestError({
      code: "internal",
      message: x(entry.unsafe === null ? "other_version" : "other_version_entry", {
        ...{ was: after, version: VERSION },
      }),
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

/** How long start waits for the first try to reach a LAN hub (4.13, initial value). */
const FIRST_TRY_MS = 5_000;

/** Waits until this device is with its LAN hub, or a try to reach it has failed. */
async function firstTry(ctx: CommandContext, client: Client): Promise<void> {
  type Cloud = { state?: unknown; mode?: unknown; last_failure?: unknown } | null;
  const look = async () =>
    ((await client.request("local.status", {}, { signal: ctx.signal })) as { cloud?: Cloud }).cloud;
  const until = Date.now() + FIRST_TRY_MS;
  try {
    for (;;) {
      const c = await look();
      const trying = c?.mode === "lan" && (c.state === "connecting" || c.state === "offline");
      if (!trying || c?.last_failure != null || Date.now() >= until) return;
      await new Promise((r) => setTimeout(r, 100));
    }
  } catch (err) {
    if (ctx.signal.aborted) throw err;
    // The check that follows says how it stands.
  }
}

/** Says what became of this computer's hub (renewHub); false when it needs seeing to. */
function hubRenewed(
  r: Renewed,
  say: (text: string) => void,
  warn: (text: string) => void,
  { w, x }: { w: StartWords; x: StartWords },
  /** What is warned with. */
  language: Language,
  dir: string,
): boolean {
  const version = VERSION;
  const was = (words: StartWords) =>
    ours(
      "version" in r && r.version !== null
        ? words("version_is", { version: r.version })
        : words("version_older"),
    );
  const pid = "pid" in r ? String(r.pid) : "";
  switch (r.state) {
    case "none":
    case "current":
      return true;
    case "restarted":
      if (r.ended !== undefined) say(w("hub_ended", { pid: String(r.ended) }));
      say(w("hub_restarted", { was: was(w), version, pid }));
      return true;
    case "newer":
      warn(
        r.opens
          ? x("hub_newer_opens", { was: was(x), version, start: ours(r.start) })
          : x("hub_newer", { was: was(x), version }),
      );
      return true;
    case "busy":
      warn(x("hub_busy", { was: was(x), why: ours(x(`busy_${r.what}`)) }));
      return true;
    case "not_stopped":
      // Told to: said by withoutHub, now and last.
      if (!r.told) warn(x("hub_not_told", { pid, was: was(x), start: hubStart(dir) }));
      return false;
    case "not_started":
      if (copyFailed(r.reason)) {
        warn(noCopyMade(r.reason, language));
        return false;
      }
      warn(x("hub_not_started", { version, why: r.reason }));
      return false;
    case "not_answering":
      warn(x("hub_not_answering", { version, pid }));
      return false;
    case "waits":
      warn(hubWaits(r.works, language));
      return false;
    case "started":
      say(w("hub_started", { pid }));
      return true;
    case "unanswered":
      warn(x("hub_unanswered", { pid }));
      return true;
  }
}

/** That this computer's hub, seen to by this start, does not run in the end, and what to do; or null. */
async function withoutHub(r: Renewed, dir: string, x: StartWords): Promise<string | null> {
  if (r.state !== "not_started" && !(r.state === "not_stopped" && r.told)) return null;
  const start = hubStart(dir);
  if (r.state === "not_stopped") return x("hub_not_stopped", { pid: String(r.pid), start });
  return (await hubStatus(dir))?.running ? null : x("hub_gone", { start });
}

/** The command that has this computer's hub run as it did. */
const hubStart = (dir: string) =>
  ours(startAgain({ allow_idle_sleep: readHub(dir)?.file.allow_idle_sleep === true }));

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
  const steps: Omit<Command, "run"> & {
    run(ctx: CommandContext, args: Parameters<Command["run"]>[1], end: AtEnd): Promise<number>;
  } = {
    name: "start",
    summary: "get started: the local process, your accounts, the current line, a check",
    usage:
      "batolin start [--yes] [--account <config directory>]... [--exe <host>=<path>|<host>=auto]... [--dsh <path>] [--dsh-profile <name>]... [--dsh-seat-profile] [--allow-batolin] [--line <line>] [--no-copy]\n" +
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
      "no-copy": { type: "boolean" },
    },
    chinese: true,
    async run(ctx, { values, positionals }, end) {
      const [out, err] = [await ctx.language("stdout"), await ctx.language("stderr")];
      const both = { w: startWords(out), x: startWords(err), out };
      const { w, x } = both;
      if (positionals.length > 0) throw new UsageError(x("no_arguments"));
      // Without ps every command would count as a session's (4.2, 4.13): said before anything.
      const ps = (deps.snapshots ?? (() => new ProcessSnapshots()))();
      if ((await ps.fresh()) === null && ps.failure === "missing") {
        throw new RequestError({
          code: "not_allowed",
          message: x("needs_ps"),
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
      const noCopy = values["no-copy"] === true;
      const sessionChecks = () => {
        if (allowGiven) throw refuseAllow("batolin start");
        // With no way back: nobody's to decide but the person's (4.13).
        if (noCopy) {
          throw new RequestError({
            code: "not_allowed",
            message:
              "--no-copy is for a person: they run batolin start --no-copy in their own terminal",
          });
        }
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
          throw new UsageError(x("no_account", { dir }));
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
        if (!PROFILE_NAME.test(n)) throw new UsageError(x("not_profile", { given: n }));
        return n;
      });
      let dshPlugin: DshPluginStep | null = null;
      // --exe <host>=<path> (and --dsh <path>, the same for dsh): checked alone (4.13 step 2).
      const exeGiven = parseExeGiven(
        (values["exe"] as string[] | undefined) ?? [],
        values["dsh"] as string | undefined,
        homeDir,
        x,
      );
      // What batolin runs from then on (hosts.json): never named by a session (8.3).
      const checkExe = () => {
        if (Object.keys(exeGiven).length > 0) throw refuseExe("batolin start");
      };
      if (preSession) checkExe();
      const lineGiven = ctx.line;
      if (lineGiven !== undefined && !isName(lineGiven)) {
        throw new UsageError(x("not_line"));
      }
      const lines = new Lines(ctx);
      const term: Terminal = {
        input: ctx.stdin as Terminal["input"],
        output: ctx.stdout,
        signal: ctx.signal,
      };
      // A person in a terminal: what is said goes along the line that joins the questions (0049).
      const steps = tty && !yes && !preSession ? new Steps(term, ctx.env, out) : null;
      const drawn = ctx.json ? null : steps;
      const say = (text: string) => {
        if (drawn !== null) drawn.say(text);
        else if (!ctx.json) ctx.stdout.write(`${seen(text)}\n`);
      };
      drawn?.open("batolin start");
      drawn?.begin(w("this_computer"));
      const warn = (text: string) => ctx.stderr.write(`batolin: ${seen(text)}\n`);
      let failed = false;

      // 1. The local process (connected to past the disabled mark, which goes once it is up:
      // one that cannot be started leaves batolin disabled, not enabled with nothing running).
      const home = prepareHome(resolveHome(ctx.env)).path;
      /** A person sees what is done meanwhile, on a line of this run. */
      const during = <T>(text: string, work: () => Promise<T>): Promise<T> =>
        waiting(ctx, text, work, { bar: drawn?.bar ?? "" });
      const { client, replaced } = await during(x("starting"), () =>
        localProcess(ctx, home, deps, say, both),
      );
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
        say(w("enabled_again"));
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
      const { version } = status;
      const pid = String(status.pid);
      if (drawn !== null) say(w("running", { version }));
      else say(w(replaced ? "process_replaced" : "process", { pid, version }));

      // This computer's hub too, whether or not the local process was replaced now: an update of
      // batolin changes neither until it is restarted. The hub is a person's (5.11).
      const hub = session
        ? null
        : await during(x("after_hub"), () =>
            renewHub(home, ctx.env, undefined, noCopy, () =>
              warn(x("hub_stopping", { n: Math.ceil((RENEW_WAIT_MS - SLOW_STOP_MS) / 1000) })),
            ),
          );
      if (hub !== null && !hubRenewed(hub, say, warn, both, err, hubDir(home))) failed = true;
      const without = async () => (hub === null ? null : await withoutHub(hub, hubDir(home), x));
      if (hub?.state === "not_stopped") {
        const now = await without();
        if (now !== null) warn(now);
      }
      end.hub = async () => {
        const last = await without();
        if (last !== null) warn(last);
        return last !== null;
      };
      // After an upgrade, once (0066).
      const kept = session ? null : copyKeptOnce(home, out);
      if (kept !== null) say(kept);
      const left = session ? null : asideLeftOnce(home, out);
      if (left !== null) say(left);
      // This computer back on it before the check below: not said to be offline for that.
      if (hub?.state === "restarted" || hub?.state === "started") {
        await during(x("to_hub"), () => backOnHub(ctx, client));
      }
      if (session && replaced && existsSync(join(hubDir(home), HUB_FILE))) {
        warn(
          "this computer's hub is a person's: if it runs, batolin start in your own terminal has it run this version too",
        );
      }

      // 2. The hosts (their executables, hosts.json), then the accounts.
      // Looked for now, recorded only once the person has chosen (below).
      const hosts = await during(x("looking"), () =>
        findHosts(ctx, exeGiven, say, w, deps.systemDirs, drawn !== null),
      );
      // Accounts beyond those taken in: the account variables of start's own environment and of
      // this user's running host processes (only those variables kept, 4.13 step 2).
      const table = await (deps.processes ?? (() => new ProcessSnapshots().full()))();
      const runningHosts =
        given.length > 0
          ? []
          : await runningAccounts(
              table,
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
      const ownDir = homeDir === "" ? null : real(join(homeDir, ".claude"));
      const first = given[0];
      const withoutDefault =
        first !== undefined &&
        !given.includes(ownDir ?? "") &&
        (await leavesDefault(client, first, ctx.signal));
      const ownBefore = ownDir === null ? "" : writtenIn(ownDir);
      const { accounts, add } = candidates(
        ...[status, given, homeDir, claudeFound, withoutDefault],
      );
      // Not wanted at an earlier start: never chosen by default again, a running session or not.
      for (const a of accounts) {
        if (a.found_by !== "given" && isDeclined(home, { host: a.host, dir: a.config_dir }))
          a.selected = false;
      }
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
        w,
        home,
        homeDir,
        ctx.env["PATH"],
        explicitFound(EXPLICIT_HOSTS.dsh),
        hosts["dsh"]?.exe ?? null,
        explicitFound(EXPLICIT_HOSTS.codex),
        hosts["codex"]?.exe ?? null,
        hosts["opencode"]?.exe ?? null,
      ).filter((s) => given.length === 0 || s.enabled);
      // dsh or Codex chosen: the account taken in (recorded first), as account add --host does.
      const takeIn = async (
        h: ExplicitHost,
        s: SingleHost,
        said: "host_taken" | "codex_taken" | "dsh_taken",
      ) => {
        if (s.enabled) {
          s.scan = "unchanged";
          say(w("host_in", { host: h.host }));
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
          undecline(home, { host: h.host, dir });
          recorder.changed(`${h.host} taken in`);
          say(w(said, { host: h.host }));
        } catch (err) {
          s.scan = "failed";
          failed = true;
          await recorder.failed([config], "config.json was not changed");
          say(w("not_taken", { what: h.host, why: (err as Error).message }));
        }
      };
      if (several) {
        // Only what is taken in already (4.13): nothing new is taken in on the way.
        for (const a of accounts) a.selected = a.found_by === "default" || a.found_by === "scan";
        for (const s of singles) s.selected = s.enabled;
      }
      // Whether a person is asked: everything at once, before anything is written (4.13).
      const asks = interactive && !several ? steps : null;
      const current = status.current_line ?? null;
      let answers: Answers | null = null;
      if (asks !== null) {
        drawn?.pause();
        try {
          answers = await askAll({
            ...{
              language: out,
              steps: asks,
              term,
              accounts,
              singles,
              add: addPath,
              isDir,
            },
            ask: (question) => {
              ctx.stdout.write(question);
              return lines.next();
            },
            before: current !== null,
            declined: (f) => isDeclined(home, f),
            look: (typed) => {
              const dir = real(expandHome(typed, homeDir));
              return isDir(dir)
                ? { dir, like: looksLikeAccount(dir) }
                : { wrong: w("no_directory", { dir }) };
            },
            allows: allowGiven
              ? null
              : () => {
                  const known = allowAnswered(home);
                  return accounts
                    .filter((a) => a.selected && isDir(a.config_dir))
                    .map(({ config_dir: dir }) => ({
                      ...{ dir, allowed: allowsBatolin(dir), answered: known.has(dir) },
                    }));
                },
            dsh: (s) =>
              dshOffer(
                home,
                s.config_dir ?? join(homeDir, ".dsh"),
                hosts["dsh"]?.exe ?? null,
                dshProfilesGiven,
              ),
            line: lineGiven === undefined && current === null,
          });
        } catch (err) {
          if (!(err instanceof GaveUp)) throw err;
          lines.close();
          const nothing = w("gave_up");
          if (drawn !== null) drawn.close([nothing]);
          else say(nothing);
          return EXIT.ok;
        }
      }
      if (answers !== null) {
        const { allow, dsh, declined } = answers;
        decline(home, declined);
        for (const a of accounts) if (allow?.yes.includes(a.config_dir)) a.allow = true;
        if (allow !== null) answeredAllow(home, allow.no);
        for (const [dir, chosen] of dsh) {
          const account = realOrSelf(dir);
          if (chosen.declined !== null) keepProfilesDeclined(home, account, chosen.declined);
        }
      } else drawn?.pause();
      drawn?.begin(w("setting_up"));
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
      // One of --account took the default account's place: the first that could be taken in.
      let placed = false;
      for (const a of accounts.filter((x) => x.selected)) {
        if (!isDir(a.config_dir)) {
          a.scan = "absent";
          a.hook = "absent";
          a.skill = "skipped";
          if (a.found_by === "default") {
            say(w("not_used", { dir: a.config_dir }));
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
              {
                ...{ host: HOST, env: { CLAUDE_CONFIG_DIR: a.config_dir } },
                ...(withoutDefault && !placed ? { instead_of_default: true } : {}),
              },
              { signal: ctx.signal },
            )) as { changed: boolean; default_out?: boolean };
            if (r.default_out === true) placed = true;
            a.scan = r.changed ? "added" : "unchanged";
            undecline(home, { host: a.host, dir: a.config_dir });
            recorder.changed(`${a.config_dir} taken in`);
          } catch (err) {
            a.scan = "failed";
            failed = true;
            await recorder.failed([config], "config.json was not changed");
            say(w("not_taken", { what: a.config_dir, why: (err as Error).message }));
            continue;
          }
        }
        // The directories --account names were checked above; the ones found are not named by
        // the caller, so not checked again (4.13: "它给出的任何目录").
        let hook: { code: number; result: unknown };
        try {
          hook = await during(x("setting", { dir: tilde(a.config_dir, homeDir) }), () =>
            quietly(ctx, hookInstall, {
              "config-dir": [a.config_dir],
              yes: true,
              "setup-command": "start",
              "setup-found": true,
              ...(a.allow ? { "allow-batolin": true } : {}),
            }),
          );
        } catch (err) {
          // A change that could not be recorded first stops start (4.13); anything else is
          // this account's failure, and start goes on to the summary.
          if (err instanceof NotRecorded) throw err;
          hook = { code: EXIT.error, result: null };
          say(w("no_hook", { dir: a.config_dir, why: (err as Error).message }));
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
          a.allowed === "added" ? w("allowed") : a.allowed === "failed" ? w("not_allowed") : "";
        const more = looksLikeAccount(a.config_dir) ? allowed : w("odd", { more: ours(allowed) });
        say(
          w(a.scan === "added" ? "account_taken" : "account_in", {
            ...{
              dir: a.config_dir,
              hook: ours(cameOf(a.hook, w)),
              skill: ours(cameOf(a.skill, w)),
              more: ours(more),
            },
          }),
        );
      }

      // A host with one login chosen (4.13): as account add --host, turned on (recorded first),
      // then its plugin put there or updated.
      for (const s of singles.filter((x) => x.selected)) {
        if (s.host === "codex") {
          await takeIn(EXPLICIT_HOSTS.codex, s, "codex_taken");
          continue;
        }
        if (s.host === "dsh") {
          await takeIn(
            EXPLICIT_HOSTS.dsh,
            s,
            answers?.dsh.has(s.config_dir ?? join(homeDir, ".dsh")) ? "host_taken" : "dsh_taken",
          );
          if (s.scan !== "failed") {
            dshPlugin = await during(x("plugin_dsh"), () =>
              dshProfiles(ctx, {
                client,
                recorder,
                dshHome: s.config_dir ?? join(homeDir, ".dsh"),
                exe: hosts["dsh"]?.exe ?? null,
                version: hosts["dsh"]?.version ?? null,
                named: dshProfilesGiven,
                chosen: answers?.dsh.get(s.config_dir ?? join(homeDir, ".dsh"))?.profiles ?? [],
                say,
                both,
              }),
            );
            if (dshPlugin.failed) failed = true;
            s.seat_profile = await dshSeatProfile(ctx, {
              home,
              recorder,
              chosen: values["dsh-seat-profile"] === true,
              dshHome: s.config_dir ?? join(homeDir, ".dsh"),
              exe: dshPlugin.dsh?.path ?? null,
              say,
              w,
            });
            if (s.seat_profile === "failed") failed = true;
          }
          continue;
        }
        // Not turned on when its plugin cannot be put there (as account add --host).
        const plugged = s.host === "antigravity";
        const blocked = s.enabled || !plugged ? null : pluginBlocker(ctx);
        if (blocked !== null) {
          s.scan = "failed";
          s.hook = blocked.result;
          failed = true;
          say(w("host_not_on", { host: s.host, why: blocked.message }));
          continue;
        }
        if (!s.enabled) {
          const config = join(home, "config.json");
          await recorder.before(
            [config],
            [
              {
                host: s.host,
                config_dir: plugged ? geminiConfigDir(ctx) : openCodeDir(ctx.env),
                action: "add",
              },
            ],
          );
          try {
            const r = (await client.request(
              "account.add",
              { host: s.host },
              { signal: ctx.signal },
            )) as { changed: boolean };
            s.scan = r.changed ? "added" : "unchanged";
            undecline(home, { host: s.host, dir: null });
            recorder.changed(`${s.host} turned on`);
          } catch (err) {
            s.scan = "failed";
            failed = true;
            await recorder.failed([config], "config.json was not changed");
            say(w("host_not_on", { host: s.host, why: (err as Error).message }));
            continue;
          }
        } else s.scan = "unchanged";
        if (!plugged) {
          const now = { host: s.host };
          say(s.scan === "added" ? w("seats_turned_on", now) : w("host_alone_on", now));
          continue;
        }
        const plugin = await during(x("plugin_antigravity"), () =>
          pluginStep({ ...ctx, json: true }, recorder, "install", true),
        );
        s.hook = plugin.out.result;
        if (plugin.exit !== EXIT.ok) failed = true;
        const on = s.scan === "added" ? "host_turned_on" : "host_on";
        const now = { host: s.host, result: String(s.hook) };
        if (plugin.exit === EXIT.ok) say(w(on, now));
        else say(w(`${on}_why`, { ...now, why: plugin.out.message }));
      }

      // 3. The current line: asked only while it was never set (4.13); --line sets it any time;
      // with --yes or not in a terminal, never set becomes default.
      // From here on an open dsh has its new plugin and the local process to come back to.
      const setUpAt = Date.now();
      const line = lineGiven ?? current ?? answers?.line ?? "default";
      // None of --account taken in: this was not the first time yet, which a current line would say it
      // was, and the next start would take the default account in (4.13).
      const none =
        withoutDefault &&
        !accounts.some((a) => a.selected && (a.scan === "added" || a.scan === "unchanged"));
      if (none) {
        say(w("none_taken"));
      } else if (lineGiven !== undefined || current === null) {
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
              say(w("rules_gone", { line }));
            } else rulesFile = init.path;
          } catch (err) {
            // On the cloud its rules are the control plane's: nothing to write here. Only then;
            // any other refusal is a failure (4.13), told by the line's rules source.
            if (!(err instanceof RequestError && (await onCloud(ctx, client, line, err)))) {
              failed = true;
              await recorder.failed([path], "the rules file was not written");
              say(w("rules_not_written", { line, why: (err as Error).message }));
            }
          }
        }
        await recorder.before([]);
        await client.request("line.use", { line }, { signal: ctx.signal });
        if (session && !existsSync(path))
          say(`default line: ${line} (its rules file is written with its first seat)`);
        else if (rulesFile === null) say(w("line_set", { line }));
        else say(w("line_rules", { line, path: rulesFile }));
      } else {
        say(w("line_is", { line }));
      }

      lines.close();

      // 4. doctor. By then the first try to reach a LAN hub is over: a Mac that keeps batolin off
      // the local network is told of here, while somebody is looking (#1183).
      await during(x("checking"), () => firstTry(ctx, client));
      const marks = drawn !== null && (await personLooks(ctx));
      const report = await during(x("checking"), () => doctorReport(out, ctx, false));
      const check = { code: report.problems ? EXIT.problems : EXIT.ok, result: report.json };
      // What was just said of the hub's version is not said again by doctor's words for it.
      const told = hub?.state === "newer" ? "hub_version" : null;
      const found = doctorFindings(check.result, out, told);
      drawn?.pause();
      if (found.length === 0 && drawn !== null) drawn.step(w("check"), [w("no_problems")]);
      else if (found.length === 0) say(w("check_none"));
      else if (drawn !== null) {
        drawn.begin(w("check"));
        for (const f of found) {
          const bad = /^(?:error: |错误：)/.test(f);
          if (!marks || !(bad || /^(?:warning: |警告：)/.test(f))) say(f);
          else drawn.found(markOf(bad ? "failed" : "attention", ctx.env), f);
        }
        drawn.pause();
      } else for (const f of found) say(w("check_says", { finding: ours(f) }));

      // 5. Several computers: asked once, of a person in a terminal, nothing wrong here.
      let hint = false;
      // Invitations accepted here: what is next is on those lines, not on the current one (#1114).
      let accepted: string[] = [];
      // Stopped before it was done: what goes on is said there, and nothing is next here.
      let stopped: string[] | null = null;
      if (interactive && !yes && !ctx.json && !none) {
        const before = (await partOf(client, home, ctx.signal)) !== null || answeredLater(home);
        const wrong = check.code !== EXIT.ok && check.code !== EXIT.problems;
        if (several || (!before && !wrong && check.code !== EXIT.problems)) {
          const at = { home, line, steps: steps ?? new Steps(term, ctx.env, out), language: out };
          const r = await severalComputers(ctx, at, deps.several);
          if (r.failed) failed = true;
          // Interrupted (Ctrl-C at a line typed): nothing more is asked of anyone, but what is done
          // and how to go on is said first.
          if (r.stopped !== null && ctx.signal.aborted) {
            at.steps.close(r.stopped);
            throw new AbortedError("batolin start", ctx.signal.reason);
          }
          stopped = r.stopped;
          if (r.accepted.length > 0) {
            const any = await noClaudeCode(client, ctx.signal);
            const to = nextWords(out);
            accepted = r.accepted.map(({ line, prefix, inviter }) => {
              const given = { line, prefix: visible(prefix), user: accountName(inviter) };
              return any ? to("once_checked_any", given) : to("once_checked", given);
            });
          }
        } else hint = before && !(await sharesLine(client, ctx.signal));
      }

      // 6. What next.
      const last: string[] = [];
      // Not wanted, as they named others: a session of it that runs does not bring it in later.
      if (placed && ownDir !== null) decline(home, [{ host: HOST, dir: ownDir }]);
      // Said only as read back: it is not among the accounts, and nothing of it was written.
      const leftAlone =
        placed &&
        ownDir !== null &&
        isDir(ownDir) &&
        writtenIn(ownDir) === ownBefore &&
        !(await takenInNow(client, ctx.signal)).includes(ownDir)
          ? ownDir
          : null;
      if (leftAlone !== null) last.push(w("default_left", { dir: tilde(leftAlone, homeDir) }));
      const unasked = accounts.filter((a) => a.allowed === "added").length;
      // What was asked in this run, with how to change it, is not said again.
      const asked = answers?.allow != null;
      if (unasked > 0 && !asked) last.push(w("unasked", { n: unasked }));
      const { profiles = [] } = dshPlugin ?? {};
      const updated = profiles.some((p) => p.plugin === "updated");
      const upgraded = updated || (replaced && profiles.some((p) => p.plugin === "installed"));
      const open = openDshs(table, process.getuid?.() ?? -1, DSH_PROCESS);
      const dshAtEnd = () =>
        pluginsAtEnd(out, {
          ask: async () =>
            (await client.request("local.status", {}, { signal: ctx.signal })) as object,
          version: VERSION,
          upgraded,
          replacedSame: dshPlugin?.same === true,
          open,
          until: setUpAt + (deps.openAgainMs ?? OPEN_AGAIN_MS),
        });
      const most = Math.ceil((deps.openAgainMs ?? OPEN_AGAIN_MS) / 1000);
      last.push(
        // Said only where there is an open dsh to wait for.
        ...(await (upgraded && open > 0
          ? during(x("waiting_dsh", { n: most }), dshAtEnd)
          : dshAtEnd())),
      );
      if (hint) last.push(w("several"));
      if (stopped !== null) last.push(...stopped);
      else if (accepted.length > 0) last.push(...accepted, w("more"));
      const well = !failed && stopped === null && check.code === EXIT.ok;
      if (drawn !== null) {
        // Each in its own language, for whoever reads neither page well (decision 0054, 2). Last,
        // after what to do next; not where it stopped: there the way on is all that is said.
        const after = stopped === null && tellsLanguage(home) ? inEachLanguage(ctx.env) : [];
        drawn.close(last, {
          ready: well ? w("ready") : null,
          after,
          next:
            none || stopped !== null || accepted.length > 0
              ? null
              : {
                  how: w("next"),
                  what: w("join"),
                  more: w("more"),
                },
        });
      } else {
        if (!none && stopped === null && accepted.length === 0) {
          last.push(w("next_plain"));
        }
        for (const text of last) say(text);
      }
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
        // The default account, left alone (4.13 step 2); null where it was not.
        default_left: leftAlone,
        line: none ? current : line,
        doctor: check.result,
      };
      if (ctx.json) ctx.emit(json, () => "");
      if (failed) return EXIT.error;
      // doctor that could not run (not 0, not 5) is a step that failed.
      if (check.code !== EXIT.ok && check.code !== EXIT.problems) return EXIT.error;
      return check.code === EXIT.problems ? EXIT.problems : EXIT.ok;
    },
  };
  return {
    ...steps,
    async run(ctx, args) {
      const end: AtEnd = { hub: async () => false };
      let code: number;
      try {
        code = await steps.run(ctx, args, end);
      } catch (err) {
        await end.hub().catch(() => {});
        throw err;
      }
      return (await end.hub()) && code === EXIT.ok ? EXIT.error : code;
    },
  };
}

/**
 * What is said last, however start ends (given up, interrupted, failed): `hub`, that no hub runs
 * where this start had to do with it, and so no other computer connects (#1249). Whether it did.
 */
interface AtEnd {
  hub: () => Promise<boolean>;
}

export const start: Command = startCommand();

/**
 * doctor's errors and warnings, as lines; its info only counted (4.13 start step 4: the rest is
 * for batolin doctor). `told`: the code of one that was said already.
 */
export function doctorFindings(
  result: unknown,
  language: Language,
  told: string | null = null,
): string[] {
  if (result === null || typeof result !== "object") return [];
  const checks = ((result as { checks?: Check[] }).checks ?? []).filter(
    (c) => c !== null && typeof c === "object",
  );
  const shown = checks
    .filter((c) => (c.level === "error" || c.level === "warning") && c.code !== told)
    .map((c) => findingLine(language, c));
  const info = countLevels(checks).info;
  if (info > 0) {
    shown.push(startWords(language)("notes", { n: info }));
  }
  return shown;
}

/** How to read all this in the other language; the Chinese only where it can be read at all. */
const inEachLanguage = (env: Parameters<typeof notUtf8>[0]): string[] => [
  "English: batolin language en",
  ...(notUtf8(env) ? [] : ["中文：batolin language zh"]),
];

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
  x: StartWords,
): Record<string, string> {
  const out: Record<string, string> = {};
  const put = (host: string, path: string) => {
    if (!(host in BUILTIN_HOST_LOOKUP)) {
      throw new UsageError(
        x("exe_host", { host, hosts: Object.keys(BUILTIN_HOST_LOOKUP).join(", ") }),
      );
    }
    const full = path === AUTO ? AUTO : expandHome(path, homeDir);
    if (full !== AUTO && !full.startsWith("/"))
      throw new UsageError(x("exe_absolute", { host, path }));
    if (out[host] !== undefined && out[host] !== full) {
      throw new UsageError(x("exe_twice", { host }));
    }
    out[host] = full;
  };
  for (const e of exe) {
    const i = e.indexOf("=");
    if (i <= 0 || i === e.length - 1) throw new UsageError(x("exe_form"));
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
  w: StartWords,
  systemDirs?: readonly { dir: string; found_by: HostFoundBy }[],
  /** Not a word of one that is as it was. */
  brief = false,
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
    const { command, range } = lookup;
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
      say(w("exe_gone", { command, path: gone }));
    }
    out[host] = {
      exe: r.host?.exe ?? null,
      version: r.host?.version ?? null,
      found_by: r.host?.found_by ?? null,
      tried: r.tried,
    };
    const listed = (l: typeof r.tried) => {
      const each = l.map((t) =>
        w("tried", { path: t.path, version: ours(t.version ?? w("no_version")) }),
      );
      return ours(each.join(w("between")));
    };
    if (r.host !== null) {
      const { exe, version, found_by } = r.host;
      const known = recorded[host];
      if (brief && known?.exe === exe && known.version === version) continue;
      const passed = r.tried.filter((t) => t.path !== exe);
      const list = listed(passed);
      const why =
        passed.length === 0
          ? ""
          : range === null
            ? w("passed", { list })
            : w("passed_wants", { list, range });
      const how =
        found_by !== "given"
          ? found_by
          : ours(brief ? w("how_given") : w("how_given_again", { host }));
      say(w("exe", { ...{ command, path: exe, version, how }, why: ours(why) }));
    } else if (r.tried.length > 0) {
      const list = listed(r.tried);
      const none =
        range === null
          ? w("exe_none", { command, list })
          : w("exe_none_wants", { command, list, range });
      say(`${none}${host === "dsh" ? w("install_dsh") : ""}`);
    } else if (named !== undefined) {
      say(w("exe_not_there", { command, path: named }));
    }
  }
  return out;
}

/** Step 2's dsh plugin (4.13): the dsh used, each profile and what became of the plugin in it. */
export interface DshPluginStep {
  dsh: { path: string; version: string } | null;
  profiles: { name: string; plugin: "installed" | "added" | "updated" | "skipped" | "failed" }[];
  /** Some were updated, each from a plugin that is the same but for its version. */
  same: boolean;
  failed: boolean;
}

/**
 * The profiles of a dsh account taken in, and batolin's plugin put into those chosen (4.13 step 2,
 * 4.11 "dsh"): chosen in a terminal (dshOffer; none unless said), or named with --dsh-profile. With no usable dsh, none listed, none put in; failed if some were named.
 * One that has the plugin of an older batolin gets this one's, asked or not: it was chosen once,
 * and nothing else brings it up to date after an upgrade.
 */
async function dshProfiles(
  ctx: CommandContext,
  o: {
    client: Client;
    recorder: SetupRecorder;
    dshHome: string;
    exe: string | null;
    version: string | null;
    /** Those named with --dsh-profile, and those chosen when asked. */
    named: readonly string[];
    chosen: readonly string[];
    say: (text: string) => void;
    both: { w: StartWords; x: StartWords };
  },
): Promise<DshPluginStep> {
  const { w, x } = o.both;
  const profilesDir = join(o.dshHome, "profiles");
  const names = profileNames(o.dshHome);
  for (const n of o.named) {
    if (!names.includes(n)) throw new UsageError(x("no_profile", { dir: o.dshHome, name: n }));
  }
  if (o.exe === null || o.version === null) {
    if (o.named.length > 0) {
      o.say(w("dsh_none_put"));
      return {
        dsh: null,
        profiles: o.named.map((name) => ({ name, plugin: "failed" })),
        ...{ same: false, failed: true },
      };
    }
    if (names.length > 0) o.say(w("dsh_none_listed"));
    return { dsh: null, profiles: [], same: false, failed: false };
  }
  const home = resolveHome(ctx.env);
  const installed = new Set(new AccountRefs(home).profilesOf("dsh", realOrSelf(o.dshHome)));
  const profiles: DshPluginStep["profiles"] = [];
  const replaced: boolean[] = [];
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
    const chosen = has || o.named.includes(name) || o.chosen.includes(name);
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
      // One put in for the first time: an open dsh is not connected, so nothing tells of it.
      if (!has) o.say(w("dsh_put", { name }));
      else if (typeof before !== "string") o.say(w("dsh_back", { name }));
      else o.say(w("dsh_updated", { name, was: before, version: VERSION }));
      if (has) replaced.push(typeof before === "string" && isSamePlugin(before, VERSION));
      profiles.push({ name, plugin: has ? "updated" : "added" });
    } else {
      failed = true;
      const why = failure ?? ours(w("dsh_no_error"));
      const back = allSeen(o.dshHome)
        ? ours(w("dsh_put_back", { dir: quoteWord(o.dshHome), name }))
        : "";
      if (!has) o.say(w("dsh_not_in", { name, why }));
      else if (after === null) o.say(w("dsh_no_longer", { name, why, back }));
      else if (after === undefined) o.say(w("dsh_unread", { name, why, back }));
      else if (after === VERSION) o.say(w("dsh_but_failed", { name, version: VERSION, why }));
      else o.say(w("dsh_still", { name, was: after, why }));
      profiles.push({ name, plugin: "failed" });
    }
  }
  const same = replaced.length > 0 && replaced.every((s) => s);
  return { dsh: { path: o.exe, version: o.version }, profiles, same, failed };
}

/** The profiles dsh makes from its own templates that no window is opened with. */
const WINDOWLESS = new Set(["acp", "headless", "sdk", "sdk-preset", "sdk-minimal", "cua-mcp"]);

/**
 * What a person is asked of a dsh account chosen (4.13 step 2): the profiles without batolin's
 * plugin. Not dsh's own ones without a window (research/dsh-probes): nobody opens a session with
 * those. Null when there is no usable dsh to do it with.
 */
function dshOffer(
  home: string,
  dshHome: string,
  exe: string | null,
  named: readonly string[],
): DshOffer | null {
  if (exe === null) return null;
  const account = realOrSelf(dshHome);
  const installed = new Set(new AccountRefs(home).profilesOf("dsh", account));
  return {
    dshHome,
    profiles: profileNames(dshHome).filter(
      (n) =>
        !installed.has(n) && !named.includes(n) && n !== DEFAULT_DSH_PROFILE && !WINDOWLESS.has(n),
    ),
    declined: profilesDeclined(home, account),
  };
}

/**
 * 4.13 step 2 "dsh 的专用 profile" (decision 0041): for a dsh account taken in whose
 * `profiles/batolin` is not there, that profile made from dsh's `sdk` template for the seats
 * batolin starts, if chosen: asked in a terminal (dshOffer; no by default), or with
 * --dsh-seat-profile. One there is never
 * offered nor made again (dsh would replace it, a person's changes lost). Null: not offered.
 */
async function dshSeatProfile(
  ctx: CommandContext,
  o: {
    home: string;
    recorder: SetupRecorder;
    chosen: boolean;
    dshHome: string;
    exe: string | null;
    say: (text: string) => void;
    w: StartWords;
  },
): Promise<"made" | "skipped" | "failed" | null> {
  const name = DEFAULT_DSH_PROFILE;
  if (hasDshProfile(o.dshHome, name)) return null;
  if (o.exe === null) {
    if (!o.chosen) return null;
    o.say(o.w("dsh_none_made", { name }));
    return "failed";
  }
  if (!o.chosen) return "skipped";
  const dir = join(o.dshHome, "profiles", name);
  await o.recorder.before([dir], [{ host: "dsh", config_dir: o.dshHome, action: "add" }]);
  const problem = await createDshProfile(ctx, o.exe, o.dshHome, name);
  if (problem !== null) {
    await o.recorder.failed([dir], problem);
    o.say(o.w("dsh_not_made", { name, why: problem }));
    return "failed";
  }
  o.recorder.changed(`dsh profile ${name} made`);
  o.say(o.w("dsh_made", { name }));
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

const CAME_OF = [
  ...(["added", "replaced", "removed", "unchanged"] as const),
  ...(["skipped", "failed", "declined", "occupied"] as const),
];

/** What came of an account's hook or skill; a word not known here as it is. */
function cameOf(result: string | null, w: StartWords): string {
  const known = CAME_OF.find((r) => r === result);
  return known === undefined ? String(result) : w(`did_${known}`);
}
