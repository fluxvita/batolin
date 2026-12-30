// Proposals (5.1, 5.10): every operation a person must confirm. A proposal's content is the
// object {v, proposal_id, kind, params, initiator, created, exp, origin} in its RFC 8785 form,
// fixed when it is made; the confirmation page renders only it, and the execution uses only
// it. It has no effect until confirmed with a passkey, and expires soon.
//
// Its state goes from pending once (5.10): to confirmed (confirmed and performed), rejected (the
// person refused), expired, failed (confirmed, but performing it failed: all rolled back, the
// reason the error's code) or cancelled (its initiating device revoked: initiator_revoked; the same
// done by another: superseded). Each change is a single conditional UPDATE (WHERE state =
// 'pending'), and a confirmation changes the state and performs the operation in one transaction
// (ControlPlane.inTransaction), so it is performed at most once and only together with the change.
// A proposal whose initiating device is revoked can no longer be confirmed from the moment the
// revocation commits (the UPDATE's
// condition), and is then recorded as cancelled.
//
// Devices submit proposals over the control channel (proposal.submit): a JWS of type
// batolin-proposal+jwt signed by the connection's device key. A device has at most 10 pending at
// once, and decided proposals are kept 30 days: guardrails that bound what a session injected on
// the device can pile up, not boundaries. Checks on the parameters at submission are guardrails
// for the person's attention; the ones that hold are those made again when the operation is
// performed.

import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { isStableUser, type Rules, validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import {
  collaboratorOn,
  collaboratorsOf,
  devicesOn,
  stableIdOf,
  userOfStableId,
} from "../control/collaborators.ts";
import { ControlError } from "../control/errors.ts";
import {
  type ConfirmedOps,
  checkCloudRules,
  checkNewLine,
  leftOutFor,
  type NameKind,
  namesLost,
  type RemovedCollaborator,
  type RemovedLine,
} from "../control/plane.ts";
import { rememberJti } from "../device/dpop.ts";
import { addNotice } from "../device/notices.ts";
import { registerDeviceIn } from "../device/register.ts";
import { checkTimes, JwsError, verifyJws } from "../jws.ts";
import { namedDevice } from "../lan/device-param.ts";
import type { InviteOpenParams, Opened, TheirDevice, UnknownDevice } from "../lan/openings.ts";
import type { UserAddParams } from "../lan/pairing.ts";
import type { RejoinParams } from "../lan/rejoins.ts";
import type { RemovedUser, Removing, UserRemoveParams } from "../lan/removal.ts";
import type { UserResetParams } from "../lan/reset-codes.ts";
import { takeAway, tellLineGone } from "../lan/take-away.ts";
import { hasUnsafe } from "../text.ts";
import { isAsLinesStart } from "./as-lines-start.ts";
import { canonicalize, JcsError } from "./jcs.ts";

/** How long a proposal may be confirmed for, from when it is made (5.10: initial value 15 min). */
export const PROPOSAL_MS = 15 * 60 * 1000;
/** The longest a device's submission may be valid for (5.10: exp no later than iat + 15 min). */
export const SUBMISSION_MAX_S = 15 * 60;
/** How far ahead of the cloud's clock a submission's iat may be. */
const SUBMISSION_SKEW_S = 60;
/**
 * The largest submission taken: rules of the longest text the control plane takes (5.10, 256
 * KiB) fit, escaped in JSON (at most twice as long) and in base64url (4/3), within a frame (4.14).
 */
const MAX_SUBMISSION_BYTES = 1024 * 1024;
/** The JWS type a submission must declare (5.10), so no other JWT the device signs is one. */
export const SUBMISSION_TYP = "batolin-proposal+jwt";
/**
 * How many proposals a device may have pending at once (5.10: initial value 10). A guardrail:
 * a session injected on the device can still fill it, and send links for people to confirm;
 * the limit only bounds that.
 */
export const PENDING_PER_DEVICE = 10;
/**
 * How long a decided proposal is kept (5.10: initial value 30 days). A guardrail on storage,
 * as above.
 */
export const DECIDED_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

export const PROPOSAL_STATES = [
  "pending",
  "confirmed",
  "rejected",
  "expired",
  "failed",
  "cancelled",
] as const;
export type ProposalState = (typeof PROPOSAL_STATES)[number];

/** The kinds made here. */
export const PROPOSAL_KINDS = [
  "device.approve",
  "device.revoke",
  "line.create",
  "line.rules",
  "device.lines",
  "join_key.issue",
  "invite.create",
  "invite.revoke",
  "invite.accept",
  "collaborator.remove",
  "line.remove",
  "passkey.add",
  "passkey.remove",
  "hub.handover",
  "hub.rekey",
  "device.rejoin",
  "user.add",
  "user.reset",
  "user.remove",
  "invite.open",
] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];
/**
 * The kinds a device may submit (5.10's table); passkeys are added and removed on the web only,
 * and line.rules is submitted by a device only.
 */
const DEVICE_KINDS: readonly string[] = [
  "device.revoke",
  "line.create",
  "line.rules",
  "device.lines",
  "join_key.issue",
  "invite.create",
  // On a LAN hub only, which has no pages (5.11 "邀请"); elsewhere refused as they are checked.
  "invite.revoke",
  "invite.accept",
  "collaborator.remove",
  "line.remove",
  "hub.handover",
  "hub.rekey",
  "device.rejoin",
  "user.add",
  "user.reset",
  "user.remove",
  "invite.open",
];

/** A join key's lifetime (5.10: initial value 1 hour), and the range one may be issued for. */
export const JOIN_KEY_DEFAULT_S = 3600;
export const JOIN_KEY_MIN_S = 60;
export const JOIN_KEY_MAX_S = 24 * 3600;
/** The longest device name (bytes of UTF-8), as device_authorization takes it. */
const DEVICE_NAME_MAX_BYTES = 64;

/**
 * A device to register, as device.approve's content holds it (5.10): the name it gave, its full
 * thumbprint (the page shows its check code), when and from where it asked. A LAN hub's (5.11
 * "设备加入") also has its confirm key's thumbprint, registered with it, and the join's check code.
 */
export interface DeviceApproveParams {
  device_name: string;
  device: string;
  /** Unix seconds. */
  authorized_at: number;
  source: string;
  /** A LAN hub's: the confirm key's JWK thumbprint. */
  confirm_key?: string;
  /** A LAN hub's: the join's check code (XXXXX-XXXXX), compared by the person approving. */
  check_code?: string;
  /**
   * A LAN hub's rejoin (5.11 "移交中枢"): the device as it is (its record kept), of `account`
   * (lan:<name>): what the confirmation page says, the approver being that account or the
   * administrator on its behalf.
   */
  rejoin?: true;
  account?: string;
  /** A rejoin approved by the administrator for another account's device. */
  on_behalf?: boolean;
}

/** A passkey being added, as the content holds it (5.10: id, key, AAGUID, BE and BS). */
export interface PasskeyAddParams {
  credential_id: string;
  /** The COSE public key, base64url. */
  public_key: string;
  alg: number;
  aaguid: string;
  backup_eligible: boolean;
  backup_state: boolean;
  transports: string[];
}

/**
 * A device a rules proposal's `devices` names, as the cloud adds it (5.10 `devices_shown`): its
 * name and whether it is revoked, when the proposal was made.
 */
export interface DeviceShown {
  device: string;
  name: string;
  revoked: boolean;
}

/** A name a line.rules proposal would release, as the cloud adds it (5.10 `names_released`). */
export interface NameReleased {
  name: string;
  kind: NameKind;
  /** null when the device is another user's (6.2: a device's name is its user's to see). */
  device_name: string | null;
}

/** collaborator.remove as the content holds it: line and user, then the cloud's (5.10). */
export interface CollaboratorRemoveParams {
  line: string;
  /** The collaborator's stable identifier. */
  user: string;
  /** Their name as their provider last gave it, when proposed. */
  name: string | null;
  prefix: string;
  /** Whose line it is, by stable identifier: who leaves reads it on the page. */
  owner: string;
  names_released: NameReleased[];
}

/** line.remove as the content holds it: the line, then the cloud's (5.10, decision 0047). */
export interface LineRemoveParams {
  line: string;
  /** The owner's own devices that take part in it. */
  devices_shown: { device: string; name: string }[];
  /** `devices`: how many of theirs take part; which ones is not the owner's to see (6.2). */
  collaborators_shown: { user: string; name: string | null; prefix: string; devices: number }[];
  names_released: NameReleased[];
}

/** A user in a rules change, as shown when it was proposed (5.10 `users_shown`). */
export interface UserShown {
  user: string;
  /** Their display name then, or null if they were not a collaborator or had none. */
  name: string | null;
}

/** The users rules' grants and open name (the owner's side, without a user, is not one). */
function usersNamed(rules: Rules): string[] {
  return [
    ...rules.grants.map((g) => g.user),
    ...rules.open.flatMap((o) => [o.from.user, o.to.user].filter((u) => u !== null)),
  ];
}

/** line.rules as the content holds it: the device's three, then the cloud's (5.10). */
export interface LineRulesParams {
  line: string;
  base: string;
  rules: string;
  /** The rules at `base`, as text. */
  previous: string;
  devices_shown: DeviceShown[];
  users_shown: UserShown[];
  names_released: NameReleased[];
  /** On a LAN hub: the computers the owner has not compared yet of whom the rules let in. */
  unknown_devices_shown?: UnknownDevice[];
}

/** invite.create as the content holds it: the owner's four, and the bound user's name (5.10). */
export interface InviteCreateParams {
  line: string;
  prefix: string;
  /** The bound user's stable identifier, or null. */
  bind: string | null;
  expires_in: number;
  /** The bound user's name as their provider last gave it; null if unknown or unbound. */
  bind_shown: string | null;
  /** On a LAN hub (5.11 "邀请"): whether the account has a device, and the invitation it replaces. */
  has_device?: boolean;
  /** `created` in Unix seconds, as the content's own. */
  replaces?: { prefix: string; created: number } | null;
  /** What it opens once accepted (5.11 "放开"), and with it their computers now. */
  open?: Opened;
  devices?: TheirDevice[];
}

/** invite.accept as the content holds it, all taken from the invitation by the cloud (5.10). */
export interface InviteAcceptParams {
  line: string;
  invite_id: string;
  prefix: string;
  inviter: { user: string; name: string | null };
  /** On a LAN hub: the device that submitted it, which joins the line with it; null when not. */
  joining?: { device: string; name: string } | null;
  /** What it opens; not `at_once`: once the owner has confirmed whose computer it is. */
  open?: Opened & { at_once: boolean };
}

/** The invitations' lifetimes a proposal may ask for (5.10): 1 hour to 30 days, 7 by default. */
export const INVITE_MIN_S = 3600;
export const INVITE_MAX_S = 30 * 24 * 3600;
export const INVITE_DEFAULT_S = 7 * 24 * 3600;

/** A proposal as asked for: the parameters the initiator gives. */
export type ProposalRequest =
  | { kind: "device.approve"; params: DeviceApproveParams }
  | { kind: "device.revoke"; params: { device: string } | { device_name: string } }
  | { kind: "line.create"; params: { name: string; rules: string } }
  | { kind: "line.rules"; params: { line: string; base: string; rules: string } }
  | {
      kind: "invite.create";
      params: { line: string; prefix: string; bind: string | null; expires_in: number };
    }
  | { kind: "invite.revoke"; params: { line: string; invite_id: string } }
  | { kind: "invite.accept"; params: { invite_id: string } }
  | { kind: "collaborator.remove"; params: { line: string; user: string } }
  | { kind: "line.remove"; params: { line: string } }
  | { kind: "device.lines"; params: { device: string; lines: string[]; base: string[] } }
  | { kind: "join_key.issue"; params: { device_name: string | null; expires_in: number } }
  | { kind: "passkey.add"; params: PasskeyAddParams }
  | { kind: "passkey.remove"; params: { credential_id: string } }
  | { kind: "hub.handover"; params: { device: string } }
  | { kind: "hub.rekey"; params: Record<string, never> }
  | { kind: "device.rejoin"; params: { device?: string; device_name?: string } }
  | { kind: "user.add"; params: UserAddParams }
  | { kind: "user.reset"; params: UserResetParams }
  | { kind: "user.remove"; params: { name: string } }
  | { kind: "invite.open"; params: { line: string; user: string } };

/**
 * The parameters as the content holds them: a target device's name as it was then, and what the
 * cloud adds to rules (5.10 `devices_shown`).
 */
export type ProposalParams =
  | { kind: "device.approve"; params: DeviceApproveParams }
  | { kind: "device.revoke"; params: { device: string; device_name: string } }
  | {
      kind: "line.create";
      params: {
        name: string;
        rules: string;
        devices_shown: DeviceShown[];
        /**
         * The device that submitted it (its name then), which joins the line as it is created
         * (5.10); null when made on a page. Absent in a proposal made before it was added.
         */
        joining?: { device: string; name: string } | null;
      };
    }
  | { kind: "line.rules"; params: LineRulesParams }
  | { kind: "invite.create"; params: InviteCreateParams }
  /** `user`: whom it is to, on a LAN hub. */
  | { kind: "invite.revoke"; params: { line: string; invite_id: string; user?: string } }
  | { kind: "invite.accept"; params: InviteAcceptParams }
  | { kind: "collaborator.remove"; params: CollaboratorRemoveParams }
  | { kind: "line.remove"; params: LineRemoveParams }
  | {
      kind: "device.lines";
      params: {
        device: string;
        device_name: string;
        lines: string[];
        /**
         * The device's lines as whoever made it saw them (0029): performed only while they still
         * are. Absent in a proposal made before it was added.
         */
        base?: string[];
      };
    }
  | { kind: "join_key.issue"; params: { device_name: string | null; expires_in: number } }
  | { kind: "passkey.add"; params: PasskeyAddParams }
  | { kind: "passkey.remove"; params: { credential_id: string } }
  | { kind: "hub.handover"; params: HandoverParams }
  | { kind: "hub.rekey"; params: Record<string, never> }
  | { kind: "device.rejoin"; params: RejoinParams }
  | { kind: "user.add"; params: UserAddParams }
  | { kind: "user.reset"; params: UserResetParams }
  | { kind: "user.remove"; params: UserRemoveParams }
  | { kind: "invite.open"; params: InviteOpenParams };

/**
 * hub.handover's parameters as the content holds them (5.11 "移交中枢"): the target device, its
 * name then, and its account's stable identifier (the account that confirms second; the
 * administrator's identity goes to it).
 */
export interface HandoverParams {
  device: string;
  device_name: string;
  user: string;
}

/** Who made a proposal: from the web, `device` and `device_name` are null (5.10). */
export interface Initiator {
  user: string;
  device: string | null;
  /** The device's name when the proposal was made. */
  device_name: string | null;
}

/** The proposal object (5.10), as its content holds it. */
export type ProposalContent = {
  v: 1;
  proposal_id: string;
  initiator: Initiator;
  created: number;
  exp: number;
  origin: string;
} & ProposalParams;

export interface StoredProposal {
  id: string;
  content: ProposalContent;
  /** base64url SHA-256 of the content's UTF-8 bytes. */
  contentHash: string;
  userId: string;
  initiatorDevice: string | null;
  expires: number;
  state: ProposalState;
  reason: string | null;
}

/** A proposal's state as a device is told it: `reason` only for failed and cancelled. */
export interface Decision {
  state: ProposalState;
  reason?: string;
}

/**
 * The outcome of a person's confirmation. `join_key` is a join key just issued: shown on the
 * result page once, never kept in the clear nor sent anywhere else (5.10).
 */
export type Confirmation =
  | {
      ok: true;
      join_key?: string;
      invite_url?: string;
      pair_code?: string;
      reset_code?: string;
      removed?: RemovedUser;
    }
  | { ok: false; state: "failed"; reason: string; message: string }
  | { ok: false; state: "not_pending" };

/** Who makes a proposal: from a web page (`device` null), or a device that reads these rules. */
interface Submitter {
  user: string;
  device: string | null;
  rulesVersions?: readonly number[];
}

/** Why a proposal is void: the same was done by another; who it is for is on the line no more. */
export const SUPERSEDED = "superseded";
export const COLLABORATOR_GONE = "collaborator_gone";

/** One made void by another's being carried out: the device that submitted it is told. */
interface Cancelled {
  id: string;
  device: string | null;
  reason: string;
}

/** What a confirmation gives, once, to who confirmed; the hub keeps its hash. */
type Secret =
  | { join_key: string }
  | { invite_url: string }
  | { pair_code: string }
  | { reset_code: string }
  | { removed: RemovedUser };

/**
 * Whether a pending proposal is about one account of a LAN hub's, by its kind: the parameter that
 * names the account (a stable identifier, or its name) or a device of it. They are void once the
 * account is removed, as are those it would confirm itself (5.11 "删除账号"). Null: about nothing of the
 * kind, or about more than that, and judged as it is confirmed. A new kind is put here, or this
 * does not compile.
 */
export const ABOUT_ACCOUNT: Readonly<
  Record<ProposalKind, "user" | "bind" | "name" | "device" | null>
> = {
  "invite.create": "bind",
  "invite.open": "user",
  "invite.revoke": "user",
  "collaborator.remove": "user",
  "hub.handover": "device",
  "hub.rekey": null,
  "device.rejoin": "device",
  "user.add": "name",
  "user.reset": "name",
  "user.remove": "name",
  // Others' rules may let the account in, others' lines have it among those who take part.
  "line.create": null,
  "line.rules": null,
  "line.remove": null,
  // Confirmed by whose device it is, or who is invited: the account itself.
  "device.approve": null,
  "device.revoke": null,
  "device.lines": null,
  "invite.accept": null,
  // Not on a LAN hub.
  "join_key.issue": null,
  "passkey.add": null,
  "passkey.remove": null,
};

/**
 * What a kind of proposal is done to, by its parameters: two of one kind and one account that agree in
 * all of them mean the same thing, and once one is carried out the others that wait are void
 * (superseded, 5.10): confirmed after all, they would do it once more. Null: two may well differ, or it
 * has a check of its own (`base`), or its own ending. A new kind is put here, or this does not compile.
 */
export const SAME_OBJECT: Readonly<Record<ProposalKind, readonly string[] | null>> = {
  "collaborator.remove": ["line", "user"],
  "invite.create": ["line", "bind"],
  "invite.open": ["line", "user"],
  "invite.revoke": ["invite_id"],
  "invite.accept": ["invite_id"],
  "user.add": ["name"],
  "user.reset": ["name"],
  "user.remove": ["name"],
  // By its identifier: two devices may have one name.
  "device.approve": ["device"],
  "device.revoke": ["device"],
  "line.remove": ["line"],
  "line.create": null,
  "line.rules": null,
  "device.lines": null,
  "device.rejoin": null,
  "hub.handover": null,
  // Carried out, it ends every other that waits (hub_moved).
  "hub.rekey": null,
  "join_key.issue": null,
  "passkey.add": null,
  "passkey.remove": null,
};

/**
 * A LAN hub's own kinds (5.11): hub.handover, hub.rekey, device.rejoin. A public deployment has
 * none (not_allowed). The confirmations (who confirms, in which stage) are the LAN hub's
 * confirming's; this only checks the parameters and carries out the confirmed proposal.
 */
export interface LanKinds {
  /** hub.handover's params submitted by `by`, checked (throws ControlError). */
  checkHandover(
    by: { user: string; device: string | null },
    params: Record<string, unknown>,
  ): HandoverParams;
  /** Carries out a confirmed hub.handover, in the confirmation's transaction (throws). */
  handover(proposalId: string, params: HandoverParams, now: number): void;
  /** hub.rekey (rekey.ts): checked as it is submitted, and carried out (throws). */
  checkRekey(by: { user: string }, params: Record<string, unknown>): Record<string, never>;
  rekey(proposalId: string, by: { user: string }, now: number): void;
  /** device.rejoin's params submitted by `by`, checked (throws ControlError). */
  checkRejoin(
    by: { user: string; device: string | null },
    params: Record<string, unknown>,
  ): RejoinParams;
  /** Carries out a confirmed device.rejoin: the device marked (throws). */
  rejoin(proposalId: string, params: RejoinParams, now: number): void;
  /** A rejoin's device.approve carried out: the device still marked, its mark cleared (throws). */
  rejoined(device: string, now: number): void;
  /** user.add's params submitted by `by`, checked (throws ControlError). */
  checkUserAdd(by: { user: string }, params: Record<string, unknown>): UserAddParams;
  /** Carries out a confirmed user.add: the account, and its pairing code (throws). */
  addUser(params: UserAddParams, now: number): { pair_code: string };
  /** user.reset's params submitted by `by`, checked (throws ControlError). */
  checkUserReset(by: { user: string }, params: Record<string, unknown>): UserResetParams;
  /** Carries out a confirmed user.reset, on the device named `by`: its reset code (throws). */
  resetUser(params: UserResetParams, now: number, by: string | null): { reset_code: string };
  /** user.remove's params submitted by `by`, checked (throws ControlError). */
  checkUserRemove(by: { user: string }, params: Record<string, unknown>): UserRemoveParams;
  /** What a confirmed one removes, as it is now (throws lines_changed, …). */
  toRemove(params: UserRemoveParams): Removing;
  /** The rest of the account, its devices and lines gone. */
  forgetUser(removing: Removing, by: string | null, now: number): RemovedUser;
  /** The invitations as a LAN hub has them (5.11 "邀请", invites.ts). */
  invites: LanInvites;
}

/** What a LAN hub does of its own with the invitations' kinds; each throws ControlError. */
export interface LanInvites {
  /** What it adds to an invite.create whose own params were checked. */
  check(
    by: { user: string },
    params: { line: string; bind: string | null; prefix: string; open?: unknown },
    now: number,
  ): Pick<InviteCreateParams, "has_device" | "replaces" | "open" | "devices">;
  /** One that goes along with user.add, to an account that may not be there yet. */
  checkAlong(
    by: { user: string },
    params: { line: string; name: string; prefix: string; open?: unknown },
    now: number,
  ): Pick<InviteCreateParams, "replaces" | "open">;
  /** Carries out a confirmed one. */
  invite(
    ops: ConfirmedOps,
    user: string,
    params: InviteCreateParams,
    proposalId: string,
    now: number,
  ): void;
  /** invite.revoke's params as a device gives them: whose it is, not which. */
  checkRevoke(
    params: { line: string; user: unknown },
    now: number,
  ): { line: string; invite_id: string; user: string };
  checkAccept(
    by: { user: string; device: string | null },
    params: Record<string, unknown>,
    now: number,
  ): InviteAcceptParams;
  /** Refuses (invite_invalid) one that is not open any more: another took its place, say. */
  stillOpen(inviteId: string, now: number): void;
  /** One was accepted: what it opens at once is, and the owner is told. */
  accepted(ops: ConfirmedOps, inviteId: string, now: number): void;
  /** invite.open's params as the owner's device gives them; the owner is, by the caller. */
  checkOpen(user: string, p: { line: string; user: unknown }, now: number): InviteOpenParams;
  /** Carries out a confirmed one. */
  open(ops: ConfirmedOps, user: string, p: InviteOpenParams, now: number): void;
  /** `user` (stable) is off the line. */
  left(line: string, user: string): void;
  /** line.rules': whose computers the owner is shown; and, confirmed, that they were. */
  unknownIn(user: string, previous: string, rules: string): UnknownDevice[];
  rulesConfirmed(user: string, p: LineRulesParams, now: number): void;
}

/**
 * The one device an invite.accept is confirmed on, when it joins the line with it (5.11 "邀请"):
 * only that one knows whether it has a line of the name, and looks again before it confirms.
 */
export function joiningDevice(content: ProposalContent): { device: string; name: string } | null {
  return content.kind === "invite.accept" ? (content.params.joining ?? null) : null;
}

/** What carries out a confirmed proposal: the control plane. */
export interface ProposalExecutor {
  inTransaction<T>(fn: (ops: ConfirmedOps) => T): T;
  onRevoked(listener: (device: string) => void): () => void;
}

export interface ProposalsOptions {
  db: DatabaseSync;
  /** The configured origin: the content's `origin`, submissions' `aud`, the page's address. */
  origin: string;
  control: ProposalExecutor;
  /**
   * The two passkey kinds (5.10: passkey.add, passkey.remove), a public deployment's: passkeys
   * are its web side's. Without it (a LAN hub, 5.11) they are not taken (not_allowed).
   */
  passkeys?: PasskeyKinds;
  /**
   * Kinds this deployment does not take, refused at submission (not_allowed) with `why`: a LAN
   * hub's LAN_REFUSED_KINDS (5.11). None by default.
   */
  refused?: { kinds: readonly string[]; why: string };
  /**
   * A deployment's own records of a device approved, in the confirmation's transaction (a LAN
   * hub's confirm key, 5.11): throwing fails the proposal and records nothing. Given (a LAN hub),
   * device.approve's params must carry confirm_key and check_code; not given, must not. None by
   * default.
   */
  approvingIn?: (proposalId: string, params: DeviceApproveParams, by: string | null) => void;
  /** A LAN hub's own kinds (5.11); without them they are not taken (not_allowed). */
  lanKinds?: LanKinds;
  now?: () => number;
  log?: (line: string) => void;
}

/**
 * The kinds a LAN hub does not take (5.11): join_key.issue, as a LAN hub redeems no join key.
 * Confirmed, it would make a secret nobody can redeem.
 */
export const LAN_REFUSED_KINDS: readonly string[] = ["join_key.issue"];

/** What the passkey kinds need, given by the deployment that has passkeys (proposals' caller). */
export interface PasskeyKinds {
  /** passkey.add's params for `user`, checked (throws ControlError). */
  checkAdd(user: string, params: Record<string, unknown>): PasskeyAddParams;
  /** passkey.remove's params for `user`, checked (throws ControlError). */
  checkRemove(user: string, params: Record<string, unknown>): { credential_id: string };
  /** Performs passkey.add, in the confirmation's transaction (throws ControlError). */
  add(user: string, params: PasskeyAddParams): void;
  /** Performs passkey.remove, in the confirmation's transaction (throws ControlError). */
  remove(user: string, credentialId: string): void;
}

type DecidedListener = (device: string, proposalId: string, decision: Decision) => void;

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest();

/**
 * A new proposal id: 16 random bytes in base64url (22 characters), never starting with "-", so
 * that `batolin confirm <id>` is never taken for an option (#183). An id that would start with it
 * is drawn again; ids issued before still work after "--".
 */
export function newProposalId(): string {
  for (;;) {
    const id = randomBytes(16).toString("base64url");
    if (!id.startsWith("-")) return id;
  }
}

/**
 * The challenge a confirmation is made with (5.10):
 * `SHA-256("batolin-confirm-v1" ‖ 0x00 ‖ SHA-256(content) ‖ nonce)`, base64url.
 */
export function confirmChallenge(contentHash: string, nonce: Uint8Array): string {
  return sha256(
    Buffer.concat([
      Buffer.from("batolin-confirm-v1"),
      Buffer.from([0]),
      Buffer.from(contentHash, "base64url"),
      nonce,
    ]),
  ).toString("base64url");
}

/** Who confirms a LAN hub's proposal (5.11): an account, on any of its devices or on one. */
export interface ConfirmBy {
  account: string;
  device_name: string | null;
}

/** A proposal made: its confirmation page (null on a LAN hub), and on a LAN hub who confirms it. */
export interface Submitted {
  proposal_id: string;
  confirm_url: string | null;
  confirm_by?: ConfirmBy;
  /** Carried out as it was submitted (0064), or failed so, with why; absent: it waits. */
  state?: "confirmed" | "failed";
  reason?: string;
}

/** What came of a decision, for whoever is told once it is committed. */
interface Decided {
  initiator: string | null;
  voided: string[];
  done: Cancelled[];
  failure: ControlError | null;
  secret: Secret | undefined;
}

/** The `reason` a proposal carried out without a confirm key is kept with (0064). */
export const WITHOUT_KEY = "without_key";
/** How many of them an account may have an hour (a guardrail, initial value). */
export const WITHOUT_KEY_HOUR = 10;
const HOUR_MS = 60 * 60 * 1000;

/** Cut short a transaction whose proposal turned out not to be pending. */
class NotPending extends Error {}

export class Proposals {
  private readonly o: ProposalsOptions;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly listeners = new Set<DecidedListener>();
  /** Told of each proposal entering or leaving pending, or changing who confirms it (5.11). */
  private readonly pendingListeners = new Set<(proposalId: string) => void>();
  private readonly stopRevoked: () => void;

  constructor(options: ProposalsOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => {});
    // Recorded once the revocation is committed; confirming was refused from that moment on.
    this.stopRevoked = options.control.onRevoked((device) => this.voidFor(device));
  }

  close(): void {
    this.stopRevoked();
  }

  /** The confirmation page's address. */
  confirmUrl(proposalId: string): string | null {
    // A LAN hub (its origin names the network) has no pages: confirmed on a device (5.11).
    return this.o.origin.startsWith("lan:") ? null : `${this.o.origin}/confirm/${proposalId}`;
  }

  /**
   * Makes a proposal: its parameters checked, its content fixed. It can be confirmed for 15
   * minutes from now, or until `notAfter` (Unix milliseconds) if that is earlier: a device's
   * submission's own exp (5.10). Throws ControlError (bad_request, not_allowed, not_found,
   * line_taken).
   */
  create(
    p: ProposalRequest,
    initiator: { user: string; device: string | null },
    notAfter = Number.POSITIVE_INFINITY,
    /** A proposal id reserved before (passkey.add's registration challenge is bound to it). */
    reservedId?: string,
  ): Submitted {
    return this.insert(this.prepare(p, initiator, notAfter, reservedId), null);
  }

  /**
   * proposal.submit (5.10): `jws` signed by the connection's device key (ES256, the key in its
   * header; its thumbprint must be `device`), payload {kind, params, aud, iat, exp, jti}. Throws
   * ControlError: bad_credential (the signature or the key), bad_request (the payload, a jti
   * used before), not_allowed (a kind a device may not submit, parameters it may not ask for),
   * not_found, line_taken. `rulesVersions`: those the device reads, from its hello (not given: [1]).
   */
  async submitProposal(
    device: string,
    jws: unknown,
    rulesVersions: readonly number[] = [1],
    /** Beside the proposal, not signed: it can only have a confirmation asked for, not left out. */
    withoutKey: unknown = undefined,
  ): Promise<Submitted> {
    if (typeof jws !== "string" || Buffer.byteLength(jws) > MAX_SUBMISSION_BYTES) {
      throw new ControlError(
        "bad_request",
        `proposal is not a JWS of at most ${MAX_SUBMISSION_BYTES / 1024} KiB`,
      );
    }
    const now = this.now();
    let payload: Record<string, unknown>;
    let jkt: string;
    try {
      // typ exactly batolin-proposal+jwt, the device's public key in the header (5.10).
      const verified = verifyJws(jws, {
        typ: SUBMISSION_TYP,
        key: "embedded",
        maxBytes: MAX_SUBMISSION_BYTES,
      });
      payload = verified.payload;
      jkt = verified.jkt as string;
      checkTimes(payload, now);
    } catch (err) {
      if (!(err instanceof JwsError)) throw err;
      // A time claim (exp, nbf) is the payload's: bad_request; anything else, the header's typ
      // among it, is the signature's (5.10: bad_credential).
      if (err.part === "claims") {
        throw new ControlError("bad_request", `the proposal's claims: ${err.message}`);
      }
      throw new ControlError("bad_credential", "the proposal's signature does not verify");
    }
    if (jkt !== device) {
      throw new ControlError("bad_credential", "the proposal is not signed by this device's key");
    }
    const { kind, params, aud, iat, exp, jti } = payload;
    if (aud !== this.o.origin) {
      throw new ControlError("bad_request", "the proposal's aud is not this deployment's address");
    }
    if (
      typeof iat !== "number" ||
      typeof exp !== "number" ||
      !Number.isSafeInteger(iat) ||
      !Number.isSafeInteger(exp) ||
      exp - iat > SUBMISSION_MAX_S ||
      iat > Math.floor(now / 1000) + SUBMISSION_SKEW_S
    ) {
      throw new ControlError("bad_request", "the proposal's iat and exp are not valid");
    }
    if (typeof jti !== "string" || jti.length < 16 || jti.length > 256) {
      throw new ControlError("bad_request", "the proposal's jti is missing or malformed");
    }
    if (typeof kind === "string" && this.o.refused?.kinds.includes(kind) === true) {
      throw new ControlError("not_allowed", `${kind}: ${this.o.refused.why}`);
    }
    if (typeof kind !== "string" || !DEVICE_KINDS.includes(kind)) {
      throw new ControlError("not_allowed", "a device may not submit this kind of proposal");
    }
    const standing = this.o.db
      .prepare("SELECT user, revoked_at FROM devices WHERE id = ?")
      .get(device) as { user: string; revoked_at: string | null } | undefined;
    if (standing === undefined || standing.revoked_at !== null) {
      throw new ControlError("bad_credential", "this device may not submit proposals");
    }
    if (withoutKey !== undefined && typeof withoutKey !== "boolean") {
      throw new ControlError("bad_request", "without_key must be true or false");
    }
    // Confirmable no longer than the submission itself is valid (5.10). Made (checked and
    // canonical) before its jti is spent: a submission refused for its content may come again.
    const prepared = this.prepare(
      { kind, params } as ProposalRequest,
      { user: standing.user, device, rulesVersions },
      exp * 1000,
    );
    const submission = { jti, until: Math.max(exp * 1000, now + 1000) };
    // The device only says that it knows of this; whether it is so is for the hub to see.
    if (withoutKey === true) {
      const done = this.carriedOut(prepared, submission);
      if (done !== null) return done;
    }
    return this.insert(prepared, submission);
  }

  /**
   * line.create carried out as it is submitted, with no confirm key (5.10, decision 0064): on a LAN
   * hub, by a device of its administrator's account, with exactly the rules a line starts with, and
   * no more than WITHOUT_KEY_HOUR of them an hour. Null, and nothing recorded, where any of that is
   * not so: it waits to be confirmed as any other. Such a line is nobody else's to see yet: whoever
   * is to take part in it, a device or a person, is confirmed with the key.
   */
  private carriedOut(
    p: ReturnType<Proposals["prepare"]>,
    submission: { jti: string; until: number },
  ): Submitted | null {
    if (this.o.lanKinds === undefined) return null;
    const content = JSON.parse(p.content) as ProposalContent;
    if (content.kind !== "line.create" || !isAsLinesStart(content.params.rules)) return null;
    const made = this.o.control.inTransaction((ops) => {
      if (!this.isAdministrator(p.userId)) return null;
      const { n } = this.o.db
        .prepare(
          `SELECT count(*) AS n FROM proposals
           WHERE kind = 'line.create' AND user_id = ? AND reason = ? AND decided > ?`,
        )
        .get(p.userId, WITHOUT_KEY, p.now - HOUR_MS) as { n: number };
      if (n >= WITHOUT_KEY_HOUR) return null;
      const submitted = this.insert(p, submission);
      const decided = this.decideIn(ops, p.id, p.userId, p.now, null, () => {
        // Every device of the account is told: one that did not do it sees that it was done.
        addNotice(
          this.o.db,
          p.userId,
          {
            event: "line.created",
            line: content.params.name,
            device_name: p.initiator.device_name,
          },
          p.now,
        );
      });
      if (decided.failure === null) {
        this.o.db.prepare("UPDATE proposals SET reason = ? WHERE id = ?").run(WITHOUT_KEY, p.id);
      }
      return { submitted, decided };
    });
    if (made === null) return null;
    // Its device has the outcome with this reply: no proposal.decided besides.
    const { failure } = this.finishDecided(p.id, made.decided, false);
    const { confirm_by: _nobody, ...rest } = made.submitted;
    return failure === null
      ? { ...rest, state: "confirmed" }
      : { ...rest, state: "failed", reason: failure.code };
  }

  /** Whether `user` is the LAN hub's administrator. */
  private isAdministrator(user: string): boolean {
    const admin = this.o.db.prepare("SELECT value FROM meta WHERE key = 'lan_admin'").get() as
      | { value: string }
      | undefined;
    return admin?.value === user;
  }

  /**
   * proposal.get (5.10): the state of a proposal the device submitted, with the reason when it
   * failed or was cancelled; not_found otherwise.
   */
  proposalState(device: string, proposalId: unknown): Decision {
    const r =
      typeof proposalId === "string"
        ? (this.o.db
            .prepare(
              "SELECT state, reason, expires FROM proposals WHERE id = ? AND initiator_device = ?",
            )
            .get(proposalId, device) as
            | { state: ProposalState; reason: string | null; expires: number }
            | undefined)
        : undefined;
    if (r === undefined) throw new ControlError("not_found", "no such proposal of this device");
    if (r.state === "pending" && r.expires <= this.now()) return { state: "expired" };
    return decision(r.state, r.reason);
  }

  /**
   * Called with each proposal that entered pending, left it (confirmed, rejected, cancelled,
   * voided, failed) or whose confirmer changed (5.11 proposals.changed); not with one expired
   * (devices drop those by expires_at). After the current work (a microtask): once what changed
   * it is committed.
   */
  onPendingChanged(listener: (proposalId: string) => void): () => void {
    this.pendingListeners.add(listener);
    return () => this.pendingListeners.delete(listener);
  }

  /** Tells onPendingChanged's listeners of `proposalId`, after the current work. */
  notifyPendingChanged(proposalId: string): void {
    if (this.pendingListeners.size === 0) return;
    queueMicrotask(() => {
      for (const l of [...this.pendingListeners]) {
        try {
          l(proposalId);
        } catch (err) {
          this.log(`a proposals.changed listener failed: ${String(err)}`);
        }
      }
    });
  }

  /** Called with each decided proposal a device submitted (proposal.decided goes to it alone). */
  onDecided(listener: DecidedListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The proposal, whatever its state; null when there is none. */
  get(proposalId: string): StoredProposal | null {
    const r = this.o.db.prepare("SELECT * FROM proposals WHERE id = ?").get(proposalId) as
      | Record<string, unknown>
      | undefined;
    if (r === undefined) return null;
    return {
      id: r["id"] as string,
      content: JSON.parse(r["content"] as string) as ProposalContent,
      // From the content itself, so what is confirmed is what is shown and performed.
      contentHash: sha256(r["content"] as string).toString("base64url"),
      userId: r["user_id"] as string,
      initiatorDevice: (r["initiator_device"] as string | null) ?? null,
      expires: r["expires"] as number,
      state: r["state"] as ProposalState,
      reason: (r["reason"] as string | null) ?? null,
    };
  }

  /**
   * The proposal if `userId` may act on it now (the page's options, confirm and refuse): theirs,
   * pending, not expired, its initiating device not revoked. Null otherwise. What the page shows
   * is viewable()'s.
   */
  confirmable(userId: string, proposalId: string): StoredProposal | null {
    const p = this.get(proposalId);
    if (p === null || this.confirmerOf(p) !== userId || p.state !== "pending") return null;
    if (p.expires <= this.now()) return null;
    if (p.initiatorDevice !== null && this.revoked(p.initiatorDevice)) return null;
    return p;
  }

  /**
   * The proposal as its user may see it whatever its state (the page shows a decided one with
   * its state and reason, 5.10), the state as it stands now: past its time it reads expired, its
   * device revoked it reads cancelled. Null for anyone else.
   */
  viewable(userId: string, proposalId: string): StoredProposal | null {
    const p = this.get(proposalId);
    if (p === null || this.confirmerOf(p) !== userId) return null;
    if (p.state !== "pending") return p;
    if (p.initiatorDevice !== null && this.revoked(p.initiatorDevice)) {
      return { ...p, state: "cancelled", reason: "initiator_revoked" };
    }
    if (p.expires <= this.now()) return { ...p, state: "expired" };
    return p;
  }

  /**
   * Confirms the proposal (its passkey assertion already checked) and performs it, in one
   * transaction. Performing it can still fail (the line name taken since, the device's user no
   * longer owning a line): all is rolled back, and the proposal is failed with the error's code
   * as its reason.
   */
  confirm(
    userId: string,
    proposalId: string,
    /** The name of the device it is confirmed on (a LAN hub's; null on a page): notices' `by`. */
    by: string | null = null,
  ): Confirmation {
    const now = this.now();
    let decided: Decided;
    try {
      decided = this.o.control.inTransaction((ops) =>
        this.decideIn(ops, proposalId, userId, now, by),
      );
    } catch (err) {
      if (err instanceof NotPending) return { ok: false, state: "not_pending" };
      throw err;
    }
    const { failure, secret } = this.finishDecided(proposalId, decided, true);
    if (failure !== null) {
      return { ok: false, state: "failed", reason: failure.code, message: failure.message };
    }
    return secret === undefined ? { ok: true } : { ok: true, ...secret };
  }

  /**
   * Marks the pending proposal confirmed and performs it, in the caller's transaction; `also`, with
   * what it does, only where that succeeds. Throws NotPending.
   */
  private decideIn(
    ops: ConfirmedOps,
    proposalId: string,
    userId: string,
    now: number,
    by: string | null,
    also: () => void = () => {},
  ): Decided {
    // user_id: the column confirmerOf reads; changing one changes the other.
    const r = this.o.db
      .prepare(
        `UPDATE proposals SET state = 'confirmed', decided = ?1, announced = 1
         WHERE id = ?2 AND user_id = ?3 AND state = 'pending' AND expires > ?1
           AND (initiator_device IS NULL OR EXISTS (
             SELECT 1 FROM devices d
             WHERE d.id = proposals.initiator_device AND d.revoked_at IS NULL))
         RETURNING content, initiator_device`,
      )
      .get(now, proposalId, userId) as
      | { content: string; initiator_device: string | null }
      | undefined;
    if (r === undefined) throw new NotPending();
    const content = JSON.parse(r.content) as ProposalContent;
    const decided: Decided = {
      ...{ initiator: r.initiator_device, voided: [], done: [], failure: null },
      secret: undefined,
    };
    try {
      // Under a savepoint: a failure undoes the operation alone, and the proposal is
      // recorded as failed in this same transaction (5.10).
      ops.attempt(() => {
        // First: a line or an account removed takes what is about it with it, for that reason.
        decided.done = this.superseded(proposalId, content, userId, now);
        decided.secret = this.perform(proposalId, content, userId, ops, now, by);
        if (content.kind === "device.revoke") {
          // Its pending proposals are cancelled with the revocation, in this transaction.
          decided.voided.push(...this.voidPending(content.params.device, now));
        }
        also();
      });
    } catch (err) {
      if (!(err instanceof ControlError)) throw err;
      decided.failure = err;
      this.o.db
        .prepare(
          // Marked told already, by the confirmation's UPDATE in this transaction.
          "UPDATE proposals SET state = 'failed', reason = ? WHERE id = ?",
        )
        .run(err.code, proposalId);
    }
    return decided;
  }

  /** Tells whom a decision concerns, once its transaction is committed; `tell`: its device too. */
  private finishDecided(proposalId: string, decided: Decided, tell: boolean): Decided {
    const { initiator, voided, done, failure } = decided;
    this.notifyPendingChanged(proposalId);
    for (const v of voided) this.notifyPendingChanged(v);
    if (failure !== null) {
      if (tell && initiator !== null) {
        this.decided(initiator, proposalId, { state: "failed", reason: failure.code });
      }
      this.log(`proposal ${proposalId} confirmed but failed: ${failure.code}: ${failure.message}`);
      return decided;
    }
    if (tell && initiator !== null) this.decided(initiator, proposalId, { state: "confirmed" });
    for (const v of voided) this.announceVoided(v);
    this.announceCancelled(done);
    return decided;
  }

  /** Those waiting that something else carried out made void: whoever looks at them is told. */
  private announceCancelled(done: readonly Cancelled[]): void {
    for (const { id, device, reason } of done) {
      this.notifyPendingChanged(id);
      if (device !== null) this.decided(device, id, { state: "cancelled", reason });
    }
  }

  /**
   * `line.leave` (5.10, decision record 0063): a collaborator leaves `line`, from `device` of theirs,
   * with no proposal and nobody confirming. It only takes from what they may do. All that their own
   * confirmed collaborator.remove does, and in the same way: the notices, what waits about it void,
   * the invitations. The owner cannot leave a line of their own: it would have none.
   */
  leaveLine(by: { user: string; device: string }, line: unknown): void {
    if (typeof line !== "string" || !isName(line)) {
      throw new ControlError("bad_request", "line must be a line name");
    }
    const { db } = this.o;
    const now = this.now();
    let done: Cancelled[] = [];
    this.o.control.inTransaction((ops) => {
      const row = db.prepare("SELECT owner FROM lines WHERE name = ?").get(line) as
        | { owner: string }
        | undefined;
      if (row?.owner === by.user) {
        throw new ControlError("not_allowed", `the owner of ${line} cannot leave it`);
      }
      const account = stableIdOf(db, by.user);
      // One word for a line there is none of and one of others': which there are is not told.
      if (row === undefined || account === null || collaboratorOn(db, line, by.user) === null) {
        throw new ControlError("not_found", `you do not take part in ${line}`);
      }
      const content = {
        kind: "collaborator.remove",
        initiator: { user: by.user, device: by.device },
        params: { line, user: account },
      } as unknown as ProposalContent;
      done = this.superseded("", content, by.user, now);
      this.perform("", content, by.user, ops, now);
    });
    this.announceCancelled(done);
  }

  /** A person's refusal on the page; false when it is not pending (or not theirs) any more. */
  reject(userId: string, proposalId: string): boolean {
    // user_id: the column confirmerOf reads; changing one changes the other.
    const r = this.o.db
      .prepare(
        `UPDATE proposals SET state = 'rejected', decided = ?1, announced = 1
         WHERE id = ?2 AND user_id = ?3 AND state = 'pending' AND expires > ?1
         RETURNING initiator_device`,
      )
      .get(this.now(), proposalId, userId) as { initiator_device: string | null } | undefined;
    if (r === undefined) return false;
    this.notifyPendingChanged(proposalId);
    if (r.initiator_device !== null) {
      this.decided(r.initiator_device, proposalId, { state: "rejected" });
    }
    return true;
  }

  /**
   * Tells devices of decisions this process did not make (another process's: the administrator's
   * passkey reset, say), which it learns by polling. Each is claimed by a conditional UPDATE
   * before it is told, so it is told once; decisions made here were marked told when made.
   */
  announceDecided(): void {
    const rows = this.o.db
      .prepare(
        `SELECT id, initiator_device, state, reason FROM proposals
         WHERE announced = 0 AND state != 'pending' AND initiator_device IS NOT NULL
         ORDER BY decided LIMIT 100`,
      )
      .all() as {
      id: string;
      initiator_device: string;
      state: ProposalState;
      reason: string | null;
    }[];
    const claim = this.o.db.prepare(
      "UPDATE proposals SET announced = 1 WHERE id = ? AND announced = 0",
    );
    for (const r of rows) {
      if (Number(claim.run(r.id).changes) === 1) {
        this.notifyPendingChanged(r.id);
        this.decided(r.initiator_device, r.id, decision(r.state, r.reason));
      }
    }
  }

  /**
   * Records pending proposals past their time as expired, and tells their devices; removes
   * decided proposals kept 30 days (a guardrail on storage, 5.10).
   */
  sweep(): void {
    const now = this.now();
    this.o.db
      .prepare("DELETE FROM proposals WHERE state != 'pending' AND decided <= ?")
      .run(now - DECIDED_KEEP_MS);
    const rows = this.o.db
      .prepare(
        `UPDATE proposals SET state = 'expired', decided = ?1, announced = 1
         WHERE state = 'pending' AND expires <= ?1 RETURNING id, initiator_device`,
      )
      .all(now) as { id: string; initiator_device: string | null }[];
    for (const r of rows) {
      if (r.initiator_device !== null) this.decided(r.initiator_device, r.id, { state: "expired" });
    }
  }

  // ---- inside ----

  /**
   * A proposal checked and in its canonical form, not yet recorded. Text that is not valid
   * Unicode (a lone surrogate in the rules, say) cannot be canonical: bad_request.
   */
  private prepare(
    p: ProposalRequest,
    by: Submitter,
    notAfter: number,
    reservedId?: string,
  ): {
    id: string;
    kind: string;
    content: string;
    initiator: Initiator;
    /** Who made it, as the hub knows them (users.id): the table's user_id, what is decided on. */
    userId: string;
    now: number;
    expires: number;
  } {
    if (by.device !== null && !DEVICE_KINDS.includes(p.kind)) {
      throw new ControlError("not_allowed", "a device may not make this kind of proposal");
    }
    const params = this.checkParams(p, by);
    // The content names the user as devices and people know them: their stable identifier
    // (5.10, lan:<name> on a LAN hub), never the hub's own id for them. What is decided on is the
    // table's user_id (insert), not the content.
    const stable = stableIdOf(this.o.db, by.user);
    if (stable === null) throw new ControlError("internal", "the user has no stable identifier");
    // The device's name as it is now (5.10): the content keeps it, whatever it is renamed to. A
    // device asking to be approved is not recorded yet: it is named as it named itself.
    const initiator: Initiator =
      p.kind === "device.approve"
        ? { user: stable, device: p.params.device, device_name: p.params.device_name }
        : {
            user: stable,
            device: by.device,
            device_name: by.device === null ? null : this.deviceName(by.device),
          };
    const now = this.now();
    const expires = Math.min(now + PROPOSAL_MS, notAfter);
    const id = reservedId ?? newProposalId();
    let content: string;
    try {
      content = canonicalize({
        v: 1,
        proposal_id: id,
        kind: p.kind,
        params,
        initiator,
        created: Math.floor(now / 1000),
        exp: Math.floor(expires / 1000),
        origin: this.o.origin,
      });
    } catch (err) {
      if (err instanceof JcsError) {
        throw new ControlError(
          "bad_request",
          `the proposal is not valid JSON text: ${err.message}`,
        );
      }
      throw err;
    }
    return { id, kind: p.kind, content, initiator, userId: by.user, now, expires };
  }

  /**
   * Records a prepared proposal. A device's: at most PENDING_PER_DEVICE pending (limit_reached),
   * counted in the same transaction as the insert so concurrent submissions cannot pass it, and
   * its submission's jti spent there too (only when it is taken).
   */
  private insert(
    p: ReturnType<Proposals["prepare"]>,
    submission: { jti: string; until: number } | null,
  ): Submitted {
    const db = this.o.db;
    // A device asking to be approved is not recorded, so not a submitting device: no pending
    // limit, no revocation to cancel it, nothing to tell it (it polls the token endpoint).
    const device = p.kind === "device.approve" ? null : p.initiator.device;
    // Inside the caller's transaction when there is one (the code claimed with it): theirs to
    // commit or roll back.
    const own = !db.isTransaction;
    if (own) db.exec("BEGIN IMMEDIATE");
    try {
      if (device !== null) {
        const pending = db
          .prepare(
            `SELECT count(*) AS n FROM proposals
             WHERE initiator_device = ? AND state = 'pending' AND expires > ?`,
          )
          .get(device, p.now) as { n: number };
        if (pending.n >= PENDING_PER_DEVICE) {
          throw new ControlError(
            "limit_reached",
            `a device may have ${PENDING_PER_DEVICE} proposals waiting at once`,
          );
        }
      }
      // Kept until it expires (5.10), so the same submission is not taken twice.
      if (
        submission !== null &&
        device !== null &&
        !rememberJti(db, device, `proposal:${submission.jti}`, submission.until)
      ) {
        throw new ControlError("bad_request", "this proposal was submitted already");
      }
      db.prepare(
        `INSERT INTO proposals (id, kind, content, user_id, initiator_device, created, expires)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(p.id, p.kind, p.content, p.userId, device, p.now, p.expires);
      if (own) db.exec("COMMIT");
    } catch (err) {
      if (own && db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
    this.notifyPendingChanged(p.id);
    const made: Submitted = { proposal_id: p.id, confirm_url: this.confirmUrl(p.id) };
    // A LAN hub says who confirms it (5.11), for the command that submitted it to say.
    if (this.o.origin.startsWith("lan:")) {
      const by = this.confirmBy(p.id);
      if (by !== null) made.confirm_by = by;
    }
    return made;
  }

  /**
   * The account that confirms a proposal (5.10 the table of kinds: the one whose proposal it is,
   * recorded when it is made; the line's owner for line.rules, which only the owner may submit).
   * confirmable, viewable and confirm_by go by it; the SQL of confirm and reject here, and of a
   * LAN hub's proposal.list (hub/lan/confirming.ts), reads the same column (user_id) directly:
   * changing this changes those with it.
   */
  confirmerOf(p: StoredProposal): string {
    return p.userId;
  }

  /**
   * Who confirms a LAN hub's proposal now (5.11 confirm_by): its confirmer's account
   * (`lan:<name>`), on any of its devices, or on the one that joins a line with an invitation
   * accepted (joiningDevice). A hub.handover's administrator first too; the target
   * device's turn is said by the first confirmation's reply.
   */
  confirmBy(proposalId: string): ConfirmBy | null {
    const p = this.get(proposalId);
    if (p === null) return null;
    const r = this.o.db
      .prepare("SELECT name FROM lan_accounts WHERE user_id = ?")
      .get(this.confirmerOf(p)) as { name: string } | undefined;
    // No local account for it: not said (never `lan:undefined`).
    return r === undefined
      ? null
      : { account: `lan:${r.name}`, device_name: joiningDevice(p.content)?.name ?? null };
  }

  /**
   * Performs a confirmed proposal inside the confirmation's transaction (and its savepoint), from
   * its content alone. Returns a join key just issued. What it finds no longer holds (the last
   * passkey, a credential recorded meanwhile) throws ControlError: the proposal fails.
   */
  private perform(
    proposalId: string,
    content: ProposalContent,
    /** Who made it (the table's user_id; the confirm matched it): what is decided on. */
    user: string,
    ops: ConfirmedOps,
    now: number,
    by: string | null = null,
  ): Secret | undefined {
    switch (content.kind) {
      case "device.approve":
        // A rejoin (5.11): the device as it is, its mark cleared; nothing registered anew.
        if (content.params.rejoin === true) {
          this.lanKinds().rejoined(content.params.device, now);
          this.o.approvingIn?.(proposalId, content.params, by);
          return undefined;
        }
        // The device recorded (or revived) as the confirming user's, its devices told.
        registerDeviceIn(this.o.db, ops, {
          device: content.params.device,
          user,
          name: content.params.device_name,
          by: "device_code",
          now,
          ...(this.o.approvingIn === undefined ? {} : { proposal: proposalId }),
        });
        this.o.approvingIn?.(proposalId, content.params, by);
        return undefined;
      case "device.revoke":
        // Judged again when performed: the administrator's other devices may be gone since.
        this.notTheAdministratorsLast(content.params.device);
        ops.revokeDevice(content.params.device, by);
        return undefined;
      case "line.create": {
        ops.createLine(user, content.params);
        const joining = content.params.joining ?? null;
        if (joining !== null) {
          // In this same transaction: the device that submitted it takes part in the line too,
          // besides the lines it took part in (a device.lines adding it). A device revoked
          // since fails the whole proposal (not_allowed): nothing is created.
          this.joins(ops, joining.device, content.params.name);
        }
        return undefined;
      }
      case "line.rules":
        this.o.lanKinds?.invites.rulesConfirmed(user, content.params, now);
        ops.changeRules(user, content.params);
        return undefined;
      case "invite.create": {
        if (this.o.lanKinds !== undefined) {
          this.o.lanKinds.invites.invite(ops, user, content.params, proposalId, now);
          return undefined;
        }
        // Shown once on the result page; never sent to the device, nor into any event (5.10).
        const code = ops.createInvite(user, content.params, proposalId);
        return { invite_url: `${this.o.origin}/invite/${code}` };
      }
      case "invite.revoke":
        this.o.lanKinds?.invites.stillOpen(content.params.invite_id, now);
        ops.revokeInvite(user, content.params);
        return undefined;
      case "invite.accept":
        ops.acceptInvite(user, content.params);
        // The device it was accepted on, in the same transaction, as for line.create.
        if (content.params.joining != null) {
          this.joins(ops, content.params.joining.device, content.params.line);
        }
        this.o.lanKinds?.invites.accepted(ops, content.params.invite_id, now);
        return undefined;
      case "collaborator.remove": {
        const gone = ops.removeCollaborator(user, content.params);
        this.o.lanKinds?.invites.left(content.params.line, content.params.user);
        this.tellOffLine(content.params.line, gone, user, content.initiator.device, now);
        return undefined;
      }
      case "line.remove":
        this.removeLine(proposalId, content.params, user, ops, now, by);
        return undefined;
      case "device.lines": {
        // Compare and swap (0029), in this transaction: the device's lines now must be the ones
        // it was made against, as a set; otherwise the whole proposal fails, nothing changed (a
        // line joined meanwhile is not left silently). One made before base was added cannot be
        // compared: it fails the same way, and is made again.
        const base = content.params.base;
        const now = (
          this.o.db
            .prepare("SELECT line FROM device_lines WHERE device = ? ORDER BY line")
            .all(content.params.device) as { line: string }[]
        ).map((r) => r.line);
        const same =
          base !== undefined &&
          new Set(base).size === now.length &&
          now.every((l) => base.includes(l));
        if (!same) {
          throw new ControlError(
            "lines_changed",
            "the device's lines changed since the proposal was made: submit it again",
          );
        }
        ops.setDeviceLines(content.params.device, content.params.lines);
        return undefined;
      }
      case "join_key.issue": {
        // At least 256 random bits (5.10), kept by its hash only; the key itself goes back to
        // the confirming page alone.
        const key = `bjk_${randomBytes(32).toString("base64url")}`;
        this.o.db
          .prepare(
            `INSERT INTO join_keys (key_hash, user_id, device_name, proposal_id, created, expires)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            sha256(key).toString("base64url"),
            user,
            content.params.device_name,
            proposalId,
            now,
            now + content.params.expires_in * 1000,
          );
        return { join_key: key };
      }
      case "passkey.add": {
        this.passkeyKinds().add(user, content.params);
        return undefined;
      }
      case "passkey.remove": {
        this.passkeyKinds().remove(user, content.params.credential_id);
        return undefined;
      }
      case "hub.handover": {
        this.lanKinds().handover(proposalId, content.params, now);
        return undefined;
      }
      case "hub.rekey": {
        this.lanKinds().rekey(proposalId, { user }, now);
        return undefined;
      }
      case "device.rejoin": {
        this.lanKinds().rejoin(proposalId, content.params, now);
        return undefined;
      }
      case "user.add":
        return this.addUser(proposalId, content.params, user, ops, now);
      case "user.reset":
        return this.lanKinds().resetUser(content.params, now, by);
      case "user.remove":
        return this.removeUser(proposalId, content.params, ops, now, by);
      case "invite.open":
        this.lanKinds().invites.open(ops, user, content.params, now);
        return undefined;
    }
  }

  /**
   * user.add, and the invitation asked for along with it (5.11 "一次做完"), in the one transaction: the
   * devices that never connected gone and the code made first, so that nothing is opened at once on
   * account of a computer that is let go here.
   */
  private addUser(
    proposalId: string,
    params: UserAddParams,
    user: string,
    ops: ConfirmedOps,
    now: number,
  ): Secret {
    const lan = this.lanKinds();
    const secret = lan.addUser(params, now);
    if (params.invite !== undefined) {
      const bind = `lan:${params.name}`;
      const whole = { ...params.invite, bind, bind_shown: params.name, devices: [] };
      lan.invites.invite(ops, user, whole, proposalId, now);
    }
    return secret;
  }

  /**
   * user.remove (5.11 "删除账号"), in the one transaction.
   */
  private removeUser(
    proposalId: string,
    p: UserRemoveParams,
    ops: ConfirmedOps,
    now: number,
    by: string | null,
  ): Secret {
    const lan = this.lanKinds();
    const r = lan.toRemove(p);
    takeAway(ops, r, {
      revoked: (device) => this.voidPending(device, now),
      lineGone: (line, gone) =>
        this.lineGone(proposalId, line, gone, now, { by: null, removed: r.stable }),
    });
    const about = Object.entries(ABOUT_ACCOUNT).filter(([, key]) => key !== null);
    const named: Record<string, readonly string[]> = {
      user: [r.stable],
      bind: [r.stable],
      name: [p.name],
      device: r.devices,
    };
    const cancel = this.o.db.prepare(
      `UPDATE proposals SET state = 'cancelled', reason = 'user_removed', announced = 0, decided = ?1
       WHERE state = 'pending' AND id != ?2 AND (user_id = ?3 OR (kind = ?4
         AND json_extract(content, '$.params.' || ?5) IN (SELECT value FROM json_each(?6))))
       RETURNING id`,
    );
    for (const [kind, key] of about) {
      const values = JSON.stringify(named[key as string]);
      const ids = cancel.all(now, proposalId, r.user, kind, key, values) as { id: string }[];
      for (const { id } of ids) this.notifyPendingChanged(id);
    }
    return { removed: lan.forgetUser(r, by, now) };
  }

  /** `device` takes part in `line` too, besides the lines it does already. */
  private joins(ops: ConfirmedOps, device: string, line: string): void {
    const had = (
      this.o.db
        .prepare("SELECT line FROM device_lines WHERE device = ? ORDER BY line")
        .all(device) as { line: string }[]
    ).map((r) => r.line);
    ops.setDeviceLines(device, [...had, line]);
  }

  /**
   * Every pending proposal but `except` recorded as cancelled with `reason` (a LAN hub entering
   * its hand-over: hub_moved), in the caller's transaction; their devices are told by
   * announceDecided once it is committed (announced left 0).
   */
  cancelPending(reason: string, except: string, now: number = this.now()): number {
    const ids = this.o.db
      .prepare(
        `UPDATE proposals SET state = 'cancelled', reason = ?, announced = 0, decided = ?
         WHERE state = 'pending' AND id != ? RETURNING id`,
      )
      .all(reason, now, except) as { id: string }[];
    for (const r of ids) this.notifyPendingChanged(r.id);
    return ids.length;
  }

  /**
   * Cancels a pending proposal with `reason` (a LAN hub's join_rejected: the join it approves was
   * cleared), in the caller's transaction if there is one. Whether it was pending.
   */
  cancel(proposalId: string, reason: string): boolean {
    const done =
      Number(
        this.o.db
          .prepare(
            `UPDATE proposals SET state = 'cancelled', reason = ?, announced = 1, decided = ?
             WHERE id = ? AND state = 'pending'`,
          )
          .run(reason, this.now(), proposalId).changes,
      ) === 1;
    if (done) this.notifyPendingChanged(proposalId);
    return done;
  }

  /**
   * `line.remove`, confirmed (5.10, decision 0047), in the confirmation's transaction: the line
   * goes; the proposals still waiting that are about it alone are void (line_removed); a notice
   * for each of the owner's devices and each collaborator's, naming the devices of that user
   * that took part in it.
   */
  private removeLine(
    proposalId: string,
    p: LineRemoveParams,
    user: string,
    ops: ConfirmedOps,
    now: number,
    by: string | null,
  ): void {
    const gone = ops.removeLine(user, {
      line: p.line,
      shown: {
        devices: p.devices_shown.map((d) => d.device),
        collaborators: p.collaborators_shown.map((c) => ({ user: c.user, devices: c.devices })),
      },
    });
    this.lineGone(proposalId, p.line, gone, now, { by });
  }

  /**
   * What follows from a line removed: the proposals waiting that are about it alone are void; whoever
   * took part is told, its owner too unless the line went with the owner's account, `removed`.
   */
  private lineGone(
    proposalId: string,
    line: string,
    gone: RemovedLine,
    now: number,
    told: { by: string | null; removed?: string },
  ): void {
    const waiting = this.o.db
      .prepare(
        `UPDATE proposals SET state = 'cancelled', reason = 'line_removed', announced = 0, decided = ?
         WHERE state = 'pending' AND id != ?
           AND kind IN ('line.rules', 'invite.create', 'collaborator.remove', 'line.remove')
           AND json_extract(content, '$.params.line') = ? RETURNING id`,
      )
      .all(now, proposalId, line) as { id: string }[];
    for (const w of waiting) this.notifyPendingChanged(w.id);
    tellLineGone(this.o.db, line, gone, { proposalId, ...told, now });
  }

  /**
   * Who is told of a person off a line (5.10): them, on all their devices; and its owner, when they
   * left by themselves. Nobody else on the line. Not of an account removed (removeUser).
   */
  private tellOffLine(
    line: string,
    gone: RemovedCollaborator,
    by: string,
    initiator: string | null,
    now: number,
  ): void {
    const { db } = this.o;
    const { owner, user, version } = gone;
    const self = by === user;
    if (self) {
      const account = stableIdOf(db, user) ?? user;
      addNotice(db, owner, { event: "collaborator.left", line, account }, now);
    }
    const account = stableIdOf(db, owner) ?? owner;
    addNotice(
      db,
      user,
      {
        ...{ event: "collaborator.removed", line, version, account, self },
        devices: gone.devices,
        // Whoever leaves has just been told there: its status need not say so.
        asked_on: self ? initiator : null,
      },
      now,
    );
  }

  /**
   * `content` is being carried out, in the same transaction: the others of `user` that wait to have the same
   * done are void. With somebody off a line, so are, whoever asked for them, those to take them off
   * it, and to open seats of it to them; not an invitation, which may be what brings them back.
   */
  private superseded(
    proposalId: string,
    content: ProposalContent,
    user: string,
    now: number,
  ): Cancelled[] {
    const params = content.params as unknown as Record<string, unknown>;
    const cancel = (kind: ProposalKind, reason: string, whose: string | null): Cancelled[] => {
      const keys = SAME_OBJECT[kind];
      // One that names nobody (an invitation for whoever has its link) is no other's like.
      if (keys === null || keys.some((k) => typeof params[k] !== "string")) return [];
      const same = keys.map((k) => `AND json_extract(content, '$.params.${k}') = ?`).join(" ");
      return (
        this.o.db
          .prepare(
            `UPDATE proposals SET state = 'cancelled', reason = ?, announced = 1, decided = ?
             WHERE state = 'pending' AND id != ? AND kind = ? AND user_id = coalesce(?, user_id) ${same}
             RETURNING id, initiator_device`,
          )
          .all(reason, now, proposalId, kind, whose, ...keys.map((k) => params[k] as string)) as {
          id: string;
          initiator_device: string | null;
        }[]
      ).map((r) => ({ id: r.id, device: r.initiator_device, reason }));
    };
    if (content.kind !== "collaborator.remove") return cancel(content.kind, SUPERSEDED, user);
    return [
      ...cancel("collaborator.remove", SUPERSEDED, null),
      ...cancel("invite.open", COLLABORATOR_GONE, null),
    ];
  }

  /** Marks the device's pending proposals cancelled (initiator_revoked); their ids. */
  private voidPending(device: string, now: number): string[] {
    return (
      this.o.db
        .prepare(
          `UPDATE proposals SET state = 'cancelled', reason = 'initiator_revoked', announced = 1, decided = ?
           WHERE initiator_device = ? AND state = 'pending' RETURNING id`,
        )
        .all(now, device) as { id: string }[]
    ).map((r) => r.id);
  }

  /** A revocation committed elsewhere: its device's pending proposals are recorded as void. */
  private voidFor(device: string): void {
    for (const id of this.voidPending(device, this.now())) {
      this.notifyPendingChanged(id);
      this.announceVoided(id);
    }
  }

  private announceVoided(proposalId: string): void {
    const p = this.get(proposalId);
    if (p?.initiatorDevice) {
      this.decided(p.initiatorDevice, proposalId, {
        state: "cancelled",
        reason: "initiator_revoked",
      });
    }
  }

  private decided(device: string, proposalId: string, d: Decision): void {
    for (const l of [...this.listeners]) {
      try {
        l(device, proposalId, d);
      } catch (err) {
        this.log(`a proposal.decided listener failed: ${String(err)}`);
      }
    }
  }

  private revoked(device: string): boolean {
    const r = this.o.db.prepare("SELECT revoked_at FROM devices WHERE id = ?").get(device) as
      | { revoked_at: string | null }
      | undefined;
    return r === undefined || r.revoked_at !== null;
  }

  /**
   * The parameters, checked for the kind and the initiating user: exactly the keys 5.10 lists,
   * of their types; a device that is the user's and not revoked; a line name free and first
   * rules the control plane takes (checkCloudRules); lines the user owns. Returns them as the
   * content holds them.
   */
  private checkParams(p: ProposalRequest, by: Submitter): ProposalParams["params"] {
    const user = by.user;
    const params = p.params as unknown;
    if (typeof params !== "object" || params === null || Array.isArray(params)) {
      throw new ControlError("bad_request", "params is not an object");
    }
    const given = params as Record<string, unknown>;
    const only = (keys: string[]) => {
      const extra = Object.keys(given).filter((k) => !keys.includes(k));
      if (extra.length > 0) throw new ControlError("bad_request", `unknown params: ${extra}`);
      for (const k of keys) {
        if (!(k in given)) throw new ControlError("bad_request", `params.${k} is missing`);
      }
    };
    switch (p.kind) {
      case "device.approve": {
        const g = given as Record<string, unknown>;
        // By deployment: a LAN hub's (approvingIn given) carries both, always; a public
        // deployment's neither. An approval without a confirm key would register a device
        // without one.
        const lan = this.o.approvingIn !== undefined;
        // A LAN hub's rejoin (join.claim makes it) carries rejoin: true and the account.
        const rejoin = lan && "rejoin" in g;
        only([
          "device_name",
          "device",
          "authorized_at",
          "source",
          ...(lan ? ["confirm_key", "check_code"] : []),
          ...(rejoin ? ["rejoin", "account", "on_behalf"] : []),
        ]);
        if (
          rejoin &&
          (g["rejoin"] !== true ||
            typeof g["on_behalf"] !== "boolean" ||
            typeof g["account"] !== "string" ||
            !/^lan:[a-z0-9][a-z0-9._-]{0,31}$/.test(g["account"]))
        ) {
          throw new ControlError("bad_request", "params are not a rejoin's");
        }
        if (
          typeof g["device_name"] !== "string" ||
          typeof g["device"] !== "string" ||
          !/^[A-Za-z0-9_-]{43}$/.test(g["device"]) ||
          typeof g["authorized_at"] !== "number" ||
          !Number.isSafeInteger(g["authorized_at"]) ||
          typeof g["source"] !== "string" ||
          (lan &&
            (typeof g["confirm_key"] !== "string" ||
              !/^[A-Za-z0-9_-]{43}$/.test(g["confirm_key"]) ||
              typeof g["check_code"] !== "string" ||
              !/^[0-9A-Z]{5}-[0-9A-Z]{5}$/.test(g["check_code"])))
        ) {
          throw new ControlError("bad_request", "params are not a device authorization's");
        }
        return given as unknown as DeviceApproveParams;
      }
      case "device.revoke": {
        // {device} or {device_name} (5.10, as device.rejoin): a name only among this account's
        // devices; another account's device, or none, not_found alike (no probing).
        const none = this.noneToRevoke(user);
        const d = namedDevice(this.o.db, "device.revoke", user, given, () => none);
        if (d === undefined || d.user !== user) throw none;
        if (d.revoked_at !== null) throw new ControlError("not_allowed", "the device is revoked");
        this.notTheAdministratorsLast(d.id);
        return { device: d.id, device_name: d.name };
      }
      case "line.create": {
        only(["name", "rules"]);
        const { name, rules } = given;
        if (typeof name !== "string" || typeof rules !== "string") {
          throw new ControlError("bad_request", "params.name and params.rules are strings");
        }
        // devices_shown is the cloud's to add: given by the initiator, it is an unknown param.
        const parsed = checkNewLine(this.o.db, { name, rules }, user);
        if (this.o.db.prepare("SELECT 1 FROM lines WHERE name = ?").get(name) !== undefined) {
          // In use: whose is not said (5.10).
          throw new ControlError("line_taken", "the line name is in use");
        }
        // The device that submits it joins the line with it (5.10), named as it is now; one
        // given by the device itself is an unknown param above (bad_request).
        const joining =
          by.device === null
            ? null
            : {
                device: by.device,
                name: (
                  this.o.db.prepare("SELECT name FROM devices WHERE id = ?").get(by.device) as {
                    name: string;
                  }
                ).name,
              };
        return {
          name,
          rules,
          devices_shown: this.devicesShown(parsed.devices.map((d) => d.device)),
          joining,
        };
      }
      case "line.rules": {
        // The cloud adds previous, devices_shown, users_shown and names_released: given, they are
        // unknown.
        only(["line", "base", "rules"]);
        const { line, base, rules } = given;
        if (typeof line !== "string" || typeof base !== "string" || typeof rules !== "string") {
          throw new ControlError(
            "bad_request",
            "params.line, params.base and params.rules are strings",
          );
        }
        if (by.device === null) {
          throw new ControlError("not_allowed", "rules are changed from a device only");
        }
        if (!isName(line)) throw new ControlError("bad_request", "params.line is not a line name");
        const joined = this.o.db
          .prepare("SELECT 1 FROM device_lines WHERE device = ? AND line = ?")
          .get(by.device, line);
        // Not taking part, or no such line: the same answer (5.10).
        if (joined === undefined)
          throw new ControlError("not_joined", `not taking part in ${line}`);
        const l = this.o.db
          .prepare(
            "SELECT l.owner, l.rules_version, r.text FROM lines l JOIN line_rules r ON r.line = l.name WHERE l.name = ?",
          )
          .get(line) as { owner: string; rules_version: string; text: string };
        if (l.owner !== user) {
          throw new ControlError("not_allowed", `only the owner of ${line} changes its rules`);
        }
        if (base !== l.rules_version) {
          throw new ControlError(
            "rules_changed",
            `the rules of ${line} changed since ${base}: pull them and edit again`,
          );
        }
        // What this device was not given is not in what it sends either, and nobody would see that
        // it went (4.15).
        if (leftOutFor(l.text, by.rulesVersions ?? [1])) {
          throw new ControlError(
            "not_allowed",
            `the rules of ${line} have parts that the batolin on this device cannot read, and changing them from here would remove those: upgrade batolin on this device, or change them from one that is up to date`,
          );
        }
        const next = checkCloudRules(this.o.db, rules, line, l.owner);
        // Only the layout or the order of keys changed: nothing to confirm.
        if (canonicalize(JSON.parse(rules)) === canonicalize(JSON.parse(l.text))) {
          throw new ControlError(
            "bad_request",
            "the new rules are the rules now, laid out otherwise",
          );
        }
        // The rules now, only read: a device they still bind may be revoked since (5.10: the new
        // rules must then drop or rebind it, and those were checked above).
        const was = validateRules(l.text, line, `${line}.json`).rules;
        const previous = was?.devices ?? [];
        const held = this.o.db
          .prepare(
            `SELECT n.name, n.kind, n.device, d.name AS device_name, d.user
             FROM names n JOIN devices d ON d.id = n.device WHERE n.line = ? ORDER BY n.name`,
          )
          .all(line) as {
          name: string;
          kind: NameKind;
          device: string;
          device_name: string;
          user: string;
        }[];
        return {
          line,
          base,
          rules,
          previous: l.text,
          devices_shown: this.devicesShown([...previous, ...next.devices].map((d) => d.device)),
          users_shown: this.usersShown(line, [
            ...(was === null ? [] : usersNamed(was)),
            ...usersNamed(next),
          ]),
          names_released: namesLost(next, held).map((n) => ({
            name: n.name,
            kind: n.kind,
            device_name: n.user === user ? n.device_name : null,
          })),
          ...(this.o.lanKinds === undefined
            ? {}
            : { unknown_devices_shown: this.o.lanKinds.invites.unknownIn(user, l.text, rules) }),
        };
      }
      case "collaborator.remove": {
        // name, prefix and names_released are the cloud's to add: given, they are unknown.
        only(["line", "user"]);
        const { line } = given;
        const target = given["user"];
        if (typeof line !== "string" || !isName(line)) {
          throw new ControlError("bad_request", "params.line is not a line name");
        }
        if (!isStableUser(target)) {
          throw new ControlError("bad_request", "params.user is <provider id>:<account>");
        }
        if (by.device !== null) this.joined(by.device, line);
        // Who asks first, then whether they are a collaborator: a collaborator cannot learn who
        // else is one from the answer (5.10).
        const l = this.o.db.prepare("SELECT owner FROM lines WHERE name = ?").get(line) as
          | { owner: string }
          | undefined;
        const them = userOfStableId(this.o.db, target);
        if (l === undefined || (l.owner !== user && them?.userId !== user)) {
          throw new ControlError("not_allowed", "only the owner removes a collaborator");
        }
        const c = them === null ? null : collaboratorOn(this.o.db, line, them.userId);
        if (them === null || c === null) {
          throw new ControlError("not_found", `${target} is not a collaborator of ${line}`);
        }
        const held = this.o.db
          .prepare(
            `SELECT n.name, n.kind, d.name AS device_name FROM names n
             JOIN devices d ON d.id = n.device WHERE n.line = ? AND d.user = ? ORDER BY n.name`,
          )
          .all(line, them.userId) as { name: string; kind: NameKind; device_name: string }[];
        return {
          line,
          user: target,
          name: them.name,
          prefix: c.prefix,
          owner: stableIdOf(this.o.db, l.owner) ?? "",
          names_released: held.map((n) => ({
            name: n.name,
            kind: n.kind,
            device_name: them.userId === user ? n.device_name : null,
          })),
        };
      }
      case "line.remove": {
        // devices_shown, collaborators_shown and names_released are the cloud's to add.
        only(["line"]);
        const { line } = given;
        if (typeof line !== "string" || !isName(line)) {
          throw new ControlError("bad_request", "params.line is not a line name");
        }
        if (by.device === null) {
          throw new ControlError("not_allowed", "a line is removed from a device only");
        }
        // The device need not take part in it (5.10); no such line is answered the same.
        this.owned(user, line);
        return {
          line,
          devices_shown: this.o.db
            .prepare(
              `SELECT d.id AS device, d.name FROM device_lines dl JOIN devices d ON d.id = dl.device
               WHERE dl.line = ? AND d.user = ? ORDER BY d.name, d.id`,
            )
            .all(line, user)
            .map((r) => ({ ...r })) as unknown as LineRemoveParams["devices_shown"],
          collaborators_shown: collaboratorsOf(this.o.db, line).map((c) => ({
            user: c.user,
            name: c.name,
            prefix: c.prefix,
            devices: devicesOn(this.o.db, line, c.userId),
          })),
          names_released: (
            this.o.db
              .prepare(
                `SELECT n.name, n.kind, d.name AS device_name, d.user FROM names n
                 JOIN devices d ON d.id = n.device WHERE n.line = ? ORDER BY n.name`,
              )
              .all(line) as { name: string; kind: NameKind; device_name: string; user: string }[]
          ).map((n) => ({
            name: n.name,
            kind: n.kind,
            device_name: n.user === user ? n.device_name : null,
          })),
        };
      }
      case "invite.create": {
        // bind_shown is the cloud's to add: given by the initiator, it is an unknown param.
        only([
          ...["line", "prefix", "bind", "expires_in"],
          ...(this.o.lanKinds !== undefined && "open" in given ? ["open"] : []),
        ]);
        const { bind, open } = given;
        const { line, prefix, expires_in } = this.inviteAsked(by, user, given);
        if (bind !== null && !isStableUser(bind)) {
          throw new ControlError("bad_request", "params.bind is null or <provider id>:<account>");
        }
        return {
          line,
          prefix,
          bind,
          expires_in,
          bind_shown: bind === null ? null : (userOfStableId(this.o.db, bind)?.name ?? null),
          ...this.o.lanKinds?.invites.check(by, { line, bind, prefix, open }, this.now()),
        };
      }
      case "invite.revoke": {
        if (this.o.lanKinds !== undefined) {
          only(["line", "user"]);
          const { line, user: them } = given;
          if (typeof line !== "string" || !isName(line)) {
            throw new ControlError("bad_request", "params.line is not a line name");
          }
          this.owned(user, line);
          return this.o.lanKinds.invites.checkRevoke({ line, user: them }, this.now());
        }
        only(["line", "invite_id"]);
        const { line, invite_id } = given;
        if (typeof line !== "string" || typeof invite_id !== "string") {
          throw new ControlError("bad_request", "params.line and params.invite_id are strings");
        }
        if (by.device !== null) {
          throw new ControlError("not_allowed", "invitations are revoked on the web only");
        }
        this.owned(user, line);
        return { line, invite_id };
      }
      case "invite.accept": {
        if (this.o.lanKinds !== undefined) {
          return this.o.lanKinds.invites.checkAccept(by, given, this.now());
        }
        // Made by the invitation's page only: the rest is the cloud's, from the invitation.
        only(["invite_id"]);
        const { invite_id } = given;
        if (by.device !== null) {
          throw new ControlError("not_allowed", "invitations are accepted on the web only");
        }
        const inv = this.o.db
          .prepare("SELECT line, prefix, inviter FROM invites WHERE id = ?")
          .get(invite_id as string) as
          | { line: string; prefix: string; inviter: string }
          | undefined;
        if (typeof invite_id !== "string" || inv === undefined) {
          throw new ControlError("invite_invalid", "the invitation is not valid");
        }
        const inviter = userOfStableId(this.o.db, stableIdOf(this.o.db, inv.inviter) ?? "");
        return {
          line: inv.line,
          invite_id,
          prefix: inv.prefix,
          inviter: { user: stableIdOf(this.o.db, inv.inviter) ?? "", name: inviter?.name ?? null },
        };
      }
      case "device.lines": {
        only(["device", "lines", "base"]);
        const name = this.usersDevice(given["device"], user);
        const lines = given["lines"];
        if (!Array.isArray(lines) || lines.some((l) => typeof l !== "string" || !isName(l))) {
          throw new ControlError("bad_request", "params.lines is a list of line names");
        }
        // The lines the device took part in as whoever made it saw them (0029), required from a
        // page and from a device alike.
        const base = given["base"];
        if (!Array.isArray(base) || base.some((l) => typeof l !== "string" || !isName(l))) {
          throw new ControlError("bad_request", "params.base is a list of line names");
        }
        const wanted = [...new Set(lines as string[])].sort();
        for (const line of wanted) {
          const r = this.o.db.prepare("SELECT owner FROM lines WHERE name = ?").get(line) as
            | { owner: string }
            | undefined;
          // A line the user owns or collaborates on (6.1); a collaborator's devices are given
          // their view of it (sync.pull).
          if (
            r === undefined ||
            (r.owner !== user && collaboratorOn(this.o.db, line, user) === null)
          ) {
            throw new ControlError(
              "not_allowed",
              `the user neither owns nor collaborates on the line ${line}`,
            );
          }
        }
        return {
          device: given["device"] as string,
          device_name: name,
          lines: wanted,
          base: [...new Set(base as string[])].sort(),
        };
      }
      case "join_key.issue": {
        only(["device_name", "expires_in"]);
        const { expires_in } = given;
        // The name is compared when the key is redeemed, not only shown: kept as it will be
        // compared (trimmed, from the web or a device alike), and refused when it has characters
        // the page would not show as they are.
        const raw = given["device_name"];
        const device_name = typeof raw === "string" ? raw.trim() : raw;
        if (
          device_name !== null &&
          (typeof device_name !== "string" ||
            device_name === "" ||
            hasUnsafe(device_name) ||
            Buffer.byteLength(device_name) > DEVICE_NAME_MAX_BYTES)
        ) {
          throw new ControlError(
            "bad_request",
            "params.device_name is null or a device name of at most 64 bytes, every character visible",
          );
        }
        if (
          typeof expires_in !== "number" ||
          !Number.isSafeInteger(expires_in) ||
          expires_in < JOIN_KEY_MIN_S ||
          expires_in > JOIN_KEY_MAX_S
        ) {
          throw new ControlError(
            "bad_request",
            `params.expires_in is whole seconds, ${JOIN_KEY_MIN_S} to ${JOIN_KEY_MAX_S}`,
          );
        }
        return { device_name, expires_in };
      }
      case "passkey.add":
        return this.passkeyKinds().checkAdd(user, given);
      case "passkey.remove":
        return this.passkeyKinds().checkRemove(user, given);
      case "hub.handover":
        return this.lanKinds().checkHandover(by, given);
      case "hub.rekey":
        return this.lanKinds().checkRekey(by, given);
      case "device.rejoin":
        return this.lanKinds().checkRejoin(by, given);
      case "user.add":
        return this.userAddAsked(by, user, given);
      case "user.reset":
        return this.lanKinds().checkUserReset(by, given);
      case "user.remove":
        return this.lanKinds().checkUserRemove(by, given);
      case "invite.open": {
        const lan = this.lanKinds();
        only(["line", "user"]);
        const { line, user: them } = given;
        if (typeof line !== "string" || !isName(line)) {
          throw new ControlError("bad_request", "params.line is not a line name");
        }
        this.owned(user, line);
        return lan.invites.checkOpen(user, { line, user: them }, this.now());
      }
      default:
        throw new ControlError("bad_request", "unknown proposal kind");
    }
  }

  /** A LAN hub's kinds, or not_allowed where there are none (a public deployment). */
  private lanKinds(): LanKinds {
    if (this.o.lanKinds === undefined) {
      throw new ControlError("not_allowed", "this kind is a LAN hub's only");
    }
    return this.o.lanKinds;
  }

  /** The passkey kinds, or not_allowed where there are no passkeys (a LAN hub). */
  private passkeyKinds(): PasskeyKinds {
    if (this.o.passkeys === undefined) {
      throw new ControlError("not_allowed", "passkeys are not used here");
    }
    return this.o.passkeys;
  }

  /**
   * 5.10 `devices_shown`: each device once, in the order first named, with its name and whether
   * it is revoked now.
   */
  private devicesShown(devices: readonly string[]): DeviceShown[] {
    return [...new Set(devices)].map((id) => {
      const r = this.o.db.prepare("SELECT name, revoked_at FROM devices WHERE id = ?").get(id) as
        | { name: string; revoked_at: string | null }
        | undefined;
      return { device: id, name: r?.name ?? "", revoked: r === undefined || r.revoked_at !== null };
    });
  }

  /**
   * Each user given, once, with their display name now if they are a collaborator of the line
   * now, else null (5.10 line.rules `users_shown`).
   */
  private usersShown(line: string, users: readonly string[]): UserShown[] {
    const now = new Map(collaboratorsOf(this.o.db, line).map((c) => [c.user, c.name]));
    return [...new Set(users)].sort().map((u) => ({ user: u, name: now.get(u) ?? null }));
  }

  /** The user owns the line, or not_allowed (a line that is not there too, not told apart). */
  private owned(user: string, line: string): void {
    const r = this.o.db.prepare("SELECT owner FROM lines WHERE name = ?").get(line) as
      | { owner: string }
      | undefined;
    if (r === undefined || r.owner !== user) {
      throw new ControlError("not_allowed", `only the owner of ${line} does this`);
    }
  }

  /** From a device: it takes part in the line (not_joined), its user owns it (not_allowed). */
  private joinedAndOwned(device: string, user: string, line: string): void {
    this.joined(device, line);
    this.owned(user, line);
  }

  /** The line, the prefix and the time of an invitation as `by` gives them, checked (5.10). */
  private inviteAsked(
    by: Submitter,
    user: string,
    given: Record<string, unknown>,
  ): { line: string; prefix: string; expires_in: number } {
    const { line, prefix, expires_in } = given;
    if (typeof line !== "string" || !isName(line)) {
      throw new ControlError("bad_request", "params.line is not a line name");
    }
    if (by.device !== null) this.joinedAndOwned(by.device, user, line);
    else this.owned(user, line);
    if (typeof prefix !== "string" || !isName(prefix)) {
      throw new ControlError("bad_request", "params.prefix is a name prefix: [a-z0-9_-]+");
    }
    if (
      typeof expires_in !== "number" ||
      !Number.isSafeInteger(expires_in) ||
      expires_in < INVITE_MIN_S ||
      expires_in > INVITE_MAX_S
    ) {
      throw new ControlError(
        "bad_request",
        `params.expires_in is whole seconds, ${INVITE_MIN_S} to ${INVITE_MAX_S}`,
      );
    }
    return { line, prefix, expires_in };
  }

  /** user.add's params, with those of the invitation that goes along when there is one. */
  private userAddAsked(by: Submitter, user: string, given: Record<string, unknown>): UserAddParams {
    const lan = this.lanKinds();
    const { invite, ...rest } = given;
    const params = lan.checkUserAdd(by, rest);
    if (invite === undefined) return params;
    if (invite === null || typeof invite !== "object" || Array.isArray(invite)) {
      throw new ControlError("bad_request", "params.invite is an object");
    }
    const { line, prefix, expires_in, open, ...more } = invite as Record<string, unknown>;
    if (Object.keys(more).length > 0) {
      throw new ControlError("bad_request", `unknown params of invite: ${Object.keys(more)}`);
    }
    const asked = this.inviteAsked(by, user, { line, prefix, expires_in });
    const along = lan.invites.checkAlong(by, { ...asked, name: params.name, open }, this.now());
    return { ...params, invite: { ...asked, ...along } };
  }

  /** The device takes part in the line, or not_joined. */
  private joined(device: string, line: string): void {
    const joined = this.o.db
      .prepare("SELECT 1 FROM device_lines WHERE device = ? AND line = ?")
      .get(device, line);
    if (joined === undefined) throw new ControlError("not_joined", `not taking part in ${line}`);
  }

  /**
   * Said when `user` has no such device to revoke: by who asks alone, never by what there is, which
   * would tell whether another person has it. A LAN hub's administrator is told whose it is to
   * revoke another person's.
   */
  private noneToRevoke(user: string): ControlError {
    const admin = this.o.db.prepare("SELECT value FROM meta WHERE key = 'lan_admin'").get() as
      | { value: string }
      | undefined;
    return admin?.value === user
      ? new ControlError(
          "not_found",
          "you have no such device. Another person's computer is theirs to revoke; to take a person off this hub: batolin hub user remove <name>",
          { why: "no_such_admin" },
        )
      : new ControlError("not_found", "you have no such device", { why: "no_such" });
  }

  /**
   * A LAN hub (5.11): revoking `device` must leave the administrator's account a device not
   * revoked, as device.withdraw does: otherwise no one could approve a device, confirm user.add
   * or a rejoin. Throws ControlError not_allowed. Nothing on a public deployment (no
   * administrator).
   */
  private notTheAdministratorsLast(device: string): void {
    const admin = this.o.db.prepare("SELECT value FROM meta WHERE key = 'lan_admin'").get() as
      | { value: string }
      | undefined;
    if (admin === undefined) return;
    const d = this.o.db.prepare("SELECT user FROM devices WHERE id = ?").get(device) as
      | { user: string }
      | undefined;
    if (d?.user !== admin.value) return;
    const others = this.o.db
      .prepare(
        "SELECT count(*) AS n FROM devices WHERE user = ? AND revoked_at IS NULL AND id != ?",
      )
      .get(admin.value, device) as { n: number };
    if (others.n === 0) {
      throw new ControlError(
        "not_allowed",
        "this is the administrator's last device: join another one first, or hand the hub over",
      );
    }
  }

  /** The device, the user's and not revoked: its name now. */
  private usersDevice(device: unknown, user: string): string {
    if (typeof device !== "string") throw new ControlError("bad_request", "params.device");
    const r = this.o.db
      .prepare("SELECT user, name, revoked_at FROM devices WHERE id = ?")
      .get(device) as { user: string; name: string; revoked_at: string | null } | undefined;
    if (r === undefined || r.user !== user) {
      throw new ControlError("not_found", "no such device of this user");
    }
    if (r.revoked_at !== null) throw new ControlError("not_allowed", "the device is revoked");
    return r.name;
  }

  private deviceName(device: string): string {
    const r = this.o.db.prepare("SELECT name FROM devices WHERE id = ?").get(device) as
      | { name: string }
      | undefined;
    if (r === undefined) throw new ControlError("not_found", "no such device");
    return r.name;
  }
}

/** A state as told: the reason only with failed and cancelled (5.10). */
function decision(state: ProposalState, reason: string | null): Decision {
  return (state === "failed" || state === "cancelled") && reason !== null
    ? { state, reason }
    : { state };
}
