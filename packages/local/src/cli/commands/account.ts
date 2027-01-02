// `batolin account ls|add|rm` (4.13 "batolin account"; 4.14 account.add, account.remove;
// decision record 0021): the accounts batolin looks for sessions in, the default one
// (adapters.<host>.env) and those adapters.<host>.scan lists. Taking an account in is one thing:
// written into scan and the hook installed in its configuration directory; taking it out removes
// both. config.json is changed by the local process, only its scan. Operators only.

import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { recordAllowed } from "../../allowed-record.ts";
import { type Client, RequestError } from "../../client.ts";
import { existingDataDirId } from "../../data-id.ts";
import { readOwnFile } from "../../files.ts";
import { resolveHome } from "../../home.ts";
import { labelProblem } from "../../local/account-refs.ts";
import { BUILTIN_SINGLE, startedOnly } from "../../local/builtin-adapters.ts";
import { validateConfig } from "../../protocol/config.ts";
import { table } from "../../render.ts";
import { allSeen, seen } from "../../seen.ts";
import { quoteWord } from "../../ui/shell.ts";
import { VERSION } from "../../version.ts";
import { pluginState } from "../antigravity-plugin.ts";
import { yesNo } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { installedHooks } from "../hook-check.ts";
import { sayProgramMissing } from "../program-missing.ts";
import { sessionVarsInEnv } from "../session-env.ts";
import { isSession, openCodeDir, refuseSessionDir, SetupRecorder } from "../setup-run.ts";
import { str } from "../text.ts";
import { geminiConfigDir, pluginBlocker, pluginStep } from "./antigravity-setup.ts";
import { codexAccount } from "./codex-account.ts";
import { dshAccountAdd, dshAccountRm } from "./dsh-account.ts";
import { hookInstall, hookOwner, hookUninstall } from "./hook-setup.ts";
import { decline, undecline } from "./several.ts";

/** The variable naming an account's configuration directory, by host (4.11 `account_env`). */
const DIR_VARIABLE: Record<string, string> = { "claude-code": "CLAUDE_CONFIG_DIR" };

/** The hosts with one login (4.14 `accounts: single`): add and rm turn them on and off. */
const SINGLE_HOSTS = BUILTIN_SINGLE;

/** The host the commands act on: --host, else claude-code. */
function hostOf(values: Record<string, unknown>): { host: string; variable: string } {
  const host = str(values["host"] as string | undefined) ?? "claude-code";
  const variable = DIR_VARIABLE[host];
  if (variable === undefined) throw new UsageError(`no account commands for host ${host}`);
  return { host, variable };
}

/** A host with one login named by --host, or null. */
function singleHostOf(values: Record<string, unknown>): string | null {
  const host = str(values["host"] as string | undefined);
  return host !== undefined && SINGLE_HOSTS.includes(host) ? host : null;
}

/**
 * `account add --host <host>` or `account rm --host <host>` for a host with one login (4.13):
 * config.json's adapters.<host>.enabled set or taken out by the local process, then, for
 * Antigravity, batolin's plugin put there or taken out. A session needs --yes, and every change is recorded first.
 */
async function singleHost(
  ctx: CommandContext,
  host: string,
  mode: "add" | "rm",
  values: Record<string, unknown>,
): Promise<number> {
  const yes = values["yes"] === true;
  const client = await ctx.connect();
  const session = await isSession(ctx, client);
  if (session && !yes) throw new UsageError(`account ${mode} needs --yes when a session runs it`);
  // Turned on only with its plugin in place: one that cannot be put there leaves everything as
  // it was, config.json included (never on without the plugin that brings messages in).
  const plugged = host === "antigravity";
  const blocked = mode === "add" && plugged ? pluginBlocker(ctx) : null;
  if (blocked !== null) {
    ctx.emit(
      { host, changed: false, backup: null, plugin: blocked },
      () => `${blocked.dir}: ${blocked.result}: ${blocked.message}`,
    );
    ctx.stderr.write(`batolin: ${host} was not turned on: ${blocked.message}\n`);
    return EXIT.error;
  }
  const recorder = new SetupRecorder(ctx, client, session, `account ${mode}`);
  const config = join(resolveHome(ctx.env), "config.json");
  const where = plugged ? geminiConfigDir(ctx) : openCodeDir(ctx.env);
  await recorder.before(
    [config],
    [{ host, config_dir: where, action: mode === "add" ? "add" : "remove" }],
  );
  let r: { changed: boolean; backup: string | null };
  try {
    r = (await client.request(
      mode === "add" ? "account.add" : "account.remove",
      { host, ...(mode === "add" ? labelParam(values) : {}) },
      {
        signal: ctx.signal,
      },
    )) as typeof r;
  } catch (e) {
    await recorder.failed([config], "config.json was not changed");
    throw e;
  }
  if (mode === "add") undecline(resolveHome(ctx.env), { host, dir: null });
  const backup = r.backup === null ? "" : ` (config.json as it was: ${r.backup})`;
  if (!plugged) {
    if (mode === "add") await sayProgramMissing(ctx, client, host, false);
    ctx.emit({ host, changed: r.changed, backup: r.backup }, () =>
      mode === "add"
        ? `batolin ${r.changed ? "starts" : "already starts"} ${host} sessions for the seats declared for it${backup}`
        : r.changed
          ? `batolin no longer starts ${host} sessions; its seats' instances end${backup}`
          : `batolin does not start ${host} sessions`,
    );
    return EXIT.ok;
  }
  if (!ctx.json) {
    ctx.stdout.write(
      mode === "add"
        ? r.changed
          ? `batolin looks for ${host} conversations now${backup}\n`
          : `batolin looks for ${host} conversations already\n`
        : r.changed
          ? `batolin no longer looks for ${host} conversations; its seats' instances end${backup}\n`
          : `batolin does not look for ${host} conversations\n`,
    );
  }
  const plugin = await pluginStep(ctx, recorder, mode === "add" ? "install" : "remove", yes);
  ctx.emit(
    { host, changed: r.changed, backup: r.backup, plugin: plugin.out },
    () => `${plugin.out.dir}: ${plugin.out.result}: ${plugin.out.message}`,
  );
  if (plugin.exit !== EXIT.ok) {
    ctx.stderr.write(
      mode === "add"
        ? `batolin: ${host} is turned on, its plugin is not in place: fix that, then run batolin account add --host ${host} again\n`
        : `batolin: ${host} is turned off, its plugin is still there: fix that, then run batolin account rm --host ${host} again\n`,
    );
  }
  return plugin.exit;
}

/** What to run again, the directory quoted; no command when its name is not what it looks like. */
function againText(what: "add" | "rm", dir: string): string {
  return allSeen(dir)
    ? `run batolin account ${what} ${quoteWord(dir)} again`
    : `run batolin account ${what} again with that directory (its name has characters that are not seen)`;
}

/** A directory as written into scan (4.13): absolute from here, then its real path. */
function realDir(dir: string): string {
  const absolute = resolve(dir);
  try {
    return realpathSync(absolute);
  } catch {
    return absolute;
  }
}

/** not_allowed when this environment has a session's variables (4.13), before connecting. */
export function refuseSession(ctx: CommandContext, what: string): void {
  const vars = sessionVarsInEnv(ctx.env);
  if (vars.length > 0) {
    throw new RequestError({
      code: "not_allowed",
      message: `${what} is for operators: this environment has a session's variables (${vars.join(", ")}), as a terminal started from a session (tmux, say) has too: run it in your own terminal`,
    });
  }
}

/**
 * The connection, for an operator only (4.13). A session is told so from its own environment
 * first (4.13 "命令行自己判断调用方"), without starting a local process for it.
 */
export async function operator(ctx: CommandContext, what: string) {
  refuseSession(ctx, what);
  const client = await ctx.connect();
  if (client.caller.kind !== "operator") {
    throw new RequestError({
      code: "not_allowed",
      message: `${what} is for operators, not sessions`,
    });
  }
  return client;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Whether batolin's hooks are in a configuration directory's settings.json. */
export function hookState(
  ctx: CommandContext,
  dir: string,
): "installed" | "not installed" | "not there" {
  try {
    if (!statSync(dir).isDirectory()) return "not there";
  } catch {
    return "not there";
  }
  try {
    const text = readFileSync(join(dir, "settings.json"), "utf8");
    return installedHooks(text, hookOwner(ctx)).length > 0 ? "installed" : "not installed";
  } catch {
    return "not installed";
  }
}

/** One account as account ls lists it (4.13). */
/** account add's --label (4.13): checked here first, and again by the local process. */
function labelParam(values: Record<string, unknown>): { label?: string } {
  const label = values["label"];
  if (typeof label !== "string") return {};
  const problem = labelProblem(label);
  if (problem !== null) throw new UsageError(`--label: ${problem}`);
  return { label };
}

export interface AccountRow {
  host: string;
  config_dir: string;
  default: boolean;
  hook: "installed" | "not installed" | "not there";
  sessions: "listed" | "cannot list";
  /** Its opaque identifier and display name (4.13); null from an older local process. */
  account_ref: string | null;
  label: string | null;
  /** Its quota as local.status's accounts give it (4.14); null from an older local process. */
  quota: { state: string; level?: string } | null;
}

/** A quota in a word for account ls: its level, limited, or unknown. */
function quotaText(q: AccountRow["quota"]): string {
  if (q === null) return "-";
  if (q.state === "known") return q.level ?? "known";
  return q.state;
}

/**
 * The accounts of every host with account commands (or of `only`), as account ls lists them:
 * the command line's and batolin ui's (4.13), from local.status on an operator's connection.
 */
export async function accountRows(
  ctx: CommandContext,
  client: Client,
  only?: string,
): Promise<AccountRow[]> {
  const local = (await client.request("local.status", {}, { signal: ctx.signal })) as {
    configured_accounts?:
      | {
          host: string;
          env: Record<string, string>;
          config_dir?: string | null;
          account_ref?: string | null;
          account_label?: string | null;
        }[]
      | null;
    adapters?: { host: string; unlisted?: Record<string, string>[] }[];
    accounts?: { account_ref: string; quota: AccountRow["quota"] }[];
  };
  if (local.configured_accounts === null || local.configured_accounts === undefined) {
    throw new RequestError({
      code: "bad_request",
      message: "config.json is not adopted (batolin rules check says why): no account list",
    });
  }
  const rows: AccountRow[] = [];
  for (const [host, variable] of Object.entries(DIR_VARIABLE)) {
    if (only !== undefined && host !== only) continue;
    const mine = local.configured_accounts.filter((a) => a.host === host);
    for (const [i, a] of mine.entries()) {
      // The local process's view (its home directory for the default account), not this one's.
      const dir = a.config_dir ?? a.env[variable] ?? "";
      const unlisted = (local.adapters ?? [])
        .filter((ad) => ad.host === host)
        .some((ad) =>
          (ad.unlisted ?? []).some((u) => (u[variable] ?? "") === (a.env[variable] ?? "")),
        );
      const ref = a.account_ref ?? null;
      rows.push({
        host,
        config_dir: dir,
        default: i === 0,
        hook: dir === "" ? "not there" : hookState(ctx, dir),
        sessions: unlisted ? "cannot list" : "listed",
        account_ref: ref,
        label: a.account_label ?? null,
        quota: (local.accounts ?? []).find((x) => x.account_ref === ref)?.quota ?? null,
      });
    }
  }
  return rows;
}

/** A host with one login as account ls lists it (4.13): one row. */
export interface SingleHostRow {
  host: string;
  /** adapters.<host>.enabled of config.json as it is now. */
  enabled: boolean;
  /** The host's data directories, from batolin's own list (not from the adapter). */
  data_dirs: string[];
  /** batolin's plugin in the host's configuration (cli/antigravity-plugin.ts pluginState). */
  plugin: "none needed" | "current" | "older" | "absent" | "occupied" | "linked" | "not there";
  /** `started_only`: a host none of whose sessions is ever listed, but those batolin starts. */
  sessions: "listed" | "cannot list" | "started_only" | "adapter offline";
}

/** The data directories of Antigravity's two programs (4.11 "Antigravity"). */
const ANTIGRAVITY_DIRS = ["antigravity", "antigravity-cli"];

async function singleHostRow(
  ctx: CommandContext,
  client: Client,
  host: string,
): Promise<SingleHostRow> {
  const local = (await client.request("local.status", {}, { signal: ctx.signal })) as {
    adapters?: { host: string; unlisted?: Record<string, string>[] }[];
  };
  const online = (local.adapters ?? []).find((a) => a.host === host);
  let enabled = false;
  try {
    const text = readOwnFile(join(resolveHome(ctx.env), "config.json"));
    enabled = text !== null && validateConfig(text).config?.adapters.get(host)?.enabled === true;
  } catch {
    // Not readable: not shown as enabled.
  }
  const sessions =
    online === undefined
      ? "adapter offline"
      : startedOnly(host)
        ? "started_only"
        : (online.unlisted ?? []).length > 0
          ? "cannot list"
          : "listed";
  if (host !== "antigravity") {
    return { host, enabled, data_dirs: [], plugin: "none needed", sessions };
  }
  const gemini = geminiConfigDir(ctx);
  let dataId: string | null = null;
  try {
    dataId = existingDataDirId(resolveHome(ctx.env));
  } catch {
    // Unknown: a plugin there is shown as not this data directory's.
  }
  return {
    host,
    enabled,
    data_dirs: ANTIGRAVITY_DIRS.map((d) => join(gemini, "..", d)),
    plugin: pluginState(gemini, VERSION, dataId) ?? "not there",
    sessions,
  };
}

export const accountLs: Command = {
  name: "account ls",
  summary: "list the accounts batolin looks for sessions in, with their hooks",
  usage: "batolin account ls [--host <host>]",
  options: { host: { type: "string" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const single = singleHostOf(values);
    if (single !== null) {
      const client = await ctx.connect();
      const row = await singleHostRow(ctx, client, single);
      ctx.emit([row], () =>
        table(
          ["HOST", "ENABLED", "DATA DIRS", "PLUGIN", "SESSIONS"],
          [
            [
              row.host,
              row.enabled ? "yes" : "no",
              row.data_dirs.join(", ") || "-",
              row.plugin,
              row.sessions === "started_only" ? "only those batolin starts" : row.sessions,
            ],
          ],
        ),
      );
      return EXIT.ok;
    }
    const { host } = hostOf(values);
    // A setup command (4.13 "接入命令"): sessions too.
    const client = await ctx.connect();
    const accounts = await accountRows(ctx, client, host);
    ctx.emit(accounts, () =>
      table(
        ["CONFIG DIR", "", "LABEL", "HOOK", "SESSIONS", "QUOTA"],
        accounts.map((a) => [
          seen(a.config_dir) || "-",
          a.default ? "default" : "",
          // One not given is the directory's own name.
          seen(a.label ?? "-"),
          a.hook,
          a.sessions,
          quotaText(a.quota),
        ]),
      ),
    );
    return EXIT.ok;
  },
};

export const accountAdd: Command = {
  name: "account add",
  summary: "have batolin look for sessions in this account too, and install its hook",
  usage:
    "batolin account add <config directory> [--host <host>] [--label <name>] [--yes] | --host antigravity|opencode [--label <name>] [--yes] | --host dsh [<DSH_HOME>] [--profile <name>] [--dsh <path>] [--label <name>] [--yes] | --host codex [<CODEX_HOME>] [--label <name>] [--yes]",
  options: {
    host: { type: "string" },
    yes: { type: "boolean" },
    label: { type: "string" },
    profile: { type: "string" },
    dsh: { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    // dsh: its account under DSH_HOME, and its plugin into a profile (4.11 "dsh").
    if (values["host"] === "dsh") return dshAccountAdd(ctx, values, positionals);
    if (values["profile"] !== undefined || values["dsh"] !== undefined) {
      throw new UsageError("--profile and --dsh are for --host dsh");
    }
    if (values["host"] === "codex") {
      labelParam(values);
      return codexAccount(ctx, "add", values, positionals);
    }
    const single = singleHostOf(values);
    if (single !== null) {
      if (positionals.length > 0) {
        throw new UsageError(
          `${single} has one login: account add --host ${single} takes no directory`,
        );
      }
      return singleHost(ctx, single, "add", values);
    }
    if (positionals.length !== 1) throw new UsageError("takes one configuration directory");
    const { host, variable } = hostOf(values);
    const dir = realDir(positionals[0] as string);
    // Nothing written for a directory that is not there (a mistyped path stays out of scan).
    if (!isDirectory(dir)) {
      throw new UsageError(
        `this directory does not exist: ${dir}: open Claude Code once with this account first`,
      );
    }
    // Sessions too (4.13 "接入命令"): as if not in a terminal, an account directory outside any
    // git working tree only, the change recorded before it is made.
    const client = await ctx.connect();
    const session = await isSession(ctx, client);
    if (session && values["yes"] !== true) {
      throw new UsageError("account add needs --yes when a session runs it");
    }
    if (session) refuseSessionDir(dir, "account add");
    const recorder = new SetupRecorder(ctx, client, session, "account add");
    const config = join(resolveHome(ctx.env), "config.json");
    await recorder.before([config], [{ host, config_dir: dir, action: "add" }]);
    let r: { changed: boolean; backup: string | null };
    try {
      r = (await client.request(
        "account.add",
        { host, env: { [variable]: dir }, ...labelParam(values) },
        { signal: ctx.signal },
      )) as typeof r;
    } catch (e) {
      await recorder.failed([config], "config.json was not changed");
      throw e;
    }
    undecline(resolveHome(ctx.env), { host, dir });
    if (!ctx.json) {
      ctx.stdout.write(
        r.changed
          ? `batolin looks for sessions in ${seen(dir)} now${r.backup === null ? "" : ` (config.json as it was: ${r.backup})`}\n`
          : `${seen(dir)} is an account batolin looks in already\n`,
      );
    }
    await sayProgramMissing(ctx, client, host, false);
    // The other half of taking it in: its hook (as hook install --config-dir).
    const hook = await hookInstall.run(ctx, {
      values: {
        "config-dir": [dir],
        "setup-command": "account add",
        ...(values["yes"] === true ? { yes: true } : {}),
      },
      positionals: [],
    });
    if (hook !== EXIT.ok) {
      ctx.stderr.write(
        `batolin: the account is in scan, its hook is not installed: fix that, then ${againText("add", dir)}\n`,
      );
    }
    return hook ?? EXIT.ok;
  },
};

/** The declared seats of `host` that name no account, by config.json; none when it cannot be read. */
function seatsWithoutAccount(home: string, host: string, variable: string): string[] {
  try {
    const text = readOwnFile(join(home, "config.json"));
    const config = text === null ? null : validateConfig(text).config;
    return (config?.seats ?? [])
      .filter((s) => s.kind === host && s.start !== null)
      .filter((s) => !s.start?.env[variable] && !s.start?.env_pass.includes(variable))
      .map((s) => `${s.line}:${s.name}`);
  } catch {
    return [];
  }
}

export const accountRm: Command = {
  name: "account rm",
  summary: "stop batolin looking for sessions in this account, and take its hook out",
  usage:
    "batolin account rm <config directory> [--host <host>] [--yes] | --host antigravity|opencode [--yes] | --host dsh [<DSH_HOME>] [--dsh <path>] [--yes] | --host codex [<CODEX_HOME>] [--yes]",
  options: { host: { type: "string" }, yes: { type: "boolean" }, dsh: { type: "string" } },
  async run(ctx, { values, positionals }) {
    if (values["host"] === "dsh") return dshAccountRm(ctx, values, positionals);
    if (values["dsh"] !== undefined) throw new UsageError("--dsh is for --host dsh");
    if (values["host"] === "codex") return codexAccount(ctx, "rm", values, positionals);
    const single = singleHostOf(values);
    if (single !== null) {
      if (positionals.length > 0) {
        throw new UsageError(
          `${single} has one login: account rm --host ${single} takes no directory`,
        );
      }
      return singleHost(ctx, single, "rm", values);
    }
    if (positionals.length !== 1) throw new UsageError("takes one configuration directory");
    const { host, variable } = hostOf(values);
    const dir = realDir(positionals[0] as string);
    // Sessions too (4.13 "接入命令"): as if not in a terminal; taking out is not checked for the
    // directory (it may be gone); the change recorded before it is made.
    const client = await ctx.connect();
    const session = await isSession(ctx, client);
    if (session && values["yes"] !== true) {
      throw new UsageError("account rm needs --yes when a session runs it");
    }
    // Seats that name no account run in the host's own directory, taken in or not (4.8).
    if (dir === realDir(join(ctx.env["HOME"] || homedir(), ".claude"))) {
      const names = seatsWithoutAccount(resolveHome(ctx.env), host, variable);
      if (names.length > 0) {
        const still = `These seats go on using ${seen(dir)}, and its quota: ${names.map(seen).join(", ")}. To have one use another account: batolin seat add <line>:<name> --replace --account <config directory>`;
        ctx.stderr.write(`${still}\n`);
        const asks = (ctx.stdin as { isTTY?: boolean }).isTTY === true && values["yes"] !== true;
        if (asks && !(await yesNo(ctx, "Take the account out?"))) {
          ctx.stderr.write("nothing was changed\n");
          return EXIT.ok;
        }
      }
    }
    const recorder = new SetupRecorder(ctx, client, session, "account rm");
    const config = join(resolveHome(ctx.env), "config.json");
    await recorder.before([config], [{ host, config_dir: dir, action: "remove" }]);
    let r: { changed: boolean; backup: string | null };
    try {
      r = (await client.request(
        "account.remove",
        { host, env: { [variable]: dir } },
        { signal: ctx.signal },
      )) as typeof r;
    } catch (e) {
      await recorder.failed([config], "config.json was not changed");
      throw e;
    }
    if (!ctx.json) {
      ctx.stdout.write(
        r.changed
          ? `batolin no longer looks for sessions in ${seen(dir)}${r.backup === null ? "" : ` (config.json as it was: ${r.backup})`}\n`
          : `${seen(dir)} is not an account batolin looks in\n`,
      );
    }
    // Else the next start would take it in again for a session of it that runs.
    if (r.changed) decline(resolveHome(ctx.env), [{ host, dir }]);
    // The other half of taking it out: its hook (as hook uninstall --config-dir); no use left.
    // A directory that is not there has no hook to take out: only its record goes (4.13).
    if (!isDirectory(dir)) {
      try {
        recordAllowed(resolveHome(ctx.env), dir, false);
      } catch {
        // Not readable: nothing counts as recorded (doctor and uninstall read it the same).
      }
      return EXIT.ok;
    }
    const hook = await hookUninstall.run(ctx, {
      values: {
        "config-dir": [dir],
        "setup-command": "account rm",
        ...(values["yes"] === true ? { yes: true } : {}),
      },
      positionals: [],
    });
    if (hook !== EXIT.ok) {
      ctx.stderr.write(
        `batolin: the account is out of scan, its hook is still there: fix that, then ${againText("rm", dir)}\n`,
      );
    }
    return hook ?? EXIT.ok;
  },
};
