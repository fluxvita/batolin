// `batolin hook print`, `hook install` and `hook uninstall` (4.13 `batolin hook`): batolin's hooks
// for the sessions a person opens themselves (batolin's own instances get theirs from the
// adapter). The hooks run the data directory's fixed entry, `<data directory>/bin/batolin`
// (hook-entry.ts), which the local process points at the Node.js and batolin running it: once
// installed, changing Node.js or upgrading batolin needs no reinstalling.
//
// `hook install` writes them into the host's user settings files and `hook uninstall` takes them
// out again, the changes batolin makes to a person's settings, and only when asked (4.11). By
// default into every account batolin looks for sessions in, or the --config-dir ones given: each
// file's change is shown first and asked once (or needs --yes outside a terminal). Each file on
// its own: a copy kept beside it, a temporary file renamed over, everything else in it kept, a
// failure leaving the others be. Only this data directory's hooks are touched. Operators only;
// neither starts the local process: without one, the caller is judged by the host session
// variables in its environment (4.13 "命令行自己判断调用方").

import {
  closeSync,
  constants,
  copyFileSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { HOST } from "../../adapters/claude-code/declaration.ts";
import {
  ALLOW_RULE,
  entryHookSettings,
  type HookOwner,
  type HookPlan,
  hasAllowRule,
  planAllowAdd,
  planAllowRemove,
  planHookInstall,
  planHookUninstall,
  SettingsShapeError,
} from "../../adapters/claude-code/user-settings.ts";
import { RequestError } from "../../client.ts";
import { dataDirId, existingDataDirId } from "../../data-id.ts";
import { readOwnFile } from "../../files.ts";
import { resolveHome } from "../../home.ts";
import { hookEntryPath, isHookEntryFile, readHookEntry } from "../../hook-entry.ts";
import { validateConfig } from "../../protocol/config.ts";
import { seen } from "../../seen.ts";
import { VERSION } from "../../version.ts";
import { ALLOWED_FILE, readAllowed, recordAllowed } from "../allowed-record.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { isSession, refuseSessionDir, SetupRecorder, setupConnection } from "../setup-run.ts";
import { applySkill, planSkillInstall, planSkillRemove, type SkillPlan } from "../skill.ts";

/** Whose hooks these commands work on: this command's data directory. */
export function hookOwner(ctx: CommandContext): HookOwner {
  return {
    home: resolveHome(ctx.env),
    defaultHome: resolveHome({}),
    isFixedEntry: isHookEntryFile,
  };
}

/** The hosts `hook print` knows. */
const HOSTS = ["claude-code"];

export const hookPrint: Command = {
  name: "hook print",
  summary: "print batolin's hook settings for sessions you open yourself, to paste",
  usage: "batolin hook print [--host claude-code]",
  options: { host: { type: "string" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const host = (values["host"] as string | undefined) ?? "claude-code";
    if (!HOSTS.includes(host)) throw new UsageError(`no hooks for host ${host}`);
    const own = hookOwner(ctx);
    const settings = { hooks: entryHookSettings(own.home) };
    // On standard error: what is printed is to be pasted as it is.
    const note = entryNote(own.home);
    if (note !== null) ctx.stderr.write(`batolin: warning: ${note}\n`);
    ctx.emit(settings, () => JSON.stringify(settings, null, 2));
    return EXIT.ok;
  },
};

/** A warning when the fixed entry the hooks run is not there yet, or null. */
export function entryNote(home: string): string | null {
  return readHookEntry(home) === null
    ? `there is no hook entry ${hookEntryPath(home)} yet, so these hooks cannot run: run batolin start`
    : null;
}

/** What `hook install` or `hook uninstall` did with one configuration directory (4.13). */
export interface DirResult {
  config_dir: string;
  settings: string;
  result: "added" | "replaced" | "removed" | "unchanged" | "skipped" | "failed" | "declined";
  message: string;
  /** The copy of the file as it was, or null (nothing written, or no file before). */
  backup: string | null;
  /**
   * batolin's skill in this directory (4.13): install added, updated, unchanged, occupied,
   * skipped or failed; uninstall removed, unchanged, kept or failed.
   */
  skill: string;
  /**
   * `Bash(batolin:*)` in its permissions.allow (4.13 "放行 batolin 的命令"): install added or
   * unchanged (there already); uninstall removed or kept (there, and not known to be batolin's);
   * failed; null when it was not asked for, or there is none.
   */
  allowed: "added" | "unchanged" | "removed" | "kept" | "failed" | null;
}

/** What allowing batolin's commands means (4.13), for the person to read before choosing it. */
export const ALLOW_MEANS =
  "every session of the account can then run any batolin command without asking, also to send messages to other seats and wait for them, and so set other seats to work, and to declare new seats; batolin's own rules and usage limits still apply";

/** not_allowed for a session that asks for it: it does not widen its own permissions (4.13). */
export function refuseAllow(what: string): RequestError {
  return new RequestError({
    code: "not_allowed",
    message: `${what} --allow-batolin is for operators: a session does not widen its own permissions; the person runs it in a terminal`,
  });
}

/** Whether the settings of `dir` allow batolin's commands now. */
export function allowsBatolin(dir: string): boolean {
  try {
    return hasAllowRule(readFileSync(join(dir, "settings.json"), "utf8"));
  } catch {
    return false;
  }
}

/** One directory's plan: its result so far, and what to write when it is to be written. */
export interface DirPlan {
  out: DirResult;
  changes: string[];
  write: { original: string | null; mode: number; text: string } | null;
  /** Whether `write` changes the hooks, and not only the permission. */
  hooks?: boolean;
  /** The directory (taking out), or the permission in its settings, is not there. */
  gone?: boolean;
  /** The skill's plan (4.13), carried out after the hooks. */
  skill: SkillPlan<string> | null;
  /** What to do by hand when the file turned into a link meanwhile (the hooks' by default). */
  byHand?: string;
}

/**
 * The configuration directory of this command's own environment: CLAUDE_CONFIG_DIR, else
 * ~/.claude (`given` first, when there is one); never the process's environment (run in-process,
 * as tests do, a command without HOME has none), so null when it names none.
 */
export function configDir(ctx: CommandContext, given: string | undefined): string | null {
  if (given !== undefined) return resolve(given);
  return accountDir(ctx, ctx.env["CLAUDE_CONFIG_DIR"]);
}

/** An account's configuration directory: CLAUDE_CONFIG_DIR, else ~/.claude; null without HOME. */
function accountDir(ctx: CommandContext, dir: string | undefined): string | null {
  if (dir !== undefined && dir !== "") return resolve(dir);
  const home = ctx.env["HOME"];
  return home !== undefined && home !== "" ? join(home, ".claude") : null;
}

type Account = { host: string; env: Record<string, string> };

/** local.status's configured_accounts (4.14): undefined from an older local process. */
export type ConfiguredAccounts = Account[] | null | undefined;

/** The configuration directories of the Claude Code accounts (none listed: the default one). */
function accountDirs(ctx: CommandContext, accounts: readonly Account[]): (string | null)[] {
  const mine = accounts.filter((a) => a.host === "claude-code");
  return (mine.length > 0 ? mine : [{ env: {} as Record<string, string> }]).map((a) =>
    accountDir(ctx, a.env["CLAUDE_CONFIG_DIR"]),
  );
}

/**
 * The configuration directories batolin's hooks go into by default (4.13 `hook install`), each
 * once by its real path: this command's own, then the accounts the adopted config.json has
 * batolin look for Claude Code sessions in (adapters.claude-code env, then scan; not written,
 * ~/.claude). Accounts only in a declared seat's start.env are not among them: those instances
 * get their hooks from the adapter (4.11). Without the accounts, only the first, and `note` says
 * why (`why`, when the caller knows it).
 */
export function hookDirs(
  ctx: CommandContext,
  accounts: ConfiguredAccounts,
  why?: string,
): { dirs: string[]; note: string | null } {
  const found: (string | null)[] = [configDir(ctx, undefined)];
  let note: string | null = null;
  if (accounts === undefined) {
    note = `${why ?? "the local process is older than this command and does not say which accounts config.json lists"}: only this command's own configuration directory`;
  } else if (accounts === null) {
    note =
      "config.json is not adopted (batolin rules check says why): only this command's own configuration directory";
  } else {
    found.push(...accountDirs(ctx, accounts));
  }
  return { dirs: distinct(found.filter((d): d is string => d !== null)), note };
}

/**
 * The accounts of this data directory's config.json, read directly, not through the local
 * process (4.13 `uninstall` step 1); why not, when it cannot be read.
 */
function configFileAccounts(home: string): { accounts: Account[] } | { why: string } {
  let text: string | null;
  try {
    text = readOwnFile(join(home, "config.json"));
  } catch (e) {
    return { why: `config.json cannot be read (${(e as Error).message})` };
  }
  if (text === null) return { accounts: [] };
  const v = validateConfig(text);
  if (v.config === null) return { why: "config.json is not valid (batolin rules check says why)" };
  return {
    accounts: [...v.config.adapters.entries()].flatMap(([host, s]) => [
      { host, env: s.env },
      ...s.scan.map((env) => ({ host, env })),
    ]),
  };
}

/** Each directory once, by its real path (as given when it is not there); the first kept. */
export function distinct(dirs: string[]): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const dir of dirs) {
    let key = dir;
    try {
      // The real path as the file system spells it: on macOS a path may be given in another
      // case and still name the same directory.
      key = realpathSync.native(dir);
    } catch {
      // Not there: compared as given.
    }
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(dir);
  }
  return kept;
}

/** `2026-12-07T15:05:05.123Z` as `20261207T150505Z`. */
function stamp(now: Date): string {
  return now
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll(/[-:]/g, "");
}

/** Copies `file` to a new name beside it; returns that name. */
/**
 * The name the copy of `file` is to take: the first free one, known before anything is written
 * so the setup record names it (4.13). writeDir copies to exactly it.
 */
export function backupName(file: string, now: Date): string {
  const base = `${file}.batolin-backup-${stamp(now)}`;
  for (let n = 1; n <= 100; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    try {
      lstatSync(name);
    } catch {
      return name;
    }
  }
  throw new Error(`no free name for a copy of ${file}`);
}

/** Copies `file` to `name`, which must not exist (EEXIST: someone took it meanwhile). */
function backUp(file: string, name: string): string {
  copyFileSync(file, name, constants.COPYFILE_EXCL);
  return name;
}

/**
 * Asks on the terminal: true for y or yes, and for an empty line when `byDefault`. Anything
 * else, Ctrl-C, or the end of input before a line ends is a no.
 */
export async function confirm(
  ctx: CommandContext,
  question: string,
  byDefault = true,
): Promise<boolean> {
  ctx.stderr.write(`${question} ${byDefault ? "[Y/n]" : "[y/N]"} `);
  const line = await new Promise<string | null>((done) => {
    let text = "";
    const finish = (answer: string | null) => {
      ctx.stdin.off("data", onData);
      ctx.stdin.off("end", onEnd);
      ctx.signal.removeEventListener("abort", onAbort);
      ctx.stdin.pause();
      done(answer);
    };
    const onData = (chunk: Buffer | string) => {
      text += String(chunk);
      const end = text.indexOf("\n");
      if (end >= 0) finish(text.slice(0, end));
    };
    const onEnd = () => finish(null);
    const onAbort = () => finish(null);
    if (ctx.signal.aborted) return done(null);
    ctx.stdin.on("data", onData);
    ctx.stdin.on("end", onEnd);
    ctx.signal.addEventListener("abort", onAbort);
    // Paused by the question before this one, if there was one: listening alone does not resume.
    ctx.stdin.resume();
  });
  if (line === null) return false;
  return line.trim() === "" ? byDefault : /^\s*y(es)?\s*$/i.test(line);
}

type Mode = "install" | "uninstall";

/**
 * What one directory gets, read now; nothing is written here. `allow`: installing, whether
 * batolin's commands are to be allowed; taking out, whether batolin recorded that it did.
 */
function planDir(dir: string, mode: Mode, own: HookOwner, allow: boolean): DirPlan {
  const file = join(dir, "settings.json");
  const out: DirResult = {
    config_dir: dir,
    settings: file,
    result: "failed",
    message: "",
    backup: null,
    skill: mode === "install" ? "skipped" : "unchanged",
    allowed: null,
  };
  const plan: DirPlan = { out, changes: [], write: null, hooks: false, skill: null };
  const end = (result: DirResult["result"], message: string): DirPlan => {
    out.result = result;
    out.message = message;
    return plan;
  };
  try {
    if (!statSync(dir).isDirectory()) return end("failed", `${dir} is not a directory`);
  } catch {
    // Taking out: no directory, no hooks in it (4.13 hook uninstall's unchanged, "本来就没有").
    plan.gone = true;
    return mode === "install"
      ? end(
          "skipped",
          `there is no directory ${dir}: open Claude Code once with this account first`,
        )
      : end("unchanged", `there is no directory ${dir}: no hooks to take out`);
  }
  let original: string | null = null;
  let fileMode = 0o600;
  try {
    const st = lstatSync(file);
    if (st.isSymbolicLink()) {
      return end(
        "skipped",
        mode === "install"
          ? "it is a symbolic link; replacing it would break the link. Add the hooks yourself: `batolin hook print`"
          : "it is a symbolic link; replacing it would break the link. Take batolin's hooks out yourself",
      );
    }
    if (!st.isFile()) return end("failed", "it is not a regular file");
    fileMode = st.mode & 0o777;
    original = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      return end("failed", `it cannot be read: ${(e as Error).message}`);
    }
  }
  let planned: HookPlan;
  let rule: HookPlan = { text: null, changes: [] };
  try {
    planned =
      mode === "install" ? planHookInstall(original, own) : planHookUninstall(original, own);
    if (allow) {
      const base = planned.text ?? original;
      rule = mode === "install" ? planAllowAdd(base) : planAllowRemove(base);
    }
  } catch (e) {
    if (e instanceof SettingsShapeError) {
      return end(
        "failed",
        mode === "install"
          ? `${e.message}; fix it, or add the hooks yourself: \`batolin hook print\``
          : `${e.message}; fix it, or take batolin's hooks out yourself`,
      );
    }
    throw e;
  }
  if (mode === "install") {
    if (allow) out.allowed = rule.text === null ? "unchanged" : "added";
    else plan.gone = !hasAllowRule(original);
  } else if (rule.text !== null) out.allowed = "removed";
  else if (hasAllowRule(original)) out.allowed = "kept";
  else plan.gone = true;
  plan.changes = [...planned.changes, ...rule.changes];
  const text = rule.text ?? planned.text;
  if (text !== null) plan.write = { original, mode: fileMode, text };
  plan.hooks = planned.text !== null;
  if (planned.text === null) {
    return end(
      "unchanged",
      mode === "install"
        ? "batolin's hooks are already there"
        : "there are no hooks of this data directory",
    );
  }
  if (mode === "uninstall") return end("removed", "batolin's hooks taken out");
  const replacing = planned.changes.some((c) => c.startsWith("replace "));
  return end(
    replacing ? "replaced" : "added",
    original === null ? "created with batolin's hooks" : "batolin's hooks written",
  );
}

/** Run in tests between the checks and the write (a directory switched to a link meanwhile). */
export const writeDirForTests: { beforeWrite?: (dir: string) => void } = {};

/**
 * Writes one planned directory: a temporary file renamed over the settings file, after checking
 * the file is as it was read (the host may have written it meanwhile: nothing of that is
 * overwritten) and is still not a symbolic link, and keeping a copy of it. A failure is this
 * directory's alone.
 */
export function writeDir(plan: DirPlan, backup: string | null): void {
  const { out } = plan;
  writeDirForTests.beforeWrite?.(out.config_dir);
  const w = plan.write as NonNullable<DirPlan["write"]>;
  const temp = join(out.config_dir, `.settings.json.batolin-${process.pid}.tmp`);
  try {
    rmSync(temp, { force: true });
    const fd = openSync(
      temp,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      w.mode,
    );
    try {
      writeSync(fd, w.text);
      // The file's own permissions (the umask would narrow what open gave).
      fchmodSync(fd, w.mode);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    let now: string | null = null;
    try {
      now = readFileSync(out.settings, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (now !== w.original) {
      rmSync(temp, { force: true });
      out.result = "failed";
      out.message = "it changed while this ran; run it again";
      return;
    }
    // Nor is a symbolic link put there meanwhile replaced (the read above followed it).
    let link = false;
    try {
      link = lstatSync(out.settings).isSymbolicLink();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (link) {
      rmSync(temp, { force: true });
      out.result = "failed";
      out.message = `it became a symbolic link while this ran; replacing it would break the link. ${plan.byHand ?? "Add the hooks yourself: `batolin hook print`"}`;
      return;
    }
    // The directory still the one checked: none of its parts replaced by a link meanwhile (a
    // session's checks were on this real path, 4.13).
    let real: string | null = null;
    try {
      real = realpathSync.native(out.config_dir);
    } catch {
      // Gone.
    }
    if (real !== out.config_dir) {
      rmSync(temp, { force: true });
      out.result = "failed";
      out.message = "the directory changed while this ran; run it again";
      return;
    }
    if (w.original !== null && backup !== null) out.backup = backUp(out.settings, backup);
    renameSync(temp, out.settings);
  } catch (e) {
    rmSync(temp, { force: true });
    out.result = "failed";
    out.message = `it could not be written: ${(e as Error).message}`;
  }
}

/** The skill's line in a directory's text result, or null when there is nothing to say. */
function skillLine(r: DirResult): string | null {
  if (r.skill === "unchanged" || (r.skill === "skipped" && r.result === "skipped")) return null;
  return `  batolin's skill: ${r.skill}`;
}

/** The permission's line in a directory's text result, or null when there is nothing to say. */
function allowLine(r: DirResult): string | null {
  const said = {
    added: "allowed without asking",
    unchanged: "allowed already",
    removed: "no longer allowed without asking",
    kept: null,
    failed: "not changed",
  };
  const text = r.allowed === null ? null : said[r.allowed];
  return text === null ? null : `  batolin's commands: ${text}`;
}

/** Whether `dir` is a directory (following links: an account directory may be one). */
export function isDirectory(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/** `dir`'s real path, or `dir` itself when it has none (not there). */
export function realOrSame(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch {
    return dir;
  }
}

/** The default directories of `hook uninstall`: config.json read directly (4.13 step 1). */
export function uninstallDirs(
  ctx: CommandContext,
  home: string,
): { dirs: string[]; note: string | null } {
  const read = configFileAccounts(home);
  if ("why" in read) return hookDirs(ctx, undefined, read.why);
  const dirs = [configDir(ctx, undefined), ...accountDirs(ctx, read.accounts)];
  return { dirs: distinct(dirs.filter((d): d is string => d !== null)), note: null };
}

/**
 * The command a setup record names: the one run, or the one that ran this as its step (start,
 * account add, account rm pass `setup-command`, which is no option of these commands).
 */
export function setupCommandOf(values: Record<string, unknown>, own: string): string {
  const c = values["setup-command"];
  return typeof c === "string" ? c : own;
}

/** `hook install` and `hook uninstall`: the same steps, the opposite change (4.13). */
async function runHooks(
  ctx: CommandContext,
  mode: Mode,
  values: Record<string, unknown>,
): Promise<number> {
  const name = `hook ${mode}`;
  // Sessions too (4.13 "接入命令"): as if not in a terminal, so --yes; the local process
  // started, since every change is recorded first; nothing is done when it cannot be reached.
  // Told before anything is started when this environment is a session's.
  const needsYes = () => new UsageError(`${name} needs --yes when a session runs it`);
  const allowGiven = values["allow-batolin"] === true;
  const checkSession = () => {
    if (allowGiven) throw refuseAllow(name);
    if (values["yes"] !== true) throw needsYes();
  };
  if (await isSession(ctx, null)) checkSession();
  const { client, session } = await setupConnection(ctx);
  if (session) checkSession();
  const recorder = new SetupRecorder(ctx, client, session, setupCommandOf(values, name));
  const own = hookOwner(ctx);
  if (mode === "install") {
    const note = entryNote(own.home);
    if (note !== null) ctx.stderr.write(`batolin: warning: ${note}\n`);
  }

  // The directories: those given (and only those), else every account batolin looks in.
  const given = (values["config-dir"] as string[] | undefined) ?? [];
  let dirs: string[];
  if (given.length > 0) {
    // By real path from here on: the checks below and the writes are on the same directories.
    dirs = distinct(given.map((d) => realOrSame(resolve(d))));
    // A session installing into directories it names: account directories only, never in a
    // version-controlled working tree (4.13); taking out is not checked (the directory may be
    // gone). start's own accounts (found, not named by the session) are not checked either.
    if (session && mode === "install" && values["setup-found"] !== true) {
      for (const d of dirs) refuseSessionDir(d, name);
    }
  } else {
    let found: { dirs: string[]; note: string | null };
    if (mode === "install") {
      // The accounts of the config.json the local process adopted (4.14 configured_accounts).
      const local =
        client === null
          ? null
          : ((await client.request("local.status")) as {
              configured_accounts?: ConfiguredAccounts;
            });
      found =
        local === null
          ? hookDirs(
              ctx,
              undefined,
              "the local process is not running (batolin start installs into every account)",
            )
          : hookDirs(ctx, local.configured_accounts);
    } else {
      found = uninstallDirs(ctx, own.home);
    }
    if (found.note !== null) ctx.stderr.write(`batolin: warning: ${found.note}\n`);
    dirs = found.dirs;
    if (dirs.length === 0) {
      throw new UsageError("HOME is not set: give the configuration directory with --config-dir");
    }
  }

  // Each directory by its real path: what is checked is what is written to (a link switched
  // meanwhile changes neither), and writeDir checks again just before it replaces the file.
  const recorded = readAllowed(own.home);
  const allowedFile = join(own.home, ALLOWED_FILE);
  const interactive = (ctx.stdin as { isTTY?: boolean }).isTTY === true;
  const plans: DirPlan[] = [];
  for (const d of distinct(dirs.map(realOrSame))) {
    if (mode === "uninstall") {
      plans.push(planDir(d, mode, own, "dirs" in recorded && recorded.dirs.has(d)));
      continue;
    }
    let allow = allowGiven;
    // Offered by hook install itself, in a terminal; start has it in its list, account add not.
    const offered =
      !allow &&
      interactive &&
      !session &&
      !ctx.json &&
      values["yes"] !== true &&
      values["setup-command"] === undefined &&
      isDirectory(d) &&
      !allowsBatolin(d);
    if (offered) {
      ctx.stderr.write(`Allow batolin's commands in ${seen(d)} too? ${ALLOW_MEANS}.\n`);
      allow = await confirm(ctx, "Allow them?", false);
    }
    // Not added when it could not be recorded: nothing would take it out again.
    if (allow && "why" in recorded && !allowsBatolin(d)) {
      const plan = planDir(d, mode, own, false);
      plan.out.allowed = "failed";
      plans.push(plan);
      ctx.stderr.write(
        `batolin: warning: batolin's commands are not allowed in ${seen(d)}: ${allowedFile} cannot be read (${recorded.why}), so it could not be recorded: fix it, or delete it if it records nothing you need\n`,
      );
      continue;
    }
    plans.push(planDir(d, mode, own, allow));
  }
  if (mode === "uninstall" && "why" in recorded) {
    for (const p of plans.filter((x) => x.out.allowed === "kept")) {
      ctx.stderr.write(
        `batolin: warning: ${ALLOW_RULE} stays in permissions.allow of ${seen(p.out.settings)}: ${allowedFile} cannot be read (${recorded.why}), so whether batolin put it there is not known: take it out yourself if you do not want it\n`,
      );
    }
  }
  // batolin's skill in each directory there (4.13 "会话怎么知道 batolin"), by this data
  // directory's identifier: made when installing, only read when taking out.
  let dataId: string | null = null;
  let idProblem: string | null = null;
  try {
    dataId = mode === "install" ? dataDirId(own.home) : existingDataDirId(own.home);
  } catch (e) {
    idProblem = (e as Error).message;
  }
  for (const p of plans) {
    if (!isDirectory(p.out.config_dir)) continue;
    if (idProblem !== null) {
      p.out.skill = "failed";
      continue;
    }
    p.skill =
      mode === "install"
        ? planSkillInstall(p.out.config_dir, HOST, VERSION, dataId as string)
        : planSkillRemove(p.out.config_dir, HOST, dataId);
    p.out.skill = p.skill.result;
  }

  const out = (text: string) => {
    if (!ctx.json) ctx.stdout.write(`${seen(text)}\n`);
  };
  const toWrite = plans.filter((p) => p.write !== null || p.skill?.change != null);
  // The directories something was to be written in: only theirs get a result line after the
  // writing; the others' line above (nothing to write, skip, cannot) is said once.
  const planned = new Set(toWrite.map((p) => p.out));
  for (const p of plans) {
    const nothing =
      mode === "install"
        ? "already installed, nothing to write"
        : "no hooks of this data directory, nothing to write";
    const what =
      p.write === null
        ? p.out.result === "unchanged"
          ? nothing
          : `${p.out.result === "skipped" ? "skip" : "cannot"}: ${p.out.message}`
        : p.write.original === null
          ? "create"
          : "change";
    out(`${p.out.settings}: ${what}`);
    if (p.write !== null) for (const c of p.changes) out(`  ${c}`);
    if (p.skill?.change != null) {
      out(
        `${p.skill.file}: ${mode === "install" ? "write batolin's skill" : "remove batolin's skill"}`,
      );
    }
  }

  if (toWrite.length > 0 && values["yes"] !== true) {
    if (!interactive) throw new UsageError(`${name} needs --yes when not run in a terminal`);
    // What is asked names both: the hooks in the settings files, and batolin's skill.
    const hooks = toWrite.filter((p) => p.hooks === true).length;
    const rules = toWrite.filter((p) => ["added", "removed"].includes(p.out.allowed ?? "")).length;
    const skills = toWrite.filter((p) => p.skill?.change != null).length;
    const what = [
      ...(hooks === 0 ? [] : [hooks === 1 ? "the hooks (1 file)" : `the hooks (${hooks} files)`]),
      ...(skills === 0
        ? []
        : [skills === 1 ? "batolin's skill (1 file)" : `batolin's skill (${skills} files)`]),
      ...(rules === 0
        ? []
        : [`the permission for batolin's commands (${rules} file${rules === 1 ? "" : "s"})`]),
    ].join(" and ");
    const question = mode === "install" ? `Write ${what}?` : `Take out ${what}?`;
    if (!(await confirm(ctx, question))) {
      for (const p of toWrite) {
        // A directory whose hooks needed nothing keeps its result (unchanged); only one that
        // was to be written is declined.
        if (p.write !== null) {
          p.write = null;
          p.out.result = "declined";
          p.out.message = "nothing written: you said no";
          if (p.out.allowed !== "unchanged") p.out.allowed = null;
        }
        if (p.skill !== null && p.skill.change !== null) {
          p.skill.change = null;
          p.out.skill = mode === "install" ? "skipped" : "unchanged";
        }
      }
    }
  }
  /** Records that batolin allowed its commands in this directory, or forgets it; or says why not. */
  const remember = async (p: DirPlan, allowed: boolean): Promise<boolean> => {
    await recorder.before([allowedFile]);
    try {
      recordAllowed(own.home, p.out.config_dir, allowed);
      recorder.changed(allowedFile);
      return true;
    } catch (e) {
      const why = (e as Error).message;
      await recorder.failed([allowedFile], why);
      ctx.stderr.write(
        allowed
          ? `batolin: warning: ${allowedFile} could not be written (${why})\n`
          : `batolin: warning: ${allowedFile} still names ${seen(p.out.config_dir)} (${why})\n`,
      );
      return false;
    }
  };
  for (const p of plans) {
    if (p.write === null) continue;
    // Recorded first, the copy of the file as it was included; a session's change that cannot
    // be recorded is not made (4.13).
    const backup = p.write.original === null ? null : backupName(p.out.settings, new Date());
    // The record of the permission goes first (allowed.json): an entry nobody recorded, left by a
    // run cut short, would never be taken out; a record without one is only forgotten.
    if (p.out.allowed === "added" && !(await remember(p, true))) {
      p.write = null;
      p.out.result = "failed";
      p.out.message = "nothing written: the permission could not be recorded first";
      p.out.allowed = "failed";
      continue;
    }
    await recorder.before(backup === null ? [p.out.settings] : [p.out.settings, backup]);
    writeDir(p, backup);
    if (p.out.result === "failed") {
      if (p.out.allowed === "added") await remember(p, false);
      if (p.out.allowed !== null) p.out.allowed = "failed";
      await recorder.failed([p.out.settings], p.out.message);
    } else recorder.changed(p.out.settings);
  }
  // Forgotten once it is out of the settings; so is a record whose settings have no such entry
  // (a run cut short, one the person took out, a directory gone).
  for (const p of plans) {
    const there = "dirs" in recorded && recorded.dirs.has(p.out.config_dir);
    if (there && (p.out.allowed === "removed" || p.gone === true)) await remember(p, false);
  }
  // The skills, each on its own after the hooks; recorded first like any change (4.13).
  for (const p of plans) {
    const skill = p.skill;
    if (skill === null || skill.change === null || skill.file === null) continue;
    // A directory whose hooks failed now (changed meanwhile, replaced by a link) gets nothing
    // more: its skill is not written either.
    if (p.out.result === "failed") {
      skill.change = null;
      p.out.skill = mode === "install" ? "skipped" : "unchanged";
      continue;
    }
    await recorder.before([skill.file]);
    applySkill(skill, p.out.config_dir);
    p.out.skill = skill.result;
    if (skill.result === "failed") await recorder.failed([skill.file], skill.message);
    else recorder.changed(skill.file);
  }

  const results = plans.map((p) => p.out);
  ctx.emit(results, () =>
    results
      .filter((r) => planned.has(r) || skillLine(r) !== null || allowLine(r) !== null)
      .map((r) =>
        [
          seen(`${r.settings}: ${r.result}: ${r.message}`),
          ...(r.backup === null ? [] : [seen(`  the file as it was: ${r.backup}`)]),
          ...(skillLine(r) === null ? [] : [skillLine(r) as string]),
          ...(allowLine(r) === null ? [] : [allowLine(r) as string]),
        ].join("\n"),
      )
      .join("\n"),
  );
  // A skill occupied or skipped is said and left for doctor; one that failed fails, as a hook.
  return results.some(
    (r) =>
      r.result === "failed" ||
      r.result === "skipped" ||
      r.skill === "failed" ||
      r.allowed === "failed",
  )
    ? EXIT.error
    : EXIT.ok;
}

export const hookInstall: Command = {
  name: "hook install",
  summary: "add batolin's hooks to your Claude Code settings, for sessions you open yourself",
  usage: "batolin hook install [--config-dir <directory>]... [--allow-batolin] [--yes]",
  options: {
    "config-dir": { type: "string", multiple: true },
    "allow-batolin": { type: "boolean" },
    yes: { type: "boolean" },
  },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    return runHooks(ctx, "install", values);
  },
};

export const hookUninstall: Command = {
  name: "hook uninstall",
  summary: "take this data directory's hooks out of your Claude Code settings",
  usage: "batolin hook uninstall [--config-dir <directory>]... [--yes]",
  options: { "config-dir": { type: "string", multiple: true }, yes: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    return runHooks(ctx, "uninstall", values);
  },
};
