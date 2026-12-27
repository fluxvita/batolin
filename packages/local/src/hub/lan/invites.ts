// Invitations on a LAN hub (5.11 "邀请", decision 0053): always to an account of the hub's, so there
// is no link and nothing to hand over. The owner makes and takes back one, the invited person
// accepts it with the confirm key of a device of theirs, which joins the line with it, or turns it
// down. What is checked as they are carried out is the control plane's (5.10); this has what is a
// LAN hub's own: whom, one at a time, who is told, and that nobody learns of a line by asking.

import type { DatabaseSync } from "node:sqlite";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { collaboratorOn, stableIdOf, userOfStableId } from "../control/collaborators.ts";
import { ControlError } from "../control/errors.ts";
import { type ConfirmedOps, type MatchItem, openingFits } from "../control/plane.ts";
import { addNotice } from "../device/notices.ts";
import { checkCode } from "../device/register.ts";
import type { DeviceConnection, LanOps } from "../device/server.ts";
import type { InviteAcceptParams, InviteCreateParams } from "../proposals/proposals.ts";
import { LAN } from "./account-rows.ts";
import {
  devicesFor,
  dropOpening,
  type InviteOpenParams,
  keepOpening,
  type Opened,
  openConfirmed,
  openingOf,
  sweepOpenings,
  voidCodes,
  waitingOpenings,
} from "./openings.ts";

export const INVITE_LIST = "invite.list";
export const INVITE_DECLINE = "invite.decline";

interface InviteRow {
  id: string;
  line: string;
  /** The user id of who made it. */
  inviter: string;
  prefix: string;
  /** The stable identifier of whom it is to. */
  bind: string;
  created: number;
  expires: number;
}

const OPEN =
  "SELECT id, line, inviter, prefix, bind, created, expires FROM invites WHERE state = 'open'";

/** The one invitation to `line` for `bind` that can still be accepted, or null. */
function openInvite(db: DatabaseSync, line: string, bind: string, now: number): InviteRow | null {
  const r = db.prepare(`${OPEN} AND line = ? AND bind = ? AND expires > ?`).get(line, bind, now);
  return (r as InviteRow | undefined) ?? null;
}

const seconds = (ms: number) => Math.floor(ms / 1000);

/** As for a line that is not there: whether there is one is not said. */
const none = (line: string) =>
  new ControlError("not_found", `there is no invitation to ${line} for you`);

/** What a LAN hub adds to invite.create, checked by the proposals as anywhere (5.10). Throws ControlError. */
export function checkInvite(
  db: DatabaseSync,
  by: { user: string },
  p: { line: string; bind: string | null; prefix: string; open?: unknown },
  now: number,
): Required<Pick<InviteCreateParams, "has_device" | "replaces">> &
  Pick<InviteCreateParams, "open" | "devices"> {
  if (p.bind === null || !p.bind.startsWith(`${LAN}:`)) {
    throw new ControlError("bad_request", `params.bind is ${LAN}:<account> on a LAN hub`);
  }
  const them = userOfStableId(db, p.bind);
  if (them === null) throw new ControlError("not_found", `no account ${p.bind} on this hub`);
  if (them.userId === by.user) throw new ControlError("not_allowed", "the line is yours");
  if (collaboratorOn(db, p.line, them.userId) !== null) {
    throw new ControlError("not_allowed", `${p.bind} takes part in ${p.line} already`);
  }
  const before = openInvite(db, p.line, p.bind, now);
  const open = p.open === undefined ? undefined : openAsked(p.open);
  if (open !== undefined) {
    openingFits(
      db,
      p.line,
      { ...them, name: them.name ?? "", user: p.bind, prefix: p.prefix },
      open,
    );
  }
  return {
    ...(open === undefined ? {} : { open, devices: devicesFor(db, by.user, them.userId) }),
    has_device: hasDevice(db, them.userId),
    replaces: before === null ? null : { prefix: before.prefix, created: seconds(before.created) },
  };
}

/**
 * As checkInvite, for an invitation made along with an account (5.11 "一次做完"): the account may not
 * be there yet, and has no computer once it is given its code, so none is listed.
 */
export function checkAlong(
  db: DatabaseSync,
  by: { user: string },
  p: { line: string; name: string; prefix: string; open?: unknown },
  now: number,
): Pick<InviteCreateParams, "replaces" | "open"> {
  const bind = `${LAN}:${p.name}`;
  if (userOfStableId(db, bind) !== null) {
    const { replaces, open } = checkInvite(db, by, { ...p, bind }, now);
    return { replaces: replaces ?? null, ...(open === undefined ? {} : { open }) };
  }
  if (p.open === undefined) return { replaces: null };
  const open = openAsked(p.open);
  const them = { userId: "", user: bind, name: p.name, prefix: p.prefix };
  openingFits(db, p.line, them, open);
  return { replaces: null, open };
}

/** `open` as a device gives it: its names are the rules' to check (openingFits). */
function openAsked(v: unknown): Opened {
  const { match, wake, ...rest } = (v ?? {}) as Record<string, unknown>;
  if (
    !Array.isArray(match) ||
    match.length === 0 ||
    typeof wake !== "boolean" ||
    Object.keys(rest).length > 0
  ) {
    throw new ControlError("bad_request", "params.open is {match: [names], wake: true or false}");
  }
  return { match: match as MatchItem[], wake };
}

const hasDevice = (db: DatabaseSync, user: string) =>
  db.prepare("SELECT 1 FROM devices WHERE user = ? AND revoked_at IS NULL LIMIT 1").get(user) !==
  undefined;

/**
 * A confirmed invite.create, in the confirmation's transaction: the one before it void first, so
 * that its prefix does not stand in the way of the same one again.
 */
export function invite(
  db: DatabaseSync,
  ops: Pick<ConfirmedOps, "createInvite">,
  user: string,
  p: InviteCreateParams,
  proposalId: string,
  now: number,
): void {
  // The account as it is now: it may have gone since, or taken part in another way.
  const { replaces } = checkInvite(db, { user }, { ...p, open: undefined }, now);
  // The one that goes is the one that was shown: another was made, or it was turned down, since.
  const same = (x: InviteCreateParams["replaces"]) => `${x?.prefix} ${x?.created}`;
  if (same(replaces) !== same(p.replaces)) {
    throw new ControlError("invite_invalid", "the invitation this would replace changed since");
  }
  db.prepare(
    "UPDATE invites SET state = 'revoked' WHERE line = ? AND bind = ? AND state = 'open'",
  ).run(p.line, p.bind);
  // The code is for a link, which a LAN hub has none of: given to nobody.
  ops.createInvite(user, p, proposalId);
  const them = userOfStableId(db, p.bind as string);
  if (them !== null && p.open !== undefined) {
    const id = openInvite(db, p.line, p.bind as string, now)?.id ?? "";
    keepOpening(db, id, user, them.userId, p.open, p.devices ?? []);
  }
  // With no device yet, once the first one joins (tellWaiting).
  if (them !== null && hasDevice(db, them.userId)) {
    const made = openInvite(db, p.line, p.bind as string, now);
    if (made !== null) tell(db, them.userId, made, now);
  }
}

function tell(db: DatabaseSync, user: string, i: InviteRow, now: number): void {
  const account = stableIdOf(db, i.inviter) ?? "";
  const about = { line: i.line, account, prefix: i.prefix, expires: i.expires };
  addNotice(db, user, { event: "invite.waiting", ...about }, now);
}

/** The first device of `user` joined: it is told of the invitations that wait for them. */
export function tellWaiting(db: DatabaseSync, user: string, now: number): void {
  for (const i of received(db, user, now)) tell(db, user, i, now);
}

/** invite.revoke as an owner's device gives it, checked; the owner is, by the caller. */
export function checkRevoke(
  db: DatabaseSync,
  p: { line: string; user: unknown },
  now: number,
): { line: string; invite_id: string; user: string } {
  if (typeof p.user !== "string") throw new ControlError("bad_request", "params.user is a user");
  const i = openInvite(db, p.line, p.user, now);
  if (i === null) {
    throw new ControlError("not_found", `no invitation of ${p.user} to ${p.line} is open`);
  }
  return { line: p.line, invite_id: i.id, user: p.user };
}

/**
 * The invitation shown is the one taken back: made again meanwhile, it is void already and the new
 * one stands, which who confirms must be told instead of "done".
 */
export function stillOpen(db: DatabaseSync, inviteId: string, now: number): void {
  if (db.prepare(`${OPEN} AND id = ? AND expires > ?`).get(inviteId, now) === undefined) {
    throw new ControlError("invite_invalid", "that invitation is not open any more");
  }
}

/** invite.accept as a device of the invited person gives it, checked. */
export function checkAccept(
  db: DatabaseSync,
  by: { user: string; device: string | null },
  p: Record<string, unknown>,
  now: number,
): InviteAcceptParams {
  const { line, join, ...rest } = p;
  const extra = Object.keys(rest);
  if (extra.length > 0) throw new ControlError("bad_request", `unknown params: ${extra}`);
  if (typeof line !== "string" || !isName(line)) {
    throw new ControlError("bad_request", "params.line is not a line name");
  }
  if (typeof join !== "boolean") throw new ControlError("bad_request", "params.join is a boolean");
  const i = openInvite(db, line, stableIdOf(db, by.user) ?? "", now);
  if (i === null) throw none(line);
  const user = stableIdOf(db, i.inviter) ?? "";
  const device = db.prepare("SELECT id AS device, name FROM devices WHERE id = ?").get(by.device);
  const open = openingOf(db, i.id);
  return {
    line,
    invite_id: i.id,
    ...(open === null ? {} : { open }),
    prefix: i.prefix,
    inviter: { user, name: userOfStableId(db, user)?.name ?? null },
    joining:
      join && device !== undefined ? ({ ...device } as { device: string; name: string }) : null,
  };
}

/** The owner is told what became of an invitation of theirs, once each. */
export function tellInviter(
  db: DatabaseSync,
  inviteId: string,
  event: "invite.declined" | "invite.expired",
  now: number,
): void {
  const i = db.prepare("SELECT line, inviter, bind FROM invites WHERE id = ?").get(inviteId) as
    | { line: string; inviter: string; bind: string }
    | undefined;
  if (i !== undefined) addNotice(db, i.inviter, { event, line: i.line, account: i.bind }, now);
}

/** One was accepted, in the confirmation's transaction: what it opens at once is, the owner told. */
export function accepted(
  db: DatabaseSync,
  ops: Pick<ConfirmedOps, "openBetween">,
  inviteId: string,
  now: number,
): void {
  const i = db
    .prepare("SELECT line, inviter, bind, expires FROM invites WHERE id = ?")
    .get(inviteId) as {
    line: string;
    inviter: string;
    bind: string;
    expires: number;
  };
  const open = openingOf(db, inviteId);
  const them = userOfStableId(db, i.bind)?.userId ?? "";
  if (open?.at_once === true) {
    ops.openBetween({ line: i.line, user: i.bind, match: open.match, wake: open.wake });
    voidCodes(db, them, now);
    dropOpening(db, inviteId);
  }
  const waits = open !== null && !open.at_once;
  addNotice(
    db,
    i.inviter,
    {
      ...{ event: "invite.accepted", line: i.line, account: i.bind },
      opens: open === null ? "none" : waits ? "waiting" : "now",
      ...(open === null ? {} : { match: open.match }),
      ...(waits
        ? {
            until: i.expires,
            devices: devicesFor(db, i.inviter, them)
              .filter((d) => !d.known)
              .map((d) => ({ device_name: d.name, check_code: checkCode(d.device) })),
          }
        : {}),
    },
    now,
  );
}

/** A confirmed invite.open, in the confirmation's transaction. */
export function openSeats(
  db: DatabaseSync,
  ops: Pick<ConfirmedOps, "openBetween">,
  user: string,
  p: InviteOpenParams,
  now: number,
): void {
  openConfirmed(db, user, p, now);
  ops.openBetween({ line: p.line, user: p.user, match: p.open.match, wake: p.open.wake });
  const them = userOfStableId(db, p.user)?.userId;
  const by = { event: "invite.opened", line: p.line, account: stableIdOf(db, user) ?? "" };
  if (them !== undefined) addNotice(db, them, by, now);
}

/**
 * The invitations nobody accepted in time are closed, each owner told: closed is what says that it
 * was told, so a sweep that comes again finds none.
 */
export function sweepInvites(db: DatabaseSync, now: number): void {
  const late = db.prepare(`${OPEN} AND expires <= ?`).all(now) as unknown as InviteRow[];
  for (const i of late) close(db, i.id, "invite.expired", now);
  sweepOpenings(db, now);
}

function close(
  db: DatabaseSync,
  id: string,
  event: "invite.declined" | "invite.expired",
  now: number,
) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const { changes } = db
      .prepare("UPDATE invites SET state = 'revoked' WHERE id = ? AND state = 'open'")
      .run(id);
    if (changes === 1) tellInviter(db, id, event, now);
    db.exec("COMMIT");
  } catch (err) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw err;
  }
}

function received(db: DatabaseSync, user: string, now: number): InviteRow[] {
  return db
    .prepare(`${OPEN} AND bind = ? AND expires > ? ORDER BY line`)
    .all(stableIdOf(db, user) ?? "", now) as unknown as InviteRow[];
}

/** The control channel's operations on them (5.11): invite.list and invite.decline. */
export class Invites implements LanOps {
  readonly ops: ReadonlySet<string> = new Set([INVITE_LIST, INVITE_DECLINE]);
  private readonly db: DatabaseSync;
  private readonly now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  handle(c: DeviceConnection, op: string, p: Record<string, unknown>): unknown {
    if (op === INVITE_LIST) return this.list(c.user);
    if (op !== INVITE_DECLINE) {
      throw new ProtocolError("unknown_op", `unknown request ${JSON.stringify(op)}`);
    }
    const line = p["line"];
    if (typeof line !== "string" || !isName(line)) {
      throw new ProtocolError("bad_request", "line is not a line name");
    }
    const i = openInvite(this.db, line, stableIdOf(this.db, c.user) ?? "", this.now());
    if (i === null) throw none(line);
    close(this.db, i.id, "invite.declined", this.now());
    return {};
  }

  private list(user: string) {
    const now = this.now();
    const sent = this.db
      .prepare(
        `${OPEN} AND expires > ? AND line IN (SELECT name FROM lines WHERE owner = ?) ORDER BY line, bind`,
      )
      .all(now, user) as unknown as InviteRow[];
    const of = ({ line, prefix, created, expires }: InviteRow) => ({
      line,
      prefix,
      created,
      expires,
    });
    return {
      sent: sent.map((i) => ({ ...of(i), user: i.bind })),
      received: received(this.db, user, now).map((i) => ({
        ...of(i),
        inviter: stableIdOf(this.db, i.inviter) ?? "",
      })),
      // What is opened once the owner has said whose computer it is: only they are given its code.
      opening: waitingOpenings(this.db, now)
        .filter((w) => w.owner === user || w.them === user)
        .map((w) => {
          const own = w.owner === user;
          const of = { line: w.line, until: w.until, role: own ? "owner" : "invited" };
          return own
            ? {
                ...of,
                user: w.bind,
                devices: devicesFor(this.db, user, w.them)
                  .filter((d) => !d.known)
                  .map((d) => ({ device_name: d.name, check_code: checkCode(d.device) })),
              }
            : { ...of, user: stableIdOf(this.db, w.owner) ?? "" };
        }),
    };
  }
}
