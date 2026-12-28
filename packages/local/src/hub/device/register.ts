// Registering a device (5.1, 5.10), what the device code flow and the join key grant share: the
// codes people read (the user code, the check code), where a request comes from, the counts that
// limit guessing and flooding (guardrails), and recording the device itself: a new one, or one
// already recorded and offline past the limit coming back to the same user (revived, its name,
// lines and relay queue kept). Anything else for a known key (revoked, another user's, still
// valid) is refused: a key never changes hands, and a revoked one never comes back.

import { randomInt } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { isIPv6 } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import { ControlError } from "../control/errors.ts";
import type { ConfirmedOps } from "../control/plane.ts";
import { OFFLINE_LIMIT_MS } from "./auth.ts";
import { addNotice, Notices } from "./notices.ts";

/** The letters of a user code (5.10): consonants only, no vowels, so it spells no words. */
export const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
const USER_CODE_LENGTH = 8;
/** Crockford's base32 (the check code). */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A new user code, 8 letters, as stored (no hyphen). */
export function newUserCode(): string {
  let code = "";
  for (let i = 0; i < USER_CODE_LENGTH; i++) code += USER_CODE_ALPHABET[randomInt(20)];
  return code;
}

/** A user code as people see it: `XXXX-XXXX`. */
export function showUserCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/**
 * A user code as typed, as stored: case, hyphens and spaces ignored (5.10). Null when it is not
 * one at all.
 */
export function readUserCode(typed: string): string | null {
  const code = typed.toUpperCase().replace(/[-\s]/g, "");
  return new RegExp(`^[${USER_CODE_ALPHABET}]{${USER_CODE_LENGTH}}$`).test(code) ? code : null;
}

/**
 * The check code of a device (5.10): the first 10 characters of its thumbprint's 32 bytes in
 * Crockford base32, as two groups of 5. Compared by a person on the device and on the page.
 */
export function checkCode(thumbprint: string): string {
  const bytes = Buffer.from(thumbprint, "base64url");
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < 10) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
    if (out.length >= 10) break;
  }
  return `${out.slice(0, 5)}-${out.slice(5, 10)}`;
}

/**
 * Where a request comes from: the last value of the configured header (written by the proxy
 * nearest the cloud), or the connection's address. The header is trusted only because the
 * deployer configured it; without it, behind a proxy every request seems to come from the proxy.
 */
export function sourceAddress(req: IncomingMessage, header: string | null): string {
  if (header !== null) {
    const values = req.headersDistinct[header] ?? [];
    const last = values.at(-1)?.split(",").at(-1)?.trim();
    if (last !== undefined && last !== "") return last;
  }
  return req.socket.remoteAddress ?? "unknown";
}

/**
 * The address a request is counted by: an IPv6 address by its /64 (one host usually has a whole
 * /64 to choose from), an IPv4-mapped one as the IPv4 address, anything else as it is.
 */
export function sourceKey(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return mapped[1] as string;
  if (!isIPv6(address)) return address;
  const [head = "", tail = ""] = (address.split("%")[0] ?? "").split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === "" ? [] : tail.split(":");
  const groups = address.includes("::")
    ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right]
    : left;
  return `${groups
    .slice(0, 4)
    .map((g) => Number.parseInt(g, 16).toString(16))
    .join(":")}::/64`;
}

/**
 * Counts one more for (scope, key) in a fixed window of `windowMs`, and returns the count in the
 * current window: one statement, so concurrent counts (other connections, processes) add up.
 */
export function countRate(
  db: DatabaseSync,
  scope: string,
  key: string,
  windowMs: number,
  now: number,
): number {
  const r = db
    .prepare(
      `INSERT INTO rate_counts (scope, key, window_start, count) VALUES (?1, ?2, ?3, 1)
       ON CONFLICT (scope, key) DO UPDATE SET
         count = CASE WHEN ?3 - window_start >= ?4 THEN 1 ELSE count + 1 END,
         window_start = CASE WHEN ?3 - window_start >= ?4 THEN ?3 ELSE window_start END
       RETURNING count`,
    )
    .get(scope, key, now, windowMs) as { count: number };
  return r.count;
}

/** Wrong user codes before a lock (5.10: initial value 5), and how long it lasts (15 min). */
export const CODE_FAILURES_MAX = 5;
export const CODE_LOCK_MS = 15 * 60 * 1000;

/** When the first of these (scope, key) locks ends, or 0 when none is locked now. */
export function lockedUntil(db: DatabaseSync, keys: [string, string][], now: number): number {
  let until = 0;
  const get = db.prepare("SELECT locked_until FROM code_failures WHERE scope = ? AND key = ?");
  for (const [scope, key] of keys) {
    const r = get.get(scope, key) as { locked_until: number } | undefined;
    if (r !== undefined && r.locked_until > now) until = Math.max(until, r.locked_until);
  }
  return until;
}

/**
 * Counts a wrong code against each (scope, key); one that reaches CODE_FAILURES_MAX is locked
 * for CODE_LOCK_MS and counts from 0 again after.
 */
export function countFailure(db: DatabaseSync, keys: [string, string][], now: number): void {
  const add = db.prepare(
    `INSERT INTO code_failures (scope, key, failures, locked_until, updated) VALUES (?1, ?2, 1, 0, ?3)
     ON CONFLICT (scope, key) DO UPDATE SET failures = failures + 1, updated = ?3`,
  );
  const lock = db.prepare(
    `UPDATE code_failures SET failures = 0, locked_until = ?3
     WHERE scope = ?1 AND key = ?2 AND failures >= ?4`,
  );
  for (const [scope, key] of keys) {
    add.run(scope, key, now);
    lock.run(scope, key, now + CODE_LOCK_MS, CODE_FAILURES_MAX);
  }
}

/** How a device was registered, as device.added says it (5.10). */
export type RegisteredBy = "device_code" | "join_key" | "pair_code";

/**
 * Records `device` (a key's thumbprint) as `user`'s, in the caller's transaction: a new device,
 * or one of the user's offline past the limit, revived. Then the user's other devices are told
 * (device.added), and the device's notice cursor starts after that notice. Throws ControlError
 * (not_allowed) for a revoked key, another user's, or one of the user's still valid.
 */
export function registerDeviceIn(
  db: DatabaseSync,
  ops: ConfirmedOps,
  d: {
    device: string;
    user: string;
    name: string;
    by: RegisteredBy;
    now: number;
    /** The proposal that approved it, on a LAN hub (5.11): said in device.added, with the device. */
    proposal?: string;
    /** By nobody but a hub restored from its backup, on this very device (decision 0052). */
    restored?: true;
  },
): { revived: boolean } {
  const had = db
    .prepare("SELECT user, name, revoked_at, created, last_renewed FROM devices WHERE id = ?")
    .get(d.device) as
    | {
        user: string;
        name: string;
        revoked_at: string | null;
        created: string;
        last_renewed: number | null;
      }
    | undefined;
  let revived = false;
  if (had === undefined) {
    ops.addDevice({ id: d.device, user: d.user, name: d.name });
  } else if (had.revoked_at !== null) {
    throw new ControlError(
      "not_allowed",
      "this device's key was revoked: it is never registered again",
    );
  } else if (had.user !== d.user) {
    throw new ControlError("not_allowed", "this device is registered to another user");
  } else if (had.last_renewed === null) {
    // It never got a token (approved too late for its code, the answer lost, its command line
    // gone between confirming and polling): approved again, its record overwritten (5.10).
    db.prepare("UPDATE devices SET name = ?, created = ? WHERE id = ?").run(
      d.name,
      new Date(d.now).toISOString(),
      d.device,
    );
  } else if (d.now - had.last_renewed <= OFFLINE_LIMIT_MS) {
    throw new ControlError("not_allowed", "this device is registered already");
  } else {
    // Back after the offline limit, to the same user: the same record, as it was. Its token
    // (when it gets it) counts as renewing; until then it may be approved again.
    revived = true;
  }
  // A revived device keeps its name: the notice gives the name it goes by.
  const name = revived && had !== undefined ? had.name : d.name;
  const which = d.proposal === undefined ? {} : { device_id: d.device, proposal_id: d.proposal };
  addNotice(
    db,
    d.user,
    {
      ...{ event: "device.added", device_name: name, method: d.by, ...which },
      ...(d.restored && { restored: true }),
    },
    d.now,
  );
  new Notices(db, () => d.now).startCursor(d.device);
  return { revived };
}

/**
 * Whether a device code flow may start for this key now: a revoked key never registers again,
 * and one that got a token and is still valid is not registered twice. One offline past the
 * limit, or one that never got a token, may (to be revived, or approved again, for the same user
 * when it is confirmed). Null when it may, else the reason (5.10's codes).
 */
export function keyRefusal(
  db: DatabaseSync,
  device: string,
  now: number,
): "revoked" | "not_allowed" | null {
  const had = db
    .prepare("SELECT revoked_at, created, last_renewed FROM devices WHERE id = ?")
    .get(device) as
    | { revoked_at: string | null; created: string; last_renewed: number | null }
    | undefined;
  if (had === undefined) return null;
  if (had.revoked_at !== null) return "revoked";
  // Never given a token (every token sets last_renewed): it may ask again, for its own user.
  if (had.last_renewed === null) return null;
  return now - had.last_renewed > OFFLINE_LIMIT_MS ? null : "not_allowed";
}
