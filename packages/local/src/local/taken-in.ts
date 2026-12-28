// Which accounts of a host count, when its default one is a person's to take in (4.14
// `default_account: explicit`, dsh): only those of the adopted config.json. One judgement for a
// claim, for starting a seat (4.8) and for what still runs in an account no longer taken in.

import type { AdapterDeclaration, HostEnv } from "../adapters/claude-code/types.ts";
import { ACCOUNT_ENV as CODEX_ACCOUNT_ENV } from "../adapters/codex/declaration.ts";
import { ACCOUNT_ENV as DSH_ACCOUNT_ENV } from "../adapters/dsh/declaration.ts";
import type { Config } from "../protocol/config.ts";
import { accountDir } from "./accounts.ts";
import { explicitDefault } from "./builtin-adapters.ts";

/** An environment with exactly the account variables, an absent one as "" (the default). */
export function accountOnly(
  env: Readonly<Record<string, string | undefined>>,
  account: readonly string[],
): HostEnv {
  const out: HostEnv = {};
  for (const k of account) out[k] = Object.hasOwn(env, k) ? (env[k] ?? "") : "";
  return out;
}

/** An environment as a key: its variables sorted. */
export function canonical(env: HostEnv): string {
  return JSON.stringify(
    Object.keys(env)
      .sort()
      .map((k) => [k, env[k]]),
  );
}

type Declared = Pick<AdapterDeclaration, "account_env" | "default_account">;

/** The variables that select an account, for a builtin host known before any hello. */
const BUILTIN_ACCOUNT_ENV: Readonly<Record<string, readonly string[]>> = {
  dsh: DSH_ACCOUNT_ENV,
  codex: CODEX_ACCOUNT_ENV,
};

/** The account variables of an explicit host; null for a host whose default account counts. */
function explicitVariables(host: string, declared: Declared | undefined): readonly string[] | null {
  if (!explicitDefault(host, declared)) return null;
  return declared?.account_env ?? BUILTIN_ACCOUNT_ENV[host] ?? [];
}

/** The accounts of an explicit host taken in: the one `env` names once written, and `scan`'s. */
export function takenIn(config: Config, host: string, account: readonly string[]): HostEnv[] {
  const settings = config.adapters.get(host);
  const envs: HostEnv[] =
    settings?.envGiven === true ? [accountOnly(settings.env ?? {}, account)] : [];
  for (const env of settings?.scan ?? []) envs.push(accountOnly(env, account));
  return envs;
}

/**
 * The entry that takes the host's own default directory in by naming it (`{"DSH_HOME":
 * "/home/alice/.dsh"}`), for what runs in the default account without naming it; the first of
 * several, `env` before `scan`. Null when the default is taken in as such (`{}`), or not at all,
 * or `env` names an account. What starts there is given the entry's variables, so the account goes
 * under one name: every comparison is of what is written (4.8 "账号要先接入").
 */
export function spelledDefault(
  config: Config | null,
  host: string,
  declared: Declared | undefined,
  env: Readonly<Record<string, string | undefined>>,
): HostEnv | null {
  const account = explicitVariables(host, declared);
  if (config === null || account === null) return null;
  const unnamed = (e: HostEnv) => Object.values(e).every((v) => v === "");
  if (!unnamed(accountOnly(env, account))) return null;
  const envs = takenIn(config, host, account);
  const own = accountDir(host, {});
  if (own === null || envs.some(unnamed)) return null;
  return envs.find((e) => accountDir(host, e) === own) ?? null;
}

/**
 * The entry of the same directory as what `env` names, for one not taken in as it is written there
 * (a link to it, a slash more, or the default one named): taking that in once more changes
 * nothing, it has to be written as the entry is. Its variable, "" for the default one; else null.
 */
export function sameTakenIn(
  config: Config | null,
  host: string,
  declared: Declared | undefined,
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  const account = explicitVariables(host, declared);
  const variable = account?.[0];
  if (config === null || account === null || variable === undefined) return null;
  const dir = accountDir(host, accountOnly(env, account));
  if (dir === null) return null;
  const same = takenIn(config, host, account).find((e) => accountDir(host, e) === dir);
  return same?.[variable] ?? null;
}

/** The account a seat would run in, not taken in (4.14 launcher `account_not_taken_in`). */
export interface NotTakenIn {
  /** The variable that selects it, e.g. DSH_HOME. */
  variable: string;
  /** The directory it names; null when none is written (the host's own default one). */
  wanted: string | null;
  /** The directories of those that are. */
  accounts: string[];
}

/**
 * Why what runs with `env` may not start or go on: its account is of an explicit host and not
 * one taken in, compared as written (as adapter.claim does). Null when it may, when the host's
 * default account counts, or when nothing is known to judge by (no configuration, no variable).
 */
export function notTakenIn(
  config: Config | null,
  host: string,
  declared: Declared | undefined,
  env: Readonly<Record<string, string | undefined>>,
): NotTakenIn | null {
  const account = explicitVariables(host, declared);
  const variable = account?.[0];
  if (config === null || account === null || variable === undefined) return null;
  const want = accountOnly(env, account);
  const envs = takenIn(config, host, account);
  if (envs.some((e) => canonical(e) === canonical(want))) return null;
  // The default one, taken in by its directory's name.
  if (spelledDefault(config, host, declared, env) !== null) return null;
  return {
    variable,
    wanted: want[variable] || null,
    accounts: envs.map((e) => e[variable] || (accountDir(host, {}) ?? "")).filter((d) => d !== ""),
  };
}
