// Requests about the local process itself and its files (specification 4.13, 4.14):
// local.status, local.stop, device.connect, rules.check, rules.explain and rules.forget.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import {
  byPrefix,
  explain,
  NO_PARTIES,
  type Problem,
  partyOf,
} from "@fluxvita/batolin-protocol/rules.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import type { RemoteAccount } from "../cloud/account-link.ts";
import type { CloudLink, CloudStatus, ConnectResult } from "../cloud/cloud-link.ts";
import type { Upstream } from "../cloud/deployment.ts";
import type { Registering } from "../cloud/existing.ts";
import { isUnknownUser } from "../cloud/parties.ts";
import type { WaitingInvite, WaitingOpening } from "../cloud/waiting-invites.ts";
import { certificateCode } from "../hub/lan/join-check-code.ts";
import { type Config, checkAgainstAdapter } from "../protocol/config.ts";
import type { AdapterDeclaration } from "../protocol/hello.ts";
import { compareVersions } from "../semver.ts";
import { AccountRefs, type ConfiguredAccount } from "./account-refs.ts";
import { accountDir } from "./accounts.ts";
import { hostFacts } from "./adapter-declarations.ts";
import type { HostPlugin, UnclaimedName } from "./adapters.ts";
import { type BuiltinState, explicitDefault, singleLogin } from "./builtin-adapters.ts";
import type { ConfigStore } from "./config-store.ts";
import type { ConnectionCounts } from "./connection-caps.ts";
import type { RequestContext, RequestHandler } from "./connections.ts";
import type { JoinRefused } from "./joined-sessions.ts";
import type { ResidentProcess } from "./resident.ts";
import type { RulesStore } from "./rules-store.ts";
import { type SessionOf, setupCaller } from "./setup.ts";
import type { ForYou } from "./store/for-person.ts";
import type { EndingLine, LeftLine, RemovalStep } from "./store/line-removals.ts";
import type { NotDelivered } from "./store/not-delivered.ts";
import type { NotCleared } from "./store/start-values.ts";
import type { RunEvent } from "./store/store.ts";
import type { UndeclaredSeat } from "./undeclared.ts";
import type { WildcardStatus } from "./wildcard.ts";

/** 4.14 `local.status`. */
/** An adapter online as local.status gives it (4.14): its declaration's fields too. */
export interface OnlineAdapterStatus {
  host: string;
  version: string | null;
  builtin: boolean;
  online_since: string;
  [field: string]: unknown;
}

export interface LocalStatus {
  pid: number;
  version: string;
  protocols: number[];
  data_dir: string;
  started_at: string;
  /** This device's user on its hub or cloud, its stable identifier; null when it is on none. */
  user: string | null;
  /** 4.13 "当前 line": null until set (start or line use); commands without a line use default. */
  current_line: string | null;
  /** The host kinds the adopted config.json declares seats of, each once. */
  declared_hosts: string[];
  /**
   * The accounts the adopted config.json has batolin look for sessions in (4.13 `hook install`,
   * 4.15 `adapters`): for each host it names, its `env`, then each `scan` entry. Null when no
   * config.json is adopted (it is invalid).
   */
  configured_accounts: ConfiguredAccountStatus[] | null;
  /** The connections open now by class, and the most each may have (4.14). */
  connections: ConnectionCounts;
  /**
   * The accounts taken in, with their quotas (4.14 `accounts`, decision record 0033):
   * `config_dir` only for operators (null for anyone else).
   */
  accounts: AccountStatus[];
  /**
   * The accounts this user's other devices reported (5.10 account.list, 0033), each with its
   * device's name; empty when not connected, or the cloud does not keep them.
   */
  remote_accounts: RemoteAccount[];
  /**
   * Every session-only variable the local process keeps (4.11): from its built-in list
   * (`builtin`), or declared by an adapter of `host`, online or not.
   */
  session_only_env: { host: string; name: string; builtin: boolean }[];
  /** The hosts' resident processes and the variables they carry beyond the base ones (4.11). */
  resident_processes: ResidentProcess[];
  /** The adapters that come with batolin, one per host (4.13, 4.14). */
  builtin_adapters: BuiltinState[];
  /** The accounts paused (4.16): `[{kind, host_env, reason, since, until, seat}]`; none yet. */
  paused_accounts: Record<string, unknown>[];
  /** Operators only (4.2, 0045): sessions open that joined a seat and are not that seat. */
  joins_refused?: JoinRefused[];
  /** Operators only: lines removed on another of the user's computers, still here (5.0). */
  ending_lines?: EndingLine[];
  /** Operators only: another person's lines this user is no longer on, still here (5.0). */
  left_lines?: LeftLine[];
  /** Seats gone from config.json by hand, still here for a while (4.8). */
  undeclared_seats?: UndeclaredSeat[];
  /** Why the store still has values of start.env that older versions kept (4.8); null: it has none. */
  old_values?: NotCleared | null;
  /** Operators only: removals that stopped, after which step and why (4.13; doctor). */
  stopped_removals?: { line: string; after: RemovalStep; why: string }[];
  /** Operators only: what the seats wrote to the person here (4.13, 0055): unread; waiting. */
  for_you?: ForYou;
  /** The hub's notices not said yet (4.14 notice.list). */
  notices?: { waiting: number; rev: number };
  /** Operators only: whether this computer takes work now (0061); `rev`: hours.get says otherwise. */
  hours?: { closed: boolean; until: string | null; why: string | null; rev: number };
  /** Operators only: what the person here wrote that did not get to a session, for a day (4.13). */
  not_delivered?: { count: number; messages: NotDelivered[] };
  /** Operators only: the invitations that wait for the person, on a LAN hub (5.11 "邀请"). */
  invites?: WaitingInvite[];
  /** Operators only: what an invitation opens, waiting for its owner to say whose computer it is. */
  openings?: WaitingOpening[];
  unclaimed_names?: UnclaimedName[];
  /** Operators only: batolin's plugins as the hosts' processes that run have them loaded (4.14). */
  host_plugins?: (HostPlugin & { host: string })[];
  /** The adapters online: each one's declaration as it said hello, and what it scans (4.14). */
  adapters: OnlineAdapterStatus[];
  /**
   * This device's cloud (4.15 cloud.json, 5.10): `none`, or the connection's state; and the
   * remote seats whose $sys.seat is not followed for the cap (5.10, !237).
   */
  cloud: CloudStatus & {
    remote_follow_dropped: { line: string; seat: string }[];
    /** The lines on the cloud this device takes part in, by name (hello's lines, 4.14). */
    lines: string[];
    /** Why leaving.json cannot be read (0035): no line is newly taken part in meanwhile. */
    leaving_problem: string | null;
    /** The hub's lines for this computer that it has of its own, and does not take part in (5.0). */
    not_asked: string[];
    /** Lines it takes part in by the hub's word alone, its person not told yet (5.0). */
    given: string[];
    /** The latest user.reset notice's time (Unix seconds), or null (5.11 "忘了口令"). */
    user_reset_at: number | null;
    /** When the LAN hub was seen restored from a backup (Unix seconds), or null (0052). */
    hub_went_back_at: number | null;
    /** When the LAN hub told of another made with its key (Unix seconds), or null (0052). */
    hub_superseded_at: number | null;
    /** The joins waiting on a LAN hub (join.list's count), or null (4.14). */
    joins_waiting: number | null;
    /** Bumped on each proposals.changed and joins.changed (batolin ui's inbox), or null. */
    inbox_rev: number | null;
    /**
     * How many pending proposals this device may confirm now, on a LAN hub (4.13 "等这台设备
     * 确认的提案"); null when not known (not asked yet, not connected, not a LAN hub).
     */
    confirmable: number | null;
    /** The names here before a line was joined that are not registered there yet (5.0). */
    registering: Registering[];
  };
  /** The wildcard seats of the configuration in effect (4.8, 4.14). */
  wildcard_seats: WildcardStatus[];
  /** The prefixes other devices hold on the lines on the cloud (5.10 holds, 4.8). */
  remote_wildcard_seats: { line: string; prefix: string }[];
  /** Seats declared here whose names other devices hold (5.0): they do not start here. */
  declared_elsewhere: { line: string; seat: string; device_name: string | null }[];
}

export interface AdminOptions {
  /** What this device is joined to, as a person is told (deployment.ts); absent: the cloud. */
  upstream?: () => Upstream;
  /** The rules; null for in-process test instances that do not load them. */
  rules: RulesStore | null;
  /** The local configuration; null likewise. */
  config: ConfigStore | null;
  /** What the adapters declared in hello, for the host-dependent checks of 4.15. */
  declarations: { all(): AdapterDeclaration[] } | null;
  /** Every session-only variable the adapters declared, as the store keeps them (4.11). */
  sessionOnlyEnv?: () => readonly string[];
  /** local.status for `caller` (an operator sees the accounts' directories). */
  status: (caller: Caller) => LocalStatus | Promise<LocalStatus>;
  /** Stops the local process once the reply has been sent (4.13). */
  stop: () => void;
  /** This local process's version: a session's local.stop must report a higher one (4.14). */
  version: string;
  /** Appends a run log event: the setup event of a session's local.stop (4.14). */
  append?: (event: RunEvent) => void;
  /** The session a connection was identified as (4.2), for that event's caller. */
  sessionOf?: SessionOf;
  /**
   * local.stop with instances (4.14, 4.13 uninstall): the launcher stopped and the instances
   * batolin started asked to stop now; returns them. The process stops once they have, or after
   * at most 30 s. Absent: instances true stops like false.
   */
  stopWithInstances?: () => { line: string; seat: string; instance: string }[];
  /** Connects to the cloud again (device.connect), or says why it cannot. */
  cloudConnect?: () => ConnectResult;
  /** device.connect's `certificate` and `back` (0052): the LAN hub another than the pinned one. */
  hubFollow?: Pick<CloudLink, "follow" | "goBack">;
  /** Sets the current line (line.use, 4.13); absent without a store. */
  setCurrentLine?: (line: string) => void;
  /**
   * After rules.forget: a line only here that still exists gets its default rules file written
   * again when it has none (4.15 "撤掉一个 line"). Absent: nothing more.
   */
  forgotten?: (line: string) => void;
}

/** One of local.status's configured_accounts (4.14). */
export interface ConfiguredAccountStatus {
  host: string;
  env: Record<string, string>;
  config_dir: string | null;
  /** Its opaque identifier and display name (4.13, accounts.json); null without the file. */
  account_ref: string | null;
  account_label: string | null;
}

/** An account's quota (4.14 local.status `accounts`); unknown until one is read. */
export type AccountQuota =
  | {
      state: "known";
      windows: {
        group: string | null;
        name: string;
        used_percent: number;
        resets_at: string | null;
      }[];
      level: "ok" | "near" | "at";
      source: string;
      observed_at: string;
    }
  | { state: "limited"; since: string; source: string }
  | { state: "unknown"; reason: string };

/** One of local.status's accounts (4.14). */
export interface AccountStatus {
  account_ref: string;
  host: string;
  account_label: string;
  config_dir: string | null;
  quota: AccountQuota;
}

/**
 * An adapter's declaration of `host`, for its 4.14 `default_account` (a host without a builtin
 * adapter counts as implicit until its adapter has said hello).
 */
type Declared = (
  host: string,
) => { default_account?: "implicit" | "explicit"; accounts?: "config_dir" | "single" } | undefined;

/** The accounts of the adopted config.json, each once: each host's `env`, then its `scan`. */
function accountsOf(
  config: Config,
  declared: Declared,
): (ConfiguredAccount & { env: Record<string, string> })[] {
  return [...config.adapters.entries()].flatMap(([host, s]) => {
    // A host with one login (Antigravity): its account only once enabled (4.15), not for an
    // entry holding other settings (claim, say).
    if (singleLogin(host, declared(host)) && s.enabled !== true) return [];
    // 4.14 default_account explicit: the default account only once taken in (env written).
    const withDefault = !explicitDefault(host, declared(host)) || s.envGiven === true;
    return [...(withDefault ? [s.env] : []), ...s.scan].map((env, i) => ({
      host,
      env: { ...env },
      config_dir: accountDir(host, env),
      default: withDefault && i === 0,
    }));
  });
}

/**
 * local.status's configured_accounts (4.14) from the adopted config.json, or null; with each
 * account's identifier and display name when `refs` is given (accounts.json brought in step).
 */
export function configuredAccounts(
  config: Config | null,
  refs: AccountRefs | null = null,
  declared: Declared = () => undefined,
): ConfiguredAccountStatus[] | null {
  if (config === null) return null;
  const all = accountsOf(config, declared);
  const known = refs?.sync(all) ?? null;
  return all.map((a) => {
    const r = known === null ? null : AccountRefs.of(known, a.host, a.config_dir);
    return {
      host: a.host,
      env: a.env,
      config_dir: a.config_dir,
      account_ref: r?.account_ref ?? null,
      account_label: r?.label ?? null,
    };
  });
}

/**
 * The identifier and display name of the account of `host` with `hostEnv` among those taken in
 * (4.13), or null when it is none of them (or nothing is adopted).
 */
export function accountRefOf(
  config: Config | null,
  refs: AccountRefs | null,
  host: string,
  hostEnv: Record<string, string>,
  declared: Declared = () => undefined,
): { account_ref: string; label: string } | null {
  const configured = configuredAccounts(config, refs, declared);
  const dir = accountDir(host, hostEnv);
  const a = configured?.find((x) => x.host === host && x.config_dir === dir);
  return a?.account_ref == null || a.account_label == null
    ? null
    : { account_ref: a.account_ref, label: a.account_label };
}

/**
 * local.status's accounts (4.14): the accounts taken in, each once, with its quota as last read
 * (`quota`; unknown until then); `config_dir` for operators only.
 */
export function accountStatuses(
  configured: readonly ConfiguredAccountStatus[] | null,
  operator: boolean,
  quota: (accountRef: string) => AccountQuota | null = () => null,
): AccountStatus[] {
  const seen = new Set<string>();
  const out: AccountStatus[] = [];
  for (const a of configured ?? []) {
    if (a.account_ref === null || a.account_label === null || seen.has(a.account_ref)) continue;
    seen.add(a.account_ref);
    out.push({
      account_ref: a.account_ref,
      host: a.host,
      account_label: a.account_label,
      config_dir: operator ? a.config_dir : null,
      quota: quota(a.account_ref) ?? { state: "unknown", reason: "not_read" },
    });
  }
  return out;
}

/** Seats, unclaimed sessions and operators: "S、U、O" in 4.14's table. */
function sessionOrOperator(caller: Caller, op: string): void {
  if (caller.kind === "seat" || caller.kind === "unclaimed" || caller.kind === "operator") return;
  throw new ProtocolError("not_allowed", `${op} is for seats, sessions and operators`);
}

function operatorOnly(caller: Caller, op: string): void {
  if (caller.kind !== "operator") throw new ProtocolError("not_allowed", `${op} is for operators`);
}

/** device.connect with `certificate`, or `back` (4.14): over to another LAN hub, or back. */
async function otherHub(
  link: AdminOptions["hubFollow"],
  certificate: unknown,
  back: unknown,
): Promise<Record<string, unknown>> {
  if (back !== undefined) {
    if (back !== true || certificate !== undefined) {
      throw new ProtocolError("bad_request", "back is true, and alone");
    }
    const to = link?.goBack() ?? null;
    if (to === null) {
      throw new ProtocolError(
        "not_found",
        "this device went over to no other hub in the last 30 days: there is none to go back to",
      );
    }
    return { back_to: to.origin, certificate: certificateCode(to.fingerprint) };
  }
  if (typeof certificate !== "string" || certificate.length > 64) {
    throw new ProtocolError("bad_request", "certificate must be a certificate's code");
  }
  const r = (await link?.follow(certificate)) ?? "gone";
  if (r === "gone") {
    throw new ProtocolError(
      "not_found",
      "no hub of this network with that certificate is there now: nothing changed",
    );
  }
  return { state: r };
}

function lineOf(caller: Caller): string {
  return caller.kind === "adapter" ? "default" : caller.line;
}

export function adminHandlers(o: AdminOptions): [string, RequestHandler][] {
  const rules = (): RulesStore => {
    if (o.rules === null) throw new ProtocolError("internal", "no rules loaded");
    return o.rules;
  };
  // The host-dependent checks of 4.15, for each host an adapter has declared: errors with the
  // path of the item. A host no adapter has declared yet cannot be checked (doctor says so).
  const hostProblems = (): Problem[] => {
    const config = o.config?.view().config ?? null;
    if (config === null || o.declarations === null) return [];
    const recorded = o.sessionOnlyEnv?.() ?? [];
    return o.declarations
      .all()
      .flatMap((d) => checkAgainstAdapter(config, d.host, hostFacts(d, recorded)));
  };
  return [
    [
      "local.status",
      ({ caller }: RequestContext) => {
        sessionOrOperator(caller, "local.status");
        return o.status(caller);
      },
    ],
    [
      "local.stop",
      ({ caller, conn, request }: RequestContext) => {
        sessionOrOperator(caller, "local.stop");
        const instances = request.frame["instances"];
        if (instances !== undefined && typeof instances !== "boolean") {
          throw new ProtocolError("bad_request", "instances must be true or false");
        }
        if (caller.kind !== "operator") {
          // A session (4.14): only for start to put a newer version in place (never an older
          // one: two installations would swap it back and forth), never with its instances. The
          // version is the caller's own word: a guardrail. Written down by this process itself.
          if (instances === true) {
            throw new ProtocolError("not_allowed", "a session cannot stop the instances");
          }
          const theirs = conn.hello?.client.version;
          const order = compareVersions(theirs, o.version);
          if (order === null || order <= 0) {
            throw new ProtocolError(
              "not_allowed",
              `a session may stop the local process (${o.version}) only to start a newer version; this command line is ${typeof theirs === "string" ? theirs : "of no version"}`,
            );
          }
          const who = setupCaller(caller, conn, o.sessionOf ?? (() => null));
          if (who !== null) {
            o.append?.({
              ts: new Date().toISOString(),
              type: "setup",
              caller: who,
              command: "local.stop",
              files: [],
              outcome: "intended",
            });
          }
        }
        if (instances === true && o.stopWithInstances !== undefined) {
          return { stopping: o.stopWithInstances() };
        }
        // After the reply is written: the caller gets its answer before the streams end.
        setImmediate(o.stop);
        return {};
      },
    ],
    [
      "device.connect",
      async ({ caller, request }: RequestContext) => {
        operatorOnly(caller, "device.connect");
        const { certificate, back } = request.frame;
        if (certificate !== undefined || back !== undefined) {
          return otherHub(o.hubFollow, certificate, back);
        }
        const result = o.cloudConnect?.() ?? "not_joined";
        if (result === "not_joined") {
          throw new ProtocolError(
            "not_found",
            "this device has not joined a cloud (no cloud.json)",
          );
        }
        if (result === "unusable") {
          throw new ProtocolError(
            "not_found",
            "cloud.json or the device key cannot be used; see batolin doctor",
          );
        }
        return {};
      },
    ],
    [
      "rules.check",
      ({ caller }: RequestContext) => {
        sessionOrOperator(caller, "rules.check");
        // Both files (4.14): every rules file and the local configuration. A problem both stores
        // report (the record of adopted files) is listed once.
        const all: Problem[] = [
          ...rules().check().problems,
          ...(o.config?.check().problems ?? []),
          ...hostProblems(),
        ];
        const seen = new Set<string>();
        const problems = all.filter((p) => {
          const key = JSON.stringify([p.file, p.severity, p.path, p.message]);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        return { ok: !problems.some((p) => p.severity === "error"), problems };
      },
    ],
    [
      "rules.explain",
      ({ caller, request }: RequestContext) => {
        sessionOrOperator(caller, "rules.explain");
        const seat = request.frame["seat"];
        if (!isName(seat)) {
          throw new ProtocolError(
            "bad_request",
            "seat must be a name: [a-z0-9_-]+, at most 64 bytes",
          );
        }
        const line = lineOf(caller);
        const view = rules().view(line);
        if (view.rules === null && view.file.startsWith("cloud:")) {
          // A line on the cloud: rules.check checks only the files (drafts), so say it here.
          const why = view.problems.find((p) => p.severity === "error")?.message ?? view.state;
          return {
            text: `${(o.upstream?.() ?? "the cloud") === "the hub" ? "The hub" : "The cloud"}'s rules of line ${line} are ${view.state}: ${why}. No seat may publish, subscribe or register by name there until they can be used.`,
          };
        }
        if (view.rules === null) {
          return {
            text: `The rules of line ${line} have no valid version: no seat may publish, subscribe or register by name there; see batolin rules check.`,
          };
        }
        // 6.2: on a shared line a name is explained by the rules that judge it (a collaborator's
        // by their grant); a collaborator's device explains its own user's names only.
        const known = rules().partiesOf(line);
        if (known === NO_PARTIES) return { text: explain(view.rules, line, seat) };
        // The owner's device has every collaborator and prefix: a name not in the cache yet (one
        // about to be registered, the usual question) is explained by whose prefix it is in, the
        // owner's otherwise; never as nobody's known (6.2).
        const parties =
          view.rules.view === "collaborator"
            ? known
            : {
                ...known,
                ownerOf: (name: string) => {
                  const u = partyOf(name, known);
                  return isUnknownUser(u) ? byPrefix(known.collaborators)(name) : u;
                },
              };
        const user = partyOf(seat, parties);
        if (
          view.rules.view === "collaborator" &&
          !parties.collaborators.some((c) => c.user === user)
        ) {
          throw new ProtocolError(
            "not_found",
            `no seat or source ${seat} on line ${line} to explain`,
          );
        }
        return { text: explain(view.rules, line, seat, parties) };
      },
    ],
    [
      "line.use",
      ({ caller, request }: RequestContext) => {
        // A setup command (4.13 "接入命令"): sessions too.
        sessionOrOperator(caller, "line.use");
        const line = request.frame["line"];
        if (!isName(line)) {
          throw new ProtocolError(
            "bad_request",
            "line must be a name: [a-z0-9_-]+, at most 64 bytes",
          );
        }
        if (o.setCurrentLine === undefined) throw new ProtocolError("internal", "no store");
        o.setCurrentLine(line);
        return {};
      },
    ],
    [
      "rules.forget",
      ({ caller, request }: RequestContext) => {
        operatorOnly(caller, "rules.forget");
        const line = request.frame["line"];
        if (!isName(line)) {
          throw new ProtocolError(
            "bad_request",
            "line must be a name: [a-z0-9_-]+, at most 64 bytes",
          );
        }
        try {
          rules().forget(line);
        } catch (error) {
          // The record of adopted files cannot be read (adopted.json): nothing was forgotten.
          throw new ProtocolError("internal", (error as Error).message);
        }
        o.forgotten?.(line);
        return {};
      },
    ],
  ];
}
