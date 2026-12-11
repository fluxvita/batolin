// `batolin account ls|add|rm` (4.13 "batolin account"; 4.14 account.add, account.remove;
// decision record 0021): the accounts batolin looks for sessions in, the default one
// (adapters.<host>.env) and those adapters.<host>.scan lists. Taking an account in is one thing:
// written into scan and the hook installed in its configuration directory; taking it out removes
// both. config.json is changed by the local process, only its scan. Operators only.

import { readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { RequestError } from "../../client.ts";
import { table } from "../../render.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { installedHooks } from "../hook-check.ts";
import { str } from "../text.ts";
import { hookInstall, hookOwner, hookUninstall } from "./hook-setup.ts";

/** The variable naming an account's configuration directory, by host (4.11 `account_env`). */
const DIR_VARIABLE: Record<string, string> = { "claude-code": "CLAUDE_CONFIG_DIR" };

/** The host the commands act on: --host, else claude-code. */
function hostOf(values: Record<string, unknown>): { host: string; variable: string } {
  const host = str(values["host"] as string | undefined) ?? "claude-code";
  const variable = DIR_VARIABLE[host];
  if (variable === undefined) throw new UsageError(`no account commands for host ${host}`);
  return { host, variable };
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

/** The connection, for an operator only (4.13). */
async function operator(ctx: CommandContext, what: string) {
  const client = await ctx.connect();
  if (client.caller.kind !== "operator") {
    throw new RequestError({
      code: "not_allowed",
      message: `${what} is for operators, not sessions`,
    });
  }
  return client;
}

/** Whether batolin's hooks are in a configuration directory's settings.json. */
function hookState(ctx: CommandContext, dir: string): "installed" | "not installed" | "not there" {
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

export const accountLs: Command = {
  name: "account ls",
  summary: "list the accounts batolin looks for sessions in, with their hooks",
  usage: "batolin account ls [--host <host>]",
  options: { host: { type: "string" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const { host, variable } = hostOf(values);
    const client = await operator(ctx, "account ls");
    const local = (await client.request("local.status", {}, { signal: ctx.signal })) as {
      configured_accounts?: { host: string; env: Record<string, string> }[] | null;
      adapters?: { host: string; unlisted?: Record<string, string>[] }[];
    };
    if (local.configured_accounts === null || local.configured_accounts === undefined) {
      throw new RequestError({
        code: "bad_request",
        message: "config.json is not adopted (batolin rules check says why): no account list",
      });
    }
    const mine = local.configured_accounts.filter((a) => a.host === host);
    const accounts = (mine.length > 0 ? mine : [{ host, env: {} }]).map((a, i) => {
      const home = ctx.env["HOME"] ?? "";
      const dir = a.env[variable] ?? (home === "" ? "" : join(home, ".claude"));
      const unlisted = (local.adapters ?? [])
        .filter((ad) => ad.host === host)
        .some((ad) =>
          (ad.unlisted ?? []).some((u) => (u[variable] ?? "") === (a.env[variable] ?? "")),
        );
      return {
        host,
        config_dir: dir,
        default: i === 0,
        hook: dir === "" ? "not there" : hookState(ctx, dir),
        sessions: unlisted ? "cannot list" : "listed",
      };
    });
    ctx.emit(accounts, () =>
      table(
        ["CONFIG DIR", "", "HOOK", "SESSIONS"],
        accounts.map((a) => [a.config_dir || "-", a.default ? "default" : "", a.hook, a.sessions]),
      ),
    );
    return EXIT.ok;
  },
};

export const accountAdd: Command = {
  name: "account add",
  summary: "have batolin look for sessions in this account too, and install its hook",
  usage: "batolin account add <config directory> [--host <host>] [--yes]",
  options: { host: { type: "string" }, yes: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes one configuration directory");
    const { host, variable } = hostOf(values);
    const dir = realDir(positionals[0] as string);
    const client = await operator(ctx, "account add");
    const r = (await client.request(
      "account.add",
      { host, env: { [variable]: dir } },
      { signal: ctx.signal },
    )) as { changed: boolean; backup: string | null };
    if (!ctx.json) {
      ctx.stdout.write(
        r.changed
          ? `batolin looks for sessions in ${dir} now${r.backup === null ? "" : ` (config.json as it was: ${r.backup})`}\n`
          : `${dir} is an account batolin looks in already\n`,
      );
    }
    // The other half of taking it in: its hook (as hook install --config-dir).
    return hookInstall.run(ctx, {
      values: { "config-dir": [dir], ...(values["yes"] === true ? { yes: true } : {}) },
      positionals: [],
    });
  },
};

export const accountRm: Command = {
  name: "account rm",
  summary: "stop batolin looking for sessions in this account, and take its hook out",
  usage: "batolin account rm <config directory> [--host <host>] [--yes]",
  options: { host: { type: "string" }, yes: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes one configuration directory");
    const { host, variable } = hostOf(values);
    const dir = realDir(positionals[0] as string);
    const client = await operator(ctx, "account rm");
    const r = (await client.request(
      "account.remove",
      { host, env: { [variable]: dir } },
      { signal: ctx.signal },
    )) as { changed: boolean; backup: string | null };
    if (!ctx.json) {
      ctx.stdout.write(
        r.changed
          ? `batolin no longer looks for sessions in ${dir}${r.backup === null ? "" : ` (config.json as it was: ${r.backup})`}\n`
          : `${dir} is not an account batolin looks in\n`,
      );
    }
    // The other half of taking it out: its hook (as hook uninstall --config-dir); no use left.
    return hookUninstall.run(ctx, {
      values: { "config-dir": [dir], ...(values["yes"] === true ? { yes: true } : {}) },
      positionals: [],
    });
  },
};
