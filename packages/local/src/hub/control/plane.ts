// The control plane (5.0, 5.10): lines and their authoritative rules, which lines each device
// takes part in, the names in a line with the device each belongs to and its holder number,
// the subscriptions, and the seats' statuses (in memory only). It works on control.db and is
// called in process: by the connection layer with a caller already identified (a device of a
// user; authentication is not here), by the confirmation of a proposal (create a line, set a
// device's lines, revoke a device), and by the relay through ControlView (decision 0009) and
// deviceLost (5.5). A line's version changes whenever its rules, names,
// subscriptions or retention change; devices only compare it for equality.
//
// The checks done here for a device (taking part in the line, owning a name, the rules) are
// boundaries (section 8): a compromised device is held by them.

import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { LIMITS } from "@fluxvita/batolin-protocol/limits.ts";
import { DEFAULT_LINE, isName } from "@fluxvita/batolin-protocol/names.ts";
import {
  boundDevice,
  entriesOverlap,
  INITIAL_LIMITS,
  maySubscribeByRules,
  nameListed,
  nameMatches,
  namesPeople,
  type OpenSide,
  type Parties,
  PERSON_VERSION,
  partyOf,
  RULES_TEXT_MAX_BYTES,
  RULES_VERSIONS,
  type Rules,
  rulesFor as rulesOfName,
  validateRules,
} from "@fluxvita/batolin-protocol/rules.ts";
import { parseSubject } from "@fluxvita/batolin-protocol/subjects.ts";
import { closedIn, type SeatClosed } from "../../protocol/closed.ts";
import { type Description, describedIn, describeProblem } from "../../protocol/description.ts";
import { type Capabilities, parseCapabilities } from "../../protocol/hello.ts";
import { checkCode } from "../device/register.ts";
import type { DeviceListed } from "../device/server.ts";
import {
  type Collaborator,
  checkPartiesRules,
  collaboratorOn,
  collaboratorsOf,
  partiesOf,
  prefixClash,
  stableIdOf,
  userOfStableId,
} from "./collaborators.ts";
import { ControlError } from "./errors.ts";
import {
  accountLabel,
  accountRef,
  reportedAttachArgv,
  reportedQuota,
  reportedSignals,
  type ShownSignals,
  signalsForCollaborator,
} from "./signals-check.ts";

/**
 * The operations a confirmed proposal performs, inside ControlPlane.inTransaction: each only
 * works on the database there; what it announces waits for the commit.
 */
export interface ConfirmedOps {
  /** Records a device of a user (as addDevice: again for the same user changes nothing). */
  addDevice(d: { id: string; user: string; name: string }): void;
  createLine(user: string, line: { name: string; rules: string }): void;
  /** `line.rules`, confirmed by `user` (5.10): the new rules in place of those at `base`. */
  changeRules(user: string, p: { line: string; base: string; rules: string }): void;
  setDeviceLines(device: string, lines: string[]): void;
  /** `by`: the name of the device the revocation was confirmed on, or null (notices' `by`). */
  revokeDevice(device: string, by?: string | null): void;
  /**
   * `invite.create`, confirmed by `user` (5.10): an open invitation; its code, to be shown once
   * on the result page.
   */
  createInvite(
    user: string,
    p: { line: string; prefix: string; bind: string | null; expires_in: number },
    proposalId: string,
  ): string;
  /** `invite.revoke`, confirmed by `user` (5.10): an open invitation revoked. */
  revokeInvite(user: string, p: { line: string; invite_id: string }): void;
  /** `invite.accept`, confirmed by `user` (5.10): they become a collaborator of the line. */
  acceptInvite(user: string, p: { line: string; invite_id: string }): void;
  /**
   * What an invitation opens (5.11 "放开"), written into the rules: the owner's names `match` and all
   * of collaborator `user`'s may write to each other. rules_changed when the rules now have no
   * place for it.
   */
  openBetween(p: OpenedBetween): void;
  /** `collaborator.remove`, confirmed by `user` (5.10): the owner removes them, or they leave. */
  removeCollaborator(user: string, p: { line: string; user: string }): RemovedCollaborator;
  /**
   * `line.remove`, confirmed by `user` (5.10, decision 0047): the line goes, with everything on
   * it. Only while who takes part is as in `shown`: lines_changed otherwise. Returns what the
   * notices say of it.
   */
  removeLine(user: string, p: { line: string; shown: ShownOfLine }): RemovedLine;
  /**
   * Runs `fn` under a savepoint: if it throws, what it did is rolled back (and announces
   * nothing), the transaction goes on, and the error is thrown on.
   */
  attempt<T>(fn: () => T): T;
}

/**
 * Who took part in a line when its removal was proposed, as its owner may know it (5.10, 6.2): the
 * owner's own devices by id; of each collaborator, by stable identifier, only how many.
 */
export interface ShownOfLine {
  devices: string[];
  collaborators: { user: string; devices: number }[];
}

/** A person taken off a line, or gone from it, as the notices say it (5.10 collaborator.remove). */
export interface RemovedCollaborator {
  /** The line's version from then on. */
  version: number;
  owner: string;
  user: string;
  /** Their devices that took part in the line. */
  devices: string[];
}

/** A line as it was when it was removed: whom to tell, and the version it had last. */
export interface RemovedLine {
  version: number;
  owner: string;
  /** The collaborators' user ids. */
  collaborators: string[];
  /** The devices that took part in it, with their users. */
  devices: { device: string; user: string }[];
}

/** A device as the connection layer identified it. */
export interface Caller {
  device: string;
  user: string;
  /** The rules file versions it reads (5.10 hello `rules_versions`); not given: [1]. */
  rulesVersions?: readonly number[];
}

export type NameKind = "seat" | "source";

/** One name in a line: what it is, the device it belongs to, its holder number. */
export interface NameRecord {
  kind: NameKind;
  name: string;
  device: string;
  holder: number;
}

export interface SubscriptionRecord {
  seat: string;
  subject: string;
  fallback: boolean;
  /** From the rules' `subscriptions` (4.15), not sub.add (5.10 sync.pull as of !223). */
  static: boolean;
}

/** A line as the relay reads it (decision 0009): everything with the version it is at. */
export interface LineSnapshot {
  line: string;
  version: number;
  retention_days: number;
  /** The rules as parsed, for checking against (not a 4.15 document: see rules_text). */
  rules: Rules;
  /** The rules as adopted, in the 4.15 format (what a device is given). */
  rules_text: string;
  names: NameRecord[];
  subscriptions: SubscriptionRecord[];
}

/** A seat's state (4.7) as a device reports it; `unknown` when nothing is known. */
export const SEAT_STATES = [
  "starting",
  "idle",
  "working",
  "blocked",
  "stopped",
  "failed",
  "running",
  "unknown",
] as const;
export type SeatState = (typeof SEAT_STATES)[number];

/**
 * A seat's status as other devices see it (5.10 `status.report`): the part of the status
 * object (4.14) a device reports. Kept in memory only: after a restart every seat is `unknown`
 * until its device reports again.
 */
export interface SeatStatus extends Partial<Description> {
  line: string;
  seat: string;
  state: SeatState;
  /** RFC 3339; null when nothing was ever known. */
  since: string | null;
  instance: string | null;
  waiting_for: string | null;
  capabilities: Record<string, unknown> | null;
  /**
   * What a manager decides on (4.7 `signals`, 0033): given whole to the user's own devices, to a
   * collaborator's with the question as `{kind, since}` only (shown).
   */
  signals?: ShownSignals;
  /**
   * It takes no work for now (0061). `tell`: until when is for other users too; without it they are
   * given none.
   */
  closed?: SeatClosed & { tell?: true };
  /** The command to attach to it on its device (4.14 `attach`'s argv): the user's own only. */
  attach_argv?: string[];
  /** The account it runs in (4.13, opaque): the user's own devices only. */
  account_ref?: string;
  /**
   * True on the unknown the control plane writes when the holding device is found gone (5.5),
   * and only there: a device's status.report never carries it (reportedStatus drops it).
   */
  lost?: true;
}

/**
 * Why a follow ended (5.10): the seat was released, the following device left the line, or it
 * was revoked (its whole connection ends with `revoked`).
 */
export type FollowEnd = "released" | "not_joined" | "revoked";

/** What `status.follow` calls: each change, then once, its end. */
/**
 * A seat's status as a device is given it (status.get, status.follow, status.list): with
 * `device_name`, the name of the device holding it, when that device is the asking user's own
 * (5.10, 6.2: another user's devices are not named).
 */
export type ShownStatus = SeatStatus & { device_name?: string };

/** What account.report keeps of one account (5.10): its device's, for the user's other devices. */
export interface ReportedAccount {
  account_ref: string;
  host: string;
  account_label: string;
  quota: Record<string, unknown>;
}

/** The most accounts one device reports (a guardrail). */
export const ACCOUNTS_PER_DEVICE = 32;

/** A name of another device as status.list gives it: a seat's status, or a source's. */
export type ListedStatus = ShownStatus | { line: string; seat: string; state: "unknown" };

export interface FollowListener {
  status(s: SeatStatus): void;
  end(reason: FollowEnd): void;
}

interface Follow {
  device: string;
  line: string;
  seat: string;
  listener: FollowListener;
}

/** What a device is told (5.10): the connection layer sends it, or keeps it while offline. */
export type DeviceEvent =
  | { event: "sync.changed"; line: string; version: number }
  | { event: "lines.changed"; lines: string[] };

/**
 * The relay's way into the control plane (decision 0009): a snapshot with its version, and
 * changes.
 */
export interface ControlView {
  /** The line as it is now, or null if there is no such line. */
  snapshot(line: string): LineSnapshot | null;
  /** The devices taking part in the line (a revoked one takes part in none). */
  devicesOf(line: string): string[];
  /** A device's user and whether it is revoked, or null if there is no such device. */
  deviceInfo(device: string): { user: string; revoked: boolean; name: string } | null;
  /** A user's stable identifier (`<provider>:<account>`), or null: who a person is (0042). */
  stableUser(user: string): string | null;
  /** The stable identifier of a line's owner, or null: no such line, or none recorded. */
  ownerOf(line: string): string | null;
  /** A line's collaborators, as the rules functions take them (6.1): whose names are whose. */
  parties(line: string): Parties;
  /** A line's version changed (rules, names, subscriptions, retention). */
  onChange(listener: (line: string, version: number) => void): () => void;
  /**
   * Names of a line were released (unregistered, the device left the line or was revoked):
   * what the relay holds for them goes, and their senders are told (5.10, `unregistered`).
   * Each with the device and holder number it had, so that what is cleared is the old holder's
   * only, never a later one's.
   */
  onReleased(listener: (line: string, released: ReleasedName[]) => void): () => void;
  /** A device was revoked: the relay drops its queue (5.10 "设备被吊销之后"). */
  onRevoked(listener: (device: string) => void): () => void;
  /**
   * A message is sent to seat `name` of `line`, registered by no device (5.10 "发给持有前缀下的
   * 新名字"): registered now for the device holding a prefix it falls under, as name.register
   * would (its checks, and that device's names under the prefix below its max_names). Null when
   * no prefix is held over it; the refusal's code otherwise (nothing registered). `takes`: whether
   * the holding device can take the message at all (unsupported_target when not, 0042).
   */
  registerHeld?(
    line: string,
    name: string,
    takes?: (device: string) => boolean,
  ): { holder: number } | { refused: string; message: string } | null;
  /**
   * A collaborator was removed from a line, or left it (5.10 collaborator.remove): what their
   * devices sent there and is still queued, not pushed, goes (no notice: they are the sender).
   */
  onCollaboratorRemoved(listener: (line: string, devices: string[]) => void): () => void;
  /** A line was removed (5.10 line.remove): whatever the relay still holds of it goes. */
  onLineRemoved(listener: (line: string, owner: string) => void): () => void;
}

/** A released name, as it was held. */
export interface ReleasedName {
  name: string;
  device: string;
  holder: number;
}

/**
 * The identity providers a deployment names users by (5.10 providers): whether one is known,
 * and recording the ids of those the rules or an invitation name, in the caller's transaction.
 */
export interface Providers {
  known(id: string): boolean;
  /** Records the providers of these user identifiers (`<provider>:<account>`) as used. */
  record(users: Iterable<string>): void;
}

export interface ControlPlaneOptions {
  db: DatabaseSync;
  /** Delivers an event to a device (the connection layer). */
  toDevice?: (device: string, event: DeviceEvent) => void;
  /** The largest reply frame (bytes): sync.pull pages to stay under it. Default LIMITS.frame. */
  frameLimit?: number;
  now?: () => number;
  /** Where a listener's or a delivery's failure is written (stderr by default). */
  log?: (line: string) => void;
  /** Whether a user is on the admission list now (5.1); everyone by default. */
  admits?: (user: string) => boolean;
  /**
   * The identity providers users are named by (5.10 providers: a public deployment's, their ids
   * recorded when first used). Without it, every provider id is taken and nothing is recorded.
   */
  providers?: Providers;
  /**
   * A deployment's own records of a device to revoke with it, in the revocation's transaction:
   * a LAN hub's confirm key (5.11). None by default.
   */
  revokingIn?: (device: string, by: string | null) => void;
}

/**
 * One part of a line's snapshot in a sync.pull page (5.10). A line that does not fit in one
 * page goes on in the next ones, in order, with the same line and version: `rules_version`,
 * `retention_days` and `rules` only in its first part; the device appends `names` and
 * `subscriptions`.
 */
export interface SnapshotPart {
  line: string;
  version: number;
  view?: "owner" | "collaborator";
  owner?: string;
  rules_version?: string;
  retention_days?: number;
  /** The line's name and description (0058), and who last changed them; in its first part only. */
  title?: string | null;
  about?: string | null;
  described?: LineDescribed | null;
  rules?: unknown;
  collaborators?: { user: string; name: string | null; prefix: string }[];
  /** The prefixes held on the line (name.hold), in the line's first part only. */
  holds?: PulledHold[];
  names: PulledName[];
  subscriptions: SubscriptionRecord[];
}

/**
 * A prefix held on a line as a device is given it (5.10 sync.pull `holds`): another user's
 * without its device, as names are. Kept apart from `names`: a device of a version before it
 * checks every name it is given and would refuse the snapshot.
 */
export interface PulledHold {
  prefix: string;
  kind: "seat";
  device: string | null;
  user: string;
}

/** A name as a device is given it (5.10 sync.pull): another user's without its device. */
export interface PulledName {
  kind: NameKind;
  name: string;
  device: string | null;
  holder: number;
  /** The stable identifier of the user it belongs to. */
  user: string;
}

/** Who last changed a line's name or description, and when (0058). */
export interface LineDescribed {
  /** The device's name; null for a collaborator, who is not told the owner's devices (6.2). */
  by: string | null;
  at: string;
}

/** A line's snapshot as one user sees it, before it is paged. */
interface PulledSnapshot {
  title: string | null;
  about: string | null;
  described: LineDescribed | null;
  line: string;
  version: number;
  retention_days: number;
  view: "owner" | "collaborator";
  owner: string;
  rules_version: string;
  rulesDoc: unknown;
  names: PulledName[];
  holds: PulledHold[];
  subscriptions: SubscriptionRecord[];
  collaborators: { user: string; name: string | null; prefix: string }[];
}

/** The columns of LINE_DESCRIPTIONS. */
interface DescribedRow {
  title: string | null;
  about: string | null;
  described_by: string | null;
  described_at: string | null;
}

/** Where a paged sync.pull goes on (the opaque `next`, decoded). */
interface PullCursor {
  /** The lines of this pull with the versions their snapshot was fixed at. */
  lines: [string, number][];
  /** Where the next page starts: the line, then the item in its names, then subscriptions. */
  at: [number, number];
}

/** Room left in a frame for the reply's own fields (id, ok, result, next). */
const PAGE_OVERHEAD = 1024;

/** The longest rules text the control plane takes (5.10, rules given to it; initial value). */
export const RULES_TEXT_MAX = RULES_TEXT_MAX_BYTES;

/**
 * A collaborator's view of the rules (6.2 协作者看到的规则): version (3, or 4 when the rules are and
 * the device reads it), the top-level limits, their own grants entry, and the open entries that name
 * them. Nothing else of the owner's.
 */
export function collaboratorView(
  text: string,
  user: string,
  versions: readonly number[] = RULES_VERSIONS,
): Record<string, unknown> {
  const doc = JSON.parse(text) as Record<string, unknown>;
  const people = peopleKept(doc, versions);
  const view: Record<string, unknown> = { version: people ? PERSON_VERSION : 3 };
  // The line's numbers only: no $comment or anything else of the owner's comes along.
  const limits = doc["limits"] as Record<string, unknown> | undefined;
  if (limits !== undefined && limits !== null && typeof limits === "object") {
    const numbers: Record<string, number> = {};
    for (const k of Object.keys(INITIAL_LIMITS)) {
      if (typeof limits[k] === "number") numbers[k] = limits[k] as number;
    }
    view["limits"] = numbers;
  }
  const theirs = (side: unknown) => (side as { user?: unknown } | undefined)?.user === user;
  view["grants"] = ((doc["grants"] as unknown[] | undefined) ?? []).filter(theirs);
  view["open"] = ((doc["open"] as { from?: unknown; to?: unknown }[] | undefined) ?? []).filter(
    (o) => theirs(o.from) || theirs(o.to),
  );
  return view;
}

/** stableIdOf, looked up once per user within one call. */
function memoStable(db: DatabaseSync): (userId: string) => string {
  const seen = new Map<string, string>();
  return (userId) => {
    let s = seen.get(userId);
    if (s === undefined) {
      s = stableIdOf(db, userId) ?? userId;
      seen.set(userId, s);
    }
    return s;
  };
}

/** How an invitation's code is kept: its SHA-256, base64url (the code itself never is). */
export function inviteCodeHash(code: string): string {
  return createHash("sha256").update(code).digest("base64url");
}

/** A new opaque rules version (5.10 sync.pull `rules_version`): changes only with the rules. */
export function newRulesVersion(): string {
  return randomBytes(16).toString("base64url");
}

/**
 * What of a reported account counts as a change (5.11 accounts.changed): all of it but when its
 * quota was read (`observed_at`), so a status line read again with the same numbers is not told.
 */
function reportKey(a: ReportedAccount): string {
  const { observed_at: _at, ...quota } = a.quota as Record<string, unknown>;
  return JSON.stringify({ ...a, quota });
}

export class ControlPlane implements ControlView {
  private readonly db: DatabaseSync;
  private readonly toDevice: (device: string, event: DeviceEvent) => void;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly frameLimit: number;
  private readonly admits: (user: string) => boolean;
  private readonly providers: Providers | null;
  private readonly revokingIn: (device: string, by: string | null) => void;
  private readonly changeListeners = new Set<(line: string, version: number) => void>();
  private readonly releaseListeners = new Set<(line: string, released: ReleasedName[]) => void>();
  private readonly revokeListeners = new Set<(device: string) => void>();
  private readonly removedListeners = new Set<(line: string, devices: string[]) => void>();
  private readonly lineRemovedListeners = new Set<(line: string, owner: string) => void>();
  /** The seats' statuses, by line and seat (5.10: in memory, not kept). */
  private readonly statuses = new Map<string, SeatStatus>();
  /** By device: the accounts it reported (account.report), in memory only. */
  private readonly accounts = new Map<string, Map<string, ReportedAccount>>();
  /** The follows, by line and seat (statusKey). */
  private readonly follows = new Map<string, Set<Follow>>();

  constructor(o: ControlPlaneOptions) {
    this.db = o.db;
    this.toDevice = o.toDevice ?? (() => {});
    this.now = o.now ?? Date.now;
    this.log = o.log ?? ((line) => process.stderr.write(`batolin-cloud: ${line}\n`));
    this.frameLimit = o.frameLimit ?? LIMITS.frame;
    this.admits = o.admits ?? (() => true);
    this.providers = o.providers ?? null;
    this.revokingIn = o.revokingIn ?? (() => {});
  }

  // ---- users and devices (as far as the control plane needs them) ----

  /** Records a user (idempotent). Authentication owns everything else about users. */
  addUser(id: string): void {
    this.db
      .prepare("INSERT INTO users (id, created) VALUES (?, ?) ON CONFLICT (id) DO NOTHING")
      .run(id, this.ts());
  }

  /**
   * Records a device of `user`; again for the same user changes nothing. A device recorded for
   * another user, or revoked, is refused (not_allowed): it is never moved or recorded again
   * (5.10). Whether to approve it is authentication's; this only does not hide the mismatch.
   */
  addDevice(d: { id: string; user: string; name: string }): void {
    this.inTransaction((ops) => ops.addDevice(d));
  }

  private addDeviceIn(d: { id: string; user: string; name: string }): () => void {
    const had = this.db.prepare("SELECT user, revoked_at FROM devices WHERE id = ?").get(d.id) as
      | { user: string; revoked_at: string | null }
      | undefined;
    if (had === undefined) {
      this.db
        .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)")
        .run(d.id, d.user, d.name, this.ts());
      return () => {};
    }
    if (had.user !== d.user) {
      throw new ControlError("not_allowed", "the device is recorded for another user");
    }
    if (had.revoked_at !== null) throw new ControlError("not_allowed", "the device is revoked");
    return () => {};
  }

  // ---- what a confirmed proposal does ----
  //
  // Each operation has an inner part that only works on the database inside the caller's
  // transaction and returns what to announce once it is committed (events to devices, the
  // relay, listeners), and a public method that runs it in a transaction of its own. A
  // confirmation runs its state change and the operation in one transaction (inTransaction).

  /**
   * `line.create`, confirmed (5.0, 5.10): a line named `name`, owned by `user`, with `rules` as
   * its first authoritative rules (4.15, and only keys that tighten). The name is unique in
   * the deployment; `default` is every device's own and cannot be created here.
   */
  createLine(user: string, line: { name: string; rules: string }): void {
    this.inTransaction((ops) => ops.createLine(user, line));
  }

  /**
   * `device.lines`, confirmed (5.10): the lines the device takes part in become `lines`. Each
   * must be one its user owns (collaborators come with 6.1). On a line it leaves, its names are
   * unregistered (5.0): their subscriptions go, and the relay is told.
   */
  setDeviceLines(device: string, lines: string[]): void {
    this.inTransaction((ops) => ops.setDeviceLines(device, lines));
  }

  /**
   * `device.lines.leave` (5.10, decision record 0035): the caller's device stops taking part in
   * `line`, on its connection alone, with no proposal: it can only narrow (a stolen device key
   * makes the device leave, no more). As setDeviceLines confirmed: its names, prefixes and
   * subscriptions there go, lines.changed is told, and a device.lines proposal waiting on the
   * list before fails on lines_changed. Not taking part in it is no error (a retry).
   */
  deviceLinesLeave(c: Caller, p: Record<string, unknown>): void {
    const line = p["line"];
    if (!isName(line)) throw new ControlError("bad_request", "line must be a line name");
    this.inTransaction((ops) => {
      const now = this.linesOf(c.device);
      if (!now.includes(line)) return;
      ops.setDeviceLines(
        c.device,
        now.filter((l) => l !== line),
      );
    });
  }

  /**
   * `device.revoke`, confirmed (5.10 "设备被吊销之后"): the device's names on every line are
   * unregistered and free for others (the holder number counts on), and it takes part in no
   * line. Refusing it afterwards (renewal, a new registration) is authentication's.
   */
  revokeDevice(device: string): void {
    this.inTransaction((ops) => ops.revokeDevice(device));
  }

  /**
   * Runs `fn` in one transaction (BEGIN IMMEDIATE) with the confirmed proposals' operations at
   * hand, for a caller whose own writes must commit or roll back with them (a proposal's state
   * change). What the operations announce is announced only after the commit; a throw rolls
   * everything back and announces nothing.
   */
  inTransaction<T>(fn: (ops: ConfirmedOps) => T): T {
    const after: (() => void)[] = [];
    const ops: ConfirmedOps = {
      addDevice: (d) => after.push(this.addDeviceIn(d)),
      createLine: (user, line) => after.push(this.createLineIn(user, line)),
      changeRules: (user, p) => after.push(this.changeRulesIn(user, p)),
      createInvite: (user, p, proposalId) => this.createInviteIn(user, p, proposalId),
      revokeInvite: (user, p) => this.revokeInviteIn(user, p),
      acceptInvite: (user, p) => after.push(this.acceptInviteIn(user, p)),
      openBetween: (p) => after.push(this.openBetweenIn(p)),
      removeCollaborator: (user, p) => {
        const { removed, announce } = this.removeCollaboratorIn(user, p);
        after.push(announce);
        return removed;
      },
      removeLine: (user, p) => {
        const { removed, announce } = this.removeLineIn(user, p);
        after.push(announce);
        return removed;
      },
      setDeviceLines: (device, lines) => after.push(this.setDeviceLinesIn(device, lines)),
      revokeDevice: (device, by) => after.push(this.revokeDeviceIn(device, by ?? null)),
      attempt: (fn) => {
        const mark = after.length;
        this.db.exec("SAVEPOINT attempt");
        try {
          const out = fn();
          this.db.exec("RELEASE attempt");
          return out;
        } catch (err) {
          // SQLite rolls back the whole transaction itself on some errors (SQLITE_FULL, IOERR):
          // there is no savepoint left then, and the original error is the one to throw.
          if (this.db.isTransaction) {
            this.db.exec("ROLLBACK TO attempt");
            this.db.exec("RELEASE attempt");
          }
          after.length = mark;
          throw err;
        }
      },
    };
    const out = this.tx(() => fn(ops));
    for (const announce of after) announce();
    return out;
  }

  private createLineIn(user: string, line: { name: string; rules: string }): () => void {
    // Checked again here, in the confirmation's transaction: a device it binds may have been
    // revoked since the proposal was made (5.10 line.create).
    checkNewLine(this.db, line, user);
    const ts = this.ts();
    if (this.db.prepare("SELECT 1 FROM users WHERE id = ?").get(user) === undefined) {
      throw new ControlError("not_found", `no user ${user}`);
    }
    const taken = this.db.prepare("SELECT 1 FROM lines WHERE name = ?").get(line.name);
    // In use: whose is not said (5.10).
    if (taken !== undefined) throw new ControlError("line_taken", "the line name is in use");
    // A name used before goes on from the removed line's version (decision 0047); on a hub restored
    // from a backup, any line from where the restore put it (0052).
    const before = this.db
      .prepare(
        `SELECT max(version) AS version FROM (
           SELECT version FROM removed_lines WHERE line = ?
           UNION ALL SELECT version FROM versions_floor)`,
      )
      .get(line.name) as { version: number | null };
    this.db
      .prepare(
        "INSERT INTO lines (name, owner, version, rules_version, created) VALUES (?, ?, ?, ?, ?)",
      )
      .run(line.name, user, Number(before.version ?? 0) + 1, newRulesVersion(), ts);
    this.db
      .prepare("INSERT INTO line_rules (line, text, adopted) VALUES (?, ?, ?)")
      .run(line.name, line.rules, ts);
    return () => {};
  }

  /**
   * `line.rules`, confirmed (5.10), in the confirmation's transaction: the rules still at `base`
   * (rules_changed otherwise), the confirming user still the owner and the bound devices still
   * the owner's, not revoked (not_allowed otherwise). Then the new rules, a new rules_version and
   * line version; the names the new rules no longer let their holders keep are unregistered
   * (namesLost), and the dynamic subscriptions they no longer allow are removed.
   */
  private changeRulesIn(
    user: string,
    p: { line: string; base: string; rules: string },
  ): () => void {
    const l = this.db
      .prepare("SELECT owner, rules_version FROM lines WHERE name = ?")
      .get(p.line) as { owner: string; rules_version: string } | undefined;
    if (l === undefined) throw new ControlError("not_allowed", `there is no line ${p.line}`);
    if (l.rules_version !== p.base) {
      throw new ControlError(
        "rules_changed",
        `the rules of ${p.line} changed since this was based on them`,
      );
    }
    if (l.owner !== user) {
      throw new ControlError("not_allowed", `the confirming user does not own the line ${p.line}`);
    }
    let rules: Rules;
    try {
      rules = checkCloudRules(this.db, p.rules, p.line, l.owner);
    } catch (err) {
      // The text was taken when proposed: what fails now is what changed since, the collaborator
      // list (someone accepted or left) or the bound devices (5.10: not_allowed).
      if (err instanceof ControlError && err.code === "bad_request") {
        throw new ControlError("not_allowed", err.message);
      }
      throw err;
    }
    // The providers the rules name are bound from now on (5.10 providers).
    this.providers?.record([
      ...rules.grants.map((g) => g.user),
      ...rules.open.flatMap((o) => [o.from.user, o.to.user].filter((u) => u !== null)),
    ]);
    this.db
      .prepare("UPDATE line_rules SET text = ?, adopted = ? WHERE line = ?")
      .run(p.rules, this.ts(), p.line);
    this.db
      .prepare("UPDATE lines SET rules_version = ? WHERE name = ?")
      .run(newRulesVersion(), p.line);
    const held = this.db
      .prepare("SELECT name, kind, device FROM names WHERE line = ? ORDER BY name")
      .all(p.line) as { name: string; kind: NameKind; device: string }[];
    const released = namesLost(rules, held).map((n) => this.release(p.line, n.name));
    // Prefixes the new rules no longer let their holders keep (5.10 name.hold): an owner's the
    // names no longer cover, one over a name bound to another device, one over the star's hub.
    this.releaseHoldsLost(p.line, rules);
    // Dynamic subscriptions the new rules no longer allow go, as on a device (4.4); a
    // collaborator's by their grants entry.
    const parties = partiesOf(this.db, p.line);
    const subs = this.db
      .prepare("SELECT seat, pattern FROM subscriptions WHERE line = ?")
      .all(p.line) as { seat: string; pattern: string }[];
    const drop = this.db.prepare(
      "DELETE FROM subscriptions WHERE line = ? AND seat = ? AND pattern = ?",
    );
    for (const s of subs) {
      if (!maySubscribeByRules(rules, s.seat, s.pattern, parties).ok) {
        drop.run(p.line, s.seat, s.pattern);
      }
    }
    const version = this.bump(p.line);
    return () => this.changed(p.line, version, released);
  }

  /** The line's owner is `user` still, or not_allowed. */
  private ownerOnly(user: string, line: string): void {
    const l = this.db.prepare("SELECT owner FROM lines WHERE name = ?").get(line) as
      | { owner: string }
      | undefined;
    if (l === undefined || l.owner !== user) {
      throw new ControlError("not_allowed", `only the owner of ${line} does this`);
    }
  }

  /**
   * `invite.create`, in the confirmation's transaction (5.10): the owner still, the prefix still
   * not overlapping (name_taken otherwise); an open invitation, its code at least 128 random bits
   * kept by its hash only and given back once.
   */
  private createInviteIn(
    user: string,
    p: { line: string; prefix: string; bind: string | null; expires_in: number },
    proposalId: string,
  ): string {
    this.ownerOnly(user, p.line);
    const now = this.now();
    const clash = prefixClash(this.db, p.line, p.prefix, this.rulesOf(p.line).rules, now);
    if (clash !== null) throw new ControlError("name_taken", `the prefix ${p.prefix}: ${clash}`);
    if (p.bind !== null) {
      // Bound to a provider not configured, it could never be accepted, and once recorded as
      // used it would keep the cloud from starting (5.10 providers).
      const id = p.bind.slice(0, p.bind.indexOf(":"));
      if (this.providers !== null && !this.providers.known(id)) {
        throw new ControlError("bad_request", `the bound user's provider ${id} is not configured`);
      }
      this.providers?.record([p.bind]);
    }
    const code = randomBytes(16).toString("base64url");
    this.db
      .prepare(
        `INSERT INTO invites (id, code_hash, line, inviter, prefix, bind, proposal_id, created, expires, state)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')`,
      )
      .run(
        randomBytes(12).toString("base64url"),
        inviteCodeHash(code),
        p.line,
        user,
        p.prefix,
        p.bind,
        proposalId,
        now,
        now + p.expires_in * 1000,
      );
    return code;
  }

  /** `invite.revoke` (5.10): an open invitation revoked; any other left as it is. */
  private revokeInviteIn(user: string, p: { line: string; invite_id: string }): void {
    this.ownerOnly(user, p.line);
    this.db
      .prepare("UPDATE invites SET state = 'revoked' WHERE id = ? AND line = ? AND state = 'open'")
      .run(p.invite_id, p.line);
  }

  /**
   * `invite.accept`, in the confirmation's transaction (5.10): the invitation open and not
   * expired (invite_invalid); bound to this user if bound (a boundary); the user neither owner
   * nor collaborator already (not_allowed); the prefix still not overlapping (name_taken). Then
   * it is used, the user a collaborator, the line's version on.
   */
  private acceptInviteIn(user: string, p: { line: string; invite_id: string }): () => void {
    const now = this.now();
    const inv = this.db
      .prepare("SELECT line, prefix, bind, expires, state FROM invites WHERE id = ?")
      .get(p.invite_id) as
      | { line: string; prefix: string; bind: string | null; expires: number; state: string }
      | undefined;
    const lineOwner = this.db.prepare("SELECT owner FROM lines WHERE name = ?").get(p.line) as {
      owner: string;
    };
    if (
      inv === undefined ||
      inv.line !== p.line ||
      inv.state !== "open" ||
      inv.expires <= now ||
      // A suspended owner's invitations are not accepted meanwhile (6.1).
      !this.admits(lineOwner.owner)
    ) {
      throw new ControlError("invite_invalid", "the invitation is not valid");
    }
    if (inv.bind !== null && inv.bind !== stableIdOf(this.db, user)) {
      throw new ControlError("not_allowed", "the invitation is for another account");
    }
    if (lineOwner.owner === user || collaboratorOn(this.db, p.line, user) !== null) {
      throw new ControlError("not_allowed", "you take part in this line already");
    }
    const clash = prefixClash(
      this.db,
      p.line,
      inv.prefix,
      this.rulesOf(p.line).rules,
      now,
      p.invite_id,
    );
    if (clash !== null) throw new ControlError("name_taken", `the prefix ${inv.prefix}: ${clash}`);
    this.db.prepare("UPDATE invites SET state = 'used' WHERE id = ?").run(p.invite_id);
    this.db
      .prepare("INSERT INTO collaborators (line, user_id, prefix, added) VALUES (?, ?, ?, ?)")
      .run(p.line, user, inv.prefix, this.ts());
    const version = this.bump(p.line);
    return () => this.changed(p.line, version, []);
  }

  private openBetweenIn(p: OpenedBetween): () => void {
    const r = this.db.prepare("SELECT text FROM line_rules WHERE line = ?").get(p.line) as {
      text: string;
    };
    const them = collaboratorsOf(this.db, p.line).find((c) => c.user === p.user);
    if (them === undefined) {
      throw new ControlError("not_found", `${p.user} is not a collaborator of ${p.line}`);
    }
    const next = withOpening(r.text, them, p);
    try {
      checkRulesAgainstList(this.db, next, p.line);
    } catch (err) {
      if (!(err instanceof ControlError)) throw err;
      throw new ControlError("rules_changed", `the rules have no place for it now: ${err.message}`);
    }
    this.db
      .prepare("UPDATE line_rules SET text = ?, adopted = ? WHERE line = ?")
      .run(next, this.ts(), p.line);
    this.db
      .prepare("UPDATE lines SET rules_version = ? WHERE name = ?")
      .run(newRulesVersion(), p.line);
    const version = this.bump(p.line);
    return () => this.changed(p.line, version, []);
  }

  /**
   * `collaborator.remove`, in the confirmation's transaction (5.10): the confirming user the
   * owner or the one leaving (not_allowed), then still a collaborator (not_found). Off the list;
   * their devices leave the line as with device.lines (names released, lines.changed); the rules'
   * grants and open entries for them go, the rules rewritten and checked whole against the list
   * without them (internal if that fails: nothing changes, and it is logged loudly). The line's
   * version always moves. Their inbound channels: none yet (5.7 is not built).
   */
  private removeCollaboratorIn(
    user: string,
    p: { line: string; user: string },
  ): { removed: RemovedCollaborator; announce: () => void } {
    const l = this.db.prepare("SELECT owner FROM lines WHERE name = ?").get(p.line) as
      | { owner: string }
      | undefined;
    const target = userOfStableId(this.db, p.user)?.userId ?? null;
    if (l === undefined || (l.owner !== user && target !== user)) {
      throw new ControlError("not_allowed", "only the owner removes a collaborator");
    }
    if (target === null || collaboratorOn(this.db, p.line, target) === null) {
      throw new ControlError("not_found", `${p.user} is not a collaborator of ${p.line}`);
    }
    this.db.prepare("DELETE FROM collaborators WHERE line = ? AND user_id = ?").run(p.line, target);
    // The rules without their entries, checked whole against the list without them.
    const text = (
      this.db.prepare("SELECT text FROM line_rules WHERE line = ?").get(p.line) as { text: string }
    ).text;
    const doc = JSON.parse(text) as Record<string, unknown>;
    const theirs = (side: unknown) => (side as { user?: unknown } | undefined)?.user === p.user;
    let rewritten = false;
    if (Array.isArray(doc["grants"])) {
      const kept = (doc["grants"] as unknown[]).filter((g) => !theirs(g));
      rewritten ||= kept.length !== (doc["grants"] as unknown[]).length;
      doc["grants"] = kept;
    }
    if (Array.isArray(doc["open"])) {
      const kept = (doc["open"] as { from?: unknown; to?: unknown }[]).filter(
        (o) => !theirs(o.from) && !theirs(o.to),
      );
      rewritten ||= kept.length !== (doc["open"] as unknown[]).length;
      doc["open"] = kept;
    }
    if (rewritten) {
      const next = `${JSON.stringify(doc, null, 2)}\n`;
      try {
        // 4.15 and the checks on the list only: removing entries only narrows, and a revoked device
        // left in `devices` is a state the rules may be in (5.10).
        checkRulesAgainstList(this.db, next, p.line);
      } catch (err) {
        this.log(
          `INTERNAL: removing ${p.user} from ${p.line}: the rewritten rules do not pass: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        throw new ControlError("internal", "the rules could not be rewritten without them");
      }
      this.db
        .prepare("UPDATE line_rules SET text = ?, adopted = ? WHERE line = ?")
        .run(next, this.ts(), p.line);
      this.db
        .prepare("UPDATE lines SET rules_version = ? WHERE name = ?")
        .run(newRulesVersion(), p.line);
    }
    // Their devices leave the line, as with device.lines.
    const devices = (
      this.db
        .prepare(
          `SELECT dl.device FROM device_lines dl JOIN devices d ON d.id = dl.device
           WHERE dl.line = ? AND d.user = ? ORDER BY dl.device`,
        )
        .all(p.line, target) as { device: string }[]
    ).map((r) => r.device);
    const released: ReleasedName[] = [];
    const leave = this.db.prepare("DELETE FROM device_lines WHERE device = ? AND line = ?");
    for (const device of devices) {
      leave.run(device, p.line);
      released.push(...this.releaseNames(p.line, device));
      // Its prefixes go with its names (5.10 name.hold); the line's version is bumped below.
      this.releaseHolds(p.line, device);
    }
    const version = this.bump(p.line);
    const after = devices.map((device) => ({ device, lines: this.linesOf(device) }));
    // What the relay drops is what any of their devices sent, not only those on the line now.
    const allTheirs = (
      this.db.prepare("SELECT id FROM devices WHERE user = ? ORDER BY id").all(target) as {
        id: string;
      }[]
    ).map((r) => r.id);
    const announce = () => {
      this.changed(p.line, version, released);
      for (const a of after) {
        this.endFollowsOf(a.device, a.lines, "not_joined");
        this.deliver(a.device, { event: "lines.changed", lines: a.lines });
      }
      for (const listener of [...this.removedListeners]) {
        try {
          listener(p.line, allTheirs);
        } catch (err) {
          this.log(`a collaborator-removed listener failed: ${String(err)}`);
        }
      }
    };
    return { removed: { version, owner: l.owner, user: target, devices }, announce };
  }

  /**
   * `line.remove`, in the confirmation's transaction (5.10, decision 0047): the confirming user
   * still the owner, who takes part still as shown. Every row of the line goes
   * but its names' last holder numbers (name_holders) and its last version (removed_lines): a
   * line made later under the name goes on from both.
   */
  private removeLineIn(
    user: string,
    p: { line: string; shown: ShownOfLine },
  ): { removed: RemovedLine; announce: () => void } {
    this.ownerOnly(user, p.line);
    const devices = this.db
      .prepare(
        `SELECT dl.device, d.user FROM device_lines dl JOIN devices d ON d.id = dl.device
         WHERE dl.line = ? ORDER BY dl.device`,
      )
      .all(p.line) as { device: string; user: string }[];
    const collaborators = collaboratorsOf(this.db, p.line);
    const counted = (who: string, n: number) => `${n} ${who}`;
    const same = (now: string[], shown: string[]) =>
      new Set(shown).size === now.length && now.every((x) => shown.includes(x));
    if (
      !same(
        devices.filter((d) => d.user === user).map((d) => d.device),
        p.shown.devices,
      ) ||
      !same(
        collaborators.map((c) =>
          counted(c.user, devices.filter((d) => d.user === c.userId).length),
        ),
        p.shown.collaborators.map((c) => counted(c.user, c.devices)),
      )
    ) {
      throw new ControlError(
        "lines_changed",
        `who takes part in ${p.line} changed since the proposal was made: submit it again`,
      );
    }
    const released = devices.flatMap((d) => this.releaseNames(p.line, d.device));
    const version = this.bump(p.line);
    this.db
      .prepare(
        `INSERT INTO removed_lines (line, version, removed) VALUES (?, ?, ?)
         ON CONFLICT (line) DO UPDATE SET version = excluded.version, removed = excluded.removed`,
      )
      .run(p.line, version, this.ts());
    // Named one by one, the line itself last (foreign keys).
    for (const table of [
      "subscriptions",
      "names",
      "name_holds",
      "device_lines",
      "invites",
      "collaborators",
      "line_rules",
    ]) {
      this.db.prepare(`DELETE FROM ${table} WHERE line = ?`).run(p.line);
    }
    this.db.prepare("DELETE FROM lines WHERE name = ?").run(p.line);
    const after = devices.map(({ device }) => ({ device, lines: this.linesOf(device) }));
    return {
      removed: {
        version,
        owner: user,
        collaborators: collaborators.map((c) => c.userId),
        devices: devices.map((d) => ({ device: d.device, user: d.user })),
      },
      announce: () => {
        this.changed(p.line, version, released);
        for (const a of after) {
          this.endFollowsOf(a.device, a.lines, "not_joined");
          this.deliver(a.device, { event: "lines.changed", lines: a.lines });
        }
        for (const listener of [...this.lineRemovedListeners]) {
          this.guard(`a line-removed listener (${p.line})`, () => listener(p.line, user));
        }
      },
    };
  }

  private setDeviceLinesIn(device: string, lines: string[]): () => void {
    const wanted = [...new Set(lines)];
    const released: { line: string; names: ReleasedName[]; version: number }[] = [];
    const d = this.device(device);
    // A revoked device takes part in nothing again (its pending proposals are void, 5.10).
    if (d.revoked) throw new ControlError("not_allowed", `the device ${d.name} is revoked`);
    for (const line of wanted) {
      const owner = this.db.prepare("SELECT owner FROM lines WHERE name = ?").get(line) as
        | { owner: string }
        | undefined;
      if (
        owner === undefined ||
        (owner.owner !== d.user && collaboratorOn(this.db, line, d.user) === null)
      ) {
        throw new ControlError(
          "not_allowed",
          `the device's user is neither the owner nor a collaborator of the line ${line}`,
        );
      }
    }
    const before = this.linesOf(device);
    const left = before.filter((l) => !wanted.includes(l));
    this.db.prepare("DELETE FROM device_lines WHERE device = ?").run(device);
    const put = this.db.prepare("INSERT INTO device_lines (device, line) VALUES (?, ?)");
    for (const line of wanted) put.run(device, line);
    for (const line of left) {
      const names = this.releaseNames(line, device);
      // Its prefixes go with its names (5.10 name.hold); either changes the line.
      const holds = this.releaseHolds(line, device);
      if (names.length > 0 || holds > 0) released.push({ line, names, version: this.bump(line) });
    }
    const after = this.linesOf(device);
    return () => {
      for (const r of released) this.changed(r.line, r.version, r.names);
      this.endFollowsOf(device, after, "not_joined");
      // Told when they changed (5.10), not on every confirmation.
      if (after.join("\n") !== before.join("\n")) {
        this.deliver(device, { event: "lines.changed", lines: after });
      }
    };
  }

  private revokeDeviceIn(device: string, by: string | null = null): () => void {
    const released: { line: string; names: ReleasedName[]; version: number }[] = [];
    this.device(device);
    // Every line it holds a name or a prefix on, whether or not it still takes part in it.
    const held = this.db
      .prepare(
        `SELECT line FROM names WHERE device = ?1 UNION SELECT line FROM name_holds WHERE device = ?1
         ORDER BY line`,
      )
      .all(device) as { line: string }[];
    for (const { line } of held) {
      const names = this.releaseNames(line, device);
      this.releaseHolds(line, device);
      released.push({ line, names, version: this.bump(line) });
    }
    this.db.prepare("DELETE FROM device_lines WHERE device = ?").run(device);
    // Revoked once: a second revocation keeps the first time.
    this.db
      .prepare("UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .run(this.ts(), device);
    // In this same transaction: what the deployment keeps of the device goes with it, or none of
    // the revocation happens.
    this.revokingIn(device, by);
    return () => {
      for (const r of released) this.changed(r.line, r.version, r.names);
      this.endFollowsOf(device, [], "revoked");
      // Its accounts' quotas go with it (account.list never gives a revoked device's either); its
      // user's other devices are told (5.11 accounts.changed).
      if (this.accounts.delete(device)) {
        const owner = this.db.prepare("SELECT user FROM devices WHERE id = ?").get(device) as
          | { user: string }
          | undefined;
        if (owner !== undefined) this.accountsChanged(owner.user, device);
      }
      for (const l of [...this.revokeListeners]) {
        this.guard(`a revoked listener (${device})`, () => l(device));
      }
    };
  }

  /**
   * The relay found the device gone past its grace period (5.5): every seat it holds is
   * `unknown` from now, and their followers are told. Nothing else follows from it.
   */
  deviceLost(device: string): void {
    const seats = this.read(
      () =>
        this.db
          .prepare(
            "SELECT line, name FROM names WHERE device = ? AND kind = 'seat' ORDER BY line, name",
          )
          .all(device) as { line: string; name: string }[],
    );
    const since = this.ts();
    for (const { line, name } of seats) {
      // Whose it is does not change with its device gone: its name and description stay (0057).
      const described = describedIn({ ...this.statusOf(line, name) });
      this.setStatus({ ...unknownStatus(line, name, since), ...described, lost: true });
    }
  }

  // ---- the control channel's names (5.10 name.register, name.unregister) ----

  /**
   * `name.register`: the name becomes the caller device's in the line, with the next holder
   * number. Already the caller's: its holder number, unchanged (a retry after a lost reply
   * does not retire the running instance). Another device's: name_taken, naming that device
   * only to the same user (5.0).
   */
  nameRegister(c: Caller, p: { line: string; kind: NameKind; name: string }): { holder: number } {
    if (p.kind !== "seat" && p.kind !== "source") {
      throw new ControlError("bad_request", "kind must be seat or source");
    }
    if (!isName(p.name)) throw new ControlError("bad_request", "name must be a name");
    let result: { holder: number; version: number | null } = { holder: 0, version: null };
    this.tx(() => {
      const rules = this.joinedRules(c, p.line);
      // Whose the name is goes first (5.10, 6.2), before name_taken and before the path of a
      // name this device holds already: a collaborator's device registers only in its prefix,
      // and no other device there. Refused without a reason: a collaborator must not learn the
      // owner's names by registering.
      const parties = partiesOf(this.db, p.line);
      const nameOf = partyOf(p.name, parties);
      // The device's user: the owner (null), or a collaborator of the line now. Anyone else (a
      // collaborator removed while still connected, a race with a removal) registers nothing,
      // whatever keeps their devices off the line elsewhere.
      const owner = (
        this.db.prepare("SELECT owner FROM lines WHERE name = ?").get(p.line) as { owner: string }
      ).owner;
      const collaborator = collaboratorOn(this.db, p.line, c.user);
      const deviceOf = collaborator?.user ?? null;
      if ((c.user !== owner && collaborator === null) || nameOf !== deviceOf) {
        throw new ControlError("not_allowed", `${p.name} cannot be registered from this device`);
      }
      registrable(rules, c.device, p, parties);
      // A seat name under another device's prefix is that device's to register (name.hold).
      // A binding of the rules' devices wins over a hold: registrable has let it through.
      if (p.kind === "seat" && boundDevice(rules, p.name) !== c.device) {
        const hold = this.holdOf(p.line, p.name);
        if (hold !== null && hold.device !== c.device) throw this.taken(c, hold.device, p.name);
      }
      const held = this.db
        .prepare("SELECT kind, device, holder FROM names WHERE line = ? AND name = ?")
        .get(p.line, p.name) as { kind: NameKind; device: string; holder: number } | undefined;
      if (held !== undefined) {
        if (held.device === c.device && held.kind === p.kind) {
          result = { holder: held.holder, version: null };
          return;
        }
        throw this.taken(c, held.device, p.name);
      }
      const last = this.db
        .prepare("SELECT last FROM name_holders WHERE line = ? AND name = ?")
        .get(p.line, p.name) as { last: number } | undefined;
      const holder = (last?.last ?? 0) + 1;
      this.db
        .prepare(
          `INSERT INTO name_holders (line, name, last) VALUES (?, ?, ?)
           ON CONFLICT (line, name) DO UPDATE SET last = excluded.last`,
        )
        .run(p.line, p.name, holder);
      this.db
        .prepare(
          "INSERT INTO names (line, name, kind, device, holder, registered) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(p.line, p.name, p.kind, c.device, holder, this.ts());
      result = { holder, version: this.bump(p.line) };
    });
    if (result.version !== null) this.changed(p.line, result.version, []);
    return { holder: result.holder };
  }

  /**
   * `name.hold` (5.10, 4.8 wildcard seats, decision 0031): the caller's device holds the seat
   * name prefix `prefix` on `line`, with at most `max_names` of its names under it; held already
   * by it, max_names is updated. name_taken when another device holds an overlapping prefix (one
   * starts the other) or has a name under it (with `device` for the same user's); not_allowed
   * when the rules' names are written and none covers the whole prefix, the prefix matches the
   * star's hub, or it is not in the caller's range (a collaborator's prefix, or the owner's
   * outside every collaborator's).
   */
  nameHold(c: Caller, p: { line: string; prefix: string; max_names: number }): void {
    if (!isName(p.prefix) || p.prefix.length < HOLD_PREFIX_MIN) {
      throw new ControlError(
        "bad_request",
        `prefix must be a name of at least ${HOLD_PREFIX_MIN} characters`,
      );
    }
    const max = p.max_names;
    if (typeof max !== "number" || !Number.isSafeInteger(max) || max < 1 || max > HOLD_MAX_NAMES) {
      throw new ControlError(
        "bad_request",
        `max_names must be an integer from 1 to ${HOLD_MAX_NAMES}`,
      );
    }
    let version: number | null = null;
    this.tx(() => {
      const rules = this.joinedRules(c, p.line);
      const collaborator = this.inRange(c, p.line, p.prefix);
      // The owner's prefix is judged by the rules' names; a collaborator's by their grants, as
      // name.register judges their names (registrable).
      if (
        !collaborator &&
        rules.names !== null &&
        !rules.names.some((e) => "prefix" in e && p.prefix.startsWith(e.prefix))
      ) {
        throw new ControlError(
          "not_allowed",
          `the rules of ${p.line} do not allow every name under ${p.prefix}`,
        );
      }
      if (rules.star !== null && rules.star.hub.startsWith(p.prefix)) {
        throw new ControlError("not_allowed", `${p.prefix} would match the hub ${rules.star.hub}`);
      }
      // A name the rules' devices bind to another device under it: that device's, not the hold's.
      if (
        rules.devices.some(
          (d) =>
            d.device !== c.device && d.match.some((e) => entriesOverlap({ prefix: p.prefix }, e)),
        )
      ) {
        throw new ControlError(
          "not_allowed",
          `the rules of ${p.line} bind a name under ${p.prefix} to another device`,
        );
      }
      const holds = this.db
        .prepare("SELECT prefix, device, max_names FROM name_holds WHERE line = ?")
        .all(p.line) as { prefix: string; device: string; max_names: number }[];
      for (const h of holds) {
        const overlaps = h.prefix.startsWith(p.prefix) || p.prefix.startsWith(h.prefix);
        if (overlaps && h.device !== c.device) throw this.taken(c, h.device, p.prefix);
      }
      const other = this.db
        .prepare(
          `SELECT device FROM names WHERE line = ? AND device != ? AND substr(name, 1, ?) = ?
             AND length(name) > ? LIMIT 1`,
        )
        .get(p.line, c.device, p.prefix.length, p.prefix, p.prefix.length) as
        | { device: string }
        | undefined;
      if (other !== undefined) throw this.taken(c, other.device, p.prefix);
      const mine = holds.find((h) => h.prefix === p.prefix && h.device === c.device);
      if (mine !== undefined && Number(mine.max_names) === max) return;
      // A guardrail on what a device makes every device of the line pull (5.10).
      if (
        mine === undefined &&
        holds.filter((h) => h.device === c.device).length >= HOLDS_PER_DEVICE
      ) {
        throw new ControlError(
          "limit_reached",
          `a device holds at most ${HOLDS_PER_DEVICE} prefixes on a line`,
        );
      }
      this.db
        .prepare(
          `INSERT INTO name_holds (line, prefix, device, max_names, held_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (line, prefix) DO UPDATE SET max_names = excluded.max_names`,
        )
        .run(p.line, p.prefix, c.device, max, this.ts());
      version = this.bump(p.line);
    });
    if (version !== null) this.changed(p.line, version, []);
  }

  /**
   * `line.describe` (5.10, decision 0058): the name and description of `line`, changed by a device of
   * its owner that takes part in it, without a proposal: it gives nobody any right. Nothing given,
   * or the same again, changes nothing. The line's devices are told as of any change of it.
   */
  lineDescribe(
    c: Caller,
    p: { line: string; title?: unknown; about?: unknown },
  ): { title: string | null; about: string | null } & { by: string | null; at: string | null } {
    let version: number | null = null;
    const now = this.tx(() => {
      this.joinedRules(c, p.line);
      const read = () =>
        this.db
          .prepare(
            "SELECT owner, title, about, described_by, described_at FROM lines WHERE name = ?",
          )
          .get(p.line) as unknown as { owner: string } & DescribedRow;
      const was = read();
      if (was.owner !== c.user) {
        throw new ControlError(
          "not_allowed",
          `only the owner of ${p.line} changes its name and description`,
        );
      }
      const next = { title: was.title, about: was.about };
      for (const what of ["title", "about"] as const) {
        const v = p[what];
        if (v === undefined) continue;
        if (v !== null && typeof v !== "string") {
          throw new ControlError("bad_request", `${what} must be a string or null`);
        }
        const problem = v === null ? null : describeProblem(what, v);
        if (problem !== null) throw new ControlError("bad_request", problem);
        next[what] = v;
      }
      if (next.title === was.title && next.about === was.about) return was;
      this.db
        .prepare(
          `UPDATE lines SET title = ?, about = ?, described_at = ?,
             described_by = (SELECT name FROM devices WHERE id = ?) WHERE name = ?`,
        )
        .run(next.title, next.about, this.ts(), c.device, p.line);
      version = this.bump(p.line);
      return read();
    });
    if (version !== null) this.changed(p.line, version, []);
    return { title: now.title, about: now.about, by: now.described_by, at: now.described_at };
  }

  /** `name.unhold`: the caller's device lets its prefix go; the names under it stay. */
  nameUnhold(c: Caller, p: { line: string; prefix: string }): void {
    if (!isName(p.prefix)) throw new ControlError("bad_request", "prefix must be a name");
    let version: number | null = null;
    this.tx(() => {
      this.joinedRules(c, p.line);
      const gone = this.db
        .prepare("DELETE FROM name_holds WHERE line = ? AND prefix = ? AND device = ?")
        .run(p.line, p.prefix, c.device);
      if (Number(gone.changes) === 1) version = this.bump(p.line);
    });
    if (version !== null) this.changed(p.line, version, []);
  }

  /**
   * A prefix in the caller's range on `line` (6.1, 6.2), as name.register's checks go by name,
   * here by overlap: a collaborator's device holds only within its prefix; the owner's outside
   * every collaborator's. Anyone else (not the owner, not a collaborator now) holds nothing.
   */
  private inRange(c: Caller, line: string, prefix: string): boolean {
    const owner = (
      this.db.prepare("SELECT owner FROM lines WHERE name = ?").get(line) as { owner: string }
    ).owner;
    const collaborator = collaboratorOn(this.db, line, c.user);
    const parties = partiesOf(this.db, line);
    const refuse = () =>
      new ControlError("not_allowed", `${prefix} cannot be held from this device`);
    if (collaborator !== null) {
      if (partyOf(prefix, parties) !== collaborator.user) throw refuse();
      return true;
    }
    if (c.user !== owner) throw refuse();
    if (
      parties.collaborators.some((k) => k.prefix.startsWith(prefix) || prefix.startsWith(k.prefix))
    ) {
      throw refuse();
    }
    // Nor over a collaborator's prefix still to come (an open invitation, 6.1).
    const invites = this.db
      .prepare("SELECT prefix FROM invites WHERE line = ? AND state = 'open' AND expires > ?")
      .all(line, this.now()) as { prefix: string }[];
    if (invites.some((x) => x.prefix.startsWith(prefix) || prefix.startsWith(x.prefix))) {
      throw refuse();
    }
    return false;
  }

  /**
   * `name.unregister`: only the caller device's own name (not_owner otherwise). Its
   * subscriptions go with it, and the relay is told (5.0).
   */
  nameUnregister(c: Caller, p: { line: string; kind: NameKind; name: string }): void {
    if (p.kind !== "seat" && p.kind !== "source") {
      throw new ControlError("bad_request", "kind must be seat or source");
    }
    if (!isName(p.name)) throw new ControlError("bad_request", "name must be a name");
    let version = 0;
    const gone: ReleasedName[] = [];
    this.tx(() => {
      this.joinedRules(c, p.line);
      const held = this.db
        .prepare("SELECT kind, device FROM names WHERE line = ? AND name = ?")
        .get(p.line, p.name) as { kind: NameKind; device: string } | undefined;
      if (held === undefined || held.device !== c.device || held.kind !== p.kind) {
        throw new ControlError("not_owner", `${p.name} is not this device's ${p.kind}`);
      }
      gone.push(this.release(p.line, p.name));
      version = this.bump(p.line);
    });
    this.changed(p.line, version, gone);
  }

  // ---- the control channel's subscriptions (5.10 sub.add, sub.remove) ----

  /**
   * `sub.add`: as the local protocol's (4.4, 4.14), for a seat of the caller's device in the
   * line (not_owner otherwise: the device is the unit of trust, 8.1). Doing it again gives the
   * same result; a new `fallback` replaces the old.
   */
  subAdd(
    c: Caller,
    p: { line: string; seat: string; subject: string; fallback?: boolean },
  ): { seat: string; subject: string; fallback: boolean; static: boolean } {
    const fallback = p.fallback ?? false;
    if (typeof p.subject !== "string")
      throw new ControlError("bad_request", "subject must be a string");
    if (typeof fallback !== "boolean") {
      throw new ControlError("bad_request", "fallback must be a boolean");
    }
    let version: number | null = null;
    let isStatic = false;
    this.tx(() => {
      const rules = this.joinedRules(c, p.line);
      this.ownSeat(c, p.line, p.seat);
      // A collaborator's seat by their grants entry, an owner's by the owner's keys (4.15, 6.2).
      const parties = partiesOf(this.db, p.line);
      const verdict = maySubscribeByRules(rules, p.seat, p.subject, parties);
      if (!verdict.ok) throw new ControlError(verdict.code, verdict.reason);
      // Another user's seat's state only if this user sees that seat (6.2): not told whether it
      // exists. A name in this user's own range is theirs, registered or not.
      const sys = parseSubject(p.subject);
      if (sys.ok && sys.value.kind === "sys_seat") {
        // By the name's range, registered or not: one may follow a seat before it is there.
        if (!this.seesName(c.user, p.line, sys.value.seat)) {
          throw new ControlError("not_allowed", `${p.subject} is not one this seat may follow`);
        }
      }
      // A static subscription (4.15): the same is reported as static, another fallback refused.
      const fixed = staticOf(rules, p.seat, p.subject, parties);
      if (fixed !== null) {
        if (fixed.fallback !== fallback) {
          throw new ControlError(
            "not_allowed",
            `${p.subject} is a static subscription of ${p.seat} with fallback ${fixed.fallback}; the rules change it`,
          );
        }
        isStatic = true;
        return;
      }
      const had = this.db
        .prepare("SELECT fallback FROM subscriptions WHERE line = ? AND seat = ? AND pattern = ?")
        .get(p.line, p.seat, p.subject) as { fallback: number } | undefined;
      if (had !== undefined && (had.fallback === 1) === fallback) return;
      this.db
        .prepare(
          `INSERT INTO subscriptions (line, seat, pattern, fallback, created) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (line, seat, pattern) DO UPDATE SET fallback = excluded.fallback`,
        )
        .run(p.line, p.seat, p.subject, fallback ? 1 : 0, this.ts());
      version = this.bump(p.line);
    });
    if (version !== null) this.changed(p.line, version, []);
    return { seat: p.seat, subject: p.subject, fallback, static: isStatic };
  }

  /** `sub.remove`: the seat (the caller device's) no longer subscribes; none to remove is fine. */
  subRemove(c: Caller, p: { line: string; seat: string; subject: string }): null {
    if (typeof p.subject !== "string")
      throw new ControlError("bad_request", "subject must be a string");
    let version: number | null = null;
    this.tx(() => {
      const rules = this.joinedRules(c, p.line);
      this.ownSeat(c, p.line, p.seat);
      if (staticOf(rules, p.seat, p.subject, partiesOf(this.db, p.line)) !== null) {
        throw new ControlError(
          "not_allowed",
          `${p.subject} is a static subscription of ${p.seat}; the rules remove it`,
        );
      }
      const gone = this.db
        .prepare("DELETE FROM subscriptions WHERE line = ? AND seat = ? AND pattern = ?")
        .run(p.line, p.seat, p.subject);
      if (Number(gone.changes) > 0) version = this.bump(p.line);
    });
    if (version !== null) this.changed(p.line, version, []);
    return null;
  }

  // ---- the control channel's status (5.10 status.report, status.get, status.follow) ----

  /** `status.report`: the status of a seat of the caller's device (not_owner otherwise). */
  statusReport(c: Caller, p: Record<string, unknown>): null {
    const line = p["line"];
    const seat = p["seat"];
    if (typeof line !== "string") throw new ControlError("bad_request", "line must be a name");
    if (typeof seat !== "string") throw new ControlError("bad_request", "seat must be a name");
    // The fields are checked before who owns the seat, on purpose: bad_request tells nothing of
    // whose a seat is.
    const status = reportedStatus(line, seat, p);
    this.read(() => {
      this.joinedRules(c, line);
      this.ownSeat(c, line, seat);
      // An instance of an earlier holder (a report arriving late) cannot speak for this one.
      if (status.instance !== null) {
        const held = this.db
          .prepare("SELECT holder FROM names WHERE line = ? AND name = ?")
          .get(line, seat) as { holder: number };
        if (Number(status.instance.split(".")[0]) !== Number(held.holder)) {
          throw new ControlError(
            "bad_request",
            `instance ${status.instance} is not of the seat's current holder ${held.holder}`,
          );
        }
      }
    });
    this.setStatus(status);
    return null;
  }

  /**
   * `status.get`: the status of a seat the caller's user sees (not_found otherwise: no such
   * seat, or another user's, 5.10 and 6.2). `unknown` when nothing has been reported.
   */
  statusGet(c: Caller, p: { line: string; seat: string }): ShownStatus {
    this.read(() => this.visibleSeat(c, p.line, p.seat));
    return this.shown(c, this.statusOf(p.line, p.seat));
  }

  /**
   * `status.list`: every name of other devices on `line` the caller's user sees, as sync.pull's
   * names (6.2): a seat's status as status.get gives it (`unknown` when nothing has been reported,
   * or its holder is gone), a source's only its name and `unknown` (status.report is a seat's).
   * Read only, from what is kept here; not_joined when the caller's device does not take part.
   */
  statusList(c: Caller, p: { line: string }): ListedStatus[] {
    return this.read(() => {
      this.joinedRules(c, p.line);
      const names = this.visibleSnapshot(c, p.line).names;
      // Another user's names have no device here (null): none of them is the caller's device.
      return names
        .filter((n) => n.device !== c.device)
        .map(
          (n): ListedStatus =>
            n.kind === "seat"
              ? this.shown(c, this.statusOf(p.line, n.name))
              : { line: p.line, seat: n.name, state: "unknown" },
        );
    });
  }

  /**
   * `s` as `c` is given it (5.10): to `c`'s user's own devices with the holding device's name,
   * whole; to anyone else (a collaborator, or a seat with no holder now) only what is named here,
   * the question as `{kind, since}`: not the device's name, the attach command, the account, or
   * the seat's name and description (0057). A boundary: what a status gets later is not given to
   * them until it is named here.
   */
  private shown(c: Caller, s: SeatStatus): ShownStatus {
    const holder = this.db
      .prepare(
        `SELECT d.user AS user, d.name AS name FROM names n JOIN devices d ON d.id = n.device
         WHERE n.line = ? AND n.name = ? AND n.kind = 'seat'`,
      )
      .get(s.line, s.seat) as { user: string; name: string } | undefined;
    if (holder !== undefined && holder.user === c.user) return { ...s, device_name: holder.name };
    return {
      line: s.line,
      seat: s.seat,
      state: s.state,
      since: s.since,
      instance: s.instance,
      waiting_for: s.waiting_for,
      capabilities: s.capabilities,
      ...(s.lost === true ? { lost: true } : {}),
      ...(s.signals === undefined ? {} : { signals: signalsForCollaborator(s.signals) }),
      ...(s.closed === undefined ? {} : { closed: closedForOthers(s.closed) }),
    };
  }

  // ---- the accounts' quotas (5.10 account.report, account.list; 0033) ----

  /**
   * `account.report`: one account of the caller's device and its quota, kept in memory (as
   * statuses: a restart forgets them until reported again). At most ACCOUNTS_PER_DEVICE accounts
   * per device (limit_reached past it).
   */
  accountReport(c: Caller, p: Record<string, unknown>): null {
    const host = p["host"];
    if (typeof host !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(host)) {
      throw new ControlError("bad_request", "host must be a host kind");
    }
    const account: ReportedAccount = {
      account_ref: accountRef(p["account_ref"]),
      host,
      account_label: accountLabel(p["account_label"]),
      quota: reportedQuota(p["quota"]),
    };
    const mine = this.accounts.get(c.device) ?? new Map<string, ReportedAccount>();
    if (!mine.has(account.account_ref) && mine.size >= ACCOUNTS_PER_DEVICE) {
      throw new ControlError(
        "limit_reached",
        `a device reports at most ${ACCOUNTS_PER_DEVICE} accounts`,
      );
    }
    const before = mine.get(account.account_ref);
    mine.set(account.account_ref, account);
    this.accounts.set(c.device, mine);
    // Its user's other devices are told when it is new or changed (5.11 accounts.changed).
    if (before === undefined || reportKey(before) !== reportKey(account)) {
      this.accountsChanged(c.user, c.device);
    }
    return null;
  }

  private readonly accountsListeners = new Set<(user: string, device: string) => void>();

  /**
   * Called when what a device of `user` reported of its accounts changes: reported anew or
   * changed, forgotten at its sync.ready, its device revoked (5.11 accounts.changed). Returns what
   * removes it.
   */
  onAccountsChanged(listener: (user: string, device: string) => void): () => void {
    this.accountsListeners.add(listener);
    return () => this.accountsListeners.delete(listener);
  }

  private accountsChanged(user: string, device: string): void {
    for (const l of [...this.accountsListeners]) {
      try {
        l(user, device);
      } catch {
        // A listener's failure is not the control plane's.
      }
    }
  }

  /**
   * The device's connection is ready (5.10 sync.ready): what it reported of its accounts before is
   * forgotten, it reports each again now (an account taken out is no longer listed, nor holds
   * one of its ACCOUNTS_PER_DEVICE).
   */
  accountsReady(c: Caller): void {
    if (this.accounts.delete(c.device)) this.accountsChanged(c.user, c.device);
  }

  /**
   * `account.list`: the accounts the caller's user's other devices reported, each with its
   * device's name; never another user's (a collaborator's accounts are not here), nor a revoked
   * device's.
   */
  accountList(c: Caller): (ReportedAccount & { device_name: string })[] {
    const devices = this.db
      .prepare("SELECT id, name FROM devices WHERE user = ? AND id != ? AND revoked_at IS NULL")
      .all(c.user, c.device) as { id: string; name: string }[];
    return devices.flatMap((d) =>
      [...(this.accounts.get(d.id)?.values() ?? [])].map((a) => ({ ...a, device_name: d.name })),
    );
  }

  /**
   * `status.follow`: as status.get, then each change to `listener`. It ends when the seat is
   * released (its status goes `unknown` first) or the caller's device leaves the line. The
   * buffer and `lost` (4.14) are the connection layer's.
   */
  statusFollow(
    c: Caller,
    p: { line: string; seat: string },
    listener: FollowListener,
  ): { status: ShownStatus; close(): void } {
    this.read(() => this.visibleSeat(c, p.line, p.seat));
    const first = this.shown(c, this.statusOf(p.line, p.seat));
    // Each status as this follower is given it (shown), and only when that changed: a change of
    // what it is not given alone (a collaborator, the question's text) is not sent, nor told.
    let last = JSON.stringify(first);
    const own: FollowListener = {
      status: (s) => {
        const given = this.shown(c, s);
        const said = JSON.stringify(given);
        if (said === last) return;
        last = said;
        listener.status(given);
      },
      end: (reason) => listener.end(reason),
    };
    const f: Follow = { device: c.device, line: p.line, seat: p.seat, listener: own };
    const key = statusKey(p.line, p.seat);
    this.follows.set(key, (this.follows.get(key) ?? new Set()).add(f));
    return { status: first, close: () => this.unfollow(f) };
  }

  // ---- sync.pull (5.10) ----

  /**
   * `sync.pull`: a full snapshot of each line (`lines`, or all the device takes part in), with
   * what this user sees of it: the rules, and of names and subscriptions only those of the
   * user's own devices (6.2: another user's are shown only when the owner opens them, not in
   * step 3). Paged under the frame limit; `next` fixes the versions, and a version that changes
   * between pages is snapshot_changed (the device pulls again from the start).
   */
  syncPull(
    c: Caller,
    p: { lines?: string[]; next?: string } = {},
  ): { snapshots: SnapshotPart[]; next?: string } {
    // One read transaction: the versions checked are the ones the page is read at.
    return this.read(() => this.pullNow(c, p));
  }

  private pullNow(
    c: Caller,
    p: { lines?: string[]; next?: string },
  ): { snapshots: SnapshotPart[]; next?: string } {
    let cursor: PullCursor;
    if (p.next !== undefined) {
      cursor = decodeCursor(p.next);
      for (const [line, version] of cursor.lines) {
        this.joinedRules(c, line);
        if (this.versionOf(line) !== version) {
          throw new ControlError("snapshot_changed", `${line} changed while it was paged`);
        }
      }
    } else {
      const lines = p.lines === undefined ? this.linesOf(c.device) : [...new Set(p.lines)];
      for (const line of lines) this.joinedRules(c, line);
      cursor = { lines: lines.map((l) => [l, this.versionOf(l)]), at: [0, 0] };
    }
    const budget = this.frameLimit - PAGE_OVERHEAD;
    const out: SnapshotPart[] = [];
    let size = 2;
    let [li, item] = cursor.at;
    for (; li < cursor.lines.length; li++, item = 0) {
      const [line] = cursor.lines[li] as [string, number];
      const full = this.visibleSnapshot(c, line);
      // Names, then the prefixes held, then subscriptions: each paged item by item (5.10).
      type Item =
        | { names: PulledName }
        | { holds: PulledHold }
        | { subscriptions: SubscriptionRecord };
      const items: Item[] = [
        ...full.names.map((n) => ({ names: n })),
        ...full.holds.map((h) => ({ holds: h })),
        ...full.subscriptions.map((s) => ({ subscriptions: s })),
      ];
      const part: SnapshotPart = {
        line,
        version: full.version,
        ...(item === 0
          ? {
              view: full.view,
              owner: full.owner,
              rules_version: full.rules_version,
              retention_days: full.retention_days,
              title: full.title,
              about: full.about,
              described: full.described,
              rules: full.rulesDoc,
              collaborators: full.collaborators,
            }
          : {}),
        names: [],
        holds: [],
        subscriptions: [],
      };
      size += byteSize(part) + 1;
      // Not even the part's head fits after what is in this page: the next page starts here.
      if (size > budget && out.length > 0) {
        return { snapshots: out, next: encodeCursor({ lines: cursor.lines, at: [li, item] }) };
      }
      out.push(part);
      for (; item < items.length; item++) {
        const it = items[item] as Item;
        const add =
          byteSize("names" in it ? it.names : "holds" in it ? it.holds : it.subscriptions) + 1;
        if (size + add > budget) {
          return { snapshots: out, next: encodeCursor({ lines: cursor.lines, at: [li, item] }) };
        }
        size += add;
        if ("names" in it) part.names.push(it.names);
        else if ("holds" in it) (part.holds as PulledHold[]).push(it.holds);
        else part.subscriptions.push(it.subscriptions);
      }
    }
    return { snapshots: out };
  }

  // ---- ControlView (decision 0009) ----

  snapshot(line: string): LineSnapshot | null {
    return this.read(() => this.snapshotNow(line));
  }

  /** The snapshot, read inside the caller's transaction. */
  private snapshotNow(line: string): LineSnapshot | null {
    const l = this.db
      .prepare("SELECT version, retention_days FROM lines WHERE name = ?")
      .get(line) as { version: number; retention_days: number } | undefined;
    if (l === undefined) return null;
    const names = (
      this.db
        .prepare("SELECT kind, name, device, holder FROM names WHERE line = ? ORDER BY name")
        .all(line) as { kind: NameKind; name: string; device: string; holder: number }[]
    ).map((r) => ({ kind: r.kind, name: r.name, device: r.device, holder: Number(r.holder) }));
    const rules = this.rulesOf(line);
    // The rules' static subscriptions, then sub.add's (one the rules also have is theirs, 4.15).
    const statics: SubscriptionRecord[] = rules.rules.subscriptions.map((s) => ({
      seat: s.seat,
      subject: s.subject,
      fallback: s.fallback,
      static: true,
    }));
    const dynamic = (
      this.db
        .prepare(
          "SELECT seat, pattern, fallback FROM subscriptions WHERE line = ? ORDER BY seat, pattern",
        )
        .all(line) as { seat: string; pattern: string; fallback: number }[]
    )
      .filter((r) => staticOf(rules.rules, r.seat, r.pattern, partiesOf(this.db, line)) === null)
      .map((r) => ({
        seat: r.seat,
        subject: r.pattern,
        fallback: r.fallback === 1,
        static: false,
      }));
    const subscriptions = [...statics, ...dynamic].sort((a, b) =>
      a.seat === b.seat ? cmp(a.subject, b.subject) : cmp(a.seat, b.seat),
    );
    return {
      line,
      version: Number(l.version),
      retention_days: Number(l.retention_days),
      ...rules,
      names,
      subscriptions,
    };
  }

  devicesOf(line: string): string[] {
    return (
      this.db
        .prepare("SELECT device FROM device_lines WHERE line = ? ORDER BY device")
        .all(line) as { device: string }[]
    ).map((r) => r.device);
  }

  parties(line: string): Parties {
    return partiesOf(this.db, line);
  }

  ownerOf(line: string): string | null {
    const l = this.db.prepare("SELECT owner FROM lines WHERE name = ?").get(line) as
      | { owner: string }
      | undefined;
    return l === undefined ? null : stableIdOf(this.db, l.owner);
  }

  deviceInfo(device: string): { user: string; revoked: boolean; name: string } | null {
    const d = this.db
      .prepare("SELECT user, revoked_at, name FROM devices WHERE id = ?")
      .get(device) as { user: string; revoked_at: string | null; name: string } | undefined;
    return d === undefined ? null : { user: d.user, revoked: d.revoked_at !== null, name: d.name };
  }

  onChange(listener: (line: string, version: number) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  onReleased(listener: (line: string, released: ReleasedName[]) => void): () => void {
    this.releaseListeners.add(listener);
    return () => this.releaseListeners.delete(listener);
  }

  onRevoked(listener: (device: string) => void): () => void {
    this.revokeListeners.add(listener);
    return () => this.revokeListeners.delete(listener);
  }

  onCollaboratorRemoved(listener: (line: string, devices: string[]) => void): () => void {
    this.removedListeners.add(listener);
    return () => this.removedListeners.delete(listener);
  }

  onLineRemoved(listener: (line: string, owner: string) => void): () => void {
    this.lineRemovedListeners.add(listener);
    return () => this.lineRemovedListeners.delete(listener);
  }

  // ---- helpers ----

  /** A user's stable identifier (`<provider>:<account>`, user_ids), or null: hello's `user`. */
  stableUser(user: string): string | null {
    return stableIdOf(this.db, user);
  }

  /** A connection of `device` accepted at `at` (Unix ms): device.list's last_seen (5.10). */
  deviceSeen(device: string, at: number): void {
    this.db.prepare("UPDATE devices SET last_seen = ? WHERE id = ?").run(at, device);
  }

  /** `user`'s devices, revoked ones too, by name: device.list (5.10), `self` the asking one. */
  devicesOfUser(user: string, self: string): DeviceListed[] {
    return (
      this.db
        .prepare(
          "SELECT id, name, last_seen, revoked_at FROM devices WHERE user = ? ORDER BY name, id",
        )
        .all(user) as {
        id: string;
        name: string;
        last_seen: number | null;
        revoked_at: string | null;
      }[]
    ).map((d) => ({
      device: d.id,
      name: d.name,
      check_code: checkCode(d.id),
      self: d.id === self,
      last_seen: d.last_seen,
      revoked: d.revoked_at !== null,
    }));
  }

  /** The lines the device takes part in. */
  linesOf(device: string): string[] {
    return (
      this.db
        .prepare("SELECT line FROM device_lines WHERE device = ? ORDER BY line")
        .all(device) as { line: string }[]
    ).map((r) => r.line);
  }

  /** The line's version now. */
  private versionOf(line: string): number {
    const r = this.db.prepare("SELECT version FROM lines WHERE name = ?").get(line) as
      | { version: number }
      | undefined;
    return r === undefined ? -1 : Number(r.version);
  }

  /**
   * The line as `c`'s user sees it (5.8, 6.2): the rules (as written), and of names and
   * subscriptions only those of this user's devices.
   */
  /**
   * The line as the caller's user sees it (5.10 sync.pull, 6.2): their own names, with their
   * devices; another user's names, their device null: every one for the owner, for a
   * collaborator only where an `open` entry with them on one side matches it on the other; each
   * name with its user. The owner's devices get
   * the full rules (version 3 when there are collaborators) and the whole collaborator list; a
   * collaborator's get their view of the rules and their own entry of the list (a boundary: cut
   * here).
   */
  private visibleSnapshot(c: Caller, line: string): PulledSnapshot {
    const full = this.snapshotNow(line) as LineSnapshot;
    const l = this.db
      .prepare(
        "SELECT owner, rules_version, title, about, described_by, described_at FROM lines WHERE name = ?",
      )
      .get(line) as unknown as { owner: string; rules_version: string } & DescribedRow;
    const stable = memoStable(this.db);
    const owner = stable(l.owner);
    const me = stable(c.user);
    const isOwner = c.user === l.owner;
    const all = collaboratorsOf(this.db, line);
    const opened = this.seer(c.user, l.owner, full.rules, stable);
    const userOfDevice = this.db.prepare("SELECT user FROM devices WHERE id = ?");
    const names: PulledName[] = [];
    for (const n of full.names) {
      const user = stable((userOfDevice.get(n.device) as { user: string }).user);
      if (!opened(n.name, user)) continue;
      names.push({ ...n, device: user === me ? n.device : null, user });
    }
    const mine = new Set(names.filter((n) => n.user === me).map((n) => n.name));
    // The prefixes held, by the same rules of what is seen (the prefix stands for its names).
    const holds: PulledHold[] = [];
    const rows = this.db
      .prepare(
        "SELECT h.prefix, h.device, d.user FROM name_holds h JOIN devices d ON d.id = h.device WHERE h.line = ? ORDER BY h.prefix",
      )
      .all(line) as { prefix: string; device: string; user: string }[];
    for (const h of rows) {
      const user = stable(h.user);
      if (!opened(h.prefix, user)) continue;
      holds.push({ prefix: h.prefix, kind: "seat", device: user === me ? h.device : null, user });
    }
    return {
      line,
      version: full.version,
      retention_days: full.retention_days,
      title: l.title,
      about: l.about,
      described:
        l.described_at === null
          ? null
          : { by: isOwner ? l.described_by : null, at: l.described_at },
      view: isOwner ? "owner" : "collaborator",
      owner,
      rules_version: l.rules_version,
      rulesDoc: isOwner
        ? rulesFor(full.rules_text, {
            owner: true,
            versions: c.rulesVersions ?? [1],
            shared: all.length > 0,
          })
        : collaboratorView(full.rules_text, me, c.rulesVersions ?? [1]),
      names,
      holds,
      // Only the subscriptions of this user's own seats.
      subscriptions: full.subscriptions.filter((s) => mine.has(s.seat)),
      collaborators: all
        .filter((k) => isOwner || k.userId === c.user)
        .map((k) => ({ user: k.user, name: k.name, prefix: k.prefix })),
    };
  }

  /**
   * Which names `user` sees on a line whose owner is `owner` (6.2), as a test of a name and the
   * stable identifier of its user: the owner every one (the line is theirs to open); anyone
   * their own, and another user's where an `open` entry with them on one side matches that
   * name on the other (the owner's side is the one without a user).
   */
  private seer(
    user: string,
    owner: string,
    rules: Rules,
    stable: (userId: string) => string = memoStable(this.db),
  ): (name: string, nameUser: string) => boolean {
    if (user === owner) return () => true;
    const me = stable(user);
    const ownerId = stable(owner);
    const sideOf = (s: OpenSide) => s.user ?? ownerId;
    return (name, nameUser) =>
      nameUser === me ||
      rules.open.some(
        (o) =>
          (sideOf(o.from) === me && sideOf(o.to) === nameUser && nameMatches(o.to.match, name)) ||
          (sideOf(o.to) === me && sideOf(o.from) === nameUser && nameMatches(o.from.match, name)),
      );
  }

  /**
   * Whether `user` sees the name `name` of `line` (6.2), registered or not: by whose range it is
   * in (a collaborator's prefix, else the owner's), as registration keeps them.
   */
  private seesName(user: string, line: string, name: string): boolean {
    const owner = (
      this.db.prepare("SELECT owner FROM lines WHERE name = ?").get(line) as { owner: string }
    ).owner;
    const rules = this.rulesOf(line).rules;
    const stable = memoStable(this.db);
    const whose = partyOf(name, partiesOf(this.db, line)) ?? stable(owner);
    return this.seer(user, owner, rules, stable)(name, whose);
  }

  /**
   * Whether `user` sees the seat `seat` of `line` now: in their view and registered. Both looked
   * at every time, in that order, so that how long it takes does not tell one from the other.
   */
  private seesSeat(user: string, line: string, seat: string): boolean {
    const seen = this.seesName(user, line, seat);
    const registered =
      this.db
        .prepare("SELECT 1 FROM names WHERE line = ? AND name = ? AND kind = 'seat'")
        .get(line, seat) !== undefined;
    return seen && registered;
  }

  /**
   * The seat as the caller's user sees it: not_joined, or not_found when it is not seen (not
   * registered, or another user's not opened to them: told apart from nothing, 6.2).
   */
  private visibleSeat(c: Caller, line: string, seat: string): void {
    this.joinedRules(c, line);
    if (!isName(seat)) throw new ControlError("bad_request", "seat must be a name");
    if (!this.seesSeat(c.user, line, seat)) {
      throw new ControlError("not_found", `no seat ${seat} in ${line}`);
    }
  }

  /**
   * Follows of `line`'s seats whose followers no longer see them (the rules changed, 6.2): ended
   * as a released seat's are, an unknown status first, so that it looks as if it were gone.
   */
  private endUnseenFollows(line: string): void {
    // A line that was removed has no rules to look in: nobody sees anything on it.
    const there = this.versionOf(line) !== -1;
    for (const set of [...this.follows.values()]) {
      for (const f of [...set]) {
        if (f.line !== line) continue;
        const user = this.deviceInfo(f.device)?.user;
        if (there && user !== undefined && this.seesSeat(user, line, f.seat)) continue;
        const gone = unknownStatus(line, f.seat, this.ts());
        this.guard(`a status follow (${line} ${f.seat})`, () => f.listener.status(gone));
        this.endFollow(f, "released");
      }
    }
  }

  private statusOf(line: string, seat: string): SeatStatus {
    return this.statuses.get(statusKey(line, seat)) ?? unknownStatus(line, seat, null);
  }

  /** Records a status; when it changed, its followers are told. */
  private setStatus(s: SeatStatus): void {
    const key = statusKey(s.line, s.seat);
    const had = this.statuses.get(key);
    if (had !== undefined && JSON.stringify(had) === JSON.stringify(s)) return;
    this.statuses.set(key, s);
    for (const f of this.followsOf(s.line, s.seat)) {
      this.guard(`a status follow (${s.line} ${s.seat})`, () => f.listener.status(s));
    }
  }

  /** Ends the device's follows on lines it no longer takes part in. */
  private endFollowsOf(device: string, lines: string[], reason: FollowEnd): void {
    for (const set of [...this.follows.values()]) {
      for (const f of [...set]) {
        if (f.device === device && !lines.includes(f.line)) this.endFollow(f, reason);
      }
    }
  }

  /** The follows of a seat, as they are now. */
  private followsOf(line: string, seat: string): Follow[] {
    return [...(this.follows.get(statusKey(line, seat)) ?? [])];
  }

  private unfollow(f: Follow): void {
    const key = statusKey(f.line, f.seat);
    const set = this.follows.get(key);
    if (set === undefined) return;
    set.delete(f);
    if (set.size === 0) this.follows.delete(key);
  }

  private endFollow(f: Follow, reason: FollowEnd): void {
    this.unfollow(f);
    this.guard(`a status follow (${f.line} ${f.seat})`, () => f.listener.end(reason));
  }

  /** The seat must be the caller device's in the line: not_owner otherwise. */
  private ownSeat(c: Caller, line: string, seat: string): void {
    if (!isName(seat)) throw new ControlError("bad_request", "seat must be a name");
    const held = this.db
      .prepare("SELECT 1 FROM names WHERE line = ? AND name = ? AND kind = 'seat' AND device = ?")
      .get(line, seat, c.device);
    if (held === undefined)
      throw new ControlError("not_owner", `${seat} is not this device's seat`);
  }

  private device(id: string): { user: string; name: string; revoked: boolean } {
    const d = this.db.prepare("SELECT user, name, revoked_at FROM devices WHERE id = ?").get(id) as
      | { user: string; name: string; revoked_at: string | null }
      | undefined;
    if (d === undefined) throw new ControlError("not_found", `no device ${id}`);
    return { user: d.user, name: d.name, revoked: d.revoked_at !== null };
  }

  /** The line's rules, if the caller's device takes part in it (not_joined otherwise, 5.10). */
  private joinedRules(c: Caller, line: string): Rules {
    if (!isName(line)) throw new ControlError("bad_request", "line must be a name");
    const joined = this.db
      .prepare("SELECT 1 FROM device_lines WHERE device = ? AND line = ?")
      .get(c.device, line);
    // Not taking part, or no such line: the same answer (whether it exists is not told).
    if (joined === undefined) throw new ControlError("not_joined", `not taking part in ${line}`);
    return this.rulesOf(line).rules;
  }

  private rulesOf(line: string): { rules: Rules; rules_text: string } {
    const r = this.db.prepare("SELECT text FROM line_rules WHERE line = ?").get(line) as {
      text: string;
    };
    const v = validateRules(r.text, line, `${line}.json`);
    // Validated when adopted; a version of this code that reads them otherwise is a bug.
    if (v.rules === null)
      throw new ControlError("internal", `the rules of ${line} do not validate`);
    return { rules: v.rules, rules_text: r.text };
  }

  /** name_taken: the holding device is named only to the same user (5.0). */
  private taken(c: Caller, holding: string, name: string): ControlError {
    const d = this.device(holding);
    return d.user === c.user
      ? new ControlError("name_taken", `${name} belongs to the device ${d.name}`, {
          device: d.name,
        })
      : new ControlError("name_taken", `${name} is taken`);
  }

  /** Unregisters one name and its subscriptions (inside a transaction); returns it as held. */
  private release(line: string, name: string): ReleasedName {
    const held = this.db
      .prepare("DELETE FROM names WHERE line = ? AND name = ? RETURNING device, holder")
      .get(line, name) as { device: string; holder: number };
    this.db.prepare("DELETE FROM subscriptions WHERE line = ? AND seat = ?").run(line, name);
    return { name, device: held.device, holder: Number(held.holder) };
  }

  /** ControlView.registerHeld: a name under a held prefix, registered for its holder. */
  registerHeld(
    line: string,
    name: string,
    takes?: (device: string) => boolean,
  ): { holder: number } | { refused: string; message: string } | null {
    if (!isName(name)) return null;
    let result: { holder: number } | { refused: string; message: string } | null = null;
    let version: number | null = null;
    this.tx(() => {
      const hold = this.holdOf(line, name);
      if (hold === null) return;
      if (this.db.prepare("SELECT 1 FROM names WHERE line = ? AND name = ?").get(line, name)) {
        return;
      }
      const refuse = (message: string) => {
        result = { refused: "not_allowed", message };
      };
      // The holder still takes part in the line, not revoked (a revocation lets its holds go).
      const holding = this.deviceInfo(hold.device);
      const takesPart = this.db
        .prepare("SELECT 1 FROM device_lines WHERE device = ? AND line = ?")
        .get(hold.device, line);
      if (holding === null || holding.revoked || takesPart === undefined) {
        refuse(`no device may take ${name} now`);
        return;
      }
      // Whose the name is (6.1): the holder's user's range, as name.register has it.
      const parties = partiesOf(this.db, line);
      const owner = (
        this.db.prepare("SELECT owner FROM lines WHERE name = ?").get(line) as { owner: string }
      ).owner;
      const party = collaboratorOn(this.db, line, holding.user)?.user ?? null;
      if ((holding.user !== owner && party === null) || partyOf(name, parties) !== party) {
        refuse(`${name} is not the holder's to take`);
        return;
      }
      const rules = this.rulesOf(line).rules;
      if (rules.star !== null && rules.star.hub === name) {
        refuse(`${name} is the hub of ${line}`);
        return;
      }
      const under = this.db
        .prepare(
          `SELECT count(*) AS n FROM names WHERE line = ? AND device = ? AND kind = 'seat'
             AND substr(name, 1, ?) = ? AND length(name) > ?`,
        )
        .get(line, hold.device, hold.prefix.length, hold.prefix, hold.prefix.length) as {
        n: number;
      };
      if (takes?.(hold.device) === false) {
        result = {
          refused: "unsupported_target",
          message: `the batolin on the device of ${name} does not take this message yet`,
        };
        return;
      }
      if (Number(under.n) >= Number(hold.max_names)) {
        result = {
          refused: "limit_reached",
          message: `the wildcard seat ${hold.prefix} has all the names it may have`,
        };
        return;
      }
      try {
        registrable(rules, hold.device, { line, kind: "seat", name }, parties);
      } catch (err) {
        if (!(err instanceof ControlError)) throw err;
        result = { refused: err.code, message: err.message };
        return;
      }
      const last = this.db
        .prepare("SELECT last FROM name_holders WHERE line = ? AND name = ?")
        .get(line, name) as { last: number } | undefined;
      const holder = (last?.last ?? 0) + 1;
      this.db
        .prepare(
          `INSERT INTO name_holders (line, name, last) VALUES (?, ?, ?)
           ON CONFLICT (line, name) DO UPDATE SET last = excluded.last`,
        )
        .run(line, name, holder);
      this.db
        .prepare(
          "INSERT INTO names (line, name, kind, device, holder, registered) VALUES (?, ?, 'seat', ?, ?, ?)",
        )
        .run(line, name, hold.device, holder, this.ts());
      version = this.bump(line);
      result = { holder };
    });
    if (version !== null) this.changed(line, version, []);
    return result;
  }

  /** The hold a seat name falls under on `line` (its prefix and at least one more), or null. */
  private holdOf(
    line: string,
    name: string,
  ): { prefix: string; device: string; max_names: number } | null {
    return (
      (this.db
        .prepare(
          // A hold whose device no longer takes part in the line counts for nothing (in depth:
          // leaving the line, a revocation and a collaborator's removal let it go).
          `SELECT h.prefix, h.device, h.max_names FROM name_holds h
           JOIN device_lines dl ON dl.device = h.device AND dl.line = h.line
           WHERE h.line = ? AND substr(?, 1, length(h.prefix)) = h.prefix
             AND length(?) > length(h.prefix)`,
        )
        .get(line, name, name) as
        | { prefix: string; device: string; max_names: number }
        | undefined) ?? null
    );
  }

  /** The prefixes `rules` no longer allow on `line` go (inside the rules' transaction). */
  private releaseHoldsLost(line: string, rules: Rules): void {
    const owner = (
      this.db.prepare("SELECT owner FROM lines WHERE name = ?").get(line) as { owner: string }
    ).owner;
    const holds = this.db
      .prepare(
        "SELECT h.prefix, h.device, d.user FROM name_holds h JOIN devices d ON d.id = h.device WHERE h.line = ?",
      )
      .all(line) as { prefix: string; device: string; user: string }[];
    const drop = this.db.prepare("DELETE FROM name_holds WHERE line = ? AND prefix = ?");
    for (const h of holds) {
      const ownersCovered =
        h.user !== owner ||
        rules.names === null ||
        rules.names.some((e) => "prefix" in e && h.prefix.startsWith(e.prefix));
      const boundElsewhere = rules.devices.some(
        (d) =>
          d.device !== h.device && d.match.some((e) => entriesOverlap({ prefix: h.prefix }, e)),
      );
      const hub = rules.star !== null && rules.star.hub.startsWith(h.prefix);
      if (!ownersCovered || boundElsewhere || hub) drop.run(line, h.prefix);
    }
  }

  /** Lets every prefix `device` holds in `line` go (inside a transaction); how many. */
  private releaseHolds(line: string, device: string): number {
    return Number(
      this.db.prepare("DELETE FROM name_holds WHERE line = ? AND device = ?").run(line, device)
        .changes,
    );
  }

  /** Unregisters every name of `device` in `line` (inside a transaction); returns them. */
  private releaseNames(line: string, device: string): ReleasedName[] {
    const names = (
      this.db
        .prepare("SELECT name FROM names WHERE line = ? AND device = ? ORDER BY name")
        .all(line, device) as { name: string }[]
    ).map((r) => r.name);
    return names.map((n) => this.release(line, n));
  }

  /** The line's version, one more (inside the transaction that changed the line). */
  private bump(line: string): number {
    const r = this.db
      .prepare("UPDATE lines SET version = version + 1 WHERE name = ? RETURNING version")
      .get(line) as { version: number };
    return Number(r.version);
  }

  /**
   * After a committed change: the relay and the line's devices are told. The change stands
   * whatever a listener or a delivery does, so each is on its own: one that throws is logged
   * and the rest are still told, and the caller is not failed for it.
   */
  private changed(line: string, version: number, released: ReleasedName[]): void {
    // A released seat's status goes: its followers see it unknown, then their follow ends.
    for (const { name } of released) {
      this.statuses.delete(statusKey(line, name));
      const gone = unknownStatus(line, name, this.ts());
      for (const f of this.followsOf(line, name)) {
        this.guard(`a status follow (${line} ${name})`, () => f.listener.status(gone));
        this.endFollow(f, "released");
      }
    }
    this.endUnseenFollows(line);
    if (released.length > 0) {
      for (const l of [...this.releaseListeners]) {
        this.guard(`a released listener (${line})`, () => l(line, released));
      }
    }
    for (const l of [...this.changeListeners]) {
      this.guard(`a change listener (${line})`, () => l(line, version));
    }
    for (const device of this.devicesOf(line)) {
      this.deliver(device, { event: "sync.changed", line, version });
    }
  }

  private deliver(device: string, event: DeviceEvent): void {
    this.guard(`${event.event} to ${device}`, () => this.toDevice(device, event));
  }

  private guard(what: string, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.log(`${what} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Reads in one transaction (or in the caller's), so the reads agree with each other. */
  private read<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.db.exec("BEGIN");
    try {
      return fn();
    } finally {
      this.db.exec("COMMIT");
    }
  }

  private tx<T>(fn: () => T): T {
    // Never inside a caller's transaction: rolling back here would undo theirs.
    if (this.db.isTransaction) throw new Error("a control plane transaction cannot be nested");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private ts(): string {
    return new Date(this.now()).toISOString();
  }
}

/**
 * Whether `line` may be created by `owner` (5.0, 5.10 `line.create`): a name, not `default`, and
 * first rules the control plane takes (checkCloudRules). Throws ControlError (bad_request,
 * not_allowed); whether the name is free is the database's to say.
 */
export function checkNewLine(
  db: DatabaseSync,
  line: { name: string; rules: string },
  owner: string,
): Rules {
  if (!isName(line.name)) throw new ControlError("bad_request", "the line name is not a name");
  if (line.name === DEFAULT_LINE) {
    throw new ControlError("not_allowed", "the default line is every device's own");
  }
  return checkCloudRules(db, line.rules, line.name, owner);
}

/**
 * Rules given to the control plane (5.10) for a line of `owner`: the text of a
 * rules file, at most RULES_TEXT_MAX bytes, valid by 4.15 (no cross-file checks: there is no
 * config.json here); the hub and each managing seat bound by `devices`; every device in
 * `devices` one of the owner's, not revoked. Throws ControlError: bad_request for the first
 * three, not_allowed for a device, each naming the place by JSON Pointer. Returns the rules.
 */
export function checkCloudRules(
  db: DatabaseSync,
  text: string,
  line: string,
  owner: string,
): Rules {
  const rules = checkRulesAgainstList(db, text, line);
  // Rights given by name need the name bound (5.0): the hub; managing seats (4.9) are not
  // supported, so validateRules has refused them already.
  if (rules.star !== null && boundDevice(rules, rules.star.hub) === null) {
    throw new ControlError(
      "bad_request",
      `/star/hub: the hub ${rules.star.hub} must be bound to a device in devices`,
    );
  }
  for (const [i, d] of rules.devices.entries()) {
    const r = db.prepare("SELECT user, revoked_at FROM devices WHERE id = ?").get(d.device) as
      | { user: string; revoked_at: string | null }
      | undefined;
    // Whether another's or none at all is not said; the owner's own revoked one is.
    if (r === undefined || r.user !== owner) {
      throw new ControlError(
        "not_allowed",
        `/devices/${i}/device: not a device of the line's owner`,
      );
    }
    if (r.revoked_at !== null) {
      throw new ControlError("not_allowed", `/devices/${i}/device: the device is revoked`);
    }
  }
  return rules;
}

/** A name, or all that begin with a prefix, as a rules file writes it (4.15). */
export type MatchItem = string | { prefix: string };

/** What is opened between a line's owner and a collaborator (5.11 "放开"). */
export interface OpenedBetween {
  line: string;
  /** The collaborator, by their stable identifier. */
  user: string;
  /** The owner's names and prefixes, as `match` has them (4.15). */
  match: readonly MatchItem[];
  /** Whether messages wake the other side: `turn`, else `passive`; never `now`. */
  wake: boolean;
  /** Their one name it is to (0063); not given: all that begin with their prefix. */
  to?: string;
}

/** Rules with two more entries of `open`, one for each way; of version 3 at least, which has it. */
function withOpening(
  text: string,
  them: { user: string; prefix: string },
  o: Pick<OpenedBetween, "match" | "wake" | "to">,
): string {
  const doc = JSON.parse(text) as { version?: number; open?: unknown[] };
  const ours = { match: [...o.match] };
  const theirs = { user: them.user, match: [o.to ?? { prefix: them.prefix }] };
  const deliver = o.wake ? "turn" : "passive";
  const open = [
    ...(doc.open ?? []),
    { from: ours, to: theirs, deliver },
    { from: theirs, to: ours, deliver },
  ];
  const next = { ...doc, version: Math.max(3, Number(doc.version ?? 1)), open };
  return `${JSON.stringify(next, null, 2)}\n`;
}

/** Whether `o` would fit the line's rules now, were `them` a collaborator: else bad_request. */
export function openingFits(
  db: DatabaseSync,
  line: string,
  them: Collaborator,
  o: Pick<OpenedBetween, "match" | "wake" | "to">,
): void {
  const { text } = db.prepare("SELECT text FROM line_rules WHERE line = ?").get(line) as {
    text: string;
  };
  checkRulesAgainstList(db, withOpening(text, them, o), line, [...collaboratorsOf(db, line), them]);
}

/**
 * Rules checked by 4.15's format and by what depends on the collaborator list (5.10): the owner's
 * keys keep off collaborators' names; grants and open name collaborators now, and only names
 * within their prefixes. Not whether the devices in `devices` qualify: what collaborator.remove
 * rewrites is checked by this alone (a revoked device left in the rules does not stop it).
 */
export function checkRulesAgainstList(
  db: DatabaseSync,
  text: string,
  line: string,
  list: readonly Collaborator[] = collaboratorsOf(db, line),
): Rules {
  if (Buffer.byteLength(text) > RULES_TEXT_MAX) {
    throw new ControlError("bad_request", `the rules are longer than ${RULES_TEXT_MAX} bytes`);
  }
  const validated = validateRules(text, line, `${line}.json`);
  if (validated.rules === null) {
    const first = validated.problems.find((p) => p.severity === "error");
    throw new ControlError(
      "bad_request",
      `the rules are not valid: ${first?.path || "/"}: ${first?.message ?? "invalid"}`,
      { problems: validated.problems },
    );
  }
  const rules = validated.rules;
  checkPartiesRules(rules, list);
  return rules;
}

/**
 * Whether the rules let `device` register the name (5.10 name.register), else not_allowed: a
 * name bound by `devices` only by its device; a source only when it is listed in `sources` and
 * bound to this device (an unbound one is left to inbound channels); a seat not by a source's
 * name (4.2) and only within `names`.
 */
function registrable(
  rules: Rules,
  device: string,
  p: { line: string; kind: NameKind; name: string },
  parties: Parties,
) {
  // Every source name, the owner's and the collaborators': no seat takes one (4.2).
  const sourceNames = new Set([
    ...rules.sources.keys(),
    ...rules.grants.flatMap((g) => [...g.sources.keys()]),
  ]);
  if (partyOf(p.name, parties) !== null) {
    // A collaborator's name: their grants entry alone (4.15 grants).
    const mine = rulesOfName(rules, p.name, parties);
    if (p.kind === "source" && !mine.sources.has(p.name)) {
      throw new ControlError(
        "not_allowed",
        `the rules of ${p.line} list no source ${p.name} of yours`,
      );
    }
    if (p.kind === "seat" && sourceNames.has(p.name)) {
      throw new ControlError("not_allowed", `${p.name} is a source of ${p.line}, not a seat`);
    }
    return;
  }
  const bound = boundDevice(rules, p.name);
  if (bound !== null && bound !== device) {
    throw new ControlError(
      "not_allowed",
      `the rules of ${p.line} bind the name ${p.name} to another device`,
    );
  }
  if (p.kind === "source") {
    if (!rules.sources.has(p.name)) {
      throw new ControlError("not_allowed", `the rules of ${p.line} list no source ${p.name}`);
    }
    if (bound === null) {
      throw new ControlError(
        "not_allowed",
        `the source ${p.name} is bound to no device in the rules of ${p.line}: only an inbound channel can use it`,
      );
    }
    return;
  }
  if (sourceNames.has(p.name)) {
    throw new ControlError("not_allowed", `${p.name} is a source of ${p.line}, not a seat`);
  }
  if (!nameListed(rules, p.name)) {
    throw new ControlError("not_allowed", `the rules of ${p.line} do not allow the name ${p.name}`);
  }
}

/**
 * The registered names `rules` no longer let their holders keep (5.10 line.rules): one bound by
 * `devices` to another device; a source listed in `sources` but bound to no device (left to
 * inbound channels); a seat under a name `sources` lists. Narrower `names` and a source taken
 * out of `sources` release nothing.
 */
export function namesLost<T extends { name: string; kind: NameKind; device: string }>(
  rules: Rules,
  held: readonly T[],
): T[] {
  return held.filter((n) => {
    const bound = boundDevice(rules, n.name);
    if (bound !== null && bound !== n.device) return true;
    if (n.kind === "source") return rules.sources.has(n.name) && bound === null;
    return rules.sources.has(n.name);
  });
}

/**
 * What version 4 added taken out of `doc` for a device that does not read it (4.15, 0042):
 * `person_seat_hour`, and `person.…` in publish lists. Such a device takes no person's messages
 * (5.10 envelope_versions), so nothing that limits it goes. An `allow` left empty stays, empty:
 * without the key the default would hold, which allows more. The document is then of version 3.
 * Returns whether it is still of version 4.
 */
function peopleKept(doc: Record<string, unknown>, versions: readonly number[]): boolean {
  if (doc["version"] !== PERSON_VERSION) return false;
  if (versions.includes(PERSON_VERSION)) return true;
  const without = (limits: unknown) => {
    if (typeof limits === "object" && limits !== null) {
      delete (limits as Record<string, unknown>)["person_seat_hour"];
    }
  };
  without(doc["limits"]);
  for (const key of ["seats", "grants"]) {
    for (const entry of (doc[key] as Record<string, unknown>[] | undefined) ?? []) {
      without(entry["limits"]);
      const publish = entry["publish"] as Record<string, unknown> | undefined;
      for (const list of ["allow", "deny"]) {
        const patterns = publish?.[list];
        if (publish === undefined || !Array.isArray(patterns)) continue;
        publish[list] = patterns.filter((p) => !namesPeople(String(p)));
      }
    }
  }
  doc["version"] = PERSON_VERSION - 1;
  return false;
}

/**
 * The rules as a device is given them (5.10 sync.pull, 4.15): the parsed document, `devices`
 * only for the owner's devices (6.2: a collaborator does not see the owner's devices) and, for a
 * device that reads version 1 only, without `devices` and at version 1 (the same meaning: devices
 * plays no part on a device).
 */
export function rulesFor(
  text: string,
  /** `shared`: the line has collaborators (6.1). */
  to: { owner: boolean; versions: readonly number[]; shared?: boolean },
): Record<string, unknown> {
  const doc = JSON.parse(text) as Record<string, unknown>;
  const people = peopleKept(doc, to.versions);
  if (!to.owner || !to.versions.includes(2)) delete doc["devices"];
  // grants and open are never taken out (4.15, 5.10, 6.2): without them a device would judge a
  // collaborator's names by the owner's keys and defaults, more than they are given. Rules that
  // have them, and every line with collaborators, go out at version 3 as they are; a device that
  // does not read 3 keeps the rules it had and says so (4.15).
  const some = (key: string) => Array.isArray(doc[key]) && (doc[key] as unknown[]).length > 0;
  if (to.shared === true) return { ...doc, version: people ? PERSON_VERSION : 3 };
  if (some("grants") || some("open")) return doc;
  if (!to.versions.includes(3)) {
    // Both empty, and no collaborators: the same meaning without them.
    delete doc["grants"];
    delete doc["open"];
  }
  const version = Number(doc["version"]);
  if (!to.versions.includes(version)) {
    // The highest the device reads below it: what is left means the same there.
    doc["version"] = Math.max(1, ...to.versions.filter((v) => v < version));
  }
  return doc;
}

/**
 * Whether the owner's device that reads `versions` is given `text` without some of what it says
 * (rulesFor): rules it sends back are then without it too, which would open up again what that part
 * kept shut. An empty `grants` or `open` says nothing.
 */
export function leftOutFor(text: string, versions: readonly number[]): boolean {
  const said = (doc: Record<string, unknown>) => {
    const { version: _version, ...rest } = doc;
    for (const key of ["grants", "open"]) {
      if (Array.isArray(rest[key]) && rest[key].length === 0) delete rest[key];
    }
    return JSON.stringify(rest);
  };
  const whole = JSON.parse(text) as Record<string, unknown>;
  return said(whole) !== said(rulesFor(text, { owner: true, versions }));
}

/** 5.10 name.hold: the shortest prefix, and the most names under one (4.15's bounds). */
const HOLD_PREFIX_MIN = 2;
const HOLD_MAX_NAMES = 256;
/** 5.10 name.hold: the most prefixes one device holds on a line (a guardrail). */
const HOLDS_PER_DEVICE = 32;

const statusKey = (line: string, seat: string) => `${line}\n${seat}`;

function unknownStatus(line: string, seat: string, since: string | null): SeatStatus {
  return {
    line,
    seat,
    state: "unknown",
    since,
    instance: null,
    waiting_for: null,
    capabilities: null,
  };
}

/** RFC 3339 in UTC, to the millisecond at most (4.14): 0 to 3 digits of fraction, then Z. */
const UTC_MILLIS = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?Z$/;

/** A time as 4.14 writes them, whose date and time exist (no February 30th, no hour 24). */
function isUtcMillis(text: string): boolean {
  const m = UTC_MILLIS.exec(text);
  if (m === null) return false;
  const [y, mo, d, h, mi, sec] = m.slice(1, 7).map(Number) as number[];
  const t = new Date(Date.UTC(y as number, (mo as number) - 1, d, h, mi, sec));
  return (
    t.getUTCFullYear() === y &&
    t.getUTCMonth() === (mo as number) - 1 &&
    t.getUTCDate() === d &&
    t.getUTCHours() === h &&
    t.getUTCMinutes() === mi &&
    t.getUTCSeconds() === sec
  );
}

/** The status a `status.report` gives (bad_request when a field does not fit, 4.7). */
function reportedStatus(line: string, seat: string, p: Record<string, unknown>): SeatStatus {
  const bad = (m: string) => new ControlError("bad_request", m);
  const { state, since, instance, waiting_for, capabilities } = p;
  if (typeof state !== "string" || !(SEAT_STATES as readonly string[]).includes(state)) {
    throw bad(`state must be one of ${SEAT_STATES.join(", ")}`);
  }
  if (typeof since !== "string" || !isUtcMillis(since)) {
    throw bad("since must be an RFC 3339 UTC time, to the millisecond at most");
  }
  if (instance !== undefined && instance !== null) {
    if (typeof instance !== "string" || !isInstance(instance)) {
      throw bad("instance must be <holder>.<sequence> or null");
    }
  }
  if (waiting_for !== undefined && waiting_for !== null) {
    if (typeof waiting_for !== "string" || Buffer.byteLength(waiting_for) > WAITING_FOR_BYTES) {
      throw bad(`waiting_for must be a string of at most ${WAITING_FOR_BYTES} bytes, or null`);
    }
    // Shown on other devices' terminals: no control characters (in depth: they show it as data).
    if (/\p{Cc}/u.test(waiting_for)) {
      throw bad("waiting_for must have no control characters");
    }
  }
  let caps: Capabilities | null = null;
  if (capabilities !== undefined && capabilities !== null) {
    // As 4.14 says them: push and take of now, turn, passive, each once; confirms a boolean.
    try {
      caps = parseCapabilities(capabilities, "capabilities");
    } catch (err) {
      throw bad((err as Error).message);
    }
  }
  // 0033: the signals, the attach command and the account, each optional; checked whole.
  const extra: Pick<SeatStatus, "signals" | "attach_argv" | "account_ref"> = {};
  if (p["signals"] !== undefined && p["signals"] !== null) {
    extra.signals = reportedSignals(p["signals"]);
  }
  if (p["attach_argv"] !== undefined && p["attach_argv"] !== null) {
    extra.attach_argv = reportedAttachArgv(p["attach_argv"]);
  }
  if (p["account_ref"] !== undefined && p["account_ref"] !== null) {
    extra.account_ref = accountRef(p["account_ref"]);
  }
  // Only these fields are kept: anything else the device sent is dropped.
  return {
    line,
    seat,
    state: state as SeatState,
    since,
    instance: (instance ?? null) as string | null,
    waiting_for: (waiting_for ?? null) as string | null,
    capabilities: caps as Record<string, unknown> | null,
    ...extra,
    ...reportedClosed(p),
    // 0057: one that is not right is dropped, not the whole report with it.
    ...describedIn(p),
  };
}

/** 0061: whether it takes no work for now; what is not right is dropped, as with 0057's. */
function reportedClosed(p: Record<string, unknown>): Pick<SeatStatus, "closed"> {
  const closed = closedIn(p);
  if (closed === null) return {};
  const tell = (p["closed"] as Record<string, unknown>)["tell"] === true;
  return { closed: { ...closed, ...(tell ? { tell } : {}) } };
}

/** What another user is given of it: that it takes no work, and until when only where told. */
function closedForOthers({ tell, ...closed }: NonNullable<SeatStatus["closed"]>): SeatClosed {
  return tell === true ? closed : { ...closed, until: null };
}

/** An instance is `<holder>.<local sequence>` (4.14, 5.4). */
const INSTANCE = /^([1-9]\d*)\.(0|[1-9]\d*)$/;

/** An instance whose two numbers are safe integers (so its length is bounded). */
function isInstance(text: string): boolean {
  const m = INSTANCE.exec(text);
  return m !== null && Number.isSafeInteger(Number(m[1])) && Number.isSafeInteger(Number(m[2]));
}
/** status.report's waiting_for: at most this many bytes (5.10). */
const WAITING_FOR_BYTES = 256;

/** A value's size in a JSON frame, in bytes. */
function byteSize(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

function encodeCursor(c: PullCursor): string {
  return Buffer.from(JSON.stringify(c)).toString("base64url");
}

/** The `next` a device brought back: bad_request if it is not one this plane gave. */
function decodeCursor(next: unknown): PullCursor {
  try {
    if (typeof next !== "string") throw new Error();
    const c = JSON.parse(Buffer.from(next, "base64url").toString()) as PullCursor;
    const ok =
      Array.isArray(c.lines) &&
      c.lines.every(
        (l) => Array.isArray(l) && typeof l[0] === "string" && Number.isInteger(l[1]),
      ) &&
      Array.isArray(c.at) &&
      c.at.length === 2 &&
      c.at.every((n) => Number.isInteger(n) && n >= 0);
    if (!ok) throw new Error();
    return c;
  } catch {
    throw new ControlError("bad_request", "next is not one given here");
  }
}

/** The rules' static subscription of `seat` to `subject` (4.15), or null. */
function staticOf(
  rules: Rules,
  seat: string,
  subject: string,
  parties: Parties,
): { fallback: boolean } | null {
  // The rules' subscriptions are the owner's keys: they never reach a collaborator's seat (6.2).
  if (partyOf(seat, parties) !== null) return null;
  const s = rules.subscriptions.find((x) => x.seat === seat && x.subject === subject);
  return s === undefined ? null : { fallback: s.fallback };
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
