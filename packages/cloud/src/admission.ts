// The deployment's admission list (5.1, 5.10): who may log in, renew a device's token, connect,
// or use a web session. Entries match stable identifiers: an account (provider, subject), an
// organisation or Feishu tenant the provider said the user belongs to at their last login, or an
// email the provider said is verified. The list itself is in the deployment configuration and a
// change to it takes effect at the next check, enforced here: a boundary. Organisation and tenant
// membership is what the provider said at the user's last login, so leaving counts only from
// their next login: a guardrail.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Admission } from "@fluxvita/batolin/src/hub/device/auth.ts";
import {
  type AdmissionEntry,
  type CloudConfig,
  type ProviderConfig,
  parseConfig,
} from "./config.ts";

/** What a provider said of a user at their last login. */
export interface Identity {
  /** The configured provider's id. */
  provider: string;
  /** The issuer the identity is from; with `subject`, the user's identity. */
  issuer: string;
  /** The provider's stable account identifier. */
  subject: string;
  email: string | null;
  emailVerified: boolean;
  /**
   * Organisations by stable identifier: GitHub organisation ids, the Feishu tenant_key, the
   * values of an OIDC provider's org_claim.
   */
  orgs: readonly string[];
}

/** Whether `identity` matches an entry of `list`; with no list (null), anyone is admitted. */
export function admitted(list: readonly AdmissionEntry[] | null, identity: Identity): boolean {
  if (list === null) return true;
  const email = identity.emailVerified ? (identity.email?.toLowerCase() ?? null) : null;
  return list.some((e) => {
    if ("account" in e) return e.provider === identity.provider && e.account === identity.subject;
    if ("org" in e) return e.provider === identity.provider && identity.orgs.includes(e.org);
    if ("tenant" in e) return e.provider === identity.provider && identity.orgs.includes(e.tenant);
    return (
      email !== null && e.email === email && (e.provider ?? identity.provider) === identity.provider
    );
  });
}

/** What to warn of at start about the list, or null. */
export function admissionWarning(config: CloudConfig): string | null {
  if (config.admission === null) {
    return "no admission list: anyone the identity providers know may log in, register devices and create lines (5.1)";
  }
  if (config.admission.length === 0) return "the admission list is empty: nobody can log in";
  return null;
}

/**
 * The admission list as the configuration file holds it now. The file is read at every check
 * (it is small) and its content compared by hash, so any edit takes effect at once, without a
 * restart, however it was written (renamed into place or rewritten in place, its modification
 * time kept or not). The first check reads it too: an edit between the start reading the
 * configuration and this list existing is not missed. A file that no longer parses admits nobody
 * until it is fixed: the list is a boundary, and an edit that broke it may have been meant to
 * remove someone. Only the list is taken from a changed file; the providers need a restart.
 *
 * A configuration file bind-mounted alone into a container does not see the host's file
 * replaced by a rename (the mount keeps the old inode): mount its directory instead.
 */
export class AdmissionList {
  private readonly file: string | null;
  private readonly log: (line: string) => void;
  private readonly providers: ReadonlyMap<string, ProviderConfig>;
  private list: readonly AdmissionEntry[] | null;
  private broken: string | null = null;
  private seen: string | null = null;

  /** `file` null: the list never changes (tests, a configuration not read from a file). */
  constructor(config: CloudConfig, file: string | null, log: (line: string) => void) {
    this.file = file;
    this.log = log;
    this.providers = new Map(config.providers.map((p) => [p.id, p]));
    this.list = config.admission;
  }

  /**
   * Whether `identity` is admitted by the list as it is now. An identity from a provider the
   * configuration no longer has, or whose issuer is no longer that provider's, is not: an entry
   * written for the provider as it is now must not match a subject at another issuer.
   */
  admits(identity: Identity): boolean {
    return this.snapshot()(identity);
  }

  /** admits() over the list as it is now, the file read once for many identities. */
  snapshot(): (identity: Identity) => boolean {
    this.refresh();
    const broken = this.broken !== null;
    const list = this.list;
    return (identity) =>
      !broken &&
      this.providers.get(identity.provider)?.issuer === identity.issuer &&
      admitted(list, identity);
  }

  private refresh(): void {
    if (this.file === null) return;
    let text: string;
    try {
      text = readFileSync(this.file, "utf8");
    } catch (err) {
      text = `\u0000unreadable: ${(err as NodeJS.ErrnoException).code ?? String(err)}`;
    }
    const digest = createHash("sha256").update(text).digest("hex");
    if (digest === this.seen) return;
    const first = this.seen === null;
    this.seen = digest;
    try {
      const config = parseConfig(text, this.file);
      this.list = config.admission;
      if (this.broken !== null)
        this.log("the configuration parses again: admission list in effect");
      this.broken = null;
      if (!first) {
        const warning = admissionWarning(config);
        this.log(`admission list reloaded${warning === null ? "" : `: ${warning}`}`);
      }
    } catch (err) {
      this.broken = (err as Error).message;
      this.log(
        `the configuration no longer parses; nobody is admitted until it does: ${this.broken}`,
      );
    }
  }
}

/**
 * The device authentication's view of admission (device/auth.ts Admission): a user is admitted
 * when their identity (the cloud's accounts) is on the list.
 */
export function userAdmission(
  accounts: { account(user: string): Identity | null },
  list: AdmissionList,
): Admission {
  const one = (admits: (i: Identity) => boolean) => (user: string) => {
    const identity = accounts.account(user);
    return identity !== null && admits(identity);
  };
  return {
    admits: one((i) => list.admits(i)),
    snapshot: () => one(list.snapshot()),
  };
}
