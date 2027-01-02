import {
  type BigIntStats,
  chmodSync,
  existsSync,
  lstatSync,
  readdirSync,
  renameSync,
} from "node:fs";
import type { Socket } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { SUPPORTED_VERSIONS } from "@fluxvita/batolin-protocol/limits.ts";
import { NO_PARTIES, partyOf, type SeatDirectory } from "@fluxvita/batolin-protocol/rules.ts";
import { LOCAL_PERSON } from "@fluxvita/batolin-protocol/subjects.ts";
import { dropOldCopies } from "../before-upgrade.ts";
import { hookedAt } from "../cli/hook-check.ts";
import type { CloudLink, CloudLinkOptions } from "../cloud/cloud-link.ts";
import type { Confirmable } from "../cloud/confirmable.ts";
import { upstreamIn } from "../cloud/deployment.ts";
import type { CloudInbox } from "../cloud/inbox.ts";
import type { LanInbox } from "../cloud/lan-inbox.ts";
import type { LeavingLines } from "../cloud/leaving.ts";
import { CloudNames, NameLocks } from "../cloud/names.ts";
import { helloNotices, type OpeningOf, withHubFollowed } from "../cloud/notices.ts";
import type { CloudOutbox } from "../cloud/outbox.ts";
import { onOwnHub } from "../cloud/own-hub.ts";
import { partiesFor, partyOfUser, shared } from "../cloud/parties.ts";
import { theRegistration } from "../cloud/registrations.ts";
import { RemoteFollows } from "../cloud/remote-follow.ts";
import { remoteCurrent, remoteSeatNames } from "../cloud/remote-notices.ts";
import { RemoteSeats } from "../cloud/status-link.ts";
import { keepSubscriptions } from "../cloud/subscriptions.ts";
import type { WaitingInvites } from "../cloud/waiting-invites.ts";
import { openingNow } from "../cloud/waiting-invites.ts";
import { BUILTIN_SESSION_VARIABLES, clearSessionOnly, SESSION_VARIABLES } from "../env.ts";
import { checkOwnSocket } from "../files.ts";
import {
  type CheckedHome,
  isDisabled,
  type Paths,
  pathsFor,
  prepareHome,
  SOCKET_NAME,
  testHooks,
  UnsafeHomeError,
} from "../home.ts";
import { CLI_ENTRY, unsafeText, writeHookEntry } from "../hook-entry.ts";
import { refuseGoingBack } from "../hub/lan/go-back.ts";
import { type AddressCheck, movedAddressProblem } from "../hub/lan/moved.ts";
import { startHubAlong } from "../hub/lan/start-along.ts";
import { type AdapterPort, Launcher, NO_ADAPTERS } from "../launcher/driver.ts";
import { LocalLog } from "../log.ts";
import { CONFIG_DEFAULTS, type Config, checkAgainstAdapter } from "../protocol/config.ts";
import { perBatch } from "../protocol/hello.ts";
import { VERSION } from "../version.ts";
import { AccountRefs } from "./account-refs.ts";
import {
  type AccountsOptions,
  accountDir,
  accountRequests,
  configEditor,
  type HelperSeat,
  type SeatNow,
} from "./accounts.ts";
import { AdapterDeclarations, hostFacts } from "./adapter-declarations.ts";
import { Adapters, type OpenSession } from "./adapters.ts";
import {
  accountRefOf,
  accountStatuses,
  adminHandlers,
  configuredAccounts,
  type LocalStatus,
} from "./admin.ts";
import { type Asks, asksOf } from "./asks.ts";
import {
  BUILTIN_BACKOFF,
  BUILTIN_HOST_LOOKUP,
  BUILTIN_HOSTS,
  BUILTIN_STOP_GRACE_MS,
  BuiltinAdapters,
  type BuiltinOptions,
  builtinLogName,
  defaultAccountRefusal,
  explicitDefault,
  hostAvailable,
  installDirsRefusal,
  missingCommand,
  singleLogin,
  spawnBuiltin,
} from "./builtin-adapters.ts";
import { Callers } from "./callers.ts";
import { Cleanup, DAY_MS, type Retention } from "./cleanup.ts";
import { ClearValues } from "./clear-values.ts";
import { cloudLeaveHandlers } from "./cloud-leave.ts";
import { operatorOnly, proposalHandlers, proposalState } from "./cloud-proposals.ts";
import { guardConfig, readOnlyModes } from "./config-guard.ts";
import { ConfigStore, type DeclaredPart } from "./config-store.ts";
import {
  type Conn,
  type ConnectionStats,
  Connections,
  type RequestHandler,
  type StreamHandler,
} from "./connections.ts";
import { Delivery, GATHER_MS, type GatherMs, wakeSource } from "./delivery.ts";
import { SeatDescribe } from "./describe.ts";
import { EndedTurns } from "./ended-turns.ts";
import { EndingLines } from "./ending-lines.ts";
import { FinishWaits } from "./finish.ts";
import { currentHosts, goneHost, HOSTS_FILE, readHosts, searchAgain } from "./host-exe.ts";
import { type HostSessions, NO_HOST_SESSIONS } from "./host-sessions.ts";
import { LocalHours } from "./hours.ts";
import { hoursHandlers } from "./hours-requests.ts";
import { hubAcceptHandlers, keepSettled } from "./hub-accept.ts";
import { hubParts, type LineRemovedSink } from "./hub-parts.ts";
import { hubStanding, leftHub } from "./hub-standing.ts";
import {
  type AccountsPort,
  type DeclaredHoldsPort,
  type DeclaredSeatsPort,
  type ExistingSeatsPort,
  Hubs,
  type NamesPort,
  type RemotePort,
  type ReporterPort,
  type SubsPort,
} from "./hubs.ts";
import { inviteNewHandlers } from "./invite-new.ts";
import { linePlace } from "./join-desk.ts";
import { JoinParts, type JoinPartsOptions } from "./join-parts.ts";
import { REFUSED_MAX } from "./joined-sessions.ts";
import { sweepLaunchSettings } from "./launch-settings-files.ts";
import { LineDescribe } from "./line-describe.ts";
import { LineEvents, type LineEventsOptions } from "./line-events.ts";
import { DefaultRules, LINES_DIR, sweepTemporaryFiles } from "./line-files.ts";
import { LineGone } from "./line-gone.ts";
import { HAND_OVER_MS, LineRemoval, removalPreflight, undeclareLine } from "./line-removal.ts";
import { type LineRemoveOptions, lineRemoveHandlers } from "./line-remove-requests.ts";
import { lineRequestHandlers } from "./line-requests.ts";
import { ChangeSignal, LocalFollow } from "./local-follow.ts";
import { acquireLock, releaseLock, socketAlive, tryUnlink } from "./lock.ts";
import {
  DEFAULT_RULES_SOURCE,
  Messages,
  personSubject,
  refuseWhileRemoving,
  type SeatStateNotice,
} from "./messages.ts";
import { openedToOf } from "./opened-to.ts";
import { PersonInbox } from "./person-inbox.ts";
import { PersonNotices } from "./person-notices.ts";
import { closedWhileRemoving, DEFAULT_POLICY, type NamePolicy } from "./policy.ts";
import { Presence } from "./presence.ts";
import { sameStart } from "./process-start.ts";
import { ProcessSnapshots } from "./proctree.ts";
import { Queries } from "./queries.ts";
import { RecordedSessions } from "./recorded.ts";
import {
  type EnvReader,
  platformEnvReader,
  type ResidentProcess,
  residentReport,
} from "./resident.ts";
import { rulesDraftHandlers } from "./rules-draft.ts";
import { adoptionFile, type FilesEvent, RulesStore } from "./rules-store.ts";
import { guardedBy, sandboxCovers } from "./sandbox-cover.ts";
import { needsEndpoint, othersOn, SeatAccess } from "./seat-access.ts";
import { seatControlHandlers } from "./seat-control.ts";
import type { SeatElsewhere } from "./seat-elsewhere.ts";
import { SeatEndpoints } from "./seat-endpoints.ts";
import { SeatHandoff } from "./seat-handoff.ts";
import { builtinSeatFacts, sandboxFacts } from "./seat-session.ts";
import { SessionModes } from "./session-modes.ts";
import { setupHandlers } from "./setup.ts";
import { SetupParts, type SetupPartsOptions } from "./setup-parts.ts";
import { Signals } from "./signals.ts";
import { States } from "./states.ts";
import { statsHandlers } from "./stats.ts";
import { Status, type StatusObject, type StatusOptions } from "./status.ts";
import type { AskedLines } from "./store/asked-lines.ts";
import { instanceSeqOf } from "./store/identities.ts";
import { type RunEvent, Store } from "./store/store.ts";
import { notTakenIn, spelledDefault } from "./taken-in.ts";
import { Transcripts } from "./transcripts.ts";
import { Unasked } from "./unasked.ts";
import { Undeclared } from "./undeclared.ts";
import { CountedUsage, NO_USAGE_LIMITS, type UsageLimits } from "./usage.ts";
import type { WasSeat } from "./was-seat.ts";
import { derivedSeats, LocalWildcards, rulesAllowName } from "./wildcard.ts";
import { WindowListening } from "./window-listening.ts";
import { seatEnv } from "./writable.ts";

/** local.stop with instances: how long the instances batolin started get to stop (4.14). */
export const STOP_INSTANCES_MS = 30_000;
/** How long a seat whose name the hub refused is kept for its session to be told (5.0). */
const LET_GO_MS = 10_000;

/** The most lines with seats a hello reply names (4.14 `lines`, initial value). */
const HELLO_LINES_MAX = 5;

/** The run log's events after which local.follow looks again (what they change it shows). */
const FOLLOW_EVENTS: ReadonlySet<string> = new Set([
  "files",
  "setup",
  "state",
  "registration",
  "claimed",
  "line",
]);

/** The local process: owns the socket and the lock of one data directory. */
export class LocalProcess {
  private readonly paths: Paths;
  private readonly log: LocalLog;
  private readonly net: Connections;
  /** The local store; null for in-process test instances that do not open one. */
  readonly store: Store | null;
  /** The endpoints of sandboxed seats (4.14, decision 0044). */
  readonly seatEndpoints: SeatEndpoints;
  /** local.stop with instances under way: what it answered (asked again, the same). */
  private stoppingInstances: { line: string; seat: string; instance: string }[] | null = null;

  /** Who is calling, and registration (4.2, 4.14). */
  readonly callers: Callers;
  /** The rules; null for in-process test instances that do not load them. */
  readonly rules: RulesStore | null;
  /** Writes the default rules file of lines that appear (4.15); null without the rules. */
  readonly defaultRules: DefaultRules | null;
  /** The local configuration (declared seats), for whether a line exists. */
  private readonly extraConfig: ConfigStore | null;
  /** Publishing and subscribing; null without a store. */
  readonly messages: Messages | null;
  /** msg.get, msg.recent, queue.list, log.*; null without a store. */
  readonly queries: Queries | null;
  private readonly personInbox: PersonInbox | null;
  private readonly personNotices: PersonNotices | null;
  /** An invitation a session hands over, and its person's answer (0063); null without a store. */
  private readonly joining: JoinParts | null;
  private readonly setup: SetupParts | null;
  /** accounts.ts's, for the page after setup; null while the configuration cannot be changed. */
  private helper: ReturnType<typeof accountRequests>["helper"] | null = null;
  /** How it is now with what an invitation that waited for the owner opens (4.14 `opening`). */
  private readonly openingOf: OpeningOf;
  private readonly seatDescribe: SeatDescribe | null;
  private readonly seatHandoff: SeatHandoff | null;
  private readonly lineDescribe: LineDescribe | null;
  /** session.list (4.14, 0057): the open sessions here, for giving a seat to one. */
  private readonly openSessions: () => unknown;
  /** Batches, inbox.take and inbox.ack; null without a store. */
  readonly hours: LocalHours | null;
  readonly delivery: Delivery | null;
  /** What sessions are told of a line removed under them (4.13): `note(line)` as it goes. */
  readonly lineGone: LineGone | null;
  /** The conversations that wait for their messages in their window (4.11). */
  readonly windows: WindowListening | null;
  /** Sessions recorded for seats with no adapter serving them (4.14); null without adapters. */
  readonly recorded: RecordedSessions | null;
  /** That it is there, noted every minute; null without a store. */
  readonly presence: Presence | null;
  /** Open seats that come to run commands without asking (0065). */
  readonly unasked: Unasked | null;
  /** The modes of the sessions that are no seats, as they said (0065). */
  readonly sessionModes: SessionModes;
  /** Expiry and history cleanup; null without a store. */
  readonly cleanup: Cleanup | null;
  /** The wildcard seats of the lines not on the cloud (4.8); null without a store. */
  readonly wildcards: LocalWildcards | null;
  /** The seats gone from config.json (4.8, 0051); null without a store or a configuration. */
  readonly undeclared: Undeclared | null;
  private readonly clearValues: ClearValues | null;
  /** What the adapters declared in their hello, by host kind. */
  readonly declarations: AdapterDeclarations;
  /** The accounts' identifiers and display names (accounts.json, 4.13); null without a store. */
  readonly accountRefs: AccountRefs | null;
  /** The seats' signals and the accounts' quotas (4.7, 0033); null when not wired (tests). */
  readonly signals: Signals | null;
  private readonly snapshots: ProcessSnapshots;
  private readonly envReader: EnvReader;
  /** The seats' synthesized states (4.7, 4.11); null without a store. */
  readonly states: States | null;
  /** The launcher; null for in-process test instances that do not run one. */
  readonly launcher: Launcher | null;
  /** The adapters' side (adapter.*); null for in-process instances built without it. */
  readonly adapters: Adapters | null;
  /** The cloud (cloud.json, 5.10); null for in-process instances built without it. */
  readonly cloud: CloudLink | null;
  private readonly addressCheck: AddressCheck;
  /** The state objects: status.get, status.follow, seat.wait, `$sys.seat`; null without a store. */
  readonly status: Status | null;
  /** Seats' sessions' own records, read-only (4.14 seat.transcript.follow, 0036). */
  readonly transcripts: Transcripts | null;
  /** local.follow (4.14): local.status pushed where it changes. */
  localFollow: LocalFollow | null = null;
  /** The run log's line events (4.14): lines appearing, removed, the current one changed. */
  private readonly lineEvents: LineEvents | null;
  /** Lines being removed from this device (4.13, decision 0047). */
  private readonly lineRemoval: LineRemoval | null;
  /** Lines removed on another of the user's computers, still here (5.0). */
  private readonly endingLines: EndingLines | null;
  /** Resolves once the local process has stopped after `local.stop` (4.13). */
  readonly stopped: Promise<void>;
  private resolveStopped: () => void = () => {};
  private stopping: Promise<void> | null = null;
  private readonly ends: (() => void)[] = [];
  private startedAt: string | null = null;
  private isStopped = false;
  /** The adapters that come with batolin, started and stopped with this process (4.13). */
  private readonly builtin: BuiltinAdapters | null;
  /** What the fixed hook entry is pointed at when this process starts (4.13). */
  private readonly hookEntry: { node: string; main: string } | null;
  /** The socket this process bound: only that one is removed when it stops. */
  private socketIdentity: { dev: bigint; ino: bigint } | null = null;

  /**
   * `extra` replaces the policy, host sessions or process snapshots, and adds request and
   * stream handlers; tests pass it, and later steps wire their parts in through it.
   */
  constructor(
    paths: Paths,
    log: LocalLog,
    extra: Partial<Registry> = {},
    store: Store | null = null,
  ) {
    this.paths = paths;
    this.log = log;
    this.store = store;
    this.accountRefs =
      extra.accountRefs ??
      (store === null ? null : new AccountRefs(paths.home, { log: (l) => log.write(l) }));
    this.signals = extra.signals ?? null;
    this.rules = extra.rules ?? null;
    this.extraConfig = extra.config ?? null;
    /** A line being removed from this device (4.13): nothing new comes to it. */
    const isRemoving = (line: string) => (store?.lineRemovals.get(line) ?? null) !== null;
    const policy = closedWhileRemoving(
      extra.policy ?? DEFAULT_POLICY,
      isRemoving,
      (line) => store?.lineRemovals.wasRemoved(line) === true && !this.lineExists(line),
    );
    const rulesStore = this.rules;
    this.defaultRules =
      rulesStore === null || store === null
        ? null
        : new DefaultRules({
            home: paths.home,
            adoption: rulesStore.adoption,
            // Decided from the recorded joins (the store's, read before anything is generated).
            isJoined: (line) => store.cloudLines.isJoined(line),
            refresh: (line) => void rulesStore.view(line),
            written: (line) => rulesStore.invalidate(line),
            record: (event) => store.appendEvent(event),
            log: (line) => log.write(line),
          });
    if (rulesStore !== null && this.defaultRules !== null) {
      const defaults = this.defaultRules;
      rulesStore.useWriteError((line) => defaults.lastError(line));
    }
    this.launcher = extra.launcher ?? null;
    this.adapters = extra.adapters ?? null;
    this.cloud = extra.cloud ?? null;
    this.addressCheck = extra.addressCheck ?? movedAddressProblem;
    this.builtin = extra.builtin ?? null;
    this.hookEntry =
      extra.hookEntry === undefined ? { node: process.execPath, main: CLI_ENTRY } : extra.hookEntry;
    this.stopped = new Promise((resolve) => {
      this.resolveStopped = resolve;
    });
    this.declarations =
      extra.declarations ?? new AdapterDeclarations(store?.adapterDeclarations() ?? []);
    // 4.14 `instances`: a per_batch host's instances are its conversations, known by session id.
    const declarations = this.declarations;
    store?.identities.usePerBatch((host) => perBatch(declarations.get(host)));
    this.states =
      extra.states ??
      (store === null ? null : new States({ store, declarations: this.declarations }));
    this.sessionModes = new SessionModes({
      listed: (host, id) => this.adapters?.bySessionId(host, id) ?? null,
    });
    if (this.states !== null) {
      this.states.onUnseatedMode = (conn, mode) => {
        const session = this.callers.hostSessionOf(conn);
        if (session !== null) this.sessionModes.note(session, mode);
      };
    }
    let net: Connections | null = null;
    const snapshots = extra.snapshots ?? new ProcessSnapshots();
    this.snapshots = snapshots;
    this.adapters?.useSnapshots(snapshots);
    this.envReader = extra.envReader ?? platformEnvReader();
    if (store !== null) store.cloudLines.lineHere = (line, hub) => this.ownLine(line, hub);
    const cloud = this.cloud;
    const { hubs } = extra;
    const upstreamOn = (line: string) =>
      hubs?.upstreamOn(line) ?? this.cloud?.upstream() ?? upstreamIn(this.paths.home);
    /** This device's id where `line` is: another at each hub. */
    const deviceIdOn = (line: string) =>
      hubs === undefined ? (this.cloud?.deviceId() ?? null) : hubs.deviceIdOn(line);
    const cloudNames =
      extra.cloudNames ??
      (cloud === null || store === null
        ? undefined
        : new CloudNames({
            upstream: () => cloud.upstream(),
            lines: store.cloudLines,
            deviceId: () => cloud.deviceId(),
            request: (op, params) => cloud.request(op, params),
          }));
    if (store !== null && cloudNames !== undefined) {
      // 4.14 `from` (as of !227, !234): a new instance on a line on the cloud carries the
      // control plane's holder of its name; none (no instance) for a name not this device's
      // there; 1 on a line only here.
      store.identities.holderOf = (line, name) =>
        cloudNames.isJoined(line) ? cloudNames.holderOf(line, "seat", name) : 1;
      // A live instance whose holder is no longer the control plane's ends (4.14 as of !234):
      // looked at whenever the cache of a line changes (a pull landing, a line joined).
      store.cloudLines.onLineChanged((line) => this.endStaleHolders(line, cloudNames));
      // 4.2, 5.0: a session claimed by its name, or renamed, registers the name first; a line
      // changed clears what was refused on it.
      this.adapters?.useCloudNames(cloudNames);
      store.cloudLines.onLineChanged((line) => this.adapters?.lineChanged(line));
      // 6.2: whose the names on a line on the cloud are, for every decision on its rules. This
      // device's own names (held, or declared and not in the cache yet) are its user's.
      this.rules?.setParties((line) =>
        partiesFor(
          {
            lines: store.cloudLines,
            here: (l, name) =>
              cloudNames.holds(l, "seat", name) ||
              cloudNames.holds(l, "source", name) ||
              policy.isDeclared(l, name),
          },
          line,
        ),
      );
    }
    // The wildcard seats of the lines not on the cloud (4.8): names registered under them.
    const config = extra.config;
    const wildcards =
      store === null || config === undefined
        ? null
        : new LocalWildcards({
            config: () => config.view().config,
            names: store.wildcardNames,
            isRegistered: (line, name) => store.identities.seat(line, name) !== null,
            // The rules file as it is, not the policy (which lets a declared seat's name be).
            nameAllowed: (line, name) => {
              const rules = extra.rules?.view(line).rules ?? null;
              return rules === null ? policy.nameAllowed(line, name) : rulesAllowName(rules, name);
            },
            isHub: (line, name) => extra.rules?.view(line).rules?.star?.hub === name,
            retire: (line, name) => this.callers.retireName(line, name),
            changed: () => config.derivedChanged(),
            running: (line, name) => {
              const i = store.identities.seat(line, name)?.instance ?? null;
              return i !== null && i.ended === null;
            },
            queued: (line, name) =>
              store.messaging.queueOf(line, name, ["queued", "handed", "unconfirmed"]).length > 0,
            // On a line on the cloud the name goes there too (4.8: name.unregister), under its
            // lock.
            released: (line, name) => {
              const names = cloudNames;
              if (names === undefined || !names.isJoined(line)) return;
              void names.locks
                .run(line, name, () => names.unregister(line, "seat", name))
                .catch((err) =>
                  log.write(`wildcard seat name ${name} on line ${line}: ${String(err)}`),
                );
            },
            log: (line) => log.write(line),
          });
    this.wildcards = wildcards;
    this.undeclared =
      store === null || config === undefined
        ? null
        : new Undeclared({
            declared: () =>
              config.view().config?.seats.map((s) => ({
                line: s.line,
                name: s.name,
                plain: s.wildcard === undefined,
              })) ?? null,
            names: store.declaredNames,
            registeredBy: (line, name) => {
              const by = store.identities.seat(line, name)?.registeredBy ?? null;
              return by === "declared" ? null : by;
            },
            removed: isRemoving,
            joined: (line, name) => this.adapters?.joinedByItself(line, name) === true,
            cameSince: (line, name, since) => {
              const i = store.identities.seat(line, name)?.instance ?? null;
              return (
                i !== null &&
                i.ended === null &&
                Date.parse(i.created) > since &&
                !store.launcher.active().some((l) => l.line === line && l.seat === name)
              );
            },
            queued: (line, name) => store.messaging.unfinishedTo(line, name).length,
            ...(extra.undeclaredKeptMs === undefined ? {} : { keptMs: extra.undeclaredKeptMs }),
            current: (line, name) => {
              // One about to start, or to be stopped, is the launcher's to end first.
              const ours = store.launcher
                .active()
                .some((l) => !l.detached && l.line === line && l.seat === name);
              if (ours) return "ours";
              const i = store.identities.seat(line, name)?.instance ?? null;
              if (i === null || i.ended !== null) return "none";
              return this.states?.isIdle(line, name) === true ? "idle" : "busy";
            },
            keep: (line, name, by) => store.identities.setRegisteredBy(line, name, by),
            retire: (line, name) => {
              this.callers.retireName(line, name, true);
              store.hours.forget(line, name);
              this.hours?.look();
              store.launcher.forgetSeat(line, name);
              // On the cloud its name goes too; here, who waited for it takes it (4.14).
              void extra.declaredSeats?.reconcile();
              this.adapters?.nextFor(line, name);
            },
            log: (line) => log.write(line),
          });
    this.clearValues =
      store === null
        ? null
        : new ClearValues({
            values: store.startValues,
            busy: () =>
              store.launcher
                .active()
                .some(
                  (l) => l.result === "pending" || this.states?.isIdle(l.line, l.seat) !== true,
                ),
            log: (line) => log.write(line),
          });
    const undeclared = this.undeclared;
    if (undeclared !== null && config !== undefined) {
      config.onDeclared = () => undeclared.lookSoon();
      hubs?.each((h) => {
        h.declaredSeats.endingHere = (line, name) => undeclared.pending(line, name);
      });
      // Its instance ended, or a session came to it or left it.
      store?.identities.onSeatChange(() => undeclared.lookSoon());
    }
    // config.json adopted (a wildcard seat removed, say): its names are looked over at once.
    if (store !== null && wildcards !== null) {
      store.onEvent((e) => {
        if (e.type === "files" && e.line === undefined) {
          queueMicrotask(() => {
            try {
              wildcards.sweep();
            } catch (err) {
              // The store closed meanwhile (stopping): the next start looks them over.
              log.write(`wildcard seats: looking the names over failed: ${String(err)}`);
            }
          });
        }
      });
    }
    this.lineGone = store === null ? null : new LineGone(store);
    // The conversations that wait for their messages in their window (4.11, decision 0050).
    const windows =
      store === null
        ? null
        : new WindowListening({
            on: (line, seat) => {
              const i = store.identities.seat(line, seat)?.instance ?? null;
              if (i === null || i.ended !== null || i.host === null || i.sessionId === null) {
                return false;
              }
              return store.windowListens.of(i.host, i.sessionId) !== null;
            },
            began: (line, seat) => this.states?.listening(line, seat),
            look: (line, seat) => this.delivery?.pushFor(line, seat),
            gone: async (line, seat) => {
              const i = store.identities.seat(line, seat)?.instance ?? null;
              if (i === null || i.host === null || i.sessionId === null) return false;
              const window = store.windowListens.of(i.host, i.sessionId);
              const table = await snapshots.current();
              // Not to be told: as if it were there.
              if (window === null || window.start === null || table === null) return false;
              return !sameStart(table.get(window.pid)?.start ?? null, window.start);
            },
            ...(extra.takeInMs === undefined ? {} : { takeInMs: extra.takeInMs }),
          });
    this.windows = windows;
    if (this.states !== null && windows !== null) {
      this.states.listens = (line, seat) => windows.waits(line, seat);
    }
    const { remote } = extra;
    const elsewhere: SeatElsewhere | undefined =
      store === null || remote === undefined
        ? undefined
        : {
            isRemote: (line, seat) => remote.seats.isRemote(line, seat),
            user: (line, seat) => store.cloudLines.userOf(line, seat),
            self: (line) => store.cloudLines.selfUserOn(line),
            device: async (line, seat) => (await remote.seats.get(line, seat)).device_name ?? null,
          };
    this.callers = new Callers({
      ...(elsewhere === undefined ? {} : { elsewhere }),
      ownEndpointOnly: (line, seat) => this.launcher?.ownEndpointOnly(line, seat) === true,
      lineGone: (session) => this.lineGone?.take(session) ?? null,
      ...(windows === null || store === null
        ? {}
        : {
            windows,
            windowListens: store.windowListens,
          }),
      upstream: upstreamOn,
      hostOff: hostOffWith(() => extra.config?.view().config ?? null, this.declarations),
      starHub: (line) => extra.rules?.rules(line).rules?.star?.hub ?? null,
      hintless: hintlessWith(this.declarations),
      ...(wildcards === null
        ? {}
        : { wildcardPrefix: (line: string, name: string) => wildcards.prefixOf(line, name) }),
      identities: store?.identities ?? null,
      // 4.13 "当前 line": where an operator's hello without a line goes.
      currentLine: () => store?.currentLine() ?? "default",
      ...(cloudNames === undefined ? {} : { cloudNames }),
      hostSessions: extra.hostSessions ?? this.adapters ?? NO_HOST_SESSIONS,
      ...(this.builtin === null ? {} : { builtin: this.builtin }),
      snapshots,
      policy,
      configInvalid: extra.configInvalid ?? (() => false),
      ...(extra.launchTimeoutMs === undefined ? {} : { launchTimeoutMs: extra.launchTimeoutMs }),
      record: (event) => store?.appendEvent(event),
      retire: (conn) => net?.retire(conn),
      giveWay: (conn) => net?.giveWay(conn),
      declarations: this.declarations,
      beforeNewInstance: (line, seat) => this.adapters?.beforeNewInstance(line, seat),
      detach: (line, seat, instance) => this.launcher?.detach(line, seat, instance),
      assign: (line, seat, instance) => this.adapters?.assign(line, seat, instance),
      isJoined: (line, seat) => this.adapters?.isJoined(line, seat) ?? false,
      leaveJoined: (line, seat) => this.adapters?.leaveJoined(line, seat),
      dropJoins: (host, sessionId) => store?.joins.dropSession(host, sessionId),
      takenAway: (line, seat) => {
        store?.hours.forget(line, seat);
        // Once the transaction it goes in is committed.
        setImmediate(() => this.isStopped || this.hours?.look());
      },
      leftByUnregister: (line, seat, instance) =>
        this.adapters?.leftByUnregister(line, seat, instance) ?? null,
      takenFrom: (seat, instance, why, start) =>
        this.adapters?.takenFrom(seat, instance, why, start),
      seatNames: (line) => this.status?.seatNames(line) ?? [],
      closedHolder: (line, seat) => this.adapters?.closedHolder(line, seat) ?? null,
      takeOver: (line, seat) => this.adapters?.takeOver(line, seat) ?? null,
      openSession: (host, sessionId, env) =>
        this.adapters?.openSession(host, sessionId, env) ?? null,
      nextFor: (line, seat) => this.adapters?.nextFor(line, seat) ?? null,
      waitToJoin: (session, line, seat) =>
        this.adapters === null ? "unlisted" : this.adapters.waitToJoin(session, line, seat),
      askNoMore: (session) => this.adapters?.askNoMore(session) ?? null,
      tellWasSeat: (session) => this.adapters?.tellWasSeat(session) ?? false,
      stopWaiting: (session) => this.adapters?.stopWaiting(session) ?? null,
      ...(this.adapters === null ? {} : { looking: this.adapters.looking }),
      launchedOnly: (host) => extra.config?.view().config?.adapters.get(host)?.claim === "launched",
      handOver: () => this.recorded?.check() ?? Promise.resolve(),
      hasLeft: (session) => this.adapters?.hasLeft(session) ?? false,
      cleared: (host, sessionId, above) => this.adapters?.cleared(host, sessionId, above) ?? [],
      judgeJoined: (host) => this.adapters?.joined.freed(host),
      ...(store === null
        ? {}
        : {
            knownLines: () => this.knownLines(store),
            chosenLine: () => store.currentLine(),
            namesSeats: (host) => this.adapters?.namesSeats(host) ?? true,
            seatBefore: (session) => this.adapters?.seatBefore(session) ?? null,
            // Not known yet counts as others.
            othersOn: (line) => othersKnown(store, line) ?? true,
            toDescribe: (line, seat) => {
              // Not to a hub that may be somebody else's: it keeps what is written there.
              const { cloudLines: on } = store;
              if (on.isJoined(line) && !onOwnHub(this.paths.home, on.ownerDeviceOn(line)))
                return [];
              const { title, about } = store.descriptions.get(line, seat);
              return [
                ...(title === null ? (["title"] as const) : []),
                ...(about === null ? (["about"] as const) : []),
              ];
            },
          }),
      begun: (seq) => store?.begun.note(seq),
      recordJoin: (line, seat, by, pidStart) =>
        this.adapters?.recordJoin(line, seat, by, pidStart) ?? false,
      sessionName: (line, seat) => this.adapters?.sessionName(line, seat) ?? null,
      markUnconfirmed: (line, seat, since) =>
        store?.messaging.markUnconfirmed({ line, seat, since }),
      release: (sessionId) => this.launcher?.release(sessionId),
      // seat.unregister (4.14): what the seat leaves in the store goes, each unfinished message
      // with an `expired` run log entry whose reason is unregistered.
      // Inside the transaction that removes the seat's record (transaction, below).
      seatGoing: (line, name) => {
        if (store !== null) this.status?.letGo(line, name, store.messaging.leftTo(line, name));
      },
      seatUnregistered: (line, name) => {
        if (store === null) return;
        // No session that joined it comes back to it (4.2), but those that wait for it take it.
        const waiting = this.adapters?.joined.waitingFor(line, name) ?? [];
        store.joins.dropSeat(
          line,
          name,
          waiting.map((w) => w.sessionId),
        );
        const ts = new Date().toISOString();
        const left = store.messaging.forgetSeat(line, name);
        const told = this.messages?.goneWithSeat(line, name, left) ?? [];
        // Once this transaction is committed.
        if (told.length > 0) {
          setImmediate(() => {
            if (!this.isStopped) this.messages?.wake(line, told);
          });
        }
        for (const d of left) {
          store.appendEvent({
            ts,
            type: "expired",
            line,
            seat: name,
            subject: d.subject,
            message_id: d.messageId,
            reason: "unregistered",
          });
        }
        // Its name gone on the cloud too: so are its subscriptions there, and what was queued.
        extra.cloudSubs?.forgetSeat(line, name);
        this.status?.touch("seat", line, name);
      },
      ...(store === null ? {} : { transaction: <T>(fn: () => T): T => store.transaction(fn) }),
    });
    this.messages =
      store === null
        ? null
        : new Messages({
            wasSeat: (conn: Conn) => this.wasSeatOf(conn),
            upstream: upstreamOn,
            store,
            leftLine: (line) => this.endingLines?.leftOwner(line) ?? null,
            rules: refuseWhileRemoving(extra.rules ?? DEFAULT_RULES_SOURCE, isRemoving),
            policy,
            goingOut: (id, seat) => this.delivery?.isReserved(id, seat) === true,
            ...(extra.usage === undefined ? {} : { usage: extra.usage }),
            ...(extra.hours === undefined ? {} : { hours: extra.hours }),
            ...(extra.declaredSeats === undefined
              ? {}
              : {
                  notRegistered: (line: string, seat: string) => {
                    if (cloudNames?.holds(line, "seat", seat) === true) return null;
                    const ds = extra.declaredSeats as DeclaredSeatsPort;
                    const declared = policy.isDeclared(line, seat);
                    // Tried already and refused: a declared one is not in a moment.
                    const refused = declared && ds.lastError(line, seat) !== null;
                    if (!refused && extra.existingSeats?.pending(line, seat) === true) {
                      return "pending";
                    }
                    return declared && ds.notRegistered(line, seat) ? "declared" : null;
                  },
                  sourceState: (line: string, source: string) =>
                    extra.existingSeats?.source(line, source) ?? null,
                  unreached: (line: string, subject: string) =>
                    extra.cloudSubs?.unreached(
                      line,
                      subject,
                      // Until the first answer for the name (DeclaredSeats' for a declared one).
                      (seat) =>
                        extra.existingSeats?.unanswered(line, seat) === true &&
                        (extra.declaredSeats as DeclaredSeatsPort).lastError(line, seat) === null,
                      (seat) => cloudNames?.holds(line, "seat", seat) === true,
                    ) ?? [],
                }),
            ...(extra.cloudSubs === undefined ? {} : { cloudSubs: extra.cloudSubs }),
            ...(wildcards === null ? {} : { wildcards }),
            withdrawn: (line, seat) => this.undeclared?.withdrawn(line, seat) === true,
            ...(hubs === undefined || cloudNames === undefined || cloud === null
              ? {}
              : {
                  relay: {
                    isJoined: (line: string) => cloudNames.isJoined(line),
                    connected: (line: string) => hubs.connected(line),
                    named: (line: string, seat: string) => cloudNames.named(line, "seat", seat),
                    holds: (line: string, seat: string) => cloudNames.holds(line, "seat", seat),
                    held: (line: string, seat: string) =>
                      (store.cloudLines.get(line)?.holds ?? []).some(
                        (h) => seat.length > h.prefix.length && seat.startsWith(h.prefix),
                      ),
                    shared: (line: string) => shared({ lines: store.cloudLines }, line),
                    sent: (line: string) => hubs.sent(line),
                    user: (line: string) => store.cloudLines.selfUserOn(line),
                    partyOfUser: (line: string, user: string) =>
                      partyOfUser({ lines: store.cloudLines }, line, user),
                    opensWaiting: (line: string, user: string) =>
                      (extra.waitingInvites?.openings() ?? []).some(
                        (o) => o.role === "owner" && o.line === line && o.user === user,
                      ),
                    takesPeople: (line: string) => hubs.takes(line, "people"),
                    takesParts: (line: string) => hubs.takes(line, "parts"),
                  },
                }),
          });
    const messages = this.messages;
    if (this.adapters !== null) this.adapters.policy = policy;
    // A session taken for a seat by its name is told which seat it now is (4.13 as of !270).
    if (this.adapters !== null && messages !== null) {
      this.adapters.onClaimed = (line, seat, how) => {
        const ownEndpoint = this.launcher?.ownEndpoint(line, seat) === true;
        messages.claimedNotice(line, seat, { ...how, ...(ownEndpoint ? { ownEndpoint } : {}) });
      };
      this.adapters.listedLines = () => this.status?.listedLines() ?? [];
      this.adapters.knownLines = () => (store === null ? [] : this.knownLines(store));
      this.adapters.lineExists = (line) => line === "default" || this.lineExists(line);
    }
    // A session of a host that cannot hint at its start, registering itself (4.6, 4.14).
    if (messages !== null) {
      this.callers.claimedNotice = (line, seat, how) => messages.claimedNotice(line, seat, how);
    }
    // What became of a message out for the relay: told to its sender (5.10 msg.send).
    if (messages !== null && store !== null) {
      hubs?.each(({ outbox }) => {
        outbox.onOutcome = (o) => messages.relayOutcome(o);
      });
      // Taken out unsent when the cloud's cache is forgotten (left that cloud) or a line is left:
      // told likewise, with which.
      store.cloudLines.onOutboxDropped((ids, why) => {
        for (const id of ids) {
          const message = store.getMessage(id);
          if (message !== null) messages.relayOutcome({ kind: "left", message, why });
        }
      });
    }
    // What the relay sends down is delivered by Messages.
    if (messages !== null) {
      hubs?.each(({ inbox }) => {
        inbox.messages = messages;
      });
    }
    // A seat here before its line was joined, its name refused there (5.0): let go here.
    if (messages !== null && store !== null && cloudNames !== undefined) {
      hubs?.each(({ existingSeats: existing, declaredSeats }) => {
        // Its holder there may be another: its instance is renewed now, not at the next pull.
        existing.registered = (line) => this.endStaleHolders(line, cloudNames);
        const retrying = (line: string, seat: string, code: string) => {
          if (existing.pending(line, seat)) messages.registrationRetrying(line, seat, code);
        };
        existing.retrying = retrying;
        declaredSeats.retrying = retrying;
        existing.letGo = async (line, seat, why) => {
          const told = messages.registrationRefused(line, seat, why.code, why.device);
          // Handed to its session first, or a little later all the same (none may be there).
          const until = Date.now() + LET_GO_MS;
          while (store.messaging.delivery(told, seat)?.stage === "queued" && Date.now() < until) {
            if (this.isStopped) return;
            await new Promise((r) => setTimeout(r, 50));
          }
          await cloudNames.locks.run(line, seat, async () => {
            // Stopping, the line left meanwhile, or the name got after all: it stays.
            if (this.isStopped || !existing.pending(line, seat)) return;
            this.callers.retireName(line, seat);
            this.log.write(`seat ${seat} let go on line ${line}: ${why.code}`);
          });
        };
      });
    }
    // A subscription change queued while offline and refused at the next connection (step 4).
    if (extra.cloudSubs !== undefined && messages !== null) {
      hubs?.each(({ cloudSubs }) => {
        cloudSubs.onRefused = (line, change, code) =>
          messages.subscriptionRefused(line, change, code);
        // The control plane's table changed here (answered, queued, dropped) or by a pull.
        cloudSubs.onChanged = (line) => messages.subscriptionsChanged(line);
      });
      store?.cloudLines.onLineChanged((line) => messages.subscriptionsChanged(line));
      if (store !== null) {
        const subs = extra.cloudSubs;
        store.cloudLines.beforeLeft = (lines) => {
          try {
            const held = (l: string, seat: string) => cloudNames?.holds(l, "seat", seat) === true;
            keepSubscriptions(store, subs, held, lines);
          } catch (err) {
            // Leaving is not held up by it.
            log.write(`keeping the subscriptions of ${lines.join(", ")} failed: ${String(err)}`);
          }
        };
        // Left: by the local rules from now on, the seats told at once of what they do not allow.
        store.cloudLines.onLineChanged((line) => {
          if (store.cloudLines.isJoined(line)) return;
          messages.lineLeft(line);
          // The device left the line: nobody comes back to a seat there by itself (4.2).
          store.joins.dropLine(line);
        });
      }
      // A rule change on the cloud deleted dynamic subscriptions: the seats here told (5.10).
      const names = extra.cloudNames;
      if (names !== undefined) {
        store?.cloudLines.onSubscriptionsGone((line, gone) =>
          messages.cloudSubscriptionsGone(line, gone, (seat) => names.holds(line, "seat", seat)),
        );
      }
    }
    this.queries =
      store === null || messages === null
        ? null
        : new Queries({
            store,
            markers: messages.markers,
            rules: extra.rules ?? DEFAULT_RULES_SOURCE,
            ...(extra.usage === undefined ? {} : { usage: extra.usage }),
            ...(extra.hours === undefined ? {} : { hours: extra.hours }),
            sync: (line) => messages.sync(line),
            sessionOf: (conn) => this.callers.sessionIdOf(conn),
            read: (line, seat, id) => this.delivery?.read(line, seat, id),
            ...(extra.frameBytes === undefined ? {} : { frameBytes: extra.frameBytes }),
            ...(this.states === null
              ? {}
              : { turnClock: () => this.states?.clock() ?? Date.now() }),
          });
    const { queries } = this;
    const configNow = () => extra.config?.view().config ?? null;
    this.openSessions = () =>
      this.adapters?.openSessions({
        label: (host, env) =>
          accountRefOf(configNow(), this.accountRefs, host, env, (h) => this.declarations.get(h))
            ?.label ?? null,
        hostOff: hostOffWith(configNow, this.declarations),
      }) ?? { sessions: [], more: 0 };
    this.seatDescribe =
      store === null
        ? null
        : new SeatDescribe({
            store,
            isRemote: (line, seat) => extra.remote?.seats.isRemote(line, seat) === true,
            isHere: (line, seat) =>
              store.identities.seat(line, seat) !== null || policy.isDeclared(line, seat),
          });
    this.lineDescribe =
      store === null
        ? null
        : new LineDescribe({
            store,
            listed: (line) => this.lineExists(line) || store.cloudLines.isJoined(line),
            request: cloud === null ? null : (op, params) => cloud.request(op, params),
          });
    this.personInbox =
      store === null || queries === null
        ? null
        : new PersonInbox(store, () => queries.pageBudget());
    this.openingOf = (invite) =>
      openingNow(
        invite,
        extra.waitingInvites?.openingsNow() ?? null,
        store?.cloudLines.get(invite.line) ?? null,
        extra.cloudSync?.isCurrent?.(invite.line) === true,
        Date.now(),
      );
    this.personNotices =
      store === null || queries === null
        ? null
        : new PersonNotices({
            store,
            link: () => this.cloud,
            opening: (invite) => this.openingOf(invite),
            budget: () => queries.pageBudget(),
          });
    this.joining =
      store === null
        ? null
        : new JoinParts({
            home: paths.home,
            lines: () => this.knownLines(store),
            takesPart: (line) => store.cloudLines.isJoined(line),
            knownNotBy: () => this.cloud?.knownNotBy() ?? null,
            sessionOf: ({ conn }) => this.callers.origin(conn).session ?? null,
            openSessions: async () =>
              ((await this.openSessions()) as { sessions: OpenSession[] }).sessions,
            // As the page is shown, and again before it is seated: it may have changed since.
            skips: (host, id) => {
              const seat = this.adapters?.bySessionId(host, id)?.claimed ?? null;
              if (seat === null) return this.asksOfSession(host, id) === "never";
              const waits = this.states?.view(seat.line, seat.seat)?.skipsConfirmation === true;
              return waits || asks(seat.line, seat.seat).asks === "never";
            },
            desk: {
              place: (line) =>
                linePlace({
                  joined: store.cloudLines.isJoined(line),
                  rules: this.rules?.rules(line).rules != null,
                  registered: theRegistration(paths.home).cloud.kind !== "absent",
                  unlisted: extra.cloudSync?.isOff?.(line) === true,
                  state: this.cloud?.status().state ?? null,
                }),
              seat: (line, seat, session) => this.callers.seatChosen(line, seat, session),
              tellSession: (line, seat) => messages?.admittedNotice(line, seat) ?? false,
              tellPerson: (seated) => {
                const device = this.cloud?.deviceId() ?? null;
                if (device !== null) {
                  store.cloudNotices.keepOwn(device, {
                    event: seated.why === undefined ? "join_seated" : "join_not_seated",
                    at: Math.floor(Date.now() / 1000),
                    seated,
                  });
                }
              },
            },
            log: (line) => log.write(line),
            ...(extra.joining ?? {}),
          });
    this.setup =
      store === null
        ? null
        : new SetupParts({
            home: paths.home,
            config: () => extra.config?.view().config ?? null,
            currentLine: () => store.currentLine() ?? "default",
            others: (line) => othersKnown(store, line),
            declare: (seat: HelperSeat, sha256?: string) => {
              if (this.helper === null) {
                throw new ProtocolError("internal", "the configuration cannot be changed here");
              }
              return this.helper(seat, sha256);
            },
            append: (e) => store.appendEvent(e),
            sessionOf: ({ conn }) => this.callers.origin(conn).session ?? null,
            openSessions: async () =>
              ((await this.openSessions()) as { sessions: OpenSession[] }).sessions,
            envOf: (host, id) => this.adapters?.accountEnvOf(host, id) ?? null,
            log: (line) => log.write(line),
            ...(extra.setup ?? {}),
          });
    this.delivery =
      store === null || messages === null
        ? null
        : new Delivery({
            store,
            messages,
            takenOut: (line, seat, ids) => this.status?.takenOut(line, seat, ids),
            ...(extra.truncateBytes === undefined ? {} : { truncateBytes: extra.truncateBytes }),
            ...(extra.usage === undefined ? {} : { usage: extra.usage }),
            ...(extra.hours === undefined ? {} : { hours: extra.hours }),
            ...(this.states === null
              ? {}
              : { turnClock: () => this.states?.clock() ?? Date.now() }),
            ...(this.adapters === null ? {} : { port: this.adapters }),
            stateOf: (line, seat) => this.states?.deliveryState(line, seat) ?? null,
            pushed: (line, seat) => this.states?.pushed(line, seat),
            saysEntered: (line, seat) => this.states?.saysEntered(line, seat) === true,
            noTurnOpen: (line, seat) => this.states?.noTurnOpen(line, seat) === true,
            adapterObservedAt: (line, seat) => this.states?.adapterObservedAt(line, seat) ?? null,
            lineGone: (conn) => this.lineGone?.take(this.callers.hostSessionOf(conn)) ?? null,
            ...(windows === null ? {} : { windows }),
            withdrawn: (line, seat) => this.undeclared?.withdrawn(line, seat) === true,
            held: (line, seat) => this.launcher?.holds(line, seat) === true,
            ...(extra.gather === undefined ? {} : { gather: extra.gather }),
            ...(extra.fullMs === undefined ? {} : { fullMs: extra.fullMs }),
            log: (line) => log.write(line),
          });
    const delivery = this.delivery;
    this.hours = extra.hours ?? null;
    // Taking work again, or no more: what waits goes, what batolin starts is looked at (0061).
    this.hours?.onChange(() => {
      delivery?.hoursChanged();
      this.launcher?.poke();
      this.status?.hoursChanged();
      this.localFollow?.touch();
    });
    // What can be pushed may change with a seat's state or its capabilities (4.14).
    if (delivery !== null) {
      this.states?.onChange((v) => {
        delivery.stateChanged(v.line, v.seat, v.state);
        if (v.state !== "idle") return;
        this.undeclared?.lookSoon();
        // What batolin started for a seat no longer declared stops now (4.8).
        if (!policy.isDeclared(v.line, v.seat)) this.launcher?.poke();
      });
      this.states?.onReport((line, seat) => delivery.reported(line, seat));
      if (this.states !== null) this.states.onEntered = (e) => delivery.enteredSession(e);
      if (this.launcher !== null) {
        this.launcher.released = (line, seat) => delivery.pushFor(line, seat);
        this.launcher.programMissing = (kind) => missingCommand(kind, this.builtin?.states() ?? []);
      }
      store?.identities.onSeatChange((line, seat) => delivery.pushFor(line, seat));
    }
    const states = this.states;
    if (store !== null && messages !== null && states !== null) {
      const finish = new FinishWaits({
        store,
        messages,
        view: (line, seat) => states.view(line, seat),
        asked: (instance) => this.signals?.view(instance, null).question?.kind ?? null,
        ...(extra.stuckMs === undefined ? {} : { stuckMs: extra.stuckMs }),
        ...(extra.finishWaitMs === undefined ? {} : { waitMs: extra.finishWaitMs }),
        log: (line) => log.write(line),
      });
      messages.finish = finish;
      // Whose turn took a person's message, and ended without an answer to it (4.14 `turn_ended`).
      const ended = new EndedTurns({
        store,
        view: (line, seat) => states.view(line, seat),
        hasTranscript: (host) => this.declarations.get(host)?.transcript === true,
        now: () => states.clock(),
        log: (line) => log.write(line),
      });
      messages.endedTurns = ended;
      const lookAt = (line: string, seat: string) => {
        finish.lookAt(line, seat);
        ended.lookAt(line, seat);
      };
      const soon = () => {
        finish.soon();
        ended.soon();
      };
      states.onChange((v) => lookAt(v.line, v.seat));
      states.onReport(lookAt);
      // These may be inside a transaction.
      store.identities.onSeatChange(soon);
      const unconfirmed = store.messaging.onUnconfirmed;
      store.messaging.onUnconfirmed = () => {
        unconfirmed();
        soon();
      };
      // What an earlier local process waited for.
      soon();
    }
    const openedTo = (line: string, seat: string) => {
      if (store === null) return null;
      const its = this.rules?.rules(line);
      return its === undefined ? null : openedToOf(store.cloudLines.get(line), its, seat);
    };
    const asks = (line: string, seat: string) => {
      if (store === null) return { asks: null, mode: null };
      const last = store.identities.seat(line, seat)?.instance ?? null;
      const live = last !== null && last.ended === null ? last : null;
      const declared =
        extra.config?.view().config?.seats.find((d) => d.line === line && d.name === seat) ?? null;
      const host = live?.host ?? declared?.kind ?? null;
      return asksOf({
        declaration: host === null ? null : (this.declarations.get(host) ?? null),
        // Declared for another host than the session it has now: not started so.
        start:
          declared === null || declared.start === null || declared.kind !== host
            ? null
            : { ...declared.start, kind: declared.kind },
        live:
          live === null
            ? null
            : {
                // Before it says so as the seat: what it said as a session of its own.
                reported:
                  store.reportedModes.of(live.seq) ??
                  (live.host === null || live.sessionId === null
                    ? null
                    : this.sessionModes.of(live.host, live.sessionId)),
                skips: live.skipsConfirmation !== null,
                launched: store.identities.launched(live.seq),
              },
      });
    };
    this.status =
      store === null || states === null
        ? null
        : new Status({
            store,
            states,
            live: (seat) => this.callers.live(seat),
            ...(extra.usage === undefined ? {} : { usage: extra.usage }),
            ...(extra.hours === undefined ? {} : { hours: extra.hours }),
            ownSeatsWait: () => store.hours.usual().hours.own_seats,
            batchesFull: (line, seat) => delivery?.batchesFull(line, seat) ?? null,
            connected: (kind, line, name) => this.callers.connected(kind, line, name),
            launcher: (line, seat) => this.launcher?.view(line, seat) ?? null,
            declared: (line) =>
              (extra.config?.view().config?.seats ?? [])
                .filter((d) => d.line === line)
                .map((d) => d.name),
            declaredLines: () => (extra.config?.view().config?.seats ?? []).map((d) => d.line),
            replyBlocked: (line, seat, instance) =>
              this.launcher?.replyBlocked(line, seat, instance) ??
              this.adapters?.replyBlocked(line, seat) ??
              null,
            lineDirs: () => extra.rules?.lineDirs() ?? [],
            joinedLines: () => store?.cloudLines.joined() ?? [],
            ...(store === null
              ? {}
              : {
                  users: {
                    self: (line: string) => store.cloudLines.selfUserOn(line),
                    of: (line: string, seat: string) => store.cloudLines.userOf(line, seat),
                  },
                }),
            lineDescribed: (line) =>
              this.lineDescribe?.of(line) ?? { title: null, about: null, pending: false },
            ...(extra.rules === undefined
              ? {}
              : {
                  rulesState: (line: string) =>
                    extra.rules?.state(line) ?? { state: "ok" as const, since: null },
                }),
            notify: (n) => messages?.sendSeatState(n),
            // 5.10 status.report: this device's seats on lines on the cloud.
            ...(extra.statusReporter === undefined
              ? {}
              : { changed: (o: StatusObject) => extra.statusReporter?.changed(o) }),
            // Seats on other devices on lines on the cloud (5.10): asked of and followed on the
            // cloud link.
            ...(extra.remote !== undefined
              ? {
                  remote: {
                    ...remoteOption(extra.remote.seats, extra.remote.follows),
                    ...wholeLineRemote(
                      store,
                      deviceIdOn,
                      extra.remote.notices,
                      extra.remote.follows,
                    ),
                  },
                }
              : this.cloud === null
                ? {}
                : { remote: remoteSeats(this.cloud, store, log) }),
            ...(this.adapters === null
              ? {}
              : {
                  sameName: (line: string, seat: string) =>
                    this.adapters?.sameName(line, seat) ?? [],
                  nameMismatch: (line: string, seat: string) =>
                    this.adapters?.nameMismatch(line, seat) ?? null,
                  followsName: (line: string, seat: string) =>
                    this.adapters?.followsName(line, seat) ?? null,
                  sessionNotFound: (line: string, seat: string) =>
                    this.adapters?.sessionNotFound(line, seat) ?? false,
                  sessionName: (line: string, seat: string) =>
                    this.adapters?.sessionName(line, seat) ?? null,
                }),
            openedTo,
            asks,
            signalsOf: (instance, accountRef) =>
              this.signals?.view(instance, accountRef) ?? {
                question: null,
                context: { state: "unknown", reason: "not_read" },
                background: { state: "unknown", reason: "not_read" },
                quota_level: "unknown",
              },
            accountOf: (host, hostEnv) =>
              accountRefOf(
                extra.config?.view().config ?? null,
                this.accountRefs,
                host,
                hostEnv,
                (h) => this.declarations.get(h),
              ),
            openCommand: (host) => this.declarations.get(host)?.open_command ?? null,
            attachCommand: (host) => this.declarations.get(host)?.attach_command ?? null,
          });
    const status = this.status;
    this.seatHandoff =
      store === null || messages === null
        ? null
        : new SeatHandoff({
            store,
            messages,
            callers: this.callers,
            policy,
            launcher: this.launcher,
            config: extra.config ?? null,
            ...(extra.cloudSubs === undefined ? {} : { cloudSubs: extra.cloudSubs }),
            ...(extra.hours === undefined ? {} : { hours: extra.hours }),
            parties: (line) => extra.rules?.rules(line).parties ?? NO_PARTIES,
            selfUser: (line) => store.cloudLines.selfUserOn(line),
            ...(elsewhere === undefined ? {} : { elsewhere }),
            refused: (line, seat) =>
              cloudNames?.holds(line, "seat", seat) === true
                ? null
                : (extra.declaredSeats?.lastError(line, seat) ?? null),
            unanswered: (line, seat) =>
              extra.declaredSeats?.notRegistered(line, seat) === true &&
              extra.declaredSeats.lastError(line, seat) === null,
            tryNow: async (line, seat) => (await extra.declaredSeats?.tryNow(line, seat)) ?? true,
            isRemote: (line, seat) => extra.remote?.seats.isRemote(line, seat) === true,
            isHere: (line, seat) =>
              store.identities.seat(line, seat) !== null || policy.isDeclared(line, seat),
            starHub: (line) => extra.rules?.rules(line).rules?.star?.hub ?? null,
            openedTo,
            seatState: async (line, seat) => (await status?.notice(line, seat))?.state ?? "stopped",
            sessionName: (line, seat) => this.adapters?.sessionName(line, seat) ?? null,
            sessionCwd: (line, seat) => this.adapters?.sessionCwd(line, seat) ?? null,
            log: (l) => log.write(l),
          });
    // A seat's session's own record, read through its adapter (4.14 seat.transcript.follow, 0036).
    const forTranscripts = this.adapters;
    this.transcripts =
      store === null || forTranscripts === null
        ? null
        : new Transcripts({
            identities: store.identities,
            declares: (host) => this.declarations.get(host)?.transcript === true,
            toAdapter: (host, event, fields) => forTranscripts.emitTo(host, event, fields),
            ...(extra.remote === undefined
              ? {}
              : {
                  isRemote: (line: string, seat: string) =>
                    extra.remote?.seats.isRemote(line, seat) === true,
                }),
          });
    if (forTranscripts !== null && this.transcripts !== null) {
      const transcripts = this.transcripts;
      forTranscripts.onAdapterGone = (host) => transcripts.adapterGone(host);
    }
    // The status reporter's state objects are this process's (5.10 status.report).
    if (status !== null) {
      // As an operator is given it: with the signals and the account (0033, 5.10 status.report).
      hubs?.each(({ statusReporter }) => {
        statusReporter.useStatus((line, seat) => status.reportedSeat(line, seat));
      });
      // A seat's signals changing is an event too, and reported with it (4.14, status.report).
      this.signals?.onChange((line, seat) => status.signalsChanged(line, seat));
      this.signals?.onLevel((ref) => status.quotaLevelChanged(ref));
    }
    // A pull landing, or the lines taken part in changing: the names of other devices a
    // whole-line status.follow gives may have changed (4.14).
    if (status !== null && store !== null && extra.remote !== undefined) {
      store.cloudLines.onLineChanged((line) => status.usersChanged(line));
    }
    // A name the relay registered for this device under one of its wildcard seats (5.10
    // name.hold): a seat of that wildcard seat from now on (4.8).
    if (store !== null && this.wildcards !== null && this.cloud !== null) {
      const wildcards = this.wildcards;
      store.cloudLines.onLineChanged((line) => {
        const me = deviceIdOn(line);
        if (me === null) return;
        const cached = store.cloudLines.get(line);
        const mine = (cached?.names ?? [])
          .filter((n) => n.kind === "seat" && n.device === me)
          .map((n) => n.name);
        const myPrefixes = (cached?.holds ?? [])
          .filter((h) => h.device === me)
          .map((h) => h.prefix);
        wildcards.adopt(line, mine, myPrefixes);
      });
    }
    if (status !== null && messages !== null && store !== null) {
      const remote = extra.remote;
      const cloud = this.cloud;
      messages.seatStates = {
        seats: (line) => status.seatNames(line),
        isSource: (line, name) => store.identities.sourceExists(line, name),
        current: (line, seat) => status.notice(line, seat),
        // Seats on other devices (5.10): a new subscriber's first value (4.7).
        ...(remote === undefined || cloud === null
          ? {}
          : {
              remoteSeats: (line: string) =>
                remoteSeatNames(store.cloudLines, deviceIdOn(line), line),
              remoteCurrent: (line: string, seat: string) =>
                remoteCurrent(line, seat, {
                  latest: (l, s) => remote.follows.latest(l, s),
                  get: (l, s) => remote.seats.get(l, s),
                }) as Promise<SeatStateNotice | null>,
            }),
      };
      if (remote !== undefined) {
        // Their $sys.seat notices: followed while subscribed to here, told as seats here's are.
        hubs?.each((h) => {
          h.remote.notices.useNotify((n) => messages.sendSeatState(n as SeatStateNotice));
        });
        messages.onSubscriptionsChanged = () => remote.notices.reconcile();
        remote.notices.reconcile();
      }
    }
    // 4.15 "默认规则文件": a line that appears gets its default rules file (once it has none and
    // never had an adopted one; tried again at the next appearance when it could not be written).
    const defaults = this.defaultRules;
    if (defaults !== null && store !== null) {
      // What a stop between writing and putting in place left behind.
      sweepTemporaryFiles(paths.home);
      store.identities.onSeatChange((line) => defaults.appeared(line));
      store.identities.onSourceAdded((line) => defaults.appeared(line));
      const declaredLines = () =>
        new Set((extra.config?.view().config?.seats ?? []).map((d) => d.line));
      // The local configuration adopted (declared seats), and at startup every line there is.
      extra.planned?.on(() => {
        for (const line of declaredLines()) defaults.appeared(line);
      });
      for (const line of new Set([
        ...declaredLines(),
        ...store.identities.seatLines(),
        ...store.identities.sourceLines(),
      ])) {
        defaults.appeared(line);
      }
    }
    // 4.14 `line` events: the set of lines looked at again where it may change, and now and then.
    this.lineEvents =
      store === null || status === null
        ? null
        : new LineEvents({
            // One being removed is there until it is all gone (its event is written then).
            lines: () => [
              ...new Set([
                ...status.listedLines(),
                ...store.lineRemovals.underWay().map((x) => x.line),
              ]),
            ],
            append: (event) => store.appendEvent(event),
            // Only what is asked for makes a removed line again (4.2): once there, it is a line
            // like any other.
            there: (line) => store.lineRemovals.madeAgain(line),
            // One made later under its name is not what was shared once (5.0).
            gone: (line) => store.lineRemovals.notFormer(line),
            ...(extra.lineCheckTimers === undefined ? {} : { timers: extra.lineCheckTimers }),
          });
    const lineEvents = this.lineEvents;
    if (lineEvents !== null && store !== null) {
      store.identities.onSeatChange(() => lineEvents.check());
      store.identities.onSourceAdded(() => lineEvents.check());
      // Joined or left on the control plane (4.15 "列出的 line": the listed lines).
      store.cloudLines.onLineChanged(() => lineEvents.check());
      // A rules file's or config.json's state changed: a line directory with it, the file gone
      // with its directory, or the declared seats (config.json adopted, with its files event).
      store.onEvent((e) => {
        if (e.type === "files") lineEvents.check();
      });
    }
    this.lineRemoval =
      store === null || extra.config === undefined || this.rules === null
        ? null
        : this.lineRemovalOver(store, extra.config, this.rules);
    this.endingLines =
      store === null || this.lineRemoval === null
        ? null
        : this.endingLinesOver(store, this.lineRemoval, extra);
    if (extra.lineRemovedSink !== undefined && this.endingLines !== null) {
      const ending = this.endingLines;
      extra.lineRemovedSink.take = (n, from) => ending.take(n, from);
      extra.lineRemovedSink.left = (n, from) => ending.left(n, from);
      // Joined again, by a person: it does not end (5.0).
      store?.cloudLines.onLineChanged((line) => {
        if (store.cloudLines.isJoined(line)) ending.keep(line);
      });
    }
    // Cut short by a config.json that could not be changed: on with it once that is mended.
    store?.onEvent((e) => {
      if (e.type !== "files" || e.line !== undefined) return;
      queueMicrotask(() => {
        try {
          this.lineRemoval?.resume();
        } catch (err) {
          // The store closed meanwhile (stopping): the next start goes on with it.
          log.write(`removing lines: going on failed: ${String(err)}`);
        }
      });
    });
    extra.planned?.on(() => {
      status?.launcherPlanned();
      // A host with one login turned off: its instances end (4.13 `account rm --host`); so do
      // the sessions of an account taken out of the configuration (`account rm <配置目录>`).
      this.adapters?.endTurnedOff();
      this.adapters?.endRemovedAccounts();
      this.adapters?.endOutsideAccounts();
      // The configuration may have changed: the adapters' scan sets with it (4.14).
      this.adapters?.rescan();
    });
    if (this.adapters !== null) {
      this.adapters.instanceReplaced = (line, seat, current) =>
        this.callers.instanceReplaced(line, seat, current);
    }
    const adapters = this.adapters;
    this.recorded =
      store === null || adapters === null
        ? null
        : new RecordedSessions({
            store,
            hostSessions: adapters,
            declarations: this.declarations,
            snapshots,
            assign: (line, seat, instance) => {
              adapters.assign(line, seat, instance);
              // One that joined, found by its adapter only now (4.14 `look_for`): kept as joined.
              const { host, sessionId } = instance;
              if (host !== null && sessionId !== null) {
                if (adapters.looking.foundJoining(host, sessionId)) {
                  adapters.recordJoin(line, seat, "session", null);
                }
              }
            },
            connected: (line, seat) => this.callers.connected("seat", line, seat),
            ended: () => this.launcher?.poke(),
            ...(extra.recordedCheckMs === undefined ? {} : { intervalMs: extra.recordedCheckMs }),
            log: (line) => log.write(line),
          });
    const recorded = this.recorded;
    if (adapters !== null && recorded !== null) adapters.onListed = () => void recorded.check();
    this.unasked =
      store === null || status === null
        ? null
        : new Unasked({
            ...{ store, asks, openedTo, log: (line) => log.write(line) },
            seats: () =>
              status
                .listedLines()
                .flatMap((line) => status.seatNames(line).map((seat) => ({ line, seat }))),
            deviceId: () => this.cloud?.deviceId() ?? null,
          });
    this.presence = store === null ? null : new Presence(store, (line) => log.write(line));
    this.cleanup =
      store === null || messages === null
        ? null
        : new Cleanup({
            store,
            messages,
            ...(extra.retention === undefined ? {} : { retention: extra.retention }),
            reserved: (messageId, seat) => delivery?.isReserved(messageId, seat) === true,
            also: () => dropOldCopies(paths.home),
            log: (line) => log.write(line),
          });
    // Dedup records and the run log follow config.json's retention as it is now (4.15).
    const retention = extra.retention;
    if (store !== null && retention !== undefined) {
      store.retention = () => {
        const r = retention();
        return { dedupMs: r.dedup_days * DAY_MS, eventsMs: r.log_days * DAY_MS };
      };
    }
    if (messages !== null && delivery !== null) {
      messages.onQueued = (line, seats) => {
        delivery.queued(line, seats);
        // An on_message seat may start for it (4.8).
        this.launcher?.poke();
      };
      // Handed by an earlier local process, no turn seen since: unconfirmed (4.14).
      delivery.restarted();
    }
    // local.status's reply (4.14), for a caller; without resident_processes when `resident` is
    // false (local.follow's later looks: it reads host processes' environments).
    const localStatus = async (caller: { kind: string }, resident = true): Promise<LocalStatus> => {
      const configured = configuredAccounts(
        extra.config?.view().config ?? null,
        this.accountRefs,
        (h) => this.declarations.get(h),
      );
      // What was not found is looked for again first: what is said of it is acted on.
      this.builtin?.lookAgain();
      return {
        pid: process.pid,
        version: VERSION,
        protocols: [...SUPPORTED_VERSIONS],
        data_dir: this.paths.home,
        started_at: this.startedAt ?? new Date().toISOString(),
        // Of the registration there is: the last known while the hub is away, none without one.
        user: this.cloud?.deviceId() == null ? null : (store?.cloudLines.selfUser() ?? null),
        // Null until set (4.13: start asks for it only then); commands use default
        // meanwhile.
        current_line: store?.currentLine() ?? null,
        declared_hosts: [
          ...new Set((extra.config?.view().config?.seats ?? []).map((s) => s.kind)),
        ].sort(),
        configured_accounts: configured,
        connections: {
          ...(await this.callers.counts(caller.kind === "operator")),
          waiting: this.net.waiting(caller.kind === "operator"),
        },
        remote_accounts: (await extra.accountLink?.remote()) ?? [],
        accounts: accountStatuses(
          configured,
          caller.kind === "operator",
          (ref) => this.signals?.quota(ref) ?? null,
        ),
        session_only_env: [
          ...BUILTIN_SESSION_VARIABLES.flatMap(({ host, names }) =>
            names.map((name) => ({ host, name, builtin: true })),
          ),
          ...(store?.sessionOnlyEnvByHost() ?? []).map((e) => ({ ...e, builtin: false })),
        ],
        resident_processes: resident ? await this.residentProcesses() : [],
        // The accounts paused (4.16): none until pausing is built (the field is there, empty).
        paused_accounts: [],
        ...(caller.kind === "operator"
          ? {
              joins_refused: this.adapters?.joinsRefused().slice(0, REFUSED_MAX) ?? [],
              ending_lines: this.endingLines?.list() ?? [],
              left_lines: this.endingLines?.leftLines() ?? [],
              undeclared_seats: this.undeclared?.list() ?? [],
              old_values: this.clearValues?.notCleared() ?? null,
              for_you: store?.forPerson.counts() ?? { unread: 0, questions: 0 },
              notices: this.personNotices?.waiting() ?? { waiting: 0, rev: 0 },
              hours: this.hoursNow(),
              not_delivered: store?.notDelivered() ?? { count: 0, messages: [] },
              invites: extra.waitingInvites?.list() ?? [],
              openings: extra.waitingInvites?.openings() ?? [],
              stopped_removals: this.lineRemoval?.stopped() ?? [],
              unclaimed_names: this.adapters?.unclaimedNames() ?? [],
              host_plugins: this.adapters?.hostPlugins() ?? [],
            }
          : {}),
        cloud: {
          ...(this.cloud?.status() ?? {
            state: "none",
            origin: null,
            device_id: null,
            problem: null,
            skew_ms: null,
            mode: null,
            last_connected_at: null,
            last_failure: null,
            not_followed: null,
            hub_waiting: false,
            not_known: false,
            other_hubs: [],
            hub_followed: null,
          }),
          ...(caller.kind === "operator" ? {} : { last_failure: null, not_known: false }),
          // The LAN hub restored from a backup, as this device saw it (0052), for doctor: Unix
          // seconds, or null.
          hub_went_back_at: (() => {
            const link = this.cloud?.linkName() ?? null;
            const at = link === null ? null : (store?.hubSettings("").wentBackAt(link) ?? null);
            return at === null ? null : Math.floor(at / 1000);
          })(),
          // When the pinned hub told of another made with its key (hub.superseded, 0052), for
          // doctor: Unix seconds, or null.
          hub_superseded_at: (() => {
            const id = this.cloud?.deviceId() ?? null;
            const pinned = this.cloud?.pinned() ?? null;
            if (id === null || pinned === null) return null;
            return store?.cloudNotices.supersededAt(id, pinned) ?? null;
          })(),
          // The latest user.reset notice (5.11 "忘了口令"), for doctor: Unix seconds,
          // null.
          user_reset_at: (() => {
            const id = this.cloud?.deviceId() ?? null;
            return id === null ? null : (store?.cloudNotices.latest(id, "user.reset") ?? null);
          })(),
          // Remote seats whose $sys.seat is not followed for the cap (5.10, !237).
          remote_follow_dropped: extra.remote?.notices.dropped() ?? [],
          // The lines on the cloud this device takes part in (hello's lines, 4.14).
          lines: [...(store?.cloudLines.joined() ?? [])].sort(),
          // Why leaving.json cannot be read (0035), or null: for doctor.
          leaving_problem: extra.leaving?.problem() ?? null,
          // On the hub's list, and this computer has one of its own (5.0): for doctor.
          not_asked: this.ofAsked((a, link) => a.refused(link)),
          // Taken part in by the hub's word, its person not told yet (5.0): for status.
          given: this.ofAsked((a, link) => a.notTold(link)),
          // Proposals waiting for this device's confirmation (4.13); null: not known.
          confirmable: extra.confirmable?.count() ?? null,
          // The names from before a line was joined, not registered there yet (5.0): for doctor.
          registering: extra.existingSeats?.registering() ?? [],
          // The joins waiting on a LAN hub, and the inbox's revision (4.14, 0034).
          joins_waiting: extra.lanInbox?.joinsWaiting() ?? null,
          inbox_rev: extra.lanInbox?.inboxRev() ?? null,
        },
        // The prefixes other devices hold on the lines on the cloud (5.10 holds): a name
        // under one, sent to, is registered and started there (4.8).
        remote_wildcard_seats: (() => {
          if (store === null) return [];
          return store.cloudLines.joined().flatMap((line) => {
            const me = deviceIdOn(line);
            if (me === null) return [];
            return (store.cloudLines.get(line)?.holds ?? [])
              .filter((h) => h.device !== me)
              .map((h) => ({ line, prefix: h.prefix }));
          });
        })(),
        // Declared here, their names another device's (5.0): the state objects are that
        // device's (4.14), so this is where it is told that they do not start here.
        declared_elsewhere: (extra.config?.view().config?.seats ?? [])
          .filter((s) => extra.remote?.seats.isRemote(s.line, s.name) === true)
          .map((s) => {
            // From the hub's refusal, not the launcher's word of it: that has none for a seat a
            // person starts (run: manual).
            const refused = extra.declaredSeats?.lastError(s.line, s.name) ?? null;
            const device = refused?.code === "name_taken" ? refused.device : null;
            return { line: s.line, seat: s.name, device_name: device };
          }),
        // The wildcard seats of the configuration in effect (4.8).
        wildcard_seats:
          this.wildcards?.status(
            (line) => store?.cloudLines.isJoined(line) === true,
            (line, prefix) => extra.declaredHolds?.state(line, prefix) ?? null,
          ) ?? [],
        builtin_adapters: this.builtin?.states() ?? [],
        adapters: (this.adapters?.onlineAdapters() ?? []).map((a) => {
          const d = this.declarations.get(a.host);
          return {
            host: a.host,
            version: a.version,
            builtin: this.callers.isBuiltinAdapter(a.host),
            online_since: a.online_since,
            host_process: d?.host_process ?? null,
            default_capabilities: d?.default_capabilities ?? null,
            account_env: d?.account_env ?? [],
            // 4.14: always both, a field the adapter left out as the value in effect.
            accounts: d?.accounts ?? "config_dir",
            instances: d?.instances ?? "resident",
            session_start_hint: d?.session_start_hint ?? true,
            permission_modes: d?.permission_modes ?? [],
            skip_permission_modes: d?.skip_permission_modes ?? [],
            session_permission_modes: d?.session_permission_modes ?? [],
            session_env: d?.session_env ?? [],
            session_only_env: d?.session_only_env ?? [],
            host_tags: d?.host_tags ?? [],
            open_command: d?.open_command ?? null,
            attach_command: d?.attach_command ?? null,
            scan: a.scan,
            unlisted: a.unlisted,
          };
        }),
      };
    };
    // local.follow (4.14): local.status pushed where its followed fields change.
    const follow = new LocalFollow({
      status: (resident) =>
        localStatus({ kind: "operator" }, resident) as unknown as Promise<Record<string, unknown>>,
      log: (l) => this.log.write(l),
    });
    this.localFollow = follow;
    const touch = () => follow.touch();
    extra.localChanges?.on(touch);
    // Logged changes: config.json or rules adopted (accounts, wildcard seats), accounts taken in
    // or out, seats' states and names (a wildcard seat's running and names).
    store?.onEvent((e) => {
      if (FOLLOW_EVENTS.has(e.type)) touch();
    });
    this.adapters?.onOnlineChange(touch);
    this.builtin?.onChange(touch);
    this.signals?.onQuota(touch);
    extra.accountLink?.onRemoteChanged(touch);
    store?.cloudLines.onLineChanged(touch);
    if (store !== null) {
      store.forPerson.onChange = touch;
      store.cloudNotices.onChange = touch;
    }
    net = new Connections(
      log,
      {
        identify: async (hello, conn) => {
          // 4.14: a builtin host's default_account is known before its hello; one saying
          // otherwise is a declaration not valid.
          const refusal =
            hello.adapter === undefined
              ? null
              : (defaultAccountRefusal(hello.adapter) ?? installDirsRefusal(hello.adapter));
          if (refusal !== null) throw new ProtocolError("bad_request", refusal);
          const caller = await this.callers.identify(hello, conn);
          // 4.6: the union of every adapter's host tags is kept, online or not.
          if (caller.kind === "adapter" && hello.adapter !== undefined) {
            store?.messaging.addHostTags(hello.adapter.host_tags ?? []);
            // Kept across restarts (4.11: its session-only variables also while it is offline).
            store?.recordAdapterDeclaration(hello.adapter);
            this.declarations.record(hello.adapter);
            // Its declaration may change what the launcher does (4.15 host_settings_invalid).
            this.launcher?.poke();
            this.adapters?.connected(hello.adapter.host, hello.client.version ?? null);
          }
          // A seat without a host session, or a source, lives while it has a connection.
          if (caller.kind === "seat" || caller.kind === "source")
            this.status?.touch(caller.kind, caller.line, caller.name);
          return caller;
        },
        explain: (conn, error) => this.callers.explain(conn, error),
        // 4.13: who may not change batolin's configuration.
        guard: ({ conn, caller, request }) =>
          guardConfig(
            {
              home: this.paths.home,
              psFailure: () => this.snapshots.failure,
              psProblem: () => this.snapshots.problem,
              readOnlyModes: (host) =>
                readOnlyModes(
                  host,
                  this.adapters?.online(host) === true,
                  this.declarations.get(host),
                ),
              launches: store?.launcher ?? null,
              instance: (name) => {
                const seq = instanceSeqOf(name);
                return Number.isInteger(seq) ? (store?.identities.instance(seq) ?? null) : null;
              },
            },
            request.op,
            caller,
            this.callers.origin(conn),
          ),
        // 4.14: an operator's hello reply carries the cloud's notices not shown yet (5.10);
        // a session's does not, so that they are left for the person, nor one that says it shows
        // them to nobody. An earlier client does not say, and is given them. A guardrail.
        helloExtra: (caller, conn) => {
          const extra =
            caller.kind !== "operator" || store === null || conn.hello?.client.notices === false
              ? null
              : withHubFollowed(
                  helloNotices(store.cloudNotices, this.cloud?.deviceId() ?? null, (invite) =>
                    this.openingOf(invite),
                  ),
                  this.cloud,
                );
          // 4.14 `line`, `line_from`; `lines` when it is the default one for want of knowing the
          // session: where there are seats, so an empty line is not taken for nobody there.
          const choice = this.callers.lineChoice(conn);
          // 4.14: that it knows `client.agent`; an earlier one does not say.
          const session = this.callers.agentSession(conn);
          const agent =
            conn.hello?.client.agent === true
              ? { agent: true, ...(session === null ? {} : { session }) }
              : {};
          if (choice === null || !("line" in caller))
            return "agent" in agent ? { ...extra, fields: { ...extra?.fields, ...agent } } : extra;
          const fields = {
            line: caller.line,
            line_from: choice.from,
            ...(choice.from === "default" && choice.unknownSession
              ? { lines: this.status?.linesWithSeats(HELLO_LINES_MAX) ?? [] }
              : {}),
          };
          // 4.2: a session whose seat went to another while it was closed is told so at its start.
          const id = caller.kind === "unclaimed" ? this.callers.sessionIdOf(conn) : null;
          const superseded = id === null ? null : (store?.joins.supersededSeat(id) ?? null);
          // And one still named for a seat it is not any more, for whatever reason (#866).
          const was = caller.kind === "unclaimed" ? this.wasSeatOf(conn) : null;
          // 4.13: a session whose line was removed under it, by the command it runs. Its hook
          // takes that itself (inbox.take): it would not show it from here.
          const gone =
            caller.kind === "unclaimed" && conn.hello?.client.kind === "cli"
              ? (this.lineGone?.take(this.callers.hostSessionOf(conn)) ?? null)
              : null;
          return {
            fields: {
              ...{ ...extra?.fields, ...fields, ...agent },
              ...(superseded === null ? {} : { superseded }),
              ...(was === null ? {} : { was_seat: was }),
              ...(gone === null ? {} : { line_removed: { line: gone.line, seat: gone.seat } }),
            },
            written: (ok) => {
              extra?.written?.(ok);
              if (!this.isStopped) gone?.written(ok);
            },
          };
        },
        closed: (conn) => {
          // An adapter going away: its seats' reported states are void (4.14).
          if (conn.caller?.kind === "adapter") {
            this.states?.adapterGone(conn.caller.host);
            this.adapters?.gone(conn.caller.host);
          }
          this.callers.closed(conn);
          // Not while stopping: a restart marks what is unfinished instead (4.14).
          if (!this.isStopped) this.callers.lastConnectionClosed(conn);
          const c = conn.caller;
          if (c?.kind === "seat" || c?.kind === "source")
            this.status?.touch(c.kind, c.line, c.name);
        },
        held: (conn) => this.callers.isHeld(conn),
        reserved: (conn) => this.callers.isReserved(conn),
        reservedRefusal: () => this.callers.reservedRefusal(),
        retiring: (conn) => {
          this.delivery?.connRetiring(conn);
          this.callers.connRetiring(conn);
          this.status?.connRetiring(conn);
        },
        requests: new Map([
          ...this.callers.handlers(),
          ...(this.messages?.handlers() ?? []),
          ...(this.queries?.handlers() ?? []),
          ...(this.personInbox?.handlers() ?? []),
          ...(this.personNotices?.handlers() ?? []),
          ...(this.joining?.handlers() ?? []),
          ...(this.setup?.handlers() ?? []),
          ...(store === null
            ? []
            : inviteNewHandlers({
                home: this.paths.home,
                channel: cloud,
                takesPart: (line) => store.cloudLines.isJoined(line),
              })),
          ...(this.seatDescribe?.handlers() ?? []),
          ...(this.seatHandoff?.handlers() ?? []),
          ...(this.lineDescribe?.handlers() ?? []),
          ...(store === null
            ? []
            : statsHandlers({
                store,
                parties: (line) => this.rules?.rules(line).parties ?? NO_PARTIES,
                self: (line) => {
                  const { cloudLines: lines } = store;
                  // Not known who: only on a line shared with others does it matter.
                  return partyOfUser({ lines }, line, lines.selfUserOn(line) ?? "");
                },
                seatNames: (line) => this.status?.seatNames(line) ?? [],
                gatherMs: (extra.gather ?? GATHER_MS).idle,
                keptMs: () => store.retention().eventsMs,
                beforehand: () => this.presence?.note(),
              })),
          ...adminHandlers({
            upstream: () => this.cloud?.upstream() ?? upstreamIn(this.paths.home),
            rules: this.rules,
            config: extra.config ?? null,
            declarations: this.declarations,
            sessionOnlyEnv: () => store?.sessionOnlyEnv() ?? [],
            status: (caller) => localStatus(caller),
            stop: () => void this.shutdown(),
            version: VERSION,
            sessionOf: (conn) => this.callers.sessionIdOf(conn),
            ...(store === null ? {} : { append: (e) => store.appendEvent(e) }),
            stopWithInstances: () => this.stopWithInstances(),
            cloudConnect: () => this.cloud?.connect() ?? "not_joined",
            hubFollow: {
              follow: async (certificate) => (await this.cloud?.follow(certificate)) ?? "gone",
              goBack: () => this.cloud?.goBack() ?? null,
            },
            ...(store === null
              ? {}
              : {
                  setCurrentLine: (line: string) => {
                    const was = store.currentLine();
                    store.setCurrentLine(line);
                    // Its `line` run log event touches local.follow too.
                    if (was !== line) this.lineEvents?.current(line);
                  },
                }),
            // 4.15: forgotten, a line here that still exists gets its default rules file again.
            forgotten: (line) => {
              if (this.lineExists(line)) this.defaultRules?.appeared(line);
            },
          }),
          // cloud.propose and cloud.proposal (4.14): on this process's own control channel;
          // without a cloud link, not_found. collaborator.list from the cache.
          // cloud.leave (0035): the device leaves a line on the cloud without the hub.
          ...(extra.leaving === undefined || extra.cloudSync === undefined || store === null
            ? []
            : cloudLeaveHandlers({
                leaving: extra.leaving,
                isJoined: (line) => store.cloudLines.isJoined(line),
                leave: (line) => extra.cloudSync?.leave?.(line) ?? Promise.resolve(false),
                isRefused: (line) => this.ofAsked((a, link) => a.refused(link)).includes(line),
                take: (line) => extra.cloudSync?.agree?.(line) === true,
                told: (lines) => {
                  const link = store.cloudLines.link();
                  if (link !== null) store.cloudLines.asked.told(link, lines);
                },
                log: (l) => this.log.write(l),
              })),
          ...proposalHandlers({
            ...(store === null
              ? {}
              : {
                  approved: (p, a) => store.cloudNotices.recordApproval(p, a),
                  removing: (p, line) => store.lineRemovals.proposed(p, line),
                  describedAt: (line) => store.lineDescriptions.get(line)?.at ?? null,
                  shared: (p, line) => store.lineDescriptions.shared(p, line),
                }),
            lineHere: (line) => line === "default" || this.lineExists(line),
            ...(store === null
              ? {}
              : {
                  asking: {
                    lines: (lines: readonly string[]) => {
                      const link = store.cloudLines.link();
                      if (link !== null) store.cloudLines.asked.ask(link, lines);
                    },
                    submitted: (lines: readonly string[], proposal: string | null) => {
                      const link = store.cloudLines.link();
                      if (link === null) return;
                      if (proposal === null) store.cloudLines.asked.unask(link, lines);
                      else store.cloudLines.asked.asked(link, lines, proposal);
                    },
                    ended: (proposal: string) => store.cloudLines.asked.ended(proposal),
                  },
                }),
            invitesChanged: () => extra.waitingInvites?.refresh(),
            decided: (p, state) => extra.confirmable?.decided(p, state),
            home: this.paths.home,
            channel:
              cloud === null
                ? null
                : {
                    request: (op, params) => cloud.request(op, params),
                    connectionId: () => cloud.connectionId(),
                    upstream: () => cloud.upstream(),
                  },
            ...(store === null ? {} : { lines: store.cloudLines }),
            ...(extra.leaving === undefined
              ? {}
              : { leaving: (line: string) => (extra.leaving as LeavingLines).has(line) }),
            connected: () => cloud?.status().state === "connected",
          }),
          // hub.accept (5.11): the target's half of a LAN hub's hand-over, on this process's own
          // connection to the old hub; without a cloud link, not_found.
          ...hubAcceptHandlers({
            home: this.paths.home,
            hub:
              cloud === null
                ? null
                : {
                    request: (op, params) => cloud.request(op, params),
                    openStream: (op, params, handlers) => cloud.openStream(op, params, handlers),
                    hubOfHello: () => cloud.hubOfHello(),
                  },
            addressCheck: this.addressCheck,
            log: (line) => this.log.write(line),
          }),
          // setup.record (4.14): the run log's setup events, the caller from the connection.
          ...(store === null
            ? []
            : setupHandlers({
                append: (e) => store.appendEvent(e),
                sessionOf: (conn) => this.callers.sessionIdOf(conn),
              })),
          ...(store === null || extra.hours === undefined
            ? []
            : hoursHandlers({ store, clock: extra.hours })),
          // account.add and account.remove (4.14, 0021): config.json's scan (or a host with one
          // login's enabled), nothing else.
          ...(extra.config === undefined || this.rules === null
            ? []
            : this.withHelper({
                home: this.paths.home,
                config: extra.config,
                adoption: this.rules.adoption,
                accountEnv: (host) => this.declarations.get(host)?.account_env,
                accounts: (host) => this.declarations.get(host)?.accounts,
                seatFacts: (host) => this.declarations.get(host),
                configured: () =>
                  configuredAccounts(extra.config?.view().config ?? null, null, (h) =>
                    this.declarations.get(h),
                  ),
                setUpBefore: () =>
                  (this.store?.currentLine() ?? null) !== null ||
                  hookedAt(accountDir("claude-code", {}), this.paths.home),
                guarded: guardedBy(this.paths.home),
                hostCheck: (config, host) => {
                  const d = this.declarations.get(host);
                  if (d === undefined) return null;
                  const p = checkAgainstAdapter(
                    config,
                    host,
                    hostFacts(d, store?.sessionOnlyEnv() ?? []),
                  );
                  return p.length === 0 ? null : `${p[0]?.path}: ${p[0]?.message}`;
                },
                defaultAccount: (host) => this.declarations.get(host)?.default_account,
                seatNow: (line, name) => this.seatNow(line, name),
                ...(elsewhere === undefined ? {} : { elsewhere }),
                seatReleased: (line, name) => this.undeclared?.release(line, name),
                ...(this.accountRefs === null
                  ? {}
                  : {
                      refs: {
                        sync: () => {
                          configuredAccounts(
                            extra.config?.view().config ?? null,
                            this.accountRefs,
                            (h) => this.declarations.get(h),
                          );
                        },
                        setLabel: (host, dir, label) =>
                          (this.accountRefs as AccountRefs).setLabel(host, dir, label),
                        addProfile: (host, dir, profile, dsh) =>
                          (this.accountRefs as AccountRefs).addProfile(host, dir, profile, dsh),
                        dshOf: (host, dir) => (this.accountRefs as AccountRefs).dshOf(host, dir),
                        profilesOf: (host, dir) =>
                          (this.accountRefs as AccountRefs).profilesOf(host, dir),
                      },
                    }),
              })),
          // line.init and rules.show (4.14, 0020).
          ...lineRequestHandlers({
            home: this.paths.home,
            view:
              this.rules === null ? null : (line: string) => (this.rules as RulesStore).view(line),
            defaults: this.defaultRules,
            isJoined: (line) => store?.cloudLines.isJoined(line) ?? false,
            lineExists: (line) => this.lineExists(line),
            person: (line) => (store === null ? null : this.personOn(line, store)),
            ...(this.rules === null
              ? {}
              : {
                  judge: (line: string, text: string) =>
                    (this.rules as RulesStore).judgeText(line, text),
                }),
          }),
          // rules.pull and rules.push (4.14): the rules draft of a line on the cloud.
          ...(store === null
            ? []
            : rulesDraftHandlers({
                home: this.paths.home,
                channel:
                  cloud === null ? null : { request: (op, params) => cloud.request(op, params) },
                lines: store.cloudLines,
                pull:
                  extra.cloudSync === undefined
                    ? null
                    : (line: string) => (extra.cloudSync as CloudSyncPort).pull(line),
              })),
          ...(this.lineRemoval === null || store === null || extra.config === undefined
            ? []
            : lineRemoveHandlers({
                ...this.lineRemoveOptions(this.lineRemoval, store, extra.config),
                gone: (line) => extra.cloudSync?.gone?.(line),
                leave: async (line) => {
                  // As cloud.leave: recorded first, then left here; the hub told when it can be.
                  if (extra.leaving === undefined || extra.cloudSync?.leave === undefined) {
                    throw new ProtocolError("internal", "no hub to leave");
                  }
                  if (!extra.leaving.has(line)) extra.leaving.add(line);
                  await extra.cloudSync.leave(line);
                },
              })),
          ...seatControlHandlers({
            launcher: this.launcher,
            config: extra.config ?? null,
            records: store?.launcher ?? null,
            identities: store?.identities ?? null,
            policy,
            clearError: (line, seat) => this.states?.clearHostError(line, seat),
            ...(elsewhere === undefined ? {} : { elsewhere }),
            refused: (line, seat) =>
              cloudNames?.holds(line, "seat", seat) === true
                ? null
                : (extra.declaredSeats?.lastError(line, seat) ?? null),
            unanswered: (line, seat) =>
              extra.declaredSeats?.notRegistered(line, seat) === true &&
              extra.declaredSeats.lastError(line, seat) === null,
            tryNow: async (line, seat) => (await extra.declaredSeats?.tryNow(line, seat)) ?? true,
          }),
          ...(this.delivery?.handlers() ?? []),
          ...(this.states?.handlers() ?? []),
          ...(this.status?.handlers() ?? []),
          ...(this.adapters?.handlers() ?? []),
          [
            "session.list",
            (ctx) => {
              operatorOnly(ctx.caller, "session.list");
              return this.openSessions();
            },
          ],
          ...(this.transcripts?.handlers() ?? []),
          ...(extra.requests ?? []),
        ]),
        streams: new Map([
          ...(this.queries?.streams() ?? []),
          ...(this.status?.streams() ?? []),
          ...(this.adapters?.streams() ?? []),
          ...(this.transcripts?.streams() ?? []),
          ...(this.localFollow?.streams() ?? []),
          ...this.callers.streams(),
          ...(extra.streams ?? []),
        ]),
      },
      extra.helloTimeoutMs === undefined ? {} : { helloTimeoutMs: extra.helloTimeoutMs },
    );
    this.net = net;
    this.seatEndpoints = new SeatEndpoints({
      home: paths.home,
      accept: (socket, launch) => net.acceptSeat(socket, launch),
      ending: (launch) => net.endSeat(launch),
      log: (line) => log.write(line),
    });
    if (store !== null && this.launcher != null) {
      const access = this.seatAccess(store, messages);
      this.launcher.useSeatAccess(access);
      // Somebody joins a line: what a sandboxed session there could send, it no longer can (4.11).
      store.cloudLines.onLineChanged((line) => access.recheck(line));
    }
  }

  /** When a sandboxed seat's session may reach batolin (4.11, decision 0044). */
  private seatAccess(store: Store, messages: Messages | null): SeatAccess {
    const lines = store.cloudLines;
    // Doctor reads the cause here (4.14).
    const record = (l: { line: string; seat: string }, cause: string) =>
      store.appendEvent({
        ...{ ts: new Date().toISOString(), type: "degraded", line: l.line, seat: l.seat },
        ...{ reason: "reply_blocked", message: cause },
      });
    return new SeatAccess({
      endpoints: this.seatEndpoints,
      needs: (host, mode) => {
        const d = this.declarations.get(host);
        return needsEndpoint(
          d?.seat_socket_modes,
          mode,
          sandboxFacts(host, d).default_permission_mode,
        );
      },
      // Of a host of batolin's own, what batolin knows: no declaration loosens it.
      forTool: (host) =>
        (builtinSeatFacts(host) ?? this.declarations.get(host))?.seat_socket_for === "tool",
      others: (line) => othersOn(lines, line),
      onClosed: (l, why) => {
        record(l, why);
        messages?.replyClosedNotice(l.line, l.seat);
      },
      onReopened: (l) => {
        store.appendEvent({
          ...{ ts: new Date().toISOString(), type: "reply_reopened", line: l.line, seat: l.seat },
        });
        messages?.replyReopenedNotice(l.line, l.seat);
      },
      onChanged: (host) => this.adapters?.instancesAnew(host),
      onFailed: record,
    });
  }

  /** The seat that a connection's session is named for and is not any more (4.2 "离开", #866). */
  private wasSeatOf(conn: Conn): WasSeat | null {
    const session = this.callers.hostSessionOf(conn);
    if (session === null || session.host === null || session.sessionId === null) return null;
    return this.adapters?.wasSeat(session.host, session.sessionId) ?? null;
  }

  /**
   * Removes the socket only if it is still the one this process bound: one that replaced it
   * belongs to another local process.
   */
  private unlinkOwnSocket(): void {
    if (this.socketIdentity === null) return;
    // Relative: the checked directory this process entered, not whatever the path names now.
    try {
      const st = lstatSync(SOCKET_NAME, { bigint: true });
      if (st.dev !== this.socketIdentity.dev || st.ino !== this.socketIdentity.ino) return;
    } catch {
      return;
    }
    tryUnlink(SOCKET_NAME);
  }

  /**
   * Live instances on `line` whose holder is not the control plane's current one for their name
   * (the device revoked and registered again, 4.14 as of !234) end: what they were handed and did
   * not finish becomes unconfirmed, their connections get caller_changed (a session a person
   * opened becomes an unclaimed one), and one batolin started is detached: stopped at its next
   * idle, at most STALE_STOP_MAX_MS later busy or not (as of !245; until then the cloud refuses
   * its reports and sends), its seat waiting to resume the session. The next one is made with the
   * current holder; one here before the line was joined gets it at once, the same session going
   * on (5.0). A name the cache does not show as this device's (not pulled yet, just
   * joined) is left alone.
   */
  private endStaleHolders(line: string, cloudNames: Pick<CloudNames, "isJoined" | "holderOf">) {
    try {
      this.endStaleHoldersNow(line, cloudNames);
    } catch (err) {
      // Told by the cache, which swallows what a listener throws: logged here at least.
      this.log.write(`cloud: ending instances of stale holders on ${line} failed: ${String(err)}`);
    }
  }

  private endStaleHoldersNow(
    line: string,
    cloudNames: Pick<CloudNames, "isJoined" | "holderOf">,
  ): void {
    const store = this.store;
    if (store === null || !cloudNames.isJoined(line)) return;
    for (const seat of store.identities.seatsOf(line)) {
      const instance = store.identities.seat(line, seat)?.instance ?? null;
      if (instance === null || instance.ended !== null) continue;
      const current = cloudNames.holderOf(line, "seat", seat);
      if (current === null || current === instance.holder) continue;
      store.appendEvent({
        ts: new Date().toISOString(),
        type: "state",
        line,
        seat,
        reason:
          `instance ${instance.instance} ended: its holder ${instance.holder} is not the ` +
          `control plane's ${current}`,
      });
      const launched = store.identities.launched(instance.seq);
      if (launched) {
        this.launcher?.detachStale(line, seat, instance.instance);
      }
      store.messaging.markUnconfirmed({ line, seat });
      if (!launched && instance.host !== null && store.cloudLines.hereBefore(line, instance.seq)) {
        // It was here when the line was joined, its name there before (5.0): the same session
        // goes on as the seat, its adapter told of the new instance.
        const next = store.identities.renewInstance(line, seat);
        this.callers.instanceReplaced(line, seat, next.instance);
        this.adapters?.renewed(line, seat, next);
        continue;
      }
      store.identities.endInstance(instance.seq);
      this.callers.instanceReplaced(line, seat, "");
    }
  }

  /** Serves the connection the builtin adapter of `host` inherited (4.13). */
  adoptBuiltin(host: string, connection: Socket): void {
    const conn = this.net.adopt(connection);
    if (conn !== null) this.callers.markBuiltin(conn, host);
  }

  /** Whether an adapter other than the builtin one is connected for `host` (4.13). */
  externalAdapter(host: string): boolean {
    return this.callers.externalAdapter(host);
  }

  /**
   * Whether stopping the adapter of `host` would cut something short (4.14 "什么时候拉"): a launch
   * with no result, whose session nobody would claim; the batch at hand of a per_batch host,
   * which its adapter runs itself.
   */
  adapterBusy(host: string): boolean {
    const store = this.store;
    if (store === null) return false;
    if (store.launcher.active().some((l) => l.kind === host && l.result === "pending")) return true;
    if (!perBatch(this.declarations.get(host))) return false;
    return store.identities
      .liveInstancesOf(host)
      .some(({ line, seat }) => this.states?.isIdle(line, seat) !== true);
  }

  /** What each connection holds (diagnostics, tests). */
  connectionStats(): ConnectionStats[] {
    return this.net.stats();
  }

  /**
   * Binds the socket inside the checked data directory (specification 4.2). The process
   * enters the directory and binds a relative name, so the directory bound in is the one
   * whose identity is compared, not whatever the path resolves to at bind time. Afterwards
   * the directory (by its path too, which clients use) and the socket are checked again,
   * so a replacement between check and bind is caught. Throws UnsafeHomeError on a mismatch.
   */
  async start(checked: CheckedHome): Promise<void> {
    process.chdir(this.paths.home);
    sameDirectory(".", checked, "after entering it");
    tryUnlink(SOCKET_NAME); // a leftover socket, removed only inside the checked directory
    removeLeftoverBindNames();
    // Bound under a name of this process, then renamed: closing a listener removes the path
    // it was bound to, whatever is there by then, so binding the final name would let this
    // process remove another local process's socket. The socket itself is removed only by
    // unlinkOwnSocket, and only while it is still this one.
    const bindName = `${SOCKET_NAME}.${process.pid}.bind`;
    tryUnlink(bindName);
    await this.net.listen(bindName);
    try {
      renameSync(bindName, SOCKET_NAME);
      // Recorded at once, so a failed check below removes the socket (only while it is this one).
      const st = lstatSync(SOCKET_NAME, { bigint: true });
      this.socketIdentity = { dev: st.dev, ino: st.ino };
      testHooks.afterBind?.(this.paths.home);
      sameDirectory(".", checked, "after creating the socket");
      sameDirectory(this.paths.home, checked, "after creating the socket");
      // A socket, ours, one link (relative name: the checked directory this process is in).
      if (!checkOwnSocket(SOCKET_NAME)) {
        throw new UnsafeHomeError(`${this.paths.socket} is gone right after it was created`);
      }
      chmodSync(SOCKET_NAME, 0o600);
    } catch (err) {
      this.unlinkOwnSocket();
      this.net.close();
      throw err;
    }
    this.seatEndpoints.clean();
    this.startedAt = new Date().toISOString();
    this.log.write(`local process ${VERSION} started (pid ${process.pid})`);
    // Before any request is read, and in the same step: what a seat was is not known from here on.
    try {
      this.store?.appendEvent({ ts: this.startedAt, type: "process_started", message: VERSION });
    } catch (err) {
      this.log.write(`the start is not in the run log: ${String(err)}`);
    }
    this.pointHookEntry();
    this.launcher?.start();
    // A line whose removal was cut short (4.13): from where it stopped.
    this.lineRemoval?.resume();
    this.endingLines?.start();
    this.hours?.start();
    this.presence?.start();
    this.unasked?.start();
    // Expiry and history now, then every hour (4.10, 4.12).
    this.cleanup?.start();
    this.wildcards?.start();
    this.undeclared?.start();
    this.clearValues?.start();
    this.recorded?.start();
    this.cloud?.start();
    this.joining?.start();
    this.builtin?.start();
  }

  /**
   * The fixed hook entry pointed at this process's Node.js and entry file (4.13). A target whose
   * paths fail the ownership check is recorded (degraded hook_entry_unsafe); a failure to write
   * is logged and does not stop the local process.
   */
  private pointHookEntry(): void {
    if (this.hookEntry === null) return;
    try {
      const done = writeHookEntry(this.paths.home, this.hookEntry);
      if (done.written) this.log.write(`hook entry points at ${this.hookEntry.main}`);
      if (done.unsafe !== null) {
        this.log.write(
          `hook entry: ${unsafeText(done.unsafe, "en")}; ${done.written ? "written all the same (there was none)" : "left as it was"}`,
        );
        this.store?.appendEvent({
          ts: new Date().toISOString(),
          type: "degraded",
          reason: "hook_entry_unsafe",
          file: "bin/batolin",
        });
      }
    } catch (error) {
      // Not written (the entry a link or hard-linked, bin/ not ours): recorded, and doctor
      // says what to do.
      this.log.write(`hook entry not written: ${(error as Error).message}`);
      this.store?.appendEvent({
        ts: new Date().toISOString(),
        type: "degraded",
        reason: "hook_entry_unsafe",
        file: "bin/batolin",
      });
    }
  }

  /**
   * local.stop with instances (4.14, 4.13 uninstall): the launcher stops every launch not over
   * (Launcher.stopAll: recorded as stopped by batolin, so no exit counts as abnormal and the next
   * start brings the always seats up as usual; no seat's settings change, unlike seat.stop). An
   * instance whose adapter is offline is recorded at once; the others are waited for, until none
   * is left or STOP_INSTANCES_MS, those left recorded (degraded instance_not_stopped). Then the
   * process stops. Asked again meanwhile, the same answer.
   */
  stopWithInstances(
    waitMs = STOP_INSTANCES_MS,
  ): { line: string; seat: string; instance: string }[] {
    if (this.stoppingInstances !== null) return this.stoppingInstances;
    const all = this.launcher?.stopAll() ?? [];
    const stopping = all.flatMap((l) =>
      l.instance === null ? [] : [{ line: l.line, seat: l.seat, instance: l.instance }],
    );
    this.stoppingInstances = stopping;
    const record = (l: { line: string; seat: string; instance: string | null }) => {
      try {
        this.store?.appendEvent({
          ts: new Date().toISOString(),
          type: "degraded",
          reason: "instance_not_stopped",
          line: l.line,
          seat: l.seat,
          ...(l.instance === null ? {} : { instance: l.instance }),
        });
      } catch (err) {
        this.log.write(`cannot record an instance not stopped: ${(err as Error).message}`);
      }
    };
    // No adapter online: nothing can stop it from here; said at once, not waited for.
    for (const l of all) if (!l.online) record(l);
    const waiting = all.filter((l) => l.online).map((l) => l.launch);
    const deadline = Date.now() + waitMs;
    const wait = () => {
      const still = this.launcher?.running(waiting) ?? [];
      if (still.length > 0 && Date.now() < deadline) {
        setTimeout(wait, 100).unref();
        return;
      }
      for (const l of still) record(l);
      // Left running: not batolin's to stop at the next start (4.14: the person closes them).
      this.launcher?.unmarkUnstopped(still.map((l) => l.launch));
      void this.shutdown();
    };
    // After the reply is written: the caller gets its answer first.
    setImmediate(wait);
    return stopping;
  }

  /**
   * `local.stop` (4.13): the requests in flight are answered, every stream ends with reason
   * shutdown, the store is closed, and `stopped` resolves (the entry point exits then). The
   * instances batolin started keep running: the next local process reclaims them.
   */
  shutdown(): Promise<void> {
    if (this.stopping === null) {
      this.stopping = (async () => {
        this.log.write("stopping on request");
        this.launcher?.stop();
        // Takes waiting at idle answer now (empty), so they do not hold the shutdown up; what
        // is written meanwhile is still handed over.
        this.delivery?.endWaits();
        this.windows?.stop();
        // 4.13: nothing builtin is started from here on; the streams end, then the builtin
        // adapters are stopped (SIGTERM, SIGKILL after 10 s) while their connections are still
        // up, then the connections and the endpoint close and the store is written.
        this.builtin?.quiesce();
        await this.net.shutdown(undefined, async () => {
          await this.builtin?.stop();
        });
        this.stop();
        this.resolveStopped();
      })();
    }
    return this.stopping;
  }

  /**
   * The resident processes of each host whose adapter is online (4.11, local.status): read when
   * asked, from the process table; their environment is parsed in memory and only names kept.
   */
  private async residentProcesses(): Promise<ResidentProcess[]> {
    const hosts = (this.adapters?.onlineAdapters() ?? []).flatMap((a) => {
      const d = this.declarations.get(a.host);
      return d === undefined
        ? []
        : [{ host: a.host, hostProcess: d.host_process, accountEnv: d.account_env }];
    });
    if (hosts.length === 0) return [];
    return residentReport({
      table: await this.snapshots.full(),
      hosts,
      uid: process.geteuid?.() ?? -1,
      read: this.envReader,
      sessionOnly: [...SESSION_VARIABLES, ...(this.store?.sessionOnlyEnv() ?? [])],
    });
  }

  /** Who a person is on `line`, and the seats they may write to there (0042); null: not told yet. */
  private personOn(line: string, store: Store) {
    const parties = this.rules?.rules(line).parties ?? NO_PARTIES;
    const here = this.status?.seatNames(line) ?? [];
    if (!store.cloudLines.isJoined(line)) return { subject: LOCAL_PERSON, seats: here, parties };
    const user = store.cloudLines.selfUserOn(line);
    if (user === null) return null;
    // On their other computers too; another user's are not theirs to write to (6.2).
    const party = partyOfUser({ lines: store.cloudLines }, line, user);
    const named = (store.cloudLines.get(line)?.names ?? [])
      .filter((n) => n.kind === "seat" && partyOf(n.name, parties) === party)
      .map((n) => n.name);
    const seats = [...new Set([...here, ...named])].sort();
    return { subject: personSubject(user), seats, parties };
  }

  /** local.status's `hours` (0061), an operator's. */
  private hoursNow(): { closed: boolean; until: string | null; why: string | null; rev: number } {
    const is = this.hours?.view() ?? { closed: false, until: null, why: null, rev: 0 };
    return { ...is, until: is.until === null ? null : new Date(is.until).toISOString() };
  }

  /**
   * The lines a session is on without making one (4.13): those listed here, default, and the
   * current one, which a person chose though nothing may be on it yet.
   */
  private knownLines(store: Store): string[] {
    const more = ["default", store.currentLine() ?? "default"];
    return [...new Set([...(this.status?.listedLines() ?? []), ...more])];
  }

  /** accounts.ts's requests; what it lets this process do itself is kept for the page after setup. */
  private withHelper(o: AccountsOptions): [string, RequestHandler][] {
    const { handlers, helper } = accountRequests(o);
    this.helper = helper;
    return handlers;
  }

  /** The way this process changes config.json for a line removed: as seat.add does. */
  private editsOf(config: ConfigStore, rules: RulesStore) {
    return configEditor({ home: this.paths.home, config, adoption: rules.adoption }).editDoc;
  }

  private lineRemovalOver(store: Store, config: ConfigStore, rules: RulesStore): LineRemoval {
    return new LineRemoval({
      home: this.paths.home,
      store,
      letGo: async (line) => {
        // Instances of ours only; a session a person opened goes on (4.13, step 2).
        const until = Date.now() + HAND_OVER_MS;
        for (;;) {
          // Not done: the next process asks again, and only then goes on.
          if (this.isStopped) throw new Error("the local process is stopping");
          const left = this.launcher?.stopLine(line) ?? 0;
          if (left === 0) break;
          if (Date.now() >= until) {
            this.log.write(
              `removing the line ${line}: ${left} of its instances did not stop in time`,
            );
            break;
          }
          await new Promise((res) => setTimeout(res, 100));
        }
        // Said to each once it has to do with batolin again; noted while its seat is known.
        this.lineGone?.note(line);
      },
      cleared: (line) => this.callers.lineRemoved(line),
      undeclare: (line) => undeclareLine(this.editsOf(config, rules), line),
      forgetRules: (line) => rules.forget(line),
      finished: (line, current) => {
        this.lineEvents?.gone(line);
        if (current !== null) this.lineEvents?.current(current);
      },
      log: (l) => this.log.write(l),
    });
  }

  private endingLinesOver(
    store: Store,
    removal: LineRemoval,
    extra: Partial<Registry>,
  ): EndingLines {
    return new EndingLines({
      kept: (line) => store.cloudLines.asked.kept(line),
      removals: store.lineRemovals,
      isJoined: (line) => store.cloudLines.isJoined(line),
      exists: (line) => this.lineExists(line),
      tell: (line, clearsAt) => this.messages?.lineEndingNotice(line, clearsAt),
      clear: async (line) => {
        if (!removal.isRemoving(line)) {
          removalPreflight(
            this.paths.home,
            this.editsOf(extra.config as ConfigStore, this.rules as RulesStore),
            line,
          );
        }
        await removal.remove(line, null);
      },
      changed: () => extra.localChanges?.touch(),
      log: (l) => this.log.write(l),
    });
  }

  private lineRemoveOptions(
    removal: LineRemoval,
    store: Store,
    config: ConfigStore,
  ): Omit<LineRemoveOptions, "gone" | "leave"> {
    const rules = this.rules as RulesStore;
    return {
      removal,
      keep: (line) => this.endingLines?.keep(line) ?? false,
      exists: (line) => this.lineExists(line),
      joined: (line) =>
        store.cloudLines.isJoined(line) ? { view: store.cloudLines.get(line)?.view ?? null } : null,
      currentLine: () => store.currentLine() ?? "default",
      proposedFor: (proposal) => {
        const p = store.lineRemovals.proposalOf(proposal);
        return p === null || p.done ? null : p.line;
      },
      proposalState: (proposal) => {
        const cloud = this.cloud;
        const channel =
          cloud === null
            ? null
            : {
                request: (op: string, params: Record<string, unknown>) => cloud.request(op, params),
                connectionId: () => cloud.connectionId(),
                upstream: () => cloud.upstream(),
              };
        return proposalState(this.paths.home, channel, proposal);
      },
      preflight: (line) => removalPreflight(this.paths.home, this.editsOf(config, rules), line),
      contents: (line) => {
        const view = config.view().config;
        const declared = new Set(
          (view?.seats ?? []).filter((d) => d.line === line).map((d) => d.name),
        );
        const ours = new Set(
          store.launcher.active().flatMap((l) => (l.line === line ? [l.seat] : [])),
        );
        const file = join(this.paths.home, LINES_DIR, line, "rules.json");
        const names = [...new Set([...store.identities.seatsOf(line), ...declared])].sort();
        return {
          seats: names.map((seat) => ({
            seat,
            state: this.states?.view(line, seat)?.state ?? "offline",
            started: ours.has(seat),
            declared: declared.has(seat),
          })),
          sources: store.identities.sourcesOf(line),
          queued: store.messaging.unfinishedOn(line),
          declared: declared.size + (view?.wildcards ?? []).filter((d) => d.line === line).length,
          rules_file: existsSync(file) ? file : null,
        };
      },
    };
  }

  /**
   * Whether a line exists here (4.15): a declared seat, a registered seat or source, or its
   * directory under lines/.
   */
  private lineExists(line: string): boolean {
    const store = this.store;
    if (store === null) return false;
    const config = this.extraConfig?.view().config ?? null;
    if (config?.seats.some((d) => d.line === line)) return true;
    if (store.identities.seatsOf(line).length > 0) return true;
    if (store.identities.sourcesOf(line).length > 0) return true;
    try {
      return lstatSync(join(this.paths.home, LINES_DIR, line)).isDirectory();
    } catch {
      return false;
    }
  }

  /**
   * Whether `line` is one of this computer's own as a hub names it (5.0): it exists here, or a
   * wildcard seat is declared for it, or a message waits in it. Not one that was `hub`'s and is
   * to be cleared here, its person not having said to keep it: a hub restored from a backup made
   * before the removal has it still, and refused, the last there is of it would be cleared.
   */
  private ownLine(line: string, hub: string): boolean {
    const removals = this.store?.lineRemovals;
    const ending = removals?.endingLines().find((e) => e.line === line);
    if (typeof ending?.clears_at === "number" && removals?.lastHubOf(line) === hub) return false;
    const view = this.extraConfig?.view();
    // Not to be read: what is declared is not known, so it may be.
    if (view?.config === null) return true;
    const config = view?.config;
    return (
      this.lineExists(line) ||
      config?.wildcards.some((w) => w.line === line) === true ||
      this.store?.messaging.waitsIn(line) === true
    );
  }

  private ofAsked(of: (asked: AskedLines, link: string) => string[]): string[] {
    const link = this.store?.cloudLines.link() ?? null;
    return link === null || this.store === null ? [] : of(this.store.cloudLines.asked, link).sort();
  }

  /** `end` is called when this stops. */
  endWith(end: () => void): void {
    this.ends.push(end);
  }

  /** What there is of a declared seat, for seat.remove (4.14). */
  private seatNow(line: string, name: string): SeatNow {
    const store = this.store;
    const none = { running: null, queued: 0, stays: false, session: null, drops_at: null };
    if (store === null) return none;
    const launch = store.launcher
      .active()
      .find((l) => !l.detached && l.line === line && l.seat === name);
    const instance = store.identities.seat(line, name)?.instance ?? null;
    const theirs = launch === undefined && instance !== null && instance.ended === null;
    const session = theirs ? (this.adapters?.sessionName(line, name) ?? null) : null;
    const stays = this.undeclared?.stays(line, name) === true;
    // By its name alone, where names make seats (4.2); elsewhere nothing brings back a removed one.
    const byName = instance?.host == null || this.adapters?.namesSeats(instance.host) !== false;
    return {
      running:
        launch === undefined
          ? null
          : launch.result === "pending"
            ? "starting"
            : (this.states?.deliveryState(line, name) ?? "unknown"),
      queued: store.messaging.unfinishedTo(line, name).length,
      stays,
      drops_at: this.undeclared?.dropsAt(line, name) ?? null,
      session: theirs
        ? { name: session, comes_back: byName && !stays && session === `${line}:${name}` }
        : null,
    };
  }

  /**
   * Whether a session that is no seat yet asks before it runs commands, as it last said (0065); null
   * when that is not known. For what is to make one of it on its person's earlier word.
   */
  asksOfSession(host: string, sessionId: string): Asks | null {
    const reported = this.sessionModes.of(host, sessionId);
    const declaration = this.declarations.get(host) ?? null;
    const live = { reported, skips: false, launched: false };
    return asksOf({ declaration, start: null, live }).asks;
  }

  stop(): void {
    if (this.isStopped) return;
    this.isStopped = true;
    for (const end of this.ends) end();
    // SIGTERM to the adapters started here (sent at once: the entry point may exit next).
    void this.builtin?.stop();
    this.cloud?.stop();
    this.joining?.stop();
    this.setup?.stop();
    this.launcher?.stop();
    this.presence?.stop();
    this.unasked?.stop();
    this.cleanup?.stop();
    this.wildcards?.stop();
    this.hours?.stop();
    this.undeclared?.stop();
    this.clearValues?.stop();
    this.recorded?.stop();
    this.lineEvents?.stop();
    this.endingLines?.stop();
    this.states?.stop();
    this.status?.stop();
    this.adapters?.shutdown();
    // Late connection-close callbacks must not write once the store is closed.
    this.delivery?.stop();
    this.messages?.finish?.stop();
    this.messages?.endedTurns?.stop();
    // The store closes first: a client finding no socket starts another local process, which
    // must not open the store while this one has it open. The socket is removed while this
    // process still listens on it, so until then it answers and no other process can take the
    // lock over and put its own socket there; then the listener closes (removing only the bind
    // name) and the lock is released.
    this.store?.close();
    this.unlinkOwnSocket();
    this.seatEndpoints.stopAll();
    this.net.close();
    releaseLock(this.paths);
    this.log.write("local process stopped");
  }
}

/** Whether others are on `line`, or it is somebody else's; null: its people are not known yet. */
function othersKnown(store: Store, line: string): boolean | null {
  const its = store.cloudLines.get(line);
  if (its === null) return store.cloudLines.isJoined(line) ? null : false;
  return its.view === "collaborator" || (its.collaborators ?? []).length > 0;
}

/** What a local process is built from beyond its data directory (defaults when absent). */
export interface Registry {
  /** Extra request and stream handlers (tests). */
  requests: Iterable<[string, RequestHandler]>;
  streams: Iterable<[string, StreamHandler]>;
  helloTimeoutMs: number;
  /** The rules and local configuration on names (default DEFAULT_POLICY). */
  policy: NamePolicy;
  /** Host sessions the adapters report (default none). */
  hostSessions: HostSessions;
  /** The process table (tests can fix it). */
  snapshots: ProcessSnapshots;
  /** How often recorded sessions are looked at (default RECORDED_CHECK_MS; tests). */
  recordedCheckMs: number;
  /** Reads a process's environment, for the resident processes (default: the platform's). */
  envReader: EnvReader;
  /** Whether the local configuration is invalid (ConfigStore.configInvalid; default no). */
  configInvalid: () => boolean;
  /** config.json's launch_timeout_seconds, in ms: how long a hello is held at most (4.14). */
  launchTimeoutMs: () => number;
  /** config.json's delivery.truncate_bytes (4.6). */
  truncateBytes: () => number;
  /** How long messages wait to go together (4.6; default GATHER_MS; tests). */
  gather: GatherMs;
  /** How long a seat taken out of config.json by hand keeps its queue (UNDECLARED_KEPT_MS). */
  undeclaredKeptMs: number;
  /** How long a seat at the limit of batches is waited for (4.14; tests). */
  fullMs: number;
  /** How long what woke a window may take to be taken there (default TAKE_IN_MS; tests). */
  takeInMs: number;
  /** 4.14 `notify`: when a recipient counts as stuck (default STUCK_MS; tests). */
  stuckMs: number;
  /** 4.14 `notify`: how long a result is waited for (default FINISH_WAIT_MS; tests). */
  finishWaitMs: number;
  /** The timers the line events' periodic check runs on (tests; null: none). */
  lineCheckTimers: LineEventsOptions["timers"];
  /** The frame a page of msg.recent or log.query fits in (default LIMITS.frame; tests). */
  frameBytes: number;
  /** How hub.accept checks the new hub's address (moved.ts AddressCheck; tests). */
  addressCheck: AddressCheck;
  /**
   * The usage limits (4.10; none until they are counted), shared with the launcher's
   * WakeSource.
   */
  usage: UsageLimits;
  /** The hours in which this computer, or a seat of it, takes no work (4.13, 0061). */
  hours: LocalHours;
  /** What adapters declared in their hello (shared with the launcher's WakeSource). */
  declarations: AdapterDeclarations;
  /** Fired after each of the launcher's plans (its accounts of the seats may have changed). */
  planned: Signal;
  /** The adapters' side (4.14 adapter.*): the launcher's AdapterPort and the HostSessions. */
  adapters: Adapters;
  /** The seats' synthesized states (shared with the launcher's IdleSource). */
  states: States;
  /** The accounts' identifiers and display names (accounts.json, 4.13). */
  accountRefs: AccountRefs;
  /** The seats' signals and the accounts' quotas (4.7, 0033). */
  signals: Signals;
  /** config.json's retention (4.15). */
  retention: () => Retention;
  /** The rules, for the requests that consult them. */
  rules: RulesStore;
  /** The local configuration, for rules.check (4.14). */
  config: ConfigStore;
  /** The launcher (4.8): started with the local process, stopped before the store closes. */
  launcher: Launcher;
  /** The cloud (cloud.json, 5.10): started with the local process, stopped with it. */
  cloud: CloudLink;
  /** The adapters that come with batolin (4.13); none unless given (runLocalProcess does). */
  builtin: BuiltinAdapters;
  /**
   * What the fixed hook entry runs (4.13): by default this Node.js and this package's command
   * line entry file; null leaves the entry alone.
   */
  hookEntry: { node: string; main: string } | null;
  /** Names on the lines taken part in on the cloud (5.0); made from `cloud` when not given. */
  cloudNames: NamesPort;
  /** Declared seats on lines on the cloud: not_registered until registered (5.0, step 3). */
  declaredSeats: DeclaredSeatsPort;
  /** The seats lines had here before they were joined, registered there too (5.0). */
  existingSeats: ExistingSeatsPort;
  /** Subscriptions on lines on the cloud, through the control plane (5.0, step 4). */
  cloudSubs: SubsPort;
  /** Reports this device's seat states to the cloud (5.10 status.report); with the cloud link. */
  statusReporter: ReporterPort;
  /** The accounts' quotas across this user's devices (account.report, account.list). */
  accountLink: AccountsPort;
  /** Pulls a line on the cloud (CloudSync.pull), for rules.pull (4.14). */
  cloudSync: CloudSyncPort;
  /** Where the hub's notices of lines gone go: set by the local process (5.0). */
  lineRemovedSink: LineRemovedSink;
  /** The lines this device is leaving without the hub (0035). */
  leaving: LeavingLines;
  /**
   * Seats on other devices (5.10): asked of and followed on the cloud link, one stream each
   * shared; and the $sys.seat notices of those a seat here subscribes to (4.7).
   */
  remote: RemotePort;
  /** The proposals waiting for this device's confirmation on a LAN hub (4.13, 5.11). */
  confirmable: Confirmable;
  waitingInvites: WaitingInvites;
  /** The hub and the browser an invitation is answered with, in place of real ones (tests). */
  joining: Pick<JoinPartsOptions, "hub" | "open">;
  setup: Pick<SetupPartsOptions, "open">;
  /** The decision inbox's counts on a LAN hub (cloud.joins_waiting, cloud.inbox_rev). */
  lanInbox: LanInbox;
  /** Touched when something local.follow follows changed, in the parts made with the process. */
  localChanges: ChangeSignal;
  /** The wildcard seats' prefixes held on the cloud (5.10 name.hold). */
  declaredHolds: DeclaredHoldsPort;
  /** The registrations: which one a line is of, and what is put into each (#529). */
  hubs: Hubs;
  /** The messages accepted here for the relay (5.3 "本机待发出"). */
  outbox: CloudOutbox;
  /** What the relay sends down (5.10 msg.deliver, msg.expired, msg.rejected). */
  inbox: CloudInbox;
}

export interface CloudSyncPort {
  pull(line: string): Promise<void>;
  /** Leaves `line` here and tells the hub if it is there (0035); absent in some tests. */
  leave?(line: string): Promise<boolean>;
  /** `line` is on the hub no more: not taken part in from now on; absent in some tests. */
  gone?(line: string): void;
  /** Its person has `line`, on the hub's list, take part (5.0); absent in some tests. */
  agree?(line: string): boolean;
  /** Whether what is kept of `line` is as the hub has it now; absent in some tests. */
  isCurrent?(line: string): boolean;
  /** Whether the hub does not have this device on `line`, by its word on this connection. */
  isOff?(line: string): boolean;
}

/** Something that happened, for whoever listens. */
export class Signal {
  private readonly listeners = new Set<() => void>();

  on(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  fire(): void {
    for (const l of [...this.listeners]) {
      try {
        l();
      } catch {
        // A listener's failure is its own.
      }
    }
  }
}

/**
 * The seats the rules need to know about (the rules store's SeatDirectory): the seats declared in
 * the local configuration and the seats registered in the store. Its revision is the sum of the two
 * parts' revisions.
 */
export function seatDirectory(store: Store, config: { declared(): DeclaredPart }): SeatDirectory {
  const declared = config.declared();
  const registered = store.identities;
  return {
    state: declared.state,
    revision: declared.revision + registered.revision,
    isDeclared: (line, name) => declared.isDeclared(line, name),
    isRegistered: (line, name) => registered.isRegistered(line, name),
    lineHasSeats: (line) => declared.lineHasSeats(line) || registered.lineHasSeats(line),
  };
}

/**
 * The local configuration and the rules of the data directory, wired together: one record of
 * adopted files, the configuration judged first (4.15), each store consulting the other for
 * cross-file conflicts, and their changes of adoption state written to the run log (`files`;
 * the local configuration's without a line, 4.14).
 */
export function openFileStores(
  home: string,
  store: Store,
  log: (line: string) => void,
  now: () => Date = () => new Date(),
  changed: () => void = () => {},
): { config: ConfigStore; rules: RulesStore } {
  const onState = (e: FilesEvent) => {
    store.appendEvent({ ts: now().toISOString(), type: "files", ...e });
    changed();
    // A rules file's change: which seats of wildcard seats the rules allow may have changed
    // (4.8). After the rules store's work (it is in the middle of judging).
    if (e.line !== undefined) {
      queueMicrotask(() => {
        try {
          config.derivedChanged();
        } catch (err) {
          // The store closed meanwhile (stopping): nothing to judge again.
          log(`wildcard seats: judging their seats again failed: ${String(err)}`);
        }
      });
    }
  };
  const adoption = adoptionFile(home);
  // The rules, once made (they are made after the configuration, which asks below at once).
  let rulesNow: RulesStore | null = null;
  // The names wildcard seats made seats of (4.8): seats declared, in the view, while the line's
  // rules allow them (judged again when the rules change).
  const config = new ConfigStore({
    home,
    adoption,
    now,
    log,
    onState,
    derived: (c) =>
      derivedSeats(c, store.wildcardNames.all(), (line, name) =>
        rulesNow === null ? true : rulesAllowName(rulesNow.view(line).rules, name),
      ),
  });
  const rules = new RulesStore({
    home,
    adoption,
    config,
    directory: () => seatDirectory(store, config),
    now,
    log,
    onState,
    // 5.0: the lines taken part in on the cloud go by its rules (the cache CloudSync keeps).
    cloud: store.cloudLines,
    linesInUse: () => [
      ...store.identities.seatLines(),
      ...store.identities.sourceLines(),
      ...(config.view().config?.seats ?? []).map((d) => d.line),
    ],
  });
  config.connectRules(rules);
  rulesNow = rules;
  return { config, rules };
}

/** What the callers take from the file stores: the rules' names, the configuration's validity. */
export function fileParts(stores: {
  config: ConfigStore;
  rules: RulesStore;
}): Pick<
  Registry,
  | "rules"
  | "config"
  | "policy"
  | "configInvalid"
  | "launchTimeoutMs"
  | "truncateBytes"
  | "retention"
> {
  const { config, rules } = stores;
  return {
    rules,
    config,
    policy: rules.policy,
    configInvalid: () => config.configInvalid(),
    launchTimeoutMs: () =>
      (config.view().config?.launcher.launch_timeout_seconds ??
        CONFIG_DEFAULTS.launcher.launch_timeout_seconds) * 1000,
    truncateBytes: () =>
      config.view().config?.delivery.truncate_bytes ?? CONFIG_DEFAULTS.delivery.truncate_bytes,
    retention: () => config.view().config?.retention ?? { ...CONFIG_DEFAULTS.retention },
  };
}

/**
 * The launcher of the local process (4.8), over the file stores and the store: launch
 * credentials from the identities, the run log, and the adapters' side, which until it is wired in
 * has no adapter online (declared seats are reported with no_adapter).
 */
export function openLauncher(
  paths: Paths,
  store: Store,
  stores: { config: ConfigStore; rules: RulesStore },
  log: (line: string) => void,
  adapters: AdapterPort = NO_ADAPTERS,
  shared: {
    declarations: AdapterDeclarations;
    usage: UsageLimits;
    hours?: LocalHours;
    states?: States;
    planned?: Signal;
    notRegistered?: (line: string, seat: string) => boolean;
    lastRegistrationError?: (
      line: string,
      seat: string,
    ) => { code: string; device: string | null } | null;
  } = {
    declarations: new AdapterDeclarations(),
    usage: NO_USAGE_LIMITS,
  },
): Launcher {
  const guarded = guardedBy(paths.home);
  const factsOf = (host: string) => sandboxFacts(host, shared.declarations.get(host));
  return new Launcher({
    disabled: () => isDisabled(paths.home),
    closed: (line) => store.lineRemovals.get(line) !== null,
    config: stores.config,
    rules: stores.rules,
    ...(shared.notRegistered === undefined ? {} : { notRegistered: shared.notRegistered }),
    ...(shared.lastRegistrationError === undefined
      ? {}
      : { lastRegistrationError: shared.lastRegistrationError }),
    // A host whose settings fail the checks against what its adapter declared (4.15): its seats
    // are not started. A host no adapter has declared cannot be checked.
    hostSettingsInvalid: (kind, config) => {
      const d = shared.declarations.get(kind);
      return (
        d !== undefined &&
        checkAgainstAdapter(config, kind, hostFacts(d, store.sessionOnlyEnv())).length > 0
      );
    },
    notTakenIn: (kind, env, config) => notTakenIn(config, kind, shared.declarations.get(kind), env),
    covers: (kind, start) => sandboxCovers(kind, factsOf(kind), start, guarded),
    accountName: (kind, env, config) =>
      spelledDefault(config, kind, shared.declarations.get(kind), env),
    records: store.launcher,
    credentials: store.identities,
    adapters,
    record: (event) => store.appendEvent(event),
    // A seat is idle when its synthesized state is (4.7, 4.11).
    ...(shared.states === undefined ? {} : { idle: shared.states }),
    // A seat the launcher may start has no instance: its host's declared defaults (4.8).
    wake: wakeSource(store, {
      capabilities: (line, seat) => {
        const kind = stores.config
          .view()
          .config?.seats.find((d) => d.line === line && d.name === seat)?.kind;
        return kind === undefined ? undefined : shared.declarations.defaultCapabilities(kind);
      },
      usage: shared.usage,
      ...(shared.hours === undefined ? {} : { hours: shared.hours }),
    }),
    usage: shared.usage,
    ...(shared.hours === undefined ? {} : { hours: shared.hours }),
    socket: paths.socket,
    env: process.env,
    sessionOnlyEnv: () => store.sessionOnlyEnv(),
    accountEnv: (host) => shared.declarations.get(host)?.account_env ?? [],
    seatEnv: (host, start, env) =>
      seatEnv(host, start, env, {
        facts: factsOf(host),
        entryDir: join(paths.home, "bin"),
        hostExe: currentHosts(paths.home)[host]?.exe ?? null,
      }),
    log,
    // A seat's instance batolin did not start (claimed, registered): not ours (4.8).
    claimed: {
      current: (line, seat) => {
        const i = store.identities.seat(line, seat)?.instance ?? null;
        return i !== null && i.ended === null && !store.identities.launched(i.seq)
          ? i.instance
          : null;
      },
      host: (line, seat) => store.identities.seat(line, seat)?.instance?.host ?? null,
    },
    // 4.8: a per_batch host's instance counts towards max_instances only while a batch runs.
    perBatch: (kind) => perBatch(shared.declarations.get(kind)),
    onPlanned: () => {
      // The settings files of sessions that will not be resumed go (4.11), after each plan.
      try {
        const declared = stores.config.view().config?.seats ?? [];
        const live = store.launcher.liveFirstLaunches((line, seat) =>
          declared.some((d) => d.line === line && d.name === seat),
        );
        for (const first of sweepLaunchSettings(paths.home, live)) {
          log(`removed the settings file of the session first launched as ${first}`);
        }
      } catch (error) {
        log(`cannot remove the sessions' settings files: ${(error as Error).message}`);
      }
      shared.planned?.fire();
    },
  });
}

/**
 * What the local process is built from over its data directory: the file stores, what the
 * callers take from them, and the launcher, which plans again whenever config.json or a rules
 * file changes its adoption state (4.8).
 */
export function localParts(
  paths: Paths,
  store: Store,
  log: (line: string) => void,
  /** The launcher's adapter side, in place of the adapters' (tests). */
  port?: AdapterPort,
  /** The cloud link's connections, in place of real ones (tests). */
  makeLink?: CloudLinkOptions["makeLink"],
  /**
   * How a new hub's address is checked (moved.ts AddressCheck): following hub.moved, and in
   * hub.accept. In-process only (tests on one machine); main's parts give none.
   */
  addressCheck?: AddressCheck,
  /**
   * How the cloud link looks for its LAN hub when it cannot reach it (cloud-link.ts findHub):
   * in-process only (tests on one machine, which never look on the network); main's parts give
   * none (mDNS on the network).
   */
  findHub?: CloudLinkOptions["findHub"],
): Pick<
  Registry,
  | "rules"
  | "config"
  | "policy"
  | "configInvalid"
  | "launchTimeoutMs"
  | "truncateBytes"
  | "retention"
  | "launcher"
  | "declarations"
  | "usage"
  | "hours"
  | "states"
  | "planned"
  | "adapters"
  | "cloud"
  | "cloudNames"
  | "declaredSeats"
  | "existingSeats"
  | "cloudSubs"
  | "remote"
  | "statusReporter"
  | "accountLink"
  | "cloudSync"
  | "lineRemovedSink"
  | "leaving"
  | "confirmable"
  | "waitingInvites"
  | "lanInbox"
  | "localChanges"
  | "declaredHolds"
  | "hubs"
  | "outbox"
  | "inbox"
> &
  Partial<Pick<Registry, "addressCheck">> {
  let launcher: Launcher | null = null;
  const stores = openFileStores(paths.home, store, log, undefined, () => launcher?.poke());
  // One record of adapter declarations and one source of usage limits, for the launcher's
  // WakeSource and for delivery alike.
  const declarations = new AdapterDeclarations(store.adapterDeclarations());
  // The accounts' identifiers (4.13) and the seats' signals with the accounts' quotas (4.7).
  const accountRefs = new AccountRefs(paths.home, { log });
  const signals = new Signals({ home: paths.home, log });
  store.identities.onInstanceEnded((seq) => signals.ended(seq));
  const refOf = (host: string, hostEnv: Record<string, string>) =>
    accountRefOf(stores.config.view().config, accountRefs, host, hostEnv, (h) =>
      declarations.get(h),
    )?.account_ref ?? null;
  const states = new States({
    store,
    declarations,
    declaredPermissionMode: (line, seat) =>
      stores.config.view().config?.seats.find((d) => d.line === line && d.name === seat)?.start
        ?.permission_mode ?? null,
    signals,
    accountRefOf: refOf,
    online: (host) => adapters.online(host),
  });
  // 4.10: the usage limits, counted, by the rules of each line.
  const usage = new CountedUsage({ store, rules: stores.rules });
  // 4.6 item 6, 0061: the hours without work, by this computer's own clock.
  const hours = new LocalHours({
    hours: () => store.hours.usual().hours,
    kept: { get: () => store.hours.now(), set: (now) => store.hours.setNow(now) },
    parties: (line) => stores.rules.rules(line).parties ?? NO_PARTIES,
    self: (line) => store.cloudLines.selfUserOn(line),
  });
  const shared = {
    ...{ declarations, usage, hours, states, accountRefs, signals },
    planned: new Signal(),
  };
  const adapters = new Adapters({
    upstream: () => upstreamIn(paths.home),
    store,
    declarations,
    states,
    config: () => stores.config.view().config,
    policy: stores.rules.policy,
    configInvalid: () => stores.config.configInvalid(),
    hostOff: hostOffWith(() => stores.config.view().config, declarations),
    launchedOnly: (host) => stores.config.view().config?.adapters.get(host)?.claim === "launched",
    byName: (host) => {
      const claim = stores.config.view().config?.adapters.get(host)?.claim;
      return claim === undefined ? store.byName() : claim === "named";
    },
    hintless: hintlessWith(declarations),
    // 4.14 adapter.quota: kept under the account of that environment, if it is one taken in.
    quota: (host, hostEnv, quota) => {
      const ref = refOf(host, hostEnv);
      if (ref !== null) signals.adapterQuota(ref, quota);
      return ref !== null;
    },
    log,
  });
  // What a notice of a line gone does here is the local process's (EndingLines, set there).
  const notReady = () => {
    throw new Error("the local process is not ready");
  };
  const lineRemovedSink: LineRemovedSink = { take: notReady, left: notReady };
  // What local.follow follows changed, from the parts made here (4.14).
  const localChanges = new ChangeSignal();
  // One registration at most today; a second has parts of its own (0043).
  const hub = hubParts({
    locks: new NameLocks(),
    hub: "",
    dir: theRegistration(paths.home).dir,
    home: paths.home,
    store,
    config: stores.config,
    log,
    signals,
    accounts: () =>
      accountStatuses(
        configuredAccounts(stores.config.view().config, accountRefs, (h) => declarations.get(h)),
        false,
        (ref) => signals.quota(ref),
      ),
    localChanges,
    lineRemovedSink,
    ...(makeLink === undefined ? {} : { makeLink }),
    ...(addressCheck === undefined ? {} : { addressCheck }),
    ...(findHub === undefined ? {} : { findHub }),
  });
  const hubs = new Hubs([{ hub: "", ...hub }], store.cloudLines);
  const { cloudNames, declaredSeats, existingSeats, declaredHolds, cloudSubs } = hubs;
  const { remote, statusReporter, accountLink } = hubs;
  launcher = openLauncher(paths, store, stores, log, port ?? adapters, {
    ...shared,
    notRegistered: (line, seat) => declaredSeats.notRegistered(line, seat),
    lastRegistrationError: (line, seat) => declaredSeats.lastError(line, seat),
  });
  adapters.setLauncher(launcher);
  return {
    ...fileParts(stores),
    launcher,
    adapters,
    ...hub,
    // Asked by line, of the registration it is of.
    ...{ hubs, cloudNames, declaredSeats, existingSeats, declaredHolds, cloudSubs },
    ...{ remote, statusReporter, accountLink },
    lineRemovedSink,
    localChanges,
    ...(addressCheck === undefined ? {} : { addressCheck }),
    ...shared,
  };
}

/**
 * Removes the sockets earlier local processes left under their bind names (a crash between
 * binding and renaming). Called only by the process holding the lock, inside the checked data
 * directory it has entered: no other local process is binding then. Only names of that form
 * that are sockets of this user with one link are removed.
 */
function removeLeftoverBindNames(): void {
  const pattern = new RegExp(`^${SOCKET_NAME.replaceAll(".", "\\.")}\\.\\d+\\.bind$`);
  let names: string[];
  try {
    names = readdirSync(".");
  } catch {
    return;
  }
  for (const name of names) {
    if (!pattern.test(name)) continue;
    try {
      if (checkOwnSocket(name)) tryUnlink(name);
    } catch {
      // Not a socket of this user with one link: not a leftover of ours, kept.
    }
  }
}

function sameDirectory(path: string, checked: CheckedHome, when: string): void {
  let st: BigIntStats;
  try {
    st = lstatSync(path, { bigint: true });
  } catch (err) {
    throw new UnsafeHomeError(
      `the data directory is gone ${when}: ${(err as NodeJS.ErrnoException).code ?? err}`,
    );
  }
  if (!st.isDirectory() || st.dev !== checked.dev || st.ino !== checked.ino) {
    throw new UnsafeHomeError(`the data directory was replaced ${when} (${path})`);
  }
}

/**
 * Runs the local process for `home` in the foreground. Resolves with the running process, or
 * with null if another one already serves this data directory. Throws UnsafeHomeError if the
 * data directory fails its check (nothing is created inside it then), or turns out to have
 * been replaced once the socket is bound.
 */
export async function runLocalProcess(home: string): Promise<LocalProcess | null> {
  process.umask(0o077);
  const checked = prepareHome(home);
  const paths = pathsFor(checked.path);
  // Nothing is written in the data directory (the log included) before the lock is ours.
  if (!(await acquireLock(paths))) {
    process.stderr.write("batolin: another local process holds local.pid; exiting\n");
    return null;
  }
  const log = new LocalLog(paths.log);
  try {
    refuseGoingBack(paths.home);
  } catch (err) {
    releaseLock(paths);
    log.write(`refusing to start: ${(err as Error).message}`);
    throw err;
  }
  let serving: boolean;
  try {
    // Throws for a socket that is not ours: that is a refusal to start, never a reason to
    // give way to it.
    serving = await socketAlive(paths.socket);
  } catch (err) {
    releaseLock(paths);
    if (err instanceof UnsafeHomeError) log.write(`refusing to start: ${err.message}`);
    throw err;
  }
  if (serving) {
    // A local process that lost its pid file is still serving: leave it be.
    tryUnlink(paths.pid);
    log.write("another local process is already listening; exiting");
    return null;
  }
  let store: Store;
  try {
    store = Store.open(paths.store);
  } catch (err) {
    releaseLock(paths);
    if (err instanceof UnsafeHomeError) log.write(`refusing to start: ${err.message}`);
    throw err;
  }
  // 4.11: the session-only variables leave this process's own environment: the built-in hosts'
  // (a local process not started by the command line has not had them cleared) and those
  // adapters declared in earlier runs.
  clearSessionOnly(ownSessionOnly(store), process.env);
  const parts = localParts(paths, store, (l) => log.write(l));
  let local: LocalProcess | null = null;
  const builtin = builtinAdapters(paths.home, parts.config, log, {
    externalConnected: (host) => (local === null ? false : local.externalAdapter(host)),
    finishing: (host) => explicitDefault(host) && parts.adapters.hasLaunched(host),
    adopt: (host, connection) => local?.adoptBuiltin(host, connection),
    busy: (host) => local?.adapterBusy(host) === true,
    refind: (host) => refinder.looking(host),
  });
  const refinder = new HostRefinder({
    home: paths.home,
    env: process.env,
    log: (line) => log.write(line),
    record: (event) => store.appendEvent(event),
    found: () => builtin.reconcile(),
  });
  // Each plan follows the local configuration being adopted and the periodic check (4.8): the
  // builtin adapters are compared then too (4.13).
  parts.planned.on(() => builtin.reconcile());
  local = new LocalProcess(paths, log, { ...parts, builtin }, store);
  try {
    await local.start(checked);
  } catch (err) {
    store.close();
    releaseLock(paths);
    if (err instanceof UnsafeHomeError) log.write(`refusing to start: ${err.message}`);
    throw err;
  }
  // 5.11: an enabled LAN hub not running is started along (never awaited: it holds nothing up).
  const along = () =>
    void startHubAlong(paths.home, {
      log: (l) => log.write(l),
      left: () => {
        const s = hubStanding(paths.home);
        return s.state === "left" ? leftHub(s, "en") : null;
      },
    });
  // A hand-over back to this machine cut short (5.11 "移回来"): gone on with first.
  let started = false;
  local.endWith(
    keepSettled(paths.home, { log: (l) => log.write(l), back: () => started && along() }),
  );
  started = true;
  along();
  return local;
}

/**
 * The session-only variables a local process clears from its own environment at start (4.11):
 * every built-in host's (known before any adapter said hello: one started from inside an
 * Antigravity conversation carries its local interface's credential, which its builtin adapters
 * would inherit), then those adapters declared in earlier runs.
 */
export function ownSessionOnly(store: { sessionOnlyEnv(): readonly string[] }): {
  sessionOnlyEnv(): readonly string[];
} {
  return { sessionOnlyEnv: () => [...new Set([...SESSION_VARIABLES, ...store.sessionOnlyEnv()])] };
}

/**
 * Whether `host`'s hook cannot bring the hint into a session as it starts (4.14
 * `session_start_hint: false`: declared so, or batolin's own Antigravity before its adapter said
 * hello): each new instance of it is sent a claimed notice instead (4.6).
 */
export function hintlessWith(
  declarations: Pick<AdapterDeclarations, "get">,
): (host: string) => boolean {
  return (host) => {
    const d = declarations.get(host);
    return d === undefined ? host === "antigravity" : d.session_start_hint === false;
  };
}

/**
 * Whether `host` has one login (4.14 `accounts: single`, singleLogin) and is not enabled by the adopted local
 * configuration (4.13; none adopted: not enabled). Its sessions stay sessions, never operators
 * (4.2), but register, are claimed and are rebound as no seat.
 */
export function hostOffWith(
  config: () => Config | null,
  declarations: Pick<AdapterDeclarations, "get">,
): (host: string) => boolean {
  return (host) => {
    return (
      singleLogin(host, declarations.get(host)) && config()?.adapters.get(host)?.enabled !== true
    );
  };
}

/**
 * Whether a host is to have its builtin adapter at all (BuiltinOptions.active): Claude Code always;
 * a host with one login only once `adapters.<host>.enabled` is true (4.13, 4.15); dsh only once
 * config.json has `adapters.dsh` (an account taken in, or selected in start). Not written, or no
 * configuration adopted: not active. The default keeps batolin out of a program's sessions until
 * a person turns it on.
 */
export function builtinActive(config: () => Config | null): (host: string) => boolean {
  return (host) => {
    if (singleLogin(host)) return config()?.adapters.get(host)?.enabled === true;
    // A host whose default account is taken in explicitly (4.14): once one is, its env written or
    // a scan entry; an entry with only other settings (claim, say) takes nothing in. These are
    // the builtin hosts only, whose default_account is the registered one whatever a hello says.
    if (explicitDefault(host)) {
      const s = config()?.adapters.get(host);
      return s !== undefined && (s.envGiven === true || s.scan.length > 0);
    }
    return true;
  };
}

/**
 * Looks for a host's executable again when the one recorded is gone (4.13 "记下的路径会过时"):
 * once at a time for each host, and after finding nothing not again for a while, as it runs what
 * it finds to see its version.
 */
export class HostRefinder {
  private readonly o: {
    home: string;
    env: NodeJS.ProcessEnv;
    log: (line: string) => void;
    record: (event: RunEvent) => void;
    /** One was found and recorded: its adapter can be started. */
    found: () => void;
    search?: typeof searchAgain;
    now?: () => number;
  };
  private readonly searching = new Set<string>();
  private readonly notBefore = new Map<string, number>();
  /** When one a person chose was first seen gone. */
  private readonly missing = new Map<string, number>();

  constructor(o: HostRefinder["o"]) {
    this.o = o;
  }

  /** Whether `host`'s recorded executable is gone and is looked for now (started here). */
  looking(host: string): boolean {
    if (this.searching.has(host)) return true;
    const lookup = BUILTIN_HOST_LOOKUP[host];
    const gone = lookup === undefined ? null : goneHost(this.o.home, host);
    if (lookup === undefined || gone === null) {
      this.missing.delete(host);
      return false;
    }
    const now = (this.o.now ?? Date.now)();
    // One a person chose may be on its way back (being upgraded): given up only once it stays
    // gone, as what is found then is no longer their choice.
    if (readHosts(this.o.home)[host]?.found_by === "given") {
      const since = this.missing.get(host) ?? now;
      this.missing.set(host, since);
      if (now - since < CHOSEN_GONE_MS) return true;
    }
    if (now < (this.notBefore.get(host) ?? 0)) return false;
    this.searching.add(host);
    // `~` by the system's record, not HOME: this process's environment may be a session's.
    void (this.o.search ?? searchAgain)(this.o.home, host, lookup, this.o.env, {
      home: userInfo().homedir,
    })
      .then(
        (found) => {
          if (found === null) {
            this.notBefore.set(host, now + REFIND_MS);
            this.o.log(`${host}: ${gone} is gone, and no other was found (batolin start)`);
            return;
          }
          this.o.log(`${host}: ${gone} is gone; ${found.exe} (${found.version}) is used now`);
          this.o.record({
            ts: new Date(now).toISOString(),
            type: "setup",
            caller: "batolin",
            command: "local",
            files: [join(this.o.home, HOSTS_FILE)],
            outcome: "intended",
            message: `${host}: ${gone} is gone; ${found.exe} was found`,
          });
        },
        (err) => {
          this.notBefore.set(host, now + REFIND_MS);
          this.o.log(`${host}: looking for it again failed: ${String(err)}`);
        },
      )
      .finally(() => {
        this.searching.delete(host);
        this.o.found();
      });
    return true;
  }
}

/** How long one a person chose has to stay gone before another is looked for. */
const CHOSEN_GONE_MS = 2 * 60_000;

/** How long after finding nothing a host is looked for again. */
const REFIND_MS = 10 * 60_000;

/**
 * The adapters that come with batolin, by `adapters.<host>.builtin` of the local configuration
 * (4.15, default true; read each time), their output in the data directory.
 */
function builtinAdapters(
  home: string,
  config: ConfigStore,
  log: LocalLog,
  late: Pick<BuiltinOptions, "externalConnected" | "adopt" | "busy" | "finishing"> & {
    /** Whether the host's recorded executable is gone and is being looked for now. */
    refind: (host: string) => boolean;
  },
): BuiltinAdapters {
  return new BuiltinAdapters({
    hosts: BUILTIN_HOSTS,
    // The adopted configuration; none ever adopted: the default, true (4.13).
    enabled: (host) => config.view().config?.adapters.get(host)?.builtin ?? true,
    active: builtinActive(() => config.view().config),
    // The executable batolin start found (hosts.json), read each time; else PATH (4.14). One
    // recorded and gone is looked for again first; its adapter starts once that has ended.
    available: (host) => {
      if (late.refind(host)) return false;
      return hostAvailable(host, process.env["PATH"], currentHosts(home)[host]?.exe ?? null);
    },
    exe: (host) => currentHosts(home)[host]?.exe ?? null,
    refind: (host) => void late.refind(host),
    externalConnected: late.externalConnected,
    adopt: late.adopt,
    ...(late.busy === undefined ? {} : { busy: late.busy }),
    ...(late.finishing === undefined ? {} : { finishing: late.finishing }),
    start: (host) =>
      spawnBuiltin(host, {
        home,
        logPath: join(home, builtinLogName(host)),
        env: process.env,
        hostExe: currentHosts(home)[host]?.exe ?? null,
      }),
    backoff: BUILTIN_BACKOFF,
    stopGraceMs: BUILTIN_STOP_GRACE_MS,
    timers: { set: (fn, ms) => setTimeout(fn, ms).unref(), clear: (h) => clearTimeout(h as never) },
    now: Date.now,
    log: (line) => log.write(line),
  });
}

/** Status's seats on other devices (5.10), on the cloud link. */
function remoteSeats(
  cloud: CloudLink,
  store: Store,
  log: LocalLog,
): NonNullable<StatusOptions["remote"]> {
  const seats = new RemoteSeats({
    lines: store.cloudLines,
    deviceId: () => cloud.deviceId(),
    channel: cloud,
  });
  const follows = new RemoteFollows({ link: cloud, log: (line) => log.write(line) });
  return remoteOption(seats, follows);
}

/**
 * What a whole-line status.follow needs of the seats not on this device (4.14, 5.10): the
 * cache's names that are not this device's on a line taken part in (another user's too, `device`
 * null, 6.2: the cache has only those this device's user sees), and the remote seats watched
 * within the internal budget shared with the synthesized $sys.seat (RemoteSeatNotices).
 */
function wholeLineRemote(
  store: Store,
  deviceIdOn: (line: string) => string | null,
  notices: RemotePort["notices"],
  follows: RemotePort["follows"],
): Pick<NonNullable<StatusOptions["remote"]>, "names" | "watch" | "latest"> {
  return {
    names: (line) => {
      const me = deviceIdOn(line);
      if (me === null || !store.cloudLines.isJoined(line)) return null;
      return (store.cloudLines.get(line)?.names ?? [])
        .filter((n) => n.device !== me)
        .map((n) => ({ kind: n.kind, name: n.name, holder: n.holder }));
    },
    watch: (line, seat, watcher) => notices.watch(line, seat, watcher),
    latest: (line, seat) => follows.latest(line, seat),
  };
}

/** Status's remote option from the remote seats and their shared follows. */
function remoteOption(
  seats: RemotePort["seats"],
  follows: RemotePort["follows"],
): NonNullable<StatusOptions["remote"]> {
  return {
    isRemote: (line, seat) => seats.isRemote(line, seat),
    get: (line, seat) => seats.get(line, seat),
    list: (line) => seats.list(line),
    follow: (line, seat, listener) => follows.follow(line, seat, listener),
    wait: (line, seat, until, timeoutMs, signal) =>
      follows.wait(line, seat, until, timeoutMs, signal),
  };
}
