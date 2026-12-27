// What an invitation opens on a LAN hub, and whose computer it is first (5.11 "放开", decision 0053):
// the seats of a line's owner and of the person invited that may write to each other. Written into
// the rules only once the owner confirmed a page with every computer of the person's on it, so that
// whoever got hold of a pairing code reaches nobody (a boundary). Whether the check codes were in
// fact compared is the owner's to do (a guardrail): kept for each owner apart, or one who vouches
// for a computer would vouch for it to all the others.

import type { DatabaseSync } from "node:sqlite";
import { collaboratorOn, stableIdOf, userOfStableId } from "../control/collaborators.ts";
import { ControlError } from "../control/errors.ts";
import type { MatchItem } from "../control/plane.ts";

/**
 * `lan_known_devices`: the devices whose check code an owner (a user id) compared; owner '' for all:
 * the one `hub start` recorded, and those approved from it. `lan_invite_opens`: what an invitation
 * opens, `at_once` as it is accepted, else once the owner has confirmed whose computer it is; the
 * row goes once it is opened. Devices from before this step are known to nobody: which of them
 * hub start recorded cannot be told.
 */
export const LAN_OPENINGS = `
  CREATE TABLE lan_known_devices (
    owner  TEXT NOT NULL,
    device TEXT NOT NULL,
    PRIMARY KEY (owner, device)
  ) STRICT;
  CREATE TABLE lan_invite_opens (
    invite_id TEXT PRIMARY KEY,
    match     TEXT NOT NULL,
    wake      INTEGER NOT NULL,
    at_once   INTEGER NOT NULL
  ) STRICT;
`;

const EVERYONE = "";

/** What is opened: the owner's names and prefixes, and whether messages wake the other side. */
export interface Opened {
  match: MatchItem[];
  wake: boolean;
}

/** A device of the person's as a page lists it; `joined`: Unix seconds. */
export interface TheirDevice {
  device: string;
  name: string;
  joined: number;
  known: boolean;
}

// ---- whose computer it is ----

export function markKnown(db: DatabaseSync, owner: string, devices: readonly string[]): void {
  const put = db.prepare("INSERT OR IGNORE INTO lan_known_devices (owner, device) VALUES (?, ?)");
  for (const d of devices) put.run(owner, d);
}

/** The one `hub start` recorded: known to everyone, as all of a hub's people trust who runs it. */
export const knownToAll = (db: DatabaseSync, device: string) => markKnown(db, EVERYONE, [device]);

/** A device comes in anew: whatever was known of it before is not of this. */
export function forgetKnown(db: DatabaseSync, device: string): void {
  db.prepare("DELETE FROM lan_known_devices WHERE device = ?").run(device);
}

/**
 * `device` was approved on the device of the same account named `by`, its check code compared: known
 * to whom that one is known. By a name that is not one device's now: to nobody, never a guess.
 */
export function approvedBy(db: DatabaseSync, device: string, by: string | null): void {
  forgetKnown(db, device);
  const from = db
    .prepare(
      `SELECT id FROM devices WHERE id != ?1 AND name = ?2 AND revoked_at IS NULL
         AND user = (SELECT user FROM devices WHERE id = ?1)`,
    )
    .all(device, by) as { id: string }[];
  if (from.length !== 1) return;
  db.prepare(
    "INSERT OR IGNORE INTO lan_known_devices (owner, device) SELECT owner, ? FROM lan_known_devices WHERE device = ?",
  ).run(device, (from[0] as { id: string }).id);
}

/** Every device of `user`'s that is not revoked, by name, and whether `owner` knows it. */
export function devicesFor(db: DatabaseSync, owner: string, user: string): TheirDevice[] {
  const rows = db
    .prepare(
      `SELECT d.id AS device, d.name, d.created, EXISTS (
         SELECT 1 FROM lan_known_devices k WHERE k.device = d.id AND k.owner IN (?, '')) AS known
       FROM devices d WHERE d.user = ? AND d.revoked_at IS NULL ORDER BY d.name, d.id`,
    )
    .all(owner, user) as { device: string; name: string; created: string; known: number }[];
  return rows.map((r) => ({
    device: r.device,
    name: r.name,
    joined: Math.floor(Date.parse(r.created) / 1000),
    known: r.known === 1,
  }));
}

/** Whether each device there is now was on the page, and there is one at all. */
const allShown = (now: readonly TheirDevice[], shown: readonly { device: string }[]) =>
  now.length > 0 && now.every((d) => shown.some((s) => s.device === d.device));

const changed = (who: string) =>
  new ControlError("devices_changed", `${who} has a computer that was not on the page: ask again`);

// ---- what an invitation opens ----

/** Keeps what invitation `id` opens; at once only when each of their devices was on the page. */
export function keepOpening(
  db: DatabaseSync,
  id: string,
  owner: string,
  them: string,
  open: Opened,
  shown: readonly { device: string }[],
): void {
  const now = devicesFor(db, owner, them);
  const at_once = allShown(now, shown);
  const seen = now.filter((d) => shown.some((s) => s.device === d.device)).map((d) => d.device);
  markKnown(db, owner, seen);
  db.prepare(
    "INSERT INTO lan_invite_opens (invite_id, match, wake, at_once) VALUES (?, ?, ?, ?)",
  ).run(id, JSON.stringify(open.match), open.wake ? 1 : 0, at_once ? 1 : 0);
}

export function openingOf(db: DatabaseSync, id: string): (Opened & { at_once: boolean }) | null {
  const r = db
    .prepare("SELECT match, wake, at_once FROM lan_invite_opens WHERE invite_id = ?")
    .get(id) as { match: string; wake: number; at_once: number } | undefined;
  if (r === undefined) return null;
  return {
    match: JSON.parse(r.match) as MatchItem[],
    wake: r.wake === 1,
    at_once: r.at_once === 1,
  };
}

export function dropOpening(db: DatabaseSync, id: string): void {
  db.prepare("DELETE FROM lan_invite_opens WHERE invite_id = ?").run(id);
}

/** What waits for a line's owner to say whose computer it is. */
export interface Waiting extends Opened {
  id: string;
  line: string;
  /** The owner's user id. */
  owner: string;
  /** Whom it is to: their stable identifier, and user id. */
  bind: string;
  them: string;
  /** Unix ms: the invitation's own end. */
  until: number;
}

/** Those that wait still: accepted, not opened, in time, the person still taking part. */
export function waitingOpenings(db: DatabaseSync, now: number): Waiting[] {
  const rows = db
    .prepare(
      `SELECT i.id, i.line, i.inviter AS owner, i.bind, i.expires AS until, o.match, o.wake
       FROM lan_invite_opens o JOIN invites i ON i.id = o.invite_id
       WHERE i.state = 'used' AND o.at_once = 0 AND i.expires > ? ORDER BY i.line, i.bind`,
    )
    .all(now) as (Omit<Waiting, "match" | "wake" | "them"> & { match: string; wake: number })[];
  return rows.flatMap((r) => {
    const them = userOfStableId(db, r.bind)?.userId;
    if (them === undefined || collaboratorOn(db, r.line, them) === null) return [];
    return [{ ...r, them, match: JSON.parse(r.match) as MatchItem[], wake: r.wake === 1 }];
  });
}

/** What nobody can open any more goes: taken back, turned down, or past its time. */
export function sweepOpenings(db: DatabaseSync, now: number): void {
  db.prepare(
    `DELETE FROM lan_invite_opens WHERE invite_id NOT IN (
       SELECT id FROM invites WHERE state IN ('open', 'used') AND expires > ?)`,
  ).run(now);
}

/** `user` (stable) is off `line`: nothing waits for them there any more. */
export function leftLine(db: DatabaseSync, line: string, user: string): void {
  db.prepare(
    "DELETE FROM lan_invite_opens WHERE invite_id IN (SELECT id FROM invites WHERE line = ? AND bind = ?)",
  ).run(line, user);
}

/**
 * Seats are open to `them` from now on, in the caller's transaction: a pairing code of theirs that
 * nobody used yet is void, or whoever used it would be let in with nobody having looked.
 */
export function voidCodes(db: DatabaseSync, them: string, now: number): void {
  db.prepare(
    "UPDATE lan_pair_codes SET replaced = ? WHERE user_id = ? AND used IS NULL AND replaced IS NULL",
  ).run(now, them);
}

/** The lines whose rules let `user` (stable) in: `open` or `grants` has them. */
export function linesOpenTo(db: DatabaseSync, user: string): string[] {
  const rows = db.prepare("SELECT line, text FROM line_rules ORDER BY line").all() as {
    line: string;
    text: string;
  }[];
  return rows.filter((r) => usersIn(JSON.parse(r.text)).has(user)).map((r) => r.line);
}

/** The users `open` and `grants` of rules name; of a text that passed the checks once. */
function usersIn(doc: unknown): Set<string> {
  const { open, grants } = (doc ?? {}) as { open?: unknown; grants?: unknown };
  const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
  const user = (v: unknown) => (v as { user?: unknown } | undefined)?.user;
  const all = [
    ...list(grants).map(user),
    ...list(open).flatMap((o) => [user(o["from"]), user(o["to"])]),
  ];
  return new Set(all.filter((u): u is string => typeof u === "string"));
}

/**
 * A new code for `user`: what was to be opened as they accept waits for the owner instead, as the
 * computer that comes in with it was on no page.
 */
export function waitAgain(db: DatabaseSync, user: string): void {
  db.prepare(
    `UPDATE lan_invite_opens SET at_once = 0 WHERE invite_id IN (
       SELECT id FROM invites WHERE bind = ? AND state = 'open')`,
  ).run(user);
}

// ---- rules the owner writes (line.rules) ----

export interface UnknownDevice {
  user: string;
  device: string;
  name: string;
  joined: number;
}

/**
 * The computers `owner` has not compared yet of everyone the new rules let in, whether these rules
 * are the first to or not. Somebody newly let in without a computer is refused: there is nothing to
 * compare, and whoever used their pairing code would be let in at once.
 */
export function unknownIn(
  db: DatabaseSync,
  owner: string,
  previous: string,
  rules: string,
): UnknownDevice[] {
  const before = usersIn(JSON.parse(previous));
  return [...usersIn(JSON.parse(rules))].sort().flatMap((user) => {
    const them = userOfStableId(db, user)?.userId;
    const devices = them === undefined ? [] : devicesFor(db, owner, them);
    if (devices.length === 0 && !before.has(user)) {
      throw new ControlError(
        "not_allowed",
        `${user} has no computer on this hub yet: let their seats in once they have joined`,
      );
    }
    return devices
      .filter((d) => !d.known)
      .map(({ device, name, joined }) => ({ user, device, name, joined }));
  });
}

/** Confirmed rules, before they are written: those shown are known from now on, and no others. */
export function rulesConfirmed(
  db: DatabaseSync,
  owner: string,
  p: { previous: string; rules: string; unknown_devices_shown?: UnknownDevice[] },
  now: number,
): void {
  const shown = p.unknown_devices_shown ?? [];
  let unknown: UnknownDevice[];
  try {
    unknown = unknownIn(db, owner, p.previous, p.rules);
  } catch (err) {
    if (err instanceof ControlError) throw new ControlError("devices_changed", err.message);
    throw err;
  }
  const more = unknown.find((u) => !shown.some((s) => s.device === u.device));
  if (more !== undefined) throw changed(more.user);
  markKnown(
    db,
    owner,
    unknown.map((u) => u.device),
  );
  const before = usersIn(JSON.parse(p.previous));
  for (const user of usersIn(JSON.parse(p.rules))) {
    const them = before.has(user) ? undefined : userOfStableId(db, user)?.userId;
    if (them !== undefined) voidCodes(db, them, now);
  }
}

// ---- invite.open ----

export interface InviteOpenParams {
  line: string;
  user: string;
  invite_id: string;
  open: Opened;
  /** Unix seconds. */
  until: number;
  devices: TheirDevice[];
}

export function checkOpen(
  db: DatabaseSync,
  owner: string,
  p: { line: string; user: unknown },
  now: number,
): InviteOpenParams {
  const w = waitingOpenings(db, now).find((x) => x.line === p.line && x.bind === p.user);
  if (w === undefined || w.owner !== owner) {
    throw new ControlError("not_found", `nothing waits to be opened for that person on ${p.line}`);
  }
  const devices = devicesFor(db, owner, w.them);
  if (devices.length === 0) {
    throw new ControlError(
      "not_allowed",
      `${w.bind} has no computer on this hub yet: let their seats in once they have joined`,
    );
  }
  return {
    ...{ line: w.line, user: w.bind, invite_id: w.id, open: { match: w.match, wake: w.wake } },
    until: Math.floor(w.until / 1000),
    devices,
  };
}

/** A confirmed invite.open, but for the rules: it waits still, and each computer was on the page. */
export function openConfirmed(
  db: DatabaseSync,
  owner: string,
  p: InviteOpenParams,
  now: number,
): void {
  const w = waitingOpenings(db, now).find((x) => x.id === p.invite_id);
  if (w === undefined) throw new ControlError("invite_invalid", "it does not wait any more");
  const devices = devicesFor(db, owner, w.them);
  if (!allShown(devices, p.devices)) throw changed(p.user);
  markKnown(
    db,
    owner,
    devices.map((d) => d.device),
  );
  voidCodes(db, w.them, now);
  dropOpening(db, w.id);
}

/** `user`'s stable identifier; "" is nobody's. */
export const stable = (db: DatabaseSync, user: string) => stableIdOf(db, user) ?? "";
