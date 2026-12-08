// `batolin hook print` and `batolin hook install` (4.13 `batolin hook`): batolin's hooks for the
// sessions a person opens themselves (batolin's own instances get theirs from the adapter). The
// hooks are the instances' (launch.ts hookSettings, hook/command.ts), with one difference (4.13
// as of !268): they run the batolin entry installed on PATH (`pnpm cli:install`'s, which stays
// when Node.js is upgraded), by its absolute path there, not this Node.js and this checkout's
// file; with BATOLIN_HOME set before it when the data directory is not the default one (a
// background session's environment is its host's resident process's, which may lack it).
// Without a batolin on PATH both refuse: a hook bound to one Node.js version stops working
// unnoticed when that version goes (a hook fails silently).
//
// `hook install` writes them into the host's user settings files, the one change batolin makes
// to a person's settings, and only when asked (4.11). By default into every account batolin looks
// for sessions in (the command's own configuration directory, and config.json's
// adapters.claude-code env and scan), or into the --config-dir ones given: it shows what each
// file gets first and asks once (or needs --yes outside a terminal). Each file on its own: a copy
// kept beside it, a temporary file renamed over, everything else in it kept, a failure leaving
// the others be. Operators only.

import {
  accessSync,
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
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { hookCommand } from "../../adapters/claude-code/hook/command.ts";
import { hookSettings } from "../../adapters/claude-code/launch.ts";
import { planHookInstall, SettingsShapeError } from "../../adapters/claude-code/user-settings.ts";
import { RequestError } from "../../client.ts";
import { resolveHome } from "../../home.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";

/**
 * The batolin entry on `path` (a PATH value): the first executable file named batolin in one of
 * its absolute directories, or null. Its directory is resolved to its real path (4.13 as of !286:
 * some Node.js version managers put a directory of one shell's own on PATH, gone with that
 * shell); the file itself is not followed if it is a link: it is the entry.
 */
export function entryOnPath(path: string): string | null {
  for (const dir of path.split(delimiter)) {
    if (dir === "" || !isAbsolute(dir)) continue;
    const candidate = join(dir, "batolin");
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return join(realpathSync(dir), "batolin");
    } catch {
      // Not there, or not executable.
    }
  }
  return null;
}

/**
 * Whether `entryDir` (a real path) is inside the installation of the Node.js whose executable's
 * real path is `nodeReal`, version `version`: that installation's root (two levels above the
 * executable, as `<root>/bin/node`) holds the version in its path, as the version managers' do
 * (fnm's `…/node-versions/v26.1.0/installation`, nvm's `…/versions/node/v26.1.0`). A system or
 * Homebrew Node.js has no version in its root, or keeps its packages' commands elsewhere
 * (`/usr/local/bin`, `/opt/homebrew/bin`): no hint for those.
 */
export function inNodeVersionDir(entryDir: string, nodeReal: string, version: string): boolean {
  const root = dirname(dirname(nodeReal));
  if (!root.includes(version)) return false;
  return entryDir === root || entryDir.startsWith(`${root}${sep}`);
}

/** The Node.js the hint is about (tests set another). */
export const hookSetupTestHooks: { node: { path: string; version: string } | null } = {
  node: null,
};

/** The hint when the entry goes with this Node.js version (4.13 as of !286), or null. */
function nodeBoundHint(entry: string): string | null {
  let node = hookSetupTestHooks.node;
  if (node === null) {
    try {
      node = { path: realpathSync(process.execPath), version: process.versions.node };
    } catch {
      return null;
    }
  }
  if (!inNodeVersionDir(dirname(entry), node.path, node.version)) return null;
  // A global npm install under a version manager (fnm, nvm) is such an entry by nature: its
  // commands live in that Node.js version's own directory (decision record 0017).
  return `${entry} is inside the installation of Node.js ${node.version}: the hooks stop working when that version goes. A global npm install goes with the Node.js version under a version manager (fnm, nvm): after changing Node.js, install batolin again and run batolin hook install again; or install batolin where it stays (pnpm cli:install from a checkout puts it in ~/.local/bin)`;
}

/** Why there are no hooks to give: no batolin entry on PATH. */
const NO_ENTRY =
  "there is no batolin on PATH: install it with npm install --global @fluxvita/batolin@next (or, from a checkout, pnpm install && pnpm cli:install), or put its directory on PATH";

/**
 * The hook program's argv (the entry, then `hook claude-code`) and the assignments before it:
 * BATOLIN_HOME when this command's data directory is not the default one. Null without an entry.
 */
function batolinHook(
  ctx: CommandContext,
): { argv: string[]; env: Record<string, string>; hint: string | null } | null {
  const entry = entryOnPath(ctx.env["PATH"] ?? "");
  if (entry === null) return null;
  const home = resolveHome(ctx.env);
  const env = home === resolveHome({}) ? {} : { BATOLIN_HOME: home };
  return { argv: hookCommand([entry]), env, hint: nodeBoundHint(entry) };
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
    const hook = batolinHook(ctx);
    if (hook === null) throw new RequestError({ code: "not_found", message: NO_ENTRY });
    const settings = { hooks: hookSettings(hook.argv, undefined, hook.env) };
    // On standard error: what is printed is to be pasted as it is.
    if (hook.hint !== null) ctx.stderr.write(`batolin: warning: ${hook.hint}\n`);
    ctx.emit(settings, () => JSON.stringify(settings, null, 2));
    return EXIT.ok;
  },
};

/** What `hook install` did with one configuration directory (4.13). */
interface DirResult {
  config_dir: string;
  settings: string;
  result: "added" | "replaced" | "unchanged" | "skipped" | "failed" | "declined";
  message: string;
  /** The copy of the file as it was, or null (nothing written, or no file before). */
  backup: string | null;
}

/** One directory's plan: its result so far, and what to write when it is to be written. */
interface DirPlan {
  out: DirResult;
  changes: string[];
  write: { original: string | null; mode: number; text: string } | null;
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

/** local.status's configured_accounts (4.14): undefined from an older local process. */
export type ConfiguredAccounts = { host: string; env: Record<string, string> }[] | null | undefined;

/**
 * The configuration directories batolin's hooks go into by default (4.13 `hook install`), each
 * once by its real path: this command's own, then the accounts the adopted config.json has
 * batolin look for Claude Code sessions in (adapters.claude-code env, then scan; not written,
 * ~/.claude). Accounts only in a declared seat's start.env are not among them: those instances
 * get their hooks from the adapter (4.11). Without an adopted config.json, only the first, and
 * `note` says why.
 */
export function hookDirs(
  ctx: CommandContext,
  accounts: ConfiguredAccounts,
): { dirs: string[]; note: string | null } {
  const found: (string | null)[] = [configDir(ctx, undefined)];
  let note: string | null = null;
  if (accounts === undefined) {
    note =
      "the local process is older than this command and does not say which accounts config.json lists: only this command's own configuration directory (run batolin local stop, then again)";
  } else if (accounts === null) {
    note =
      "config.json is not adopted (batolin rules check says why): only this command's own configuration directory";
  } else {
    const mine = accounts.filter((a) => a.host === "claude-code");
    for (const a of mine.length > 0 ? mine : [{ env: {} as Record<string, string> }]) {
      found.push(accountDir(ctx, a.env["CLAUDE_CONFIG_DIR"]));
    }
  }
  return { dirs: distinct(found.filter((d): d is string => d !== null)), note };
}

/** Each directory once, by its real path (as given when it is not there); the first kept. */
function distinct(dirs: string[]): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const dir of dirs) {
    let key = dir;
    try {
      key = realpathSync(dir);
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
function backUp(file: string, now: Date): string {
  const base = `${file}.batolin-backup-${stamp(now)}`;
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    try {
      copyFileSync(file, name, constants.COPYFILE_EXCL);
      return name;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST" || n >= 100) throw e;
    }
  }
}

/**
 * Asks on the terminal, yes by default: true for an empty line, y or yes. Anything else, Ctrl-C,
 * or the end of input before a line ends is a no.
 */
async function confirm(ctx: CommandContext, question: string): Promise<boolean> {
  ctx.stderr.write(`${question} [Y/n] `);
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
  });
  return line !== null && /^\s*(y(es)?)?\s*$/i.test(line);
}

/** What one directory gets, read now; nothing is written here. */
function planDir(dir: string, hook: { argv: string[]; env: Record<string, string> }): DirPlan {
  const file = join(dir, "settings.json");
  const out: DirResult = {
    config_dir: dir,
    settings: file,
    result: "failed",
    message: "",
    backup: null,
  };
  const plan: DirPlan = { out, changes: [], write: null };
  const end = (result: DirResult["result"], message: string): DirPlan => {
    out.result = result;
    out.message = message;
    return plan;
  };
  try {
    if (!statSync(dir).isDirectory()) return end("failed", `${dir} is not a directory`);
  } catch {
    return end(
      "skipped",
      `there is no directory ${dir}: open Claude Code once with this account first`,
    );
  }
  let original: string | null = null;
  let mode = 0o600;
  try {
    const st = lstatSync(file);
    if (st.isSymbolicLink()) {
      return end(
        "skipped",
        "it is a symbolic link; replacing it would break the link. Add the hooks yourself: `batolin hook print`",
      );
    }
    if (!st.isFile()) return end("failed", "it is not a regular file");
    mode = st.mode & 0o777;
    original = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      return end("failed", `it cannot be read: ${(e as Error).message}`);
    }
  }
  let planned: ReturnType<typeof planHookInstall>;
  try {
    planned = planHookInstall(original, hook.argv, hook.env);
  } catch (e) {
    if (e instanceof SettingsShapeError) {
      return end(
        "failed",
        `${e.message}; fix it, or add the hooks yourself: \`batolin hook print\``,
      );
    }
    throw e;
  }
  plan.changes = planned.changes;
  if (planned.text === null) return end("unchanged", "batolin's hooks are already there");
  plan.write = { original, mode, text: planned.text };
  const replacing = planned.changes.some((c) => c.startsWith("replace "));
  return end(
    replacing ? "replaced" : "added",
    original === null ? "created with batolin's hooks" : "batolin's hooks written",
  );
}

/**
 * Writes one planned directory: a temporary file renamed over the settings file, after checking
 * the file is as it was read (the host may have written it meanwhile: nothing of that is
 * overwritten) and is still not a symbolic link, and keeping a copy of it. A failure is this
 * directory's alone.
 */
function writeDir(plan: DirPlan): void {
  const { out } = plan;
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
      out.message =
        "it became a symbolic link while this ran; replacing it would break the link. Add the hooks yourself: `batolin hook print`";
      return;
    }
    if (w.original !== null) out.backup = backUp(out.settings, new Date());
    renameSync(temp, out.settings);
  } catch (e) {
    rmSync(temp, { force: true });
    out.result = "failed";
    out.message = `it could not be written: ${(e as Error).message}`;
  }
}

export const hookInstall: Command = {
  name: "hook install",
  summary: "add batolin's hooks to your Claude Code settings, for sessions you open yourself",
  usage: "batolin hook install [--config-dir <directory>]... [--yes]",
  options: { "config-dir": { type: "string", multiple: true }, yes: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    // Operators only (4.13): the local process identifies the caller.
    const client = await ctx.connect();
    if (client.caller.kind !== "operator") {
      throw new RequestError({
        code: "not_allowed",
        message: "hook install is for operators, not sessions",
      });
    }
    const hook = batolinHook(ctx);
    if (hook === null) throw new RequestError({ code: "not_found", message: NO_ENTRY });
    if (hook.hint !== null) ctx.stderr.write(`batolin: warning: ${hook.hint}\n`);

    // The directories: those given (and only those), else every account batolin looks in.
    const given = (values["config-dir"] as string[] | undefined) ?? [];
    let dirs: string[];
    if (given.length > 0) {
      dirs = distinct(given.map((d) => resolve(d)));
    } else {
      const local = (await client.request("local.status")) as {
        configured_accounts?: ConfiguredAccounts;
      };
      const found = hookDirs(ctx, local.configured_accounts);
      if (found.note !== null) ctx.stderr.write(`batolin: warning: ${found.note}\n`);
      dirs = found.dirs;
      if (dirs.length === 0) {
        throw new UsageError("HOME is not set: give the configuration directory with --config-dir");
      }
    }

    const plans = dirs.map((d) => planDir(d, hook));
    const out = (text: string) => {
      if (!ctx.json) ctx.stdout.write(`${text}\n`);
    };
    const toWrite = plans.filter((p) => p.write !== null);
    for (const p of plans) {
      const what =
        p.write === null
          ? p.out.result === "unchanged"
            ? "already installed, nothing to write"
            : `${p.out.result === "skipped" ? "skip" : "cannot"}: ${p.out.message}`
          : p.write.original === null
            ? "create"
            : "change";
      out(`${p.out.settings}: ${what}`);
      if (p.write !== null) for (const c of p.changes) out(`  ${c}`);
    }

    if (toWrite.length > 0 && values["yes"] !== true) {
      const interactive = (ctx.stdin as { isTTY?: boolean }).isTTY === true;
      if (!interactive) throw new UsageError("hook install needs --yes when not run in a terminal");
      const files = toWrite.length === 1 ? "this file" : `these ${toWrite.length} files`;
      if (!(await confirm(ctx, `Write batolin's hooks into ${files}?`))) {
        for (const p of toWrite) {
          p.write = null;
          p.out.result = "declined";
          p.out.message = "nothing written: you said no";
        }
      }
    }
    for (const p of plans) if (p.write !== null) writeDir(p);

    const results = plans.map((p) => p.out);
    ctx.emit(results, () =>
      results
        .map((r) =>
          [
            `${r.settings}: ${r.result}: ${r.message}`,
            ...(r.backup === null ? [] : [`  the file as it was: ${r.backup}`]),
          ].join("\n"),
        )
        .join("\n"),
    );
    return results.some((r) => r.result === "failed" || r.result === "skipped")
      ? EXIT.error
      : EXIT.ok;
  },
};
