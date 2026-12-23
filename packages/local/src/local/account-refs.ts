// The accounts' identifiers and display names (4.13 "账号的标识和显示名", decision record 0033):
// each account taken in gets a random `account_ref` (128 bits, base64url), kept in
// `<data directory>/accounts.json` across restarts and changed when it is taken out and in
// again. Never a hash of its path: a path has too little entropy, another device could guess it
// back. The display name (`label`) is what `account add --label` gave, or one made from the
// directory.
//
// The file is kept in step with the accounts of the configuration in effect whenever they are
// read (sync): an account it no longer has is dropped, so taking it in again gives a new one.

import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { UNSEEN } from "../cloud/join.ts";
import { readOwnFile, replaceOwnFile } from "../files.ts";
import { fileThere, stablePath } from "./host-exe.ts";

export const ACCOUNTS_FILE = "accounts.json";

/** The longest display name, in bytes (4.14 account.report: 64 bytes, no control characters). */
export const LABEL_MAX_BYTES = 64;

/** One account of the configuration in effect (local.status's configured_accounts). */
export interface ConfiguredAccount {
  host: string;
  /** Its configuration directory (real path); null for a host with one login, or unknown. */
  config_dir: string | null;
  /** It is the host's default account (adapters.<host>.env). */
  default: boolean;
}

interface Entry {
  host: string;
  config_dir: string | null;
  account_ref: string;
  label: string;
  /** dsh: the profiles batolin's plugin was installed into (4.11 "dsh"), to take it out again. */
  profiles?: string[];
  /** dsh: the dsh the plugin was last installed with, its directory's real path (4.13 step 2). */
  dsh?: string;
}

/** A dsh profile's name as batolin takes it: a directory name under DSH_HOME/profiles. */
export const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Why a display name cannot be taken, or null. */
export function labelProblem(label: string): string | null {
  if (label.trim() === "") return "the label is empty";
  if (Buffer.byteLength(label) > LABEL_MAX_BYTES) {
    return `the label is over ${LABEL_MAX_BYTES} bytes`;
  }
  // A lone surrogate too: the hub refuses it in account.report (5.10).
  if (new RegExp(`[${UNSEEN}\\p{Cs}]`, "u").test(label)) {
    return "the label has characters that are not seen as they are";
  }
  return null;
}

/**
 * The display name an account gets when none was given (4.13): `default` for the host's default
 * account, `<name>` for `~/.claude-accounts/<name>`, otherwise the directory's last part; the
 * host's name for a host with one login.
 */
export function derivedLabel(a: ConfiguredAccount, home: string = homedir()): string {
  if (a.config_dir === null) return a.host;
  if (a.default) return "default";
  if (dirname(a.config_dir) === join(home, ".claude-accounts")) return basename(a.config_dir);
  const last = basename(a.config_dir);
  return last === "" ? a.config_dir : last;
}

const keyOf = (host: string, configDir: string | null) => `${host}\u0000${configDir ?? ""}`;

export class AccountRefs {
  private readonly dir: string;
  private readonly log: (line: string) => void;
  private readonly home: string;
  private entries: Entry[] | null = null;

  constructor(dir: string, options: { log?: (line: string) => void; home?: string } = {}) {
    this.dir = dir;
    this.log = options.log ?? (() => {});
    this.home = options.home ?? homedir();
  }

  /**
   * The identifier and display name of each account of `accounts`, the file brought in step with
   * them first (new ones get a random identifier, gone ones are dropped).
   */
  sync(
    accounts: readonly ConfiguredAccount[],
  ): Map<string, { account_ref: string; label: string }> {
    const had = this.load();
    const byKey = new Map(had.map((e) => [keyOf(e.host, e.config_dir), e]));
    const next: Entry[] = [];
    const seen = new Set<string>();
    for (const a of accounts) {
      const k = keyOf(a.host, a.config_dir);
      if (seen.has(k)) continue;
      seen.add(k);
      next.push(
        byKey.get(k) ?? {
          host: a.host,
          config_dir: a.config_dir,
          account_ref: randomBytes(16).toString("base64url"),
          label: derivedLabel(a, this.home),
        },
      );
    }
    if (!sameEntries(had, next)) this.save(next);
    return new Map(next.map((e) => [keyOf(e.host, e.config_dir), e]));
  }

  /** The identifier and display name of one account, as sync gives them; null when not there. */
  static of(
    refs: Map<string, { account_ref: string; label: string }>,
    host: string,
    configDir: string | null,
  ): { account_ref: string; label: string } | null {
    return refs.get(keyOf(host, configDir)) ?? null;
  }

  /** Sets an account's display name (account add --label); it must be in the file (sync). */
  setLabel(host: string, configDir: string | null, label: string): boolean {
    const entries = this.load();
    const e = entries.find((x) => keyOf(x.host, x.config_dir) === keyOf(host, configDir));
    if (e === undefined) return false;
    if (e.label === label) return true;
    e.label = label;
    this.save(entries);
    return true;
  }

  /**
   * Records that the plugin went into `profile` (account add --profile), with the dsh that put it
   * there when given (the latest replaces an earlier one); false when the account is not there.
   */
  addProfile(
    host: string,
    configDir: string | null,
    profile: string,
    dsh: string | null = null,
  ): boolean {
    if (!PROFILE_NAME.test(profile)) return false;
    if (dsh !== null && (!isAbsolute(dsh) || basename(dsh) !== "dsh")) return false;
    // As hosts.json's (host-exe.ts): its directory's real path, the file itself not followed.
    if (dsh !== null) dsh = stablePath(dsh);
    const entries = this.load();
    const e = entries.find((x) => keyOf(x.host, x.config_dir) === keyOf(host, configDir));
    if (e === undefined) return false;
    const has = e.profiles?.includes(profile) === true;
    if (has && (dsh === null || e.dsh === dsh)) return true;
    if (!has) e.profiles = [...(e.profiles ?? []), profile];
    if (dsh !== null) e.dsh = dsh;
    this.save(entries);
    return true;
  }

  /** The dsh recorded for an account (read before it is taken out), or null. */
  dshOf(host: string, configDir: string | null): string | null {
    const entries = this.load();
    const e = entries.find((x) => keyOf(x.host, x.config_dir) === keyOf(host, configDir));
    // One an older batolin kept under a directory that is a link: given right, and written so.
    if (e?.dsh !== undefined && fileThere(e.dsh)) {
      const now = stablePath(e.dsh);
      if (now !== e.dsh) {
        e.dsh = now;
        this.save(entries);
      }
    }
    return e?.dsh ?? null;
  }

  /** The profiles recorded for an account (read before it is taken out: sync drops it then). */
  profilesOf(host: string, configDir: string | null): string[] {
    const e = this.load().find((x) => keyOf(x.host, x.config_dir) === keyOf(host, configDir));
    return [...(e?.profiles ?? [])];
  }

  private load(): Entry[] {
    if (this.entries !== null) return this.entries.map((e) => ({ ...e }));
    let text: string | null;
    try {
      text = readOwnFile(join(this.dir, ACCOUNTS_FILE));
    } catch (err) {
      this.log(`${ACCOUNTS_FILE}: not read (${(err as Error).message}); starting afresh`);
      text = null;
    }
    this.entries = text === null ? [] : parse(text, this.log);
    return this.entries.map((e) => ({ ...e }));
  }

  private save(entries: Entry[]): void {
    replaceOwnFile(
      this.dir,
      ACCOUNTS_FILE,
      `${JSON.stringify({ version: 1, accounts: entries }, null, 2)}\n`,
    );
    this.entries = entries.map((e) => ({ ...e }));
  }
}

function sameEntries(a: Entry[], b: Entry[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The file's accounts; what is not in its form is dropped (and gets a new identifier). */
function parse(text: string, log: (line: string) => void): Entry[] {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    log(`${ACCOUNTS_FILE}: not JSON; starting afresh`);
    return [];
  }
  const accounts = (doc as { version?: unknown; accounts?: unknown } | null)?.accounts;
  if ((doc as { version?: unknown } | null)?.version !== 1 || !Array.isArray(accounts)) {
    log(`${ACCOUNTS_FILE}: not version 1; starting afresh`);
    return [];
  }
  return accounts.filter((a): a is Entry => {
    const e = a as Record<string, unknown> | null;
    return (
      e !== null &&
      typeof e === "object" &&
      typeof e["host"] === "string" &&
      (typeof e["config_dir"] === "string" || e["config_dir"] === null) &&
      typeof e["account_ref"] === "string" &&
      /^[A-Za-z0-9_-]{22,}$/.test(e["account_ref"]) &&
      typeof e["label"] === "string" &&
      labelProblem(e["label"]) === null &&
      (e["profiles"] === undefined ||
        (Array.isArray(e["profiles"]) &&
          e["profiles"].every((x) => typeof x === "string" && PROFILE_NAME.test(x)))) &&
      (e["dsh"] === undefined ||
        (typeof e["dsh"] === "string" && isAbsolute(e["dsh"]) && basename(e["dsh"]) === "dsh"))
    );
  });
}
