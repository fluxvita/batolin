// account.add and account.remove (4.14, 4.13 "batolin account"; decision record 0021): the local
// process edits the accounts batolin looks for sessions in, `adapters.<host>.scan` in config.json,
// and nothing else. The one place the command line has config.json changed for a person: the
// list of accounts on this machine is not policy, and writing absolute paths into JSON by hand
// was where getting started went wrong.
//
// - config.json valid: read, only adapters.<host>.scan changed, written back as 2-space JSON
//   (layout and key order may change; $comment keys stay), the original copied to
//   config.json.bak first, written to a temporary file and renamed, after checking it did not
//   change meanwhile (if it did, bad_request: try again); then read and adopted at once.
// - Not there and never adopted (a first start on a new machine): created with the one entry,
//   put in place without replacing anything (as the default rules file, 4.15); no backup.
// - Invalid, or adopted and gone (4.15): bad_request, saying what to fix first; never fixed here.
//
// Only the adapter's `account_env` variables are taken, as the rest of config.json's checks: a
// guardrail (4.15).

import {
  closeSync,
  constants,
  linkSync,
  lstatSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import { ACCOUNT_ENV as CLAUDE_CODE_ACCOUNT_ENV } from "../adapters/claude-code/declaration.ts";
import { openOwnFile, readOwnFile, replaceOwnFile } from "../files.ts";
import { validateConfig } from "../protocol/config.ts";
import { workTreeOf } from "../work-tree.ts";
import type { ConfigStore } from "./config-store.ts";
import type { RequestContext, RequestHandler } from "./connections.ts";
import type { AdoptionRecord } from "./rules-store.ts";

const FILE = "config.json";
const BACKUP = "config.json.bak";

/** The account variables of the adapters that come with batolin, before any has declared itself. */
const BUILTIN_ACCOUNT_ENV: Record<string, readonly string[]> = {
  "claude-code": CLAUDE_CODE_ACCOUNT_ENV,
};

/** account.add and account.remove (4.13 "接入命令"): seats, sessions and operators. */
function setupCallerOnly(caller: Caller, op: string): void {
  if (caller.kind === "seat" || caller.kind === "unclaimed" || caller.kind === "operator") return;
  throw new ProtocolError("not_allowed", `${op} is for seats, sessions and operators`);
}

export interface AccountsOptions {
  /** The checked data directory. */
  home: string;
  config: ConfigStore;
  /** The record of adopted files (whether config.json was ever adopted). */
  adoption: AdoptionRecord;
  /** The account variables an adapter of `host` declared (4.14 `account_env`), if one did. */
  accountEnv: (host: string) => readonly string[] | undefined;
  /** Called between reading config.json and checking it again before writing (tests). */
  beforeWrite?: () => void;
}

type Env = Record<string, string>;

/** A path as compared: its real path, or as resolved when it is not there. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** A Claude Code account environment completed: without CLAUDE_CONFIG_DIR it is ~/.claude. */
function completed(host: string, env: Env): Env {
  const full: Env = { ...env };
  if (host === "claude-code" && (full["CLAUDE_CONFIG_DIR"] ?? "") === "") {
    full["CLAUDE_CONFIG_DIR"] = join(homedir(), ".claude");
  }
  return full;
}

/**
 * An account's configuration directory as the local process sees it (4.14 local.status
 * `configured_accounts`): its real path, ~/.claude being this process's home directory's; null
 * for a host whose directory variable batolin does not know.
 */
export function accountDir(host: string, env: Env): string | null {
  if (host !== "claude-code") return null;
  return real(completed(host, env)["CLAUDE_CONFIG_DIR"] as string);
}

/**
 * An account environment as compared (4.13: by real path): each variable's value made real; a
 * Claude Code account without CLAUDE_CONFIG_DIR is ~/.claude.
 */
function key(host: string, env: Env): string {
  const full = completed(host, env);
  return JSON.stringify(
    Object.keys(full)
      .sort()
      .map((k) => [k, real(full[k] as string)]),
  );
}

function bad(message: string): ProtocolError {
  return new ProtocolError("bad_request", message);
}

/** Creates `name` in `dir` with `text` only if nothing is there (a hard link from a temp file). */
function createNew(dir: string, name: string, text: string): void {
  const temp = join(dir, `.${name}.${process.pid}.${Date.now()}.tmp`);
  const fd = openOwnFile(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
  try {
    try {
      writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temp, join(dir, name));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") {
        throw bad(`${name} appeared meanwhile: try again`);
      }
      throw err;
    }
  } finally {
    try {
      unlinkSync(temp);
    } catch {
      // Gone already.
    }
  }
}

export function accountHandlers(o: AccountsOptions): [string, RequestHandler][] {
  /**
   * A session taking an account in (4.13 "接入命令"): the directory must be there and outside
   * any version-controlled working tree, as the command line checks; here too for a caller that
   * skips it. Whether it looks like an account directory is the command line's to judge.
   */
  const checkSessionDir = (caller: Caller, env: Env): void => {
    if (caller.kind === "operator") return;
    for (const [k, v] of Object.entries(env)) {
      let isDir = false;
      try {
        isDir = statSync(v).isDirectory();
      } catch {
        // Not there.
      }
      if (!isDir) throw new ProtocolError("not_allowed", `env.${k}: there is no directory ${v}`);
      const tree = workTreeOf(v);
      if (tree !== null) {
        throw new ProtocolError(
          "not_allowed",
          `env.${k}: ${v} is in a version-controlled working tree (${tree}); a session does not take it in`,
        );
      }
    }
  };

  /** The request's host and env, checked (4.14). */
  const params = (ctx: RequestContext): { host: string; env: Env } => {
    const { host, env } = ctx.request.frame;
    if (typeof host !== "string" || host === "") throw bad("host must be a host kind");
    if (env === null || typeof env !== "object" || Array.isArray(env)) {
      throw bad("env must be an object of account variables");
    }
    const vars = o.accountEnv(host) ?? BUILTIN_ACCOUNT_ENV[host];
    if (vars === undefined) {
      throw bad(`no ${host} adapter has said what its account variables are: start it first`);
    }
    const entries = Object.entries(env as Record<string, unknown>);
    if (entries.length === 0) throw bad("env must name the account");
    for (const [k, v] of entries) {
      if (!vars.includes(k)) {
        throw bad(`the ${host} adapter takes only its account variables here (${vars.join(", ")})`);
      }
      if (typeof v !== "string" || v === "") throw bad(`env.${k} must be a non-empty string`);
      // Resolved here it would be against the local process's working directory, not the caller's.
      if (!isAbsolute(v)) throw bad(`env.${k} must be an absolute path`);
    }
    return { host, env: env as Env };
  };

  /** Whether config.json is there (whatever it holds). */
  const present = (): boolean => {
    try {
      lstatSync(join(o.home, FILE));
      return true;
    } catch {
      return false;
    }
  };

  /**
   * Changes config.json's adapters.<host>.scan with `change` (given the current list; null for
   * no change), as 4.13 says; {changed, backup}.
   */
  const edit = (
    host: string,
    change: (scan: Env[], defaultEnv: Env) => Env[] | null,
    onMissing: () => Env[] | null,
  ): { changed: boolean; backup: string | null } => {
    if (!present() && !o.adoption.wasAdopted(FILE)) {
      const scan = onMissing();
      if (scan === null) return { changed: false, backup: null };
      const text = `${JSON.stringify({ version: 1, adapters: { [host]: { scan } } }, null, 2)}\n`;
      createNew(o.home, FILE, text);
      o.config.view();
      return { changed: true, backup: null };
    }
    const view = o.config.view();
    if (view.state !== "ok" || view.config === null || !present()) {
      throw bad(
        `${FILE} is not adopted as it is (batolin rules check says why): fix it first; batolin does not change it then`,
      );
    }
    const before = readOwnFile(join(o.home, FILE));
    if (before === null) throw bad(`${FILE} went meanwhile: try again`);
    // The list changed is the file's as read now, not the adopted one: an entry someone added
    // since it was adopted is kept.
    const read = validateConfig(before, FILE).config;
    if (read === null) {
      throw bad(`${FILE} is not valid as it is now (batolin rules check says why): fix it first`);
    }
    const settings = read.adapters.get(host);
    const next = change(settings?.scan ?? [], settings?.env ?? {});
    if (next === null) return { changed: false, backup: null };
    const doc = JSON.parse(before) as Record<string, unknown>;
    const adapters = (doc["adapters"] ?? {}) as Record<string, Record<string, unknown>>;
    const mine = { ...(adapters[host] ?? {}) };
    if (next.length > 0) mine["scan"] = next;
    else delete mine["scan"];
    doc["adapters"] = { ...adapters, [host]: mine };
    const text = `${JSON.stringify(doc, null, 2)}\n`;
    const checked = validateConfig(text, FILE);
    if (checked.config === null) {
      throw bad(`the changed ${FILE} would not be valid: ${checked.problems[0]?.message ?? ""}`);
    }
    o.beforeWrite?.();
    // Changed by someone else since it was read: not written over.
    if (readOwnFile(join(o.home, FILE)) !== before)
      throw bad(`${FILE} changed meanwhile: try again`);
    replaceOwnFile(o.home, BACKUP, before);
    replaceOwnFile(o.home, FILE, text);
    o.config.view();
    return { changed: true, backup: join(o.home, BACKUP) };
  };

  return [
    [
      "account.add",
      (ctx: RequestContext) => {
        setupCallerOnly(ctx.caller, "account.add");
        const { host, env } = params(ctx);
        checkSessionDir(ctx.caller, env);
        const want = key(host, env);
        return edit(
          host,
          (scan, defaultEnv) =>
            key(host, defaultEnv) === want || scan.some((e) => key(host, e) === want)
              ? null
              : [...scan, env],
          () => (key(host, {}) === want ? null : [env]),
        );
      },
    ],
    [
      "account.remove",
      (ctx: RequestContext) => {
        setupCallerOnly(ctx.caller, "account.remove");
        const { host, env } = params(ctx);
        const want = key(host, env);
        const refuseDefault = (defaultEnv: Env) => {
          if (key(host, defaultEnv) === want) {
            throw bad(
              `that is the default ${host} account (adapters.${host}.env): change config.json to change it`,
            );
          }
        };
        return edit(
          host,
          (scan, defaultEnv) => {
            refuseDefault(defaultEnv);
            const kept = scan.filter((e) => key(host, e) !== want);
            return kept.length === scan.length ? null : kept;
          },
          () => {
            refuseDefault({});
            return null;
          },
        );
      },
    ],
  ];
}
