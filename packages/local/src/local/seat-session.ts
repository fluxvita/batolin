// What a session may give seat.add (4.13 "声明一个席位", 4.14 `seat.add`; decision 0041): it
// declares a seat no stronger than itself. An allowlist: the name (not one a wildcard seat already
// covers: its own declaration would come before the person's), line, host, working directory,
// `run` (on_message or manual), the prompt (at most PROMPT_MAX_BYTES), an account already taken in,
// a permission mode the host's adapter declares for sessions, dsh's provider and model, and the
// host's own start.argv for a session. Anything else is refused, whatever it holds: env and
// env_pass (they reach the seat's process), replace (a seat a person declared), other options.
//
// The one check, run on the final parameters by both sides before anything is written: the local
// process for a connection it takes for a session's, and the command line, which can tell from
// its process tree when the local process cannot (a session that cleared its variables).
// Guardrails within one operating system user (8.1): a session can edit config.json itself.

import { realpathSync } from "node:fs";
import { declaration as antigravity } from "../adapters/antigravity/declaration.ts";
import { declaration as claudeCode } from "../adapters/claude-code/declaration.ts";
import { declaration as codex } from "../adapters/codex/declaration.ts";
import { declaration as dsh } from "../adapters/dsh/declaration.ts";
import { declaration as opencode } from "../adapters/opencode/declaration.ts";
import { type WildcardSeat, wildcardMatches } from "../protocol/config.ts";
import { isSessionArgv } from "./seat-defaults.ts";
import type { SandboxFacts } from "./writable.ts";

/** The longest prompt a session's seat may have (bytes, UTF-8; guardrail). */
export const PROMPT_MAX_BYTES = 8 * 1024;

/** What a seat is judged by: its host adapter's declaration (4.14 `hello`). */
export interface SeatHostFacts extends SandboxFacts {
  account_env: readonly string[];
  session_permission_modes?: readonly string[];
  default_account?: "implicit" | "explicit";
  accounts?: "config_dir" | "single";
  seat_socket_for?: "sandbox" | "tool";
}

/** An account taken in, as local.status has it (4.14 `configured_accounts`). */
export interface TakenIn {
  host: string;
  config_dir: string | null;
  env?: Record<string, string>;
}

/** What is set up here that a session's seat is judged by, besides its own parameters. */
export interface SeatScope {
  /** Its host adapter's declaration; undefined: none known, and nothing is taken. */
  facts: SeatHostFacts | undefined;
  /** The accounts taken in (4.14 `configured_accounts`): of each host, its real directory. */
  accounts: readonly TakenIn[];
  /** The real directory of the host's own account, where a seat without one runs; null: unknown. */
  defaultDir: string | null;
  /** The wildcard seats declared (4.8). */
  wildcards: readonly Pick<WildcardSeat, "line" | "prefix">[];
}

/** batolin's own adapters' declarations, for a host whose adapter has not said hello yet. */
export function builtinSeatFacts(host: string): SeatHostFacts | undefined {
  switch (host) {
    case "claude-code":
      return claudeCode(null);
    case "antigravity":
      return antigravity();
    case "dsh":
      return dsh();
    case "codex":
      return codex();
    case "opencode":
      return opencode();
    default:
      return undefined;
  }
}

/**
 * How a host's seats are sandboxed (4.8, 4.11): what its adapter declared, and for one batolin has
 * an adapter for, what batolin knows itself. A declaration that says less, an external adapter's or
 * one kept from an older version, does not loosen it.
 */
export function sandboxFacts(host: string, declared: SandboxFacts | undefined): SandboxFacts {
  const known = builtinSeatFacts(host);
  const mode = known?.default_permission_mode ?? declared?.default_permission_mode;
  return {
    sandbox_write_modes: [
      ...(known?.sandbox_write_modes ?? []),
      ...(declared?.sandbox_write_modes ?? []),
    ],
    guarded_write_modes: [
      ...(known?.guarded_write_modes ?? []),
      ...(declared?.guarded_write_modes ?? []),
    ],
    ...(mode === undefined ? {} : { default_permission_mode: mode }),
  };
}

/** The start.options a session may set, by host. */
const SESSION_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  dsh: ["provider", "model"],
  codex: ["model"],
  opencode: ["model"],
};

/** The parameters of seat.add a session may give (4.14). */
const SESSION_PARAMS: ReadonlySet<string> = new Set([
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
]);

/** `path`'s real path, or null when it is not there. */
function real(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/**
 * Whether the host's own directory, where a seat with no account written runs, is taken in: an
 * account taken in is it, by real path or by naming none (its account variables not there or
 * empty); with no account of the host taken in at all, only where it counts without (4.14
 * `default_account`; one with one login counts once enabled, 4.15).
 */
export function ownTakenIn(
  host: string,
  facts: SeatHostFacts,
  accounts: readonly TakenIn[],
  ownDir: string | null,
): boolean {
  const mine = accounts.filter((a) => a.host === host);
  if (mine.length === 0) return facts.default_account !== "explicit" && facts.accounts !== "single";
  return mine.some(
    (a) =>
      (ownDir !== null && a.config_dir === ownDir) ||
      (a.env !== undefined && facts.account_env.every((k) => (a.env?.[k] ?? "") === "")),
  );
}

/**
 * Why a session may not declare the seat `params` (seat.add's) describe; null when it may. `who`:
 * whom it is said of, the page being held to the same (4.14 `limited`, decision 0051).
 */
export function sessionSeatProblem(
  params: Readonly<Record<string, unknown>>,
  { facts, accounts, defaultDir, wildcards }: SeatScope,
  who = "a session",
): string | null {
  const host = params["host"] as string;
  if (facts === undefined) return `no ${host} adapter has said what it allows`;
  const other = Object.keys(params).find((k) => !SESSION_PARAMS.has(k));
  if (other !== undefined) return `${who} may not give ${other}`;
  const line = params["line"] ?? "default";
  const name = params["name"] as string;
  const over = wildcards.find((w) => w.line === line && wildcardMatches(w, name));
  if (over !== undefined) {
    return `${line}:${name} is a seat of the declared ${over.prefix}* already, which ${who} may not declare otherwise`;
  }
  const account = params["account"];
  if (account !== undefined) {
    const dir = real(account as string);
    if (dir === null || !accounts.some((a) => a.host === host && a.config_dir === dir)) {
      return `${account} is not a ${host} account batolin has taken in`;
    }
  } else if (!ownTakenIn(host, facts, accounts, defaultDir)) {
    return `the default account (${defaultDir ?? "unknown"}) is not a ${host} account batolin has taken in`;
  }
  const { run, prompt, permission_mode: mode, options, argv } = params;
  if (run !== undefined && run !== "on_message" && run !== "manual") {
    return `${who}'s seat runs on_message or manual`;
  }
  if (typeof prompt === "string" && Buffer.byteLength(prompt, "utf8") > PROMPT_MAX_BYTES) {
    return `${who}'s seat has a prompt of at most ${PROMPT_MAX_BYTES} bytes`;
  }
  if (mode !== undefined && !(facts.session_permission_modes ?? []).includes(mode as string)) {
    return `${who} may not declare a ${host} seat with the permission mode ${JSON.stringify(mode)}`;
  }
  if (options !== undefined) {
    if (typeof options !== "object" || options === null || Array.isArray(options)) {
      return "options must be an object";
    }
    const allowed = SESSION_OPTIONS[host] ?? [];
    const extra = Object.keys(options).find((k) => !allowed.includes(k));
    if (extra !== undefined) return `${who} may not set the option ${extra}`;
  }
  if (argv !== undefined && !isSessionArgv(host, argv)) {
    return `${who} may not give a seat's command (argv)`;
  }
  return null;
}

/**
 * How `account`, named for a seat, is written (a person's and a session's alike), and whether it
 * is one taken in, by real path. As the account taken in is written itself (its scan entry's, or
 * `env`'s, `variable`), the launcher comparing the two as they are; one not taken in as it is
 * named. Null: no variable, which always means the host's own directory (`ownDir`), never the
 * one adapters.<host>.env names: so only for that one. An empty value there is none (4.11).
 */
export function asTakenIn(
  host: string,
  account: string,
  variable: string,
  accounts: readonly TakenIn[],
  ownDir: string | null,
): { taken: boolean; written: string | null } {
  const dir = real(account);
  const entry = accounts.find((a) => a.host === host && dir !== null && a.config_dir === dir);
  const written = entry?.env?.[variable];
  if (written !== undefined && written !== "") return { taken: true, written };
  const own = dir !== null && dir === ownDir;
  return { taken: entry !== undefined, written: own ? null : account };
}
