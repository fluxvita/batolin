// account.add and account.remove (4.14, 4.13 "batolin account"; decision record 0021): the local
// process edits the accounts batolin looks for sessions in, `adapters.<host>.scan` in config.json
// (or, for a host with one login, 4.14 `accounts: single`, whether it is looked at at all:
// `adapters.<host>.enabled`), and nothing else. The one place the command line has config.json
// changed for a person: the list of accounts on this machine is not policy, and writing absolute
// paths into JSON by hand was where getting started went wrong.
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

import { createHash } from "node:crypto";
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
import { basename, isAbsolute, join, resolve } from "node:path";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import { ACCOUNT_ENV as CLAUDE_CODE_ACCOUNT_ENV } from "../adapters/claude-code/declaration.ts";
import { openOwnFile, readOwnFile, replaceOwnFile } from "../files.ts";
import {
  type AdapterSettings,
  type Config,
  validateConfig,
  wildcardMatches,
} from "../protocol/config.ts";
import { workTreeOf } from "../work-tree.ts";
import { labelProblem, PROFILE_NAME } from "./account-refs.ts";
import { explicitDefault, singleLogin } from "./builtin-adapters.ts";
import type { ConfigStore } from "./config-store.ts";
import type { RequestContext, RequestHandler } from "./connections.ts";
import type { AdoptionRecord } from "./rules-store.ts";
import { type Guarded, sandboxCovers } from "./sandbox-cover.ts";
import { defaultArgv, defaultPrompt } from "./seat-defaults.ts";
import { notHere, type SeatElsewhere } from "./seat-elsewhere.ts";
import {
  asTakenIn,
  builtinSeatFacts,
  type SeatHostFacts,
  sandboxFacts,
  sessionSeatProblem,
} from "./seat-session.ts";

const FILE = "config.json";
const BACKUP = "config.json.bak";

/** The account variables of the adapters that come with batolin, before any has declared itself. */
const BUILTIN_ACCOUNT_ENV: Record<string, readonly string[]> = {
  "claude-code": CLAUDE_CODE_ACCOUNT_ENV,
  antigravity: [],
  dsh: ["DSH_HOME"],
  codex: ["CODEX_HOME"],
  opencode: [],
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
  /** How an adapter of `host` declared its accounts (4.14 `accounts`), if one did. */
  accounts?: (host: string) => "config_dir" | "single" | undefined;
  /** How an adapter of `host` declared its default account (4.14 `default_account`), if one did. */
  defaultAccount?: (host: string) => "implicit" | "explicit" | undefined;
  /** What there is of a declared seat now, for who is about to take its declaration out (4.14). */
  seatNow?: (line: string, name: string) => SeatNow;
  /** The seats other devices have, for what a person is told of one (#1135). */
  elsewhere?: SeatElsewhere;
  /** A person took the declaration out, or confirmed that it is (seat.remove). */
  seatReleased?: (line: string, name: string) => void;
  /** Called between reading config.json and checking it again before writing (tests). */
  beforeWrite?: () => void;
  /**
   * What an adapter of `host` declared that seat.add goes by (its account variables, its
   * permission modes and those that skip the asking), if one did (4.14).
   */
  seatFacts?: (host: string) => SeatHostFacts | undefined;
  /** The accounts taken in (local.status's configured_accounts, 4.14), for a session's seat. */
  configured?: () => readonly { host: string; config_dir: string | null; env: Env }[] | null;
  /**
   * The host-dependent checks of 4.15 on a configuration about to be written, for `host`
   * (checkAgainstAdapter, once its adapter declared itself): the first problem, or null.
   */
  hostCheck?: (config: Config, host: string) => string | null;
  /**
   * Whether ~/.claude may have been taken in before, though nothing says so in config.json: start was
   * through here once (a line is in use), or it has hooks of this data directory. Hooks alone do not
   * tell: none go into a settings.json that is a link. Absent: it counts as taken in.
   */
  setUpBefore?: () => boolean;
  /** batolin's own, which a seat's sandbox may not reach (4.8); none by default. */
  guarded?: Guarded;
  /**
   * The accounts' identifiers and display names (accounts.json, 4.13): brought in step with the
   * configuration once it changed (an account taken out loses its identifier), and a display name
   * given with account.add set. Absent: not kept.
   */
  refs?: {
    sync(): void;
    setLabel(host: string, configDir: string | null, label: string): boolean;
    addProfile(
      host: string,
      configDir: string | null,
      profile: string,
      dsh?: string | null,
    ): boolean;
    dshOf(host: string, configDir: string | null): string | null;
    profilesOf(host: string, configDir: string | null): string[];
  };
}

type Env = Record<string, string>;

/** seat.remove's reply, but for what was written (4.14, decision 0051). */
export interface SeatNow {
  /** The state of the instance batolin started, or null: none runs. */
  running: string | null;
  /** The messages not finished yet. */
  queued: number;
  /** It stays a seat: registered besides, or joined by a session itself. */
  stays: boolean;
  /**
   * The session a person opened that has it: its name, and whether that is still the seat's, by
   * which it comes back as one that is not declared (4.2). Null: none.
   */
  session: { name: string | null; comes_back: boolean } | null;
  /**
   * Gone from config.json by hand already: when its name and messages go by themselves (Unix ms).
   * Null: declared, or not here at all.
   */
  drops_at: number | null;
}

const NOTHING_NOW: SeatNow = {
  ...{ running: null, queued: 0, stays: false, session: null, drops_at: null },
};

/** seat.add's parameters (4.14). */
const SEAT_ADD_PARAMS: ReadonlySet<string> = new Set([
  "line",
  "name",
  "host",
  "cwd",
  "run",
  "prompt",
  "account",
  "permission_mode",
  "options",
  "argv",
  "env",
  "env_pass",
  "replace",
  "check",
  "limited",
  "sha256",
]);

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** What a change returns to take the host's whole entry out of config.json (dsh only). */
const DROP = Symbol("drop");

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
  // dsh keeps an account's credentials, sessions and storage under DSH_HOME, ~/.dsh unset.
  if (host === "dsh" && (full["DSH_HOME"] ?? "") === "") full["DSH_HOME"] = join(homedir(), ".dsh");
  // Codex the same under CODEX_HOME, ~/.codex unset.
  if (host === "codex" && (full["CODEX_HOME"] ?? "") === "") {
    full["CODEX_HOME"] = join(homedir(), ".codex");
  }
  return full;
}

/**
 * An account's configuration directory as the local process sees it (4.14 local.status
 * `configured_accounts`): its real path, ~/.claude being this process's home directory's; null
 * for a host whose directory variable batolin does not know.
 */
export function accountDir(host: string, env: Env): string | null {
  if (host === "dsh") return real(completed(host, env)["DSH_HOME"] as string);
  if (host === "codex") return real(completed(host, env)["CODEX_HOME"] as string);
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
function createNew(
  dir: string,
  name: string,
  text: string,
  meanwhile: (what: string) => ProtocolError,
): void {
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
        throw meanwhile(`${name} appeared meanwhile`);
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

/**
 * What a declaration was looked at with (4.14 seat.add, seat.remove): it and config.json as it is
 * (null: none there), so that what a person agreed to is what is written.
 */
function seenHash(declaration: unknown, file: string | null): string {
  return createHash("sha256")
    .update(JSON.stringify([declaration, file]))
    .digest("hex");
}

/** A request's `sha256` (seenHash's), or undefined; any other than one is refused. */
function sha256Of(value: unknown): string | undefined {
  if (value === undefined || (typeof value === "string" && /^[0-9a-f]{64}$/.test(value))) {
    return value;
  }
  throw bad("sha256 must be the one the check gave");
}

function changedSince(): ProtocolError {
  return new ProtocolError(
    "file_changed",
    `${FILE} is not as it was when this was shown: look at it again`,
  );
}

/** Whether an entry of `seats` as written declares exactly this name (no wildcard seat does). */
function isSeat(entry: unknown, line: string, name: string): boolean {
  const s = (entry ?? {}) as Record<string, unknown>;
  return s["name"] === name && (s["line"] ?? "default") === line;
}

/** What config.json is changed with (configEditor). */
export type ConfigEditOptions = Pick<
  AccountsOptions,
  "home" | "config" | "adoption" | "beforeWrite"
>;

/** The one way batolin changes config.json: account.add, seat.add, a line removed (4.13). */
export function configEditor(o: ConfigEditOptions) {
  const present = (): boolean => {
    try {
      lstatSync(join(o.home, FILE));
      return true;
    } catch {
      return false;
    }
  };

  /**
   * config.json changed with `change` (4.13 "接入命令", the one way account.add and seat.add
   * write it): given the file as read and checked now, the change to its parsed document (null
   * for none); the result checked whole, written only if the file is still as read, the old one
   * backed up, adopted at once. `onMissing`: the document of a new file (null: none written).
   * Refused (bad_request) when the file is not adopted as it is, or would not be valid. `dry`:
   * all of that but the writing. `meanwhile`: what is thrown when the file changed since it was
   * read.
   */
  const editDoc = (
    change: (read: Config, text: string) => ((doc: Record<string, unknown>) => void) | null,
    onMissing: () => Record<string, unknown> | null,
    check: (config: Config) => string | null = () => null,
    dry = false,
    meanwhile = (what: string) => bad(`${what}: try again`),
  ): { changed: boolean; backup: string | null } => {
    if (!present() && !o.adoption.wasAdopted(FILE)) {
      const doc = onMissing();
      if (doc === null) return { changed: false, backup: null };
      const text = `${JSON.stringify(doc, null, 2)}\n`;
      const fresh = validateConfig(text, FILE);
      if (fresh.config === null) {
        throw bad(`the new ${FILE} would not be valid: ${fresh.problems[0]?.message ?? ""}`);
      }
      const why = check(fresh.config);
      if (why !== null) throw bad(why);
      if (dry) return { changed: false, backup: null };
      createNew(o.home, FILE, text, meanwhile);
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
    if (before === null) throw meanwhile(`${FILE} went meanwhile`);
    // The list changed is the file's as read now, not the adopted one: an entry someone added
    // since it was adopted is kept.
    const read = validateConfig(before, FILE).config;
    if (read === null) {
      throw bad(`${FILE} is not valid as it is now (batolin rules check says why): fix it first`);
    }
    const apply = change(read, before);
    if (apply === null) return { changed: false, backup: null };
    const doc = JSON.parse(before) as Record<string, unknown>;
    apply(doc);
    const text = `${JSON.stringify(doc, null, 2)}\n`;
    const checked = validateConfig(text, FILE);
    if (checked.config === null) {
      throw bad(`the changed ${FILE} would not be valid: ${checked.problems[0]?.message ?? ""}`);
    }
    const why = check(checked.config);
    if (why !== null) throw bad(why);
    if (dry) return { changed: false, backup: null };
    o.beforeWrite?.();
    // Changed by someone else since it was read: not written over.
    if (readOwnFile(join(o.home, FILE)) !== before) throw meanwhile(`${FILE} changed meanwhile`);
    replaceOwnFile(o.home, BACKUP, before);
    replaceOwnFile(o.home, FILE, text);
    o.config.view();
    return { changed: true, backup: join(o.home, BACKUP) };
  };

  return { present, editDoc };
}

export function accountHandlers(o: AccountsOptions): [string, RequestHandler][] {
  return accountRequests(o).handlers;
}

/** What a helper's declaration is made of (4.13 "装好以后的一页"). */
export interface HelperSeat {
  line: string;
  name: string;
  host: string;
  cwd: string;
  /** Its account's directory; absent: the host's own. */
  account?: string;
}

/** The same, with what only the local process itself may do. */
export function accountRequests(o: AccountsOptions) {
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

  /** Whether `host` has one login (4.14 `accounts: single`): declared so, or batolin's own. */
  const single = (host: string): boolean => {
    const accounts = o.accounts?.(host);
    return singleLogin(host, accounts === undefined ? undefined : { accounts });
  };

  /** The request's host and env, checked (4.14). */
  const params = (ctx: RequestContext): { host: string; env: Env } => {
    const { host, env } = ctx.request.frame;
    if (typeof host !== "string" || host === "") throw bad("host must be a host kind");
    // One login: nothing names an account; the request turns the host on or off.
    if (single(host)) {
      const none =
        env === undefined ||
        (env !== null &&
          typeof env === "object" &&
          !Array.isArray(env) &&
          Object.keys(env).length === 0);
      if (!none) throw bad(`${host} has one login: no env names an account`);
      return { host, env: {} };
    }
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
  const { present, editDoc } = configEditor(o);

  /**
   * Changes config.json's adapters.<host> with `change`: given that host's settings as the file
   * has them now, the change to make to its object in the file (null for none), as 4.13 says;
   * {changed, backup}. `onMissing`: the host's object for a new file (null: none written).
   */
  const edit = (
    host: string,
    change: (
      settings: AdapterSettings | undefined,
    ) => ((mine: Record<string, unknown>) => void | typeof DROP) | null,
    onMissing: () => Record<string, unknown> | null,
  ): { changed: boolean; backup: string | null } =>
    editDoc(
      (read) => {
        const apply = change(read.adapters.get(host));
        if (apply === null) return null;
        return (doc) => {
          const adapters = (doc["adapters"] ?? {}) as Record<string, Record<string, unknown>>;
          const mine = { ...(adapters[host] ?? {}) };
          if (apply(mine) === DROP) {
            const { [host]: _dropped, ...rest } = adapters;
            doc["adapters"] = rest;
          } else doc["adapters"] = { ...adapters, [host]: mine };
        };
      },
      () => {
        const mine = onMissing();
        return mine === null ? null : { version: 1, adapters: { [host]: mine } };
      },
    );

  /** A change of adapters.<host>.scan to `next` (given the current list; null for none). */
  const editScan = (
    host: string,
    next: (scan: Env[], defaultEnv: Env) => Env[] | null,
    onMissing: () => Env[] | null,
  ) =>
    edit(
      host,
      (settings) => {
        const scan = next(settings?.scan ?? [], settings?.env ?? {});
        if (scan === null) return null;
        return (mine) => {
          if (scan.length > 0) mine["scan"] = scan;
          else delete mine["scan"];
        };
      },
      () => {
        const scan = onMissing();
        return scan === null ? null : { scan };
      },
    );

  /**
   * seat.add (4.13 "声明一个席位", 4.14; decision 0041): the seat its parameters describe, added to
   * config.json's `seats` the same way as account.add writes it (checked whole, against its host's
   * adapter too, backed up, adopted at once). Declared already: bad_request unless `replace`. A
   * caller but an operator: only what sessionSeatProblem allows, its dsh profile one that is
   * there; else not_allowed. `check: true`: every check but that of the profile (which the
   * command line makes next), and nothing written.
   *
   * `limited: true`, an operator's connection that asks for a session's limits (batolin ui, decision
   * 0051): the same check, and besides, a permission mode written out for a host that has one that
   * asks (none written is the account's own, which may skip the asking), a directory that is there,
   * the dsh profile there at the check already, and `sha256` given to write.
   */
  const seatAdd = (ctx: RequestContext) => {
    setupCallerOnly(ctx.caller, "seat.add");
    const { id: _id, op: _op, ...fields } = ctx.request.frame as Record<string, unknown>;
    const unknown = Object.keys(fields).find((k) => !SEAT_ADD_PARAMS.has(k));
    if (unknown !== undefined) throw bad(`seat.add takes no ${unknown}`);
    const { check, limited, sha256, ...f } = fields;
    if (check !== undefined && typeof check !== "boolean") throw bad("check must be true or false");
    if (limited !== undefined && typeof limited !== "boolean") {
      throw bad("limited must be true or false");
    }
    const seen = sha256Of(sha256);
    const page = ctx.caller.kind === "operator" && limited === true;
    const who = page ? "page" : ctx.caller.kind === "operator" ? "operator" : "session";
    return declareSeat(f, who, check === true, seen);
  };

  /**
   * The seat `f` describes, for whom it is. `helper`: one a session had its person asked about
   * (4.13 "装好以后的一页"), held to a session's limits, whose command alone goes further: batolin's
   * commands run unasked in it. No request comes here with that word.
   */
  const declareSeat = (
    f: Record<string, unknown>,
    who: "operator" | "session" | "page" | "helper",
    dry: boolean,
    seen: string | undefined,
  ) => {
    const { name, host, account } = f;
    const line = f["line"] ?? "default";
    if (typeof name !== "string" || typeof host !== "string" || typeof line !== "string") {
      throw bad("name, host and line must be names");
    }
    if (account !== undefined && (typeof account !== "string" || !isAbsolute(account))) {
      throw bad("account must be an absolute path");
    }
    const page = who === "page" || who === "helper";
    const session = who !== "operator";
    const refuse = (why: string) =>
      new ProtocolError("not_allowed", `${why}: run batolin seat add in your own terminal`);
    const facts = o.seatFacts?.(host) ?? builtinSeatFacts(host);
    const taken = o.configured?.() ?? [];
    if (session) {
      const config = o.config.view().config;
      const why = sessionSeatProblem(
        f,
        {
          facts,
          accounts: taken,
          defaultDir: accountDir(host, {}),
          wildcards: config?.wildcards ?? [],
        },
        page ? "the page" : undefined,
      );
      if (why !== null) throw refuse(why);
    }
    if (page) {
      if (!dry && seen === undefined) throw bad("limited: give the sha256 the check gave");
      const asks = facts?.session_permission_modes?.includes("manual") === true;
      if (asks && f["permission_mode"] === undefined) {
        throw bad(`permission_mode must be given for ${host}: none is the account's own default`);
      }
      const cwd = f["cwd"];
      if (typeof cwd !== "string" || !isAbsolute(cwd) || !isDirectory(cwd)) {
        throw bad(`cwd must be a directory that is there: ${JSON.stringify(cwd ?? null)}`);
      }
    }
    // The account: the host's account variable in start.env, and nothing else (4.15).
    const accountEnv: Env = {};
    if (account !== undefined) {
      const variable = facts?.account_env[0];
      if (variable === undefined) throw bad(`${host} has no account to name`);
      const own = accountDir(host, {});
      const named = asTakenIn(host, account, variable, taken, own);
      // Looked at again since it was checked (a link pointed elsewhere meanwhile): not written.
      if (session && !named.taken) {
        throw refuse(`${account} is not a ${host} account batolin has taken in`);
      }
      if (named.written !== null) accountEnv[variable] = named.written;
    }
    const argv = f["argv"] ?? defaultArgv(host, undefined, session && who !== "helper");
    if (argv === null) throw bad(`${host} has no default command: argv must be given`);
    if (session && host === "dsh" && (!dry || page)) {
      const dir = join(accountDir(host, accountEnv) ?? "", "profiles", (argv as string[])[2] ?? "");
      if (!isDirectory(dir)) throw refuse(`there is no dsh profile at ${dir}`);
    }
    const env = { ...((f["env"] ?? {}) as Env), ...accountEnv };
    const given = (k: string) => (f[k] === undefined ? {} : { [k]: f[k] });
    const seat = {
      line,
      name,
      kind: host,
      run: f["run"] ?? "on_message",
      start: {
        argv,
        cwd: f["cwd"],
        ...given("permission_mode"),
        prompt: f["prompt"] ?? defaultPrompt(name),
        ...(Object.keys(env).length === 0 ? {} : { env }),
        ...given("env_pass"),
        ...given("options"),
      },
    };
    // One that would never start is not written, a person's neither (4.8). What is not valid is
    // the configuration's to say.
    if (typeof seat.start.cwd === "string" && Array.isArray(argv) && o.guarded !== undefined) {
      const mode = f["permission_mode"];
      const start = {
        ...{ argv, cwd: seat.start.cwd, env },
        permission_mode: typeof mode === "string" ? mode : null,
        env_pass: Array.isArray(f["env_pass"]) ? (f["env_pass"] as string[]) : [],
      };
      const covers = sandboxCovers(host, sandboxFacts(host, facts), start, o.guarded);
      if (covers !== null) throw bad(covers);
    }
    const add = (doc: Record<string, unknown>): void => {
      const seats = [...((doc["seats"] ?? []) as unknown[])];
      const at = seats.findIndex((e) => isSeat(e, line, name));
      if (at < 0) seats.push(seat);
      else if (f["replace"] === true) seats[at] = seat;
      else throw bad(`${line}:${name} is declared already (--replace writes over it)`);
      doc["seats"] = seats;
    };
    let hash = "";
    const look = (file: string | null) => {
      hash = seenHash(seat, file);
      if (seen !== undefined && seen !== hash) throw changedSince();
    };
    const done = editDoc(
      (_read, text) => {
        look(text);
        return add;
      },
      () => {
        look(null);
        return { version: 1, seats: [seat] };
      },
      (config) => o.hostCheck?.(config, host) ?? null,
      dry,
      seen === undefined ? undefined : changedSince,
    );
    return { ...done, declaration: seat, sha256: hash };
  };

  /**
   * seat.remove (4.13 "去掉一个声明", 4.14; decision 0051): the declaration of exactly this name out
   * of config.json's `seats`, written as seat.add writes. What becomes of the seat then is
   * undeclared.ts's. `check`: nothing written, only what would go.
   */
  const seatRemove = async (ctx: RequestContext) => {
    if (ctx.caller.kind !== "operator") {
      throw new ProtocolError("not_allowed", "seat.remove is for operators");
    }
    const { line: given, name, check, sha256 } = ctx.request.frame as Record<string, unknown>;
    const line = given ?? "default";
    if (typeof name !== "string" || typeof line !== "string")
      throw bad("name and line must be names");
    if (check !== undefined && typeof check !== "boolean") throw bad("check must be true or false");
    const seen = sha256Of(sha256);
    const there = await notHere(o.elsewhere, line, name, "remove it");
    const now = o.seatNow?.(line, name) ?? NOTHING_NOW;
    const none = (read: Config | null) => {
      const made = read?.wildcards.find((w) => w.line === line && wildcardMatches(w, name));
      if (made === undefined && there !== null) return there;
      return new ProtocolError(
        "not_found",
        made === undefined
          ? `${line}:${name} is not declared in ${FILE}`
          : `${line}:${name} has no declaration of its own: it is made by the wildcard seat ${made.prefix}* on line ${line}`,
      );
    };
    let hash = "";
    const done = editDoc(
      (read, text) => {
        const seats = ((JSON.parse(text) as { seats?: unknown[] }).seats ?? []) as unknown[];
        const its = seats.find((e) => isSeat(e, line, name));
        // Taken out by hand a while ago: nothing to write, only not to wait any longer.
        if (its === undefined && now.drops_at !== null) {
          hash = seenHash({ gone: `${line}:${name}` }, text);
          if (seen !== undefined && seen !== hash) throw changedSince();
          return null;
        }
        if (its === undefined) throw seen === undefined ? none(read) : changedSince();
        hash = seenHash(its, text);
        if (seen !== undefined && seen !== hash) throw changedSince();
        return (doc) => {
          const kept = (doc["seats"] as unknown[]).filter((e) => !isSeat(e, line, name));
          if (kept.length > 0) doc["seats"] = kept;
          else delete doc["seats"];
        };
      },
      () => {
        throw none(null);
      },
      undefined,
      check === true,
      seen === undefined ? undefined : changedSince,
    );
    if (check !== true) o.seatReleased?.(line, name);
    return { ...done, ...now, sha256: hash };
  };

  const handlers: [string, RequestHandler][] = [
    ["seat.add", seatAdd],
    ["seat.remove", seatRemove],
    [
      "account.add",
      (ctx: RequestContext) => {
        setupCallerOnly(ctx.caller, "account.add");
        const { host, env } = params(ctx);
        const label = labelOf(ctx);
        const profile = profileOf(ctx);
        const dsh = dshParamOf(ctx, profile);
        const { instead_of_default: instead = false, check = false } = ctx.request.frame;
        if (typeof instead !== "boolean" || typeof check !== "boolean" || (check && !instead)) {
          throw bad("instead_of_default and check are true or false, check only with the other");
        }
        const first = instead ? insteadOfDefault(ctx, host, env, check) : null;
        if (check && first !== null) return first;
        const result = first ?? addAccount(ctx, host, env);
        // Its identifier made (or kept), then the display name it was given, if any.
        o.refs?.sync();
        if (label !== null)
          o.refs?.setLabel(host, single(host) ? null : accountDir(host, env), label);
        // dsh: the profile its plugin goes into, recorded to take it out again (4.11 "dsh").
        if (profile !== null) o.refs?.addProfile(host, accountDir(host, env), profile, dsh);
        return result;
      },
    ],
    [
      "account.remove",
      (ctx: RequestContext) => {
        setupCallerOnly(ctx.caller, "account.remove");
        const { host, env } = params(ctx);
        // dsh: read before it goes, the profiles its plugin is in, for the command to take it
        // out of (4.11 "dsh"). Another host's reply is as it was.
        const profiles =
          host === "dsh" ? (o.refs?.profilesOf(host, accountDir(host, env)) ?? []) : null;
        // And the dsh that put it there, to take it out with first (4.13 step 2).
        const dsh = host === "dsh" ? (o.refs?.dshOf(host, accountDir(host, env)) ?? null) : null;
        const result = removeAccount(ctx);
        // Taken out: its identifier goes with it, and taking it in again gives a new one.
        o.refs?.sync();
        if (profiles === null) return result;
        return dsh === null ? { ...result, profiles } : { ...result, profiles, dsh };
      },
    ],
  ];

  /** Looked at only (no `sha256`), or written as it was looked at (4.14 seat.add's `sha256`). */
  const helper = (seat: HelperSeat, sha256?: string) =>
    declareSeat({ ...seat, permission_mode: "manual" }, "helper", sha256 === undefined, sha256);

  return { handlers, helper };

  /** The adapter's declared default_account of `host`, as explicitDefault reads it. */
  function declaredDefault(host: string): { default_account?: "implicit" | "explicit" } {
    const d = o.defaultAccount?.(host);
    return d === undefined ? {} : { default_account: d };
  }

  function addAccount(ctx: RequestContext, host: string, env: Env) {
    // dsh (4.11 "dsh"): whether adapters.dsh.env is written says whether the default account
    // (~/.dsh) is taken in; {} is it. Every other DSH_HOME goes into scan, whatever the order.
    if (explicitDefault(host, declaredDefault(host))) {
      checkSessionDir(ctx.caller, env);
      const want = key(host, env);
      const isDefault = want === key(host, {});
      return edit(
        host,
        (settings) => {
          if (isDefault) {
            if (settings?.envGiven === true) return null;
            return (mine) => {
              mine["env"] = {};
            };
          }
          const scan = settings?.scan ?? [];
          if (scan.some((e) => key(host, e) === want)) return null;
          return (mine) => {
            mine["scan"] = [...scan, env];
          };
        },
        () => (isDefault ? { env: {} } : { scan: [env] }),
      );
    }
    // One login: turned on (4.13 `account add --host`), the rest of its settings kept.
    if (single(host)) {
      return edit(
        host,
        (settings) =>
          settings?.enabled === true
            ? null
            : (mine) => {
                mine["enabled"] = true;
              },
        () => ({ enabled: true }),
      );
    }
    checkSessionDir(ctx.caller, env);
    const want = key(host, env);
    // The host's own directory goes in as such: named, it is another account to Claude Code (its
    // .claude.json is elsewhere, 4.13).
    const entry = key(host, {}) === want ? {} : env;
    return editScan(
      host,
      (scan, defaultEnv) =>
        key(host, defaultEnv) === want || scan.some((e) => key(host, e) === want)
          ? null
          : [...scan, entry],
      () => (key(host, {}) === want ? null : [env]),
    );
  }

  /**
   * account.add's `instead_of_default` (4.14, #1278): the account is the first taken in, and the
   * only one asked for, so it becomes the default one and the host's own directory is left alone.
   * Whether it did: not where that one was taken in before, by config.json, by its hooks, or maybe
   * at an earlier start. Null: it is to be added as any other. `check`: only whether it would.
   */
  function insteadOfDefault(ctx: RequestContext, host: string, env: Env, check: boolean) {
    checkSessionDir(ctx.caller, env);
    const not = { changed: false, backup: null, default_out: false };
    if (
      host !== "claude-code" ||
      key(host, env) === key(host, {}) ||
      o.setUpBefore === undefined ||
      o.setUpBefore()
    ) {
      return check ? not : null;
    }
    let free = true;
    const done = edit(
      host,
      (settings) => {
        free = settings?.envGiven !== true && (settings?.scan ?? []).length === 0;
        if (!free || check) return null;
        return (mine) => {
          mine["env"] = env;
        };
      },
      () => (check ? null : { env }),
    );
    if (!free) return check ? not : null;
    return { ...done, default_out: true };
  }

  function removeAccount(ctx: RequestContext) {
    const { host, env } = params(ctx);
    // One login: turned off, the key taken out (not written false: off is the default).
    if (single(host)) {
      return edit(
        host,
        (settings) =>
          settings?.enabled === undefined
            ? null
            : (mine) => {
                delete mine["enabled"];
              },
        () => null,
      );
    }
    const want = key(host, env);
    // dsh: the default account out is adapters.dsh.env out, nothing of scan taking its place;
    // with neither left, adapters.dsh goes, and so does its adapter (4.11 "dsh").
    if (explicitDefault(host, declaredDefault(host))) {
      const isDefault = want === key(host, {});
      return edit(
        host,
        (settings) => {
          if (settings === undefined) return null;
          const scan = settings.scan ?? [];
          const kept = isDefault ? scan : scan.filter((e) => key(host, e) !== want);
          const envKept = isDefault ? false : settings.envGiven === true;
          if (isDefault ? settings.envGiven !== true : kept.length === scan.length) return null;
          return (mine) => {
            if (!envKept) delete mine["env"];
            if (kept.length > 0) mine["scan"] = kept;
            else delete mine["scan"];
            // Nothing else written in it (builtin, claim): the entry goes.
            return Object.keys(mine).length === 0 ? DROP : undefined;
          };
        },
        () => null,
      );
    }
    const only = () =>
      bad(
        `that is the only ${host} account taken in: take another one in first (batolin account add), or batolin uninstall`,
      );
    return edit(
      host,
      (settings) => {
        const scan = settings?.scan ?? [];
        const others = scan.filter((e) => key(host, e) !== want);
        const isDefault = key(host, settings?.env ?? {}) === want;
        if (!isDefault && others.length === scan.length) return null;
        // The next one takes its place: written down, the host's own directory is out.
        const [next, ...rest] = isDefault ? others : [];
        if (isDefault && next === undefined) throw only();
        const kept = isDefault ? rest : others;
        return (mine) => {
          if (next !== undefined) mine["env"] = next;
          if (kept.length > 0) mine["scan"] = kept;
          else delete mine["scan"];
        };
      },
      () => {
        if (key(host, {}) === want) throw only();
        return null;
      },
    );
  }
}

/** account.add's display name (4.13 `--label`), or null when it gives none. */
/**
 * account.add's `dsh` (with `profile` only, 4.13 step 2): the absolute path of the dsh that put
 * the plugin there, or null.
 */
function dshParamOf(ctx: RequestContext, profile: string | null): string | null {
  const dsh = ctx.request.frame["dsh"];
  if (dsh === undefined || dsh === null) return null;
  if (profile === null) throw bad("dsh is given with profile only");
  // A program account rm and uninstall run later: an operator's only (a guardrail, 5).
  if (ctx.caller.kind !== "operator") {
    throw new ProtocolError("not_allowed", "dsh is given by an operator only");
  }
  if (typeof dsh !== "string" || !isAbsolute(dsh) || dsh.length > 4096 || basename(dsh) !== "dsh") {
    throw bad("dsh must be an absolute path to a file named dsh");
  }
  return dsh;
}

/** account.add's `profile` (dsh only, 4.11): a dsh profile's name, or null. */
function profileOf(ctx: RequestContext): string | null {
  const profile = ctx.request.frame["profile"];
  if (profile === undefined || profile === null) return null;
  if (ctx.request.frame["host"] !== "dsh") throw bad("profile is for a dsh account only");
  if (typeof profile !== "string" || !PROFILE_NAME.test(profile)) {
    throw bad("profile must be a dsh profile's name");
  }
  return profile;
}

function labelOf(ctx: RequestContext): string | null {
  const label = ctx.request.frame["label"];
  if (label === undefined || label === null) return null;
  if (typeof label !== "string") throw bad("label must be a string");
  const problem = labelProblem(label);
  if (problem !== null) throw bad(problem);
  return label;
}
