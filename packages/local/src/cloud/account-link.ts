// The accounts' quotas across this user's devices (5.10 account.report, account.list; decision
// record 0033). This device reports each of its accounts once per connection, and again when its
// quota changes; the cloud keeps them in memory only and gives them to the user's other devices
// alone. What the other devices reported is fetched for local.status's `remote_accounts`, reused
// for a second, and checked again here (what does not pass is dropped, or its quota unknown).
//
// A cloud of an earlier version does not know account.report (unknown_op): nothing more is
// reported on that connection, and remote_accounts is empty.

import type { AccountQuota, AccountStatus } from "../local/admin.ts";
import type { HubOp } from "./line-names.ts";

/** What account.report carries of one account (5.10): local.status's accounts, no config_dir. */
export interface AccountReport {
  account_ref: string;
  host: string;
  account_label: string;
  quota: AccountQuota;
}

/** An account another of this user's devices reported (local.status `remote_accounts`). */
export interface RemoteAccount extends AccountReport {
  device_name: string;
}

/** How long local.status waits for account.list before giving none. */
export const ACCOUNT_LIST_TIMEOUT_MS = 5_000;
/** How long an account.list's answer is used again. */
export const ACCOUNT_LIST_REUSE_MS = 1_000;
/** The most accounts taken from one account.list (32 per device, of a few devices). */
const ACCOUNT_LIST_MAX = 1024;

export interface AccountLinkOptions {
  /** This device's accounts and their quotas, as local.status gives them to anyone but operators. */
  accounts(): AccountStatus[];
  /** A request on the control channel: the reply frame; rejects (offline) when unanswered. */
  request(op: HubOp, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  log(line: string): void;
  now?: () => number;
}

export class AccountLink {
  private readonly o: AccountLinkOptions;
  private readonly now: () => number;
  private isReady = false;
  /** This connection's cloud does not know account.report (an earlier version). */
  private unsupported = false;
  /** Per account: what was last reported on this connection. */
  private readonly reported = new Map<string, string>();
  private running: Promise<void> | null = null;
  private again = false;
  private cache: { at: number; accounts: RemoteAccount[] } | null = null;
  private fetching: Promise<RemoteAccount[]> | null = null;

  constructor(o: AccountLinkOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  /** The connection is ready (5.10 step 6): every account is reported once. */
  ready(): Promise<void> {
    this.isReady = true;
    this.unsupported = false;
    this.reported.clear();
    this.cache = null;
    return this.changed();
  }

  /** The connection is gone, or not connected: nothing is reported until ready again. */
  state(state: string): void {
    if (state === "connected") return;
    this.isReady = false;
    this.cache = null;
  }

  /** An account's quota (or the accounts) changed: what differs from the last report goes. */
  changed(): Promise<void> {
    if (this.running !== null) {
      this.again = true;
      return this.running;
    }
    const run = (async () => {
      try {
        do {
          this.again = false;
          await this.once();
        } while (this.again);
      } finally {
        this.running = null;
      }
    })();
    this.running = run;
    return run;
  }

  private async once(): Promise<void> {
    for (const a of this.o.accounts()) {
      if (!this.isReady || this.unsupported) return;
      const report: AccountReport = {
        account_ref: a.account_ref,
        host: a.host,
        account_label: a.account_label,
        quota: a.quota,
      };
      const said = JSON.stringify(report);
      if (this.reported.get(a.account_ref) === said) continue;
      let reply: Record<string, unknown>;
      try {
        reply = await this.o.request("account.report", { ...report });
      } catch (err) {
        // Offline: the next ready reports every account again.
        this.o.log(`cloud: account.report: ${(err as Error).message}`);
        return;
      }
      if (reply["ok"] === true) {
        this.reported.set(a.account_ref, said);
        continue;
      }
      const code = String((reply["error"] as Record<string, unknown> | undefined)?.["code"] ?? "?");
      if (code === "unknown_op") {
        this.unsupported = true;
        this.o.log("cloud: account.report: not known to this cloud (an earlier version)");
        return;
      }
      this.o.log(`cloud: account.report ${a.account_label} refused: ${code}`);
    }
  }

  private readonly remoteListeners = new Set<() => void>();
  /** Bumped by accounts.changed: an account.list asked before it is not kept. */
  private generation = 0;

  /** Called when the hub says this user's other devices' accounts changed (accounts.changed). */
  onRemoteChanged(listener: () => void): () => void {
    this.remoteListeners.add(listener);
    return () => this.remoteListeners.delete(listener);
  }

  /**
   * 5.11 accounts.changed: what another of this user's devices reported changed; the answer kept
   * is dropped, so remote_accounts is asked again (account.list), and the listeners told.
   */
  event(frame: Record<string, unknown>): boolean {
    if (frame["event"] !== "accounts.changed") return false;
    // An account.list still out answers what was before: not kept, not waited on.
    this.generation++;
    this.fetching = null;
    this.cache = null;
    for (const l of [...this.remoteListeners]) {
      try {
        l();
      } catch {
        // A listener's failure is not the link's.
      }
    }
    return true;
  }

  /** The accounts this user's other devices reported (account.list), or none when not had. */
  async remote(): Promise<RemoteAccount[]> {
    if (!this.isReady || this.unsupported) return [];
    if (this.cache !== null && this.now() - this.cache.at < ACCOUNT_LIST_REUSE_MS) {
      return this.cache.accounts;
    }
    if (this.fetching !== null) return this.fetching;
    const asked = this.generation;
    const fetch = (async () => {
      let timer: NodeJS.Timeout | undefined;
      try {
        const reply = await Promise.race([
          this.o.request("account.list", {}),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), ACCOUNT_LIST_TIMEOUT_MS);
            timer.unref?.();
          }),
        ]);
        if (reply === null || reply["ok"] !== true) return [];
        const accounts = remoteAccounts(reply["result"]);
        // Kept only when nothing changed meanwhile (accounts.changed bumps the generation).
        if (asked === this.generation) this.cache = { at: this.now(), accounts };
        return accounts;
      } catch {
        return [];
      } finally {
        clearTimeout(timer);
        if (asked === this.generation) this.fetching = null;
      }
    })();
    this.fetching = fetch;
    return fetch;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const isTime = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 40 && RFC3339.test(v) && !Number.isNaN(Date.parse(v));

/** Text from another device: no control or unseen characters, at most `bytes` bytes. */
function shownText(v: unknown, bytes: number): string | null {
  if (typeof v !== "string" || v === "" || Buffer.byteLength(v) > bytes) return null;
  return /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u.test(v) ? null : v;
}

/** Another device's quota, checked again; unknown when it does not pass. */
function remoteQuota(v: unknown): AccountQuota {
  const unknown: AccountQuota = { state: "unknown", reason: "not_valid" };
  if (!isObject(v)) return unknown;
  if (v["state"] === "unknown") {
    return { state: "unknown", reason: shownText(v["reason"], 64) ?? "unknown" };
  }
  const source = shownText(v["source"], 64);
  if (source === null) return unknown;
  if (v["state"] === "limited") {
    return isTime(v["since"]) ? { state: "limited", since: v["since"], source } : unknown;
  }
  const windows = v["windows"];
  const level = v["level"];
  if (
    v["state"] !== "known" ||
    !Array.isArray(windows) ||
    windows.length === 0 ||
    windows.length > 16 ||
    (level !== "ok" && level !== "near" && level !== "at") ||
    !isTime(v["observed_at"])
  ) {
    return unknown;
  }
  const out: Extract<AccountQuota, { state: "known" }>["windows"] = [];
  for (const w of windows) {
    if (!isObject(w)) return unknown;
    const name = shownText(w["name"], 64);
    const used = w["used_percent"];
    if (name === null || typeof used !== "number" || !(used >= 0 && used <= 100)) return unknown;
    out.push({
      group: w["group"] === null ? null : shownText(w["group"], 200),
      name,
      used_percent: used,
      resets_at: isTime(w["resets_at"]) ? w["resets_at"] : null,
    });
  }
  return { state: "known", windows: out, level, source, observed_at: v["observed_at"] as string };
}

/** account.list's answer, each account checked; one that does not pass is dropped. */
export function remoteAccounts(v: unknown): RemoteAccount[] {
  if (!Array.isArray(v)) return [];
  const out: RemoteAccount[] = [];
  for (const a of v.slice(0, ACCOUNT_LIST_MAX)) {
    if (!isObject(a)) continue;
    const ref = a["account_ref"];
    const host = a["host"];
    const label = shownText(a["account_label"], 64);
    const device = shownText(a["device_name"], 64);
    if (typeof ref !== "string" || !/^[A-Za-z0-9_-]{22,64}$/.test(ref)) continue;
    if (typeof host !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(host)) continue;
    if (label === null || device === null) continue;
    out.push({
      account_ref: ref,
      host,
      account_label: label,
      device_name: device,
      quota: remoteQuota(a["quota"]),
    });
  }
  return out;
}
