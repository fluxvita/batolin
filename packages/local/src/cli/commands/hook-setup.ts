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
// `hook install` writes them into the host's user settings file, the one change batolin makes to
// a person's settings, and only when asked (4.11): it shows the change first and asks (or needs
// --yes outside a terminal), keeps a copy of the file beside it, writes a temporary file and
// renames it over, and leaves everything else in the file as it was. Operators only.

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

/** What `hook install` did. */
interface InstallResult {
  settings_file: string;
  state: "installed" | "unchanged" | "declined" | "refused";
  /** The copy of the file as it was, or null (nothing written, or no file before). */
  backup: string | null;
  changes: string[];
  reason?: string;
  /** The hooks go with this Node.js version (4.13 as of !286). */
  warning?: string;
}

/**
 * The configuration directory: --config-dir, else CLAUDE_CONFIG_DIR, else ~/.claude; all from
 * this command's own environment (never the process's: run in-process, as tests do, a command
 * without HOME has none), so null when it names none.
 */
export function configDir(ctx: CommandContext, given: string | undefined): string | null {
  if (given !== undefined) return resolve(given);
  const env = ctx.env["CLAUDE_CONFIG_DIR"];
  if (env !== undefined && env !== "") return resolve(env);
  const home = ctx.env["HOME"];
  return home !== undefined && home !== "" ? join(home, ".claude") : null;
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

/** Asks on the terminal; true for y or yes. Ctrl-C or the end of input is a no. */
async function confirm(ctx: CommandContext, question: string): Promise<boolean> {
  ctx.stderr.write(`${question} [y/N] `);
  const line = await new Promise<string>((done) => {
    let text = "";
    const finish = () => {
      ctx.stdin.off("data", onData);
      ctx.stdin.off("end", finish);
      ctx.signal.removeEventListener("abort", onAbort);
      ctx.stdin.pause();
      done(text);
    };
    const onData = (chunk: Buffer | string) => {
      text += String(chunk);
      if (text.includes("\n")) finish();
    };
    const onAbort = () => {
      text = "";
      finish();
    };
    if (ctx.signal.aborted) return done("");
    ctx.stdin.on("data", onData);
    ctx.stdin.on("end", finish);
    ctx.signal.addEventListener("abort", onAbort);
  });
  return /^\s*y(es)?\s*$/i.test(line.split("\n")[0] ?? "");
}

export const hookInstall: Command = {
  name: "hook install",
  summary: "add batolin's hooks to your Claude Code settings, for sessions you open yourself",
  usage: "batolin hook install [--config-dir <directory>] [--yes]",
  options: { "config-dir": { type: "string" }, yes: { type: "boolean" } },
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
    const dir = configDir(ctx, values["config-dir"] as string | undefined);
    if (dir === null) {
      throw new UsageError("HOME is not set: give the configuration directory with --config-dir");
    }
    const file = join(dir, "settings.json");
    const result: InstallResult = {
      settings_file: file,
      state: "refused",
      backup: null,
      changes: [],
    };
    const out = (text: string) => {
      if (!ctx.json) ctx.stdout.write(`${text}\n`);
    };
    const refuse = (reason: string): number => {
      result.reason = reason;
      if (ctx.json) ctx.emit(result, () => "");
      else ctx.stderr.write(`batolin: ${file} is left as it is: ${reason}\n`);
      return EXIT.error;
    };

    const hook = batolinHook(ctx);
    if (hook === null) return refuse(NO_ENTRY);
    if (hook.hint !== null) {
      result.warning = hook.hint;
      ctx.stderr.write(`batolin: warning: ${hook.hint}\n`);
    }
    try {
      if (!statSync(dir).isDirectory()) return refuse(`${dir} is not a directory`);
    } catch {
      return refuse(`there is no directory ${dir} (give --config-dir)`);
    }
    let original: string | null = null;
    let mode = 0o600;
    try {
      const st = lstatSync(file);
      if (st.isSymbolicLink()) {
        return refuse(
          "it is a symbolic link; replacing it would break the link. Add the hooks yourself: `batolin hook print`",
        );
      }
      if (!st.isFile()) return refuse("it is not a regular file");
      mode = st.mode & 0o777;
      original = readFileSync(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    let plan: ReturnType<typeof planHookInstall>;
    try {
      plan = planHookInstall(original, hook.argv, hook.env);
    } catch (e) {
      if (e instanceof SettingsShapeError)
        return refuse(`${e.message}; fix it, or add the hooks yourself: \`batolin hook print\``);
      throw e;
    }
    result.changes = plan.changes;
    if (plan.text === null) {
      result.state = "unchanged";
      ctx.emit(result, () => `batolin's hooks are already in ${file}`);
      return EXIT.ok;
    }

    out(`${original === null ? "create" : "change"} ${file}:`);
    for (const c of plan.changes) out(`  ${c}`);
    if (values["yes"] !== true) {
      const interactive = (ctx.stdin as { isTTY?: boolean }).isTTY === true;
      if (!interactive) throw new UsageError("hook install needs --yes when not run in a terminal");
      if (!(await confirm(ctx, `Write these hooks into ${file}?`))) {
        result.state = "declined";
        ctx.emit(result, () => "nothing written");
        return EXIT.ok;
      }
    }

    const temp = join(dir, `.settings.json.batolin-${process.pid}.tmp`);
    rmSync(temp, { force: true });
    const fd = openSync(
      temp,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      mode,
    );
    try {
      writeSync(fd, plan.text);
      // The file's own permissions (the umask would narrow what open gave).
      fchmodSync(fd, mode);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    // The host may have written the file meanwhile: nothing of that is overwritten.
    let now2: string | null = null;
    try {
      now2 = readFileSync(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (now2 !== original) {
      rmSync(temp, { force: true });
      return refuse("it changed while this ran; run it again");
    }
    if (original !== null) result.backup = backUp(file, new Date());
    renameSync(temp, file);
    result.state = "installed";
    ctx.emit(result, () =>
      [
        `wrote ${file}`,
        ...(result.backup === null ? [] : [`the file as it was: ${result.backup}`]),
      ].join("\n"),
    );
    return EXIT.ok;
  },
};
