// A LAN hub made again from its backup (5.11, decision 0052): a new hub of the same network, with
// a certificate of its own, one epoch on, and a hub.moved to it signed by the backup's key, by
// which the devices follow. It is made whole in `hub.restoring/` and only then becomes `hub/`: cut
// short anywhere, what is left there is thrown away and it is made anew.
//
// The hub goes back to when the backup was made; its devices do not. What would meet a number
// given since is moved past it here (goOn below).

import {
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { Language } from "../../cli/words/catalogue.ts";
import { restoreWords } from "../../cli/words/hub-restore.ts";
import { openOwnFile, syncDirectory } from "../../files.ts";
import { prepareHome } from "../../home.ts";
import { ControlPlane } from "../control/plane.ts";
import { renumberNotices } from "../device/notices.ts";
import { registerDeviceIn } from "../device/register.ts";
import { lanAdmin } from "./accounts.ts";
import type { Backup } from "./backup.ts";
import { currentConfirmKey, replaceConfirmKey, revokeConfirmKeysOfDevice } from "./confirm-keys.ts";
import { enableHub, hubDir } from "./control.ts";
import { type Hub, initHub, type Listen, writeHubFile } from "./hub-data.ts";
import { keepMoved } from "./kept-moved.ts";
import { type AddressCheck, MOVED_LONGEST_S, movedAddressProblem, signMoved } from "./moved.ts";
import { markAllRejoin } from "./rejoins.ts";
import { keepName, type RemovedUser, removeAgain, type UserRemoveParams } from "./removal.ts";
import { openLanStores } from "./start.ts";

/** Where a hub is made before it is `hub/`. */
export const RESTORING_DIR = "hub.restoring";

/** A hub that cannot be restored as asked: why, for a person. */
export class RestoreError extends Error {
  /** Why, in the person's language; the message is the English. */
  readonly why: (language: Language) => string;
  constructor(why: (say: ReturnType<typeof restoreWords>) => string) {
    super(why(restoreWords("en")));
    this.why = (language) => why(restoreWords(language));
  }
}

export interface RestoreOptions {
  /** Where the new hub listens: an address other devices reach. */
  listen: Listen;
  port: number;
  /** The devices (ids) revoked before the hub is ever started. */
  revoke?: readonly string[];
  /**
   * The accounts removed since the backup, which has them again: removed before the hub is ever
   * started, as they were shown (removedWith).
   */
  removed?: readonly UserRemoveParams[];
  /** Accounts made since the backup and removed again: their names, not given to anybody else. */
  unknownRemoved?: readonly string[];
  /** The old hub runs in somebody else's hands: the devices are marked to join again. */
  rejoin?: boolean;
  /**
   * This computer's device, when the backup does not know it: registered as the administrator's.
   * Whoever opened the backup has the whole hub, so nobody is asked to approve it.
   */
  register?: { device: string; name: string; confirmKey: unknown };
  now?: Date;
  /** The latest time known otherwise (Unix ms), should this computer's clock be behind it. */
  seen?: number;
  addressCheck?: AddressCheck;
}

/**
 * Raises what only ever grows past all that was given since the backup: to `at` (Unix ms), the time
 * of the restore, and past what it is. By the time, and not by a fixed step: the same backup
 * restored twice would give the same numbers twice. A guardrail, as good as the clock.
 *
 * A name's next holder number is in seconds, as people see it in an instance's name; a line's
 * version goes up with every name registered, and is in milliseconds. The holders there are stay as
 * they are: raised, every seat's instance would be of a holder no longer current, ended by its
 * device, and what it has waiting refused.
 */
function raise(db: DatabaseSync, at: number): void {
  db.prepare("UPDATE lines SET version = max(version + 1, ?)").run(at);
  db.prepare("UPDATE removed_lines SET version = max(version + 1, ?)").run(at);
  db.prepare(
    `INSERT INTO versions_floor (one, version) VALUES (1, ?)
     ON CONFLICT (one) DO UPDATE SET version = max(version + 1, excluded.version)`,
  ).run(at);
  db.prepare("UPDATE name_holders SET last = max(last + 1, ?)").run(Math.floor(at / 1000));
}

/**
 * The control plane's state in `db`, from a backup, made fit to go on at `now`; `revoke`d devices
 * revoked as the hub does it. `at`: see raise.
 */
function goOn(db: DatabaseSync, revoke: readonly string[], now: Date, at: number): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    raise(db, at);
    db.exec("DELETE FROM lan_device_schemas");
    // The notices' numbers cannot have a gap: they get a new name instead (notices_id).
    renumberNotices(db);
    // Not away since the backup, for all the hub knows: none is made to join again for that. One
    // never given a token is counted from when it was made (auth.ts), and stays so.
    db.prepare(
      "UPDATE devices SET last_renewed = ? WHERE revoked_at IS NULL AND last_renewed IS NOT NULL",
    ).run(now.getTime());
    db.prepare(
      "UPDATE devices SET created = ? WHERE revoked_at IS NULL AND last_renewed IS NULL",
    ).run(now.toISOString());
    db.exec("COMMIT");
  } catch (err) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw err;
  }
  const plane = new ControlPlane({
    db,
    log: () => {},
    now: () => now.getTime(),
    revokingIn: (device, by) => {
      revokeConfirmKeysOfDevice(db, device, now, by);
    },
  });
  for (const device of revoke) {
    if (db.prepare("SELECT 1 FROM devices WHERE id = ?").get(device) === undefined) {
      throw new RestoreError((say) => say("no_such_device", { given: device }));
    }
    plane.revokeDevice(device);
  }
}

/** The accounts removed since the backup, removed again; what went with each, in their order. */
function removeSince(db: DatabaseSync, o: RestoreOptions, now: Date): RemovedUser[] {
  const at = now.getTime();
  const plane = new ControlPlane({
    db,
    log: () => {},
    now: () => at,
    revokingIn: (device, by) => {
      revokeConfirmKeysOfDevice(db, device, now, by);
    },
  });
  return plane.inTransaction((ops) => {
    for (const name of o.unknownRemoved ?? []) keepName(db, name, at);
    const by = o.register?.name ?? null;
    return (o.removed ?? []).map((p) => removeAgain(db, ops, p, { by, now: at }));
  });
}

/** `d` registered as one of the administrator's devices, whose others are told. */
function register(db: DatabaseSync, d: NonNullable<RestoreOptions["register"]>, now: Date): void {
  const user = lanAdmin(db);
  if (user === null) throw new RestoreError((say) => say("no_admin"));
  const plane = new ControlPlane({ db, log: () => {}, now: () => now.getTime() });
  plane.inTransaction((ops) => {
    const { device, name } = d;
    const had = db.prepare("SELECT 1 FROM devices WHERE id = ?").get(device) !== undefined;
    if (!had) {
      // Nobody compared a code, and the notice is not to say so (5.10). A batolin that does not
      // know `restored` says nothing of how it came for a join key's on a LAN, and it would drop
      // a notice with a `method` it does not know.
      const by = "join_key" as const;
      registerDeviceIn(db, ops, { device, user, name, by, now: now.getTime(), restored: true });
    }
    const jwk = d.confirmKey;
    const same = isDeepStrictEqual(currentConfirmKey(db, device)?.jwk, jwk);
    if (!same) replaceConfirmKey(db, { device, jwk, now, restored: true });
  });
}

/**
 * Makes the hub of `backup` in `hub.restoring/` of the data directory `home`; nothing else there
 * is touched. installRestored makes it the hub. The backup's private key is not kept in it.
 */
export function restoreHub(
  home: string,
  backup: Backup,
  o: RestoreOptions,
): Hub & { removed: RemovedUser[] } {
  const now = o.now ?? new Date();
  const { address } = o.listen;
  const origin =
    address === null
      ? null
      : `https://${address.includes(":") ? `[${address}]` : address}:${o.port}`;
  if (origin === null || o.port === 0) {
    throw new RestoreError((say) => say("needs_address"));
  }
  const problem = (o.addressCheck ?? movedAddressProblem)(origin);
  if (problem !== null) throw new RestoreError(() => problem);
  const dir = join(home, RESTORING_DIR);
  rmSync(dir, { recursive: true, force: true });
  prepareHome(dir, undefined, { socket: false });
  try {
    const fd = openOwnFile(
      join(dir, "control.db"),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    );
    try {
      for (let at = 0; at < backup.control.length; ) at += writeSync(fd, backup.control, at);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    // Opened as any hub's: one of an earlier batolin is brought up to this one here.
    const stores = openLanStores(dir);
    let removed: RemovedUser[];
    try {
      goOn(
        stores.control,
        [...new Set(o.revoke ?? [])],
        now,
        Math.floor(Math.max(now.getTime(), backup.at.getTime(), o.seen ?? 0)),
      );
      removed = removeSince(stores.control, o, now);
      if (o.register !== undefined) register(stores.control, o.register, now);
      if (o.rejoin === true) {
        markAllRejoin(stores.control, o.register?.device ?? null, now.getTime());
      }
    } finally {
      stores.relay.close();
      stores.control.close();
    }
    const { network_id: networkId, allow_idle_sleep: idle } = backup.hub;
    const made = initHub(dir, { networkId, port: o.port, listen: o.listen, now });
    const file = {
      ...made.file,
      epoch: backup.hub.epoch + 1,
      created: backup.hub.created,
      ...(idle === undefined ? {} : { allow_idle_sleep: idle }),
    };
    writeHubFile(dir, file);
    const at = Math.floor(now.getTime() / 1000);
    keepMoved(
      dir,
      signMoved(backup.keyPem, {
        v: 1,
        network_id: networkId,
        epoch: file.epoch,
        address: origin,
        fingerprint: file.certificate.fingerprint,
        certificate: made.der.toString("base64url"),
        at,
        // As long as a device takes one: no old hub is there to show the way meanwhile, so a
        // device that is off has only this.
        exp: at + MOVED_LONGEST_S,
      }),
    );
    enableHub(dir);
    syncDirectory(dir);
    return { ...made, file, removed };
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

/** The hub made in `hub.restoring/` becomes `hub/`, where there must be none; its path. */
export function installRestored(home: string): string {
  const dir = hubDir(home);
  if (existsSync(dir)) throw new RestoreError((say) => say("in_place", { path: dir }));
  renameSync(join(home, RESTORING_DIR), dir);
  syncDirectory(home);
  return dir;
}
