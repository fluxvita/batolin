// An account removed from a LAN hub (5.11 "删除账号", decision 0053): user.remove, the
// administrator's alone. Whoever is removed may be the very one to be kept out, so what they can
// change by themselves meanwhile (a computer more, an empty line) never stops it: only what would
// take more of other people's than the page showed does.
//
// And the names that are not given again: one that was let into a line's rules, or owned a line. A
// computer that is off may still have those rules, and would take a new account of the name for the
// one it knew.

import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { collaboratorsOf, stableIdOf, userOfStableId } from "../control/collaborators.ts";
import { ControlError } from "../control/errors.ts";
import type { ConfirmedOps } from "../control/plane.ts";
import { addNotice } from "../device/notices.ts";
import { checkCode } from "../device/register.ts";
import { LAN_NAME } from "./account-name.ts";
import { LAN, lanAdmin, lanUser } from "./account-rows.ts";
import { takeAway, tellLineGone } from "./take-away.ts";

/** The users a rules text lets in, as rows of `u`: `grants[].user`, `open[].from.user`, `.to.user`. */
const usersIn = (text: string) => `
  SELECT value ->> '$.user' AS u FROM json_each(${text}, '$.grants')
  UNION SELECT value ->> '$.from.user' FROM json_each(${text}, '$.open')
  UNION SELECT value ->> '$.to.user' FROM json_each(${text}, '$.open')`;
const keep = (rows: string) =>
  `INSERT INTO lan_kept_names (stable, since)
   SELECT u, unixepoch() * 1000 FROM (${rows}) WHERE u IS NOT NULL ON CONFLICT (stable) DO NOTHING;`;

/**
 * The LAN chain's step for the names kept (stable identifiers). By triggers, in whatever writes rules
 * or makes a line: afterwards it cannot be told any more, as the rules were written anew. What
 * there is as the step runs is taken in; before it a hub had one person only.
 */
export const LAN_KEPT_NAMES = `
  CREATE TABLE lan_kept_names (
    stable TEXT PRIMARY KEY,
    since  INTEGER NOT NULL
  ) STRICT;
  CREATE TRIGGER lan_keep_let_in AFTER INSERT ON line_rules BEGIN
    ${keep(usersIn("NEW.text"))}
  END;
  CREATE TRIGGER lan_keep_let_in_later AFTER UPDATE OF text ON line_rules BEGIN
    ${keep(usersIn("NEW.text"))}
  END;
  CREATE TRIGGER lan_keep_owner AFTER INSERT ON lines BEGIN
    ${keep("SELECT stable AS u FROM user_ids WHERE user_id = NEW.owner")}
  END;
  ${keep("SELECT stable AS u FROM user_ids WHERE user_id IN (SELECT owner FROM lines)")}
  ${keep(
    ["grants[].user", "open[].from.user", "open[].to.user"]
      .map((path) => {
        const [list = "", rest = ""] = path.split("[]");
        return `SELECT value ->> '$${rest}' AS u FROM line_rules, json_each(line_rules.text, '$.${list}')`;
      })
      .join(" UNION "),
  )}
`;

/** Whether an account of this name is not made again once the one that had it is gone. */
export function nameKept(db: DatabaseSync, name: string): boolean {
  return (
    db.prepare("SELECT 1 FROM lan_kept_names WHERE stable = ?").get(`${LAN}:${name}`) !== undefined
  );
}

/** A line of theirs, and who else takes part in it: how many computers, never which (6.2). */
interface Owned {
  line: string;
  collaborators: { user: string; name: string | null; devices: number }[];
}

/** user.remove's parameters as the content holds them. */
export interface UserRemoveParams {
  name: string;
  devices: { device: string; check_code: string }[];
  owns: Owned[];
  takes_part: { line: string; owner: string }[];
  name_kept: boolean;
}

/** What is removed, as it is now. */
export interface Removing {
  user: string;
  stable: string;
  devices: string[];
  owns: Owned[];
  /** `owner`: its user id. */
  takesPart: { line: string; owner: string }[];
}

/** What was removed: the confirmation's answer. */
export interface RemovedUser {
  devices: number;
  owned: string[];
  left: string[];
}

/** The lines it owns, which go with it. */
export function linesOwned(db: DatabaseSync, user: string): string[] {
  const rows = db.prepare("SELECT name FROM lines WHERE owner = ? ORDER BY name").all(user);
  return rows.map((r) => String(r["name"]));
}

/** What to do about an account no code is given for: what is lost by it first, then how (#1246). */
export function removeFirst(name: string, lines: readonly string[]): string {
  return lines.length > 0
    ? `Removing the account deletes the lines it owns (${lines.join(", ")}), with other people's seats on them, takes it off other people's lines, whose owners then have to invite the new one, and cannot be undone: batolin hub user remove ${name}, then batolin hub user add with another name, as this one cannot be used again. To keep those lines, remove nothing, and only add them under another name: others go on using the lines, but nobody can manage them any more, and the new account cannot get into them`
    : `Removing the account takes it off other people's lines, whose owners then have to invite the new one, and cannot be undone: batolin hub user remove ${name}, then batolin hub user add ${name}, or another name if this one cannot be used any more`;
}

function ownedBy(db: DatabaseSync, user: string): Owned[] {
  const count = db.prepare(
    `SELECT count(*) AS n FROM device_lines dl JOIN devices d ON d.id = dl.device
     WHERE dl.line = ? AND d.user = ?`,
  );
  return linesOwned(db, user).map((line) => ({
    line,
    collaborators: collaboratorsOf(db, line).map((c) => ({
      user: c.user,
      name: c.name,
      devices: Number((count.get(line, c.userId) as { n: number }).n),
    })),
  }));
}

/** The account as it is now; refused when it is none to remove. */
function removing(
  db: DatabaseSync,
  name: string,
  /** Whether the hub runs on the computer of one of these devices. */
  hubIsOn: (devices: readonly string[]) => boolean,
): Removing {
  const user = lanUser(db, name);
  if (user === null) {
    throw new ControlError(
      "not_found",
      `there is no account ${LAN}:${name} on this hub: batolin hub user ls shows those there are`,
      { why: "remove_none" },
    );
  }
  if (user === lanAdmin(db)) {
    throw new ControlError(
      "not_allowed",
      `${LAN}:${name} is this hub's administrator: hand the hub over to somebody else first (batolin hub handover <device>)`,
      { why: "remove_admin" },
    );
  }
  const devices = (
    db
      .prepare("SELECT id FROM devices WHERE user = ? AND revoked_at IS NULL ORDER BY id")
      .all(user) as { id: string }[]
  ).map((d) => d.id);
  if (hubIsOn(devices)) {
    throw new ControlError(
      "not_allowed",
      `the hub runs on a computer of ${LAN}:${name}: hand it over first (batolin hub handover <device>)`,
      { why: "remove_hub_there" },
    );
  }
  const takesPart = db
    .prepare(
      `SELECT c.line, l.owner FROM collaborators c JOIN lines l ON l.name = c.line
       WHERE c.user_id = ? ORDER BY c.line`,
    )
    .all(user) as { line: string; owner: string }[];
  return { user, stable: `${LAN}:${name}`, devices, owns: ownedBy(db, user), takesPart };
}

/** user.remove submitted by `by`, checked: the administrator's only. Throws ControlError. */
export function checkUserRemove(
  db: DatabaseSync,
  by: { user: string },
  params: Record<string, unknown>,
  hubIsOn: (devices: readonly string[]) => boolean,
): UserRemoveParams {
  if (lanAdmin(db) !== by.user) {
    throw new ControlError("not_allowed", "only the administrator removes accounts", {
      why: "admin_removes",
    });
  }
  const { name, ...rest } = params;
  const extra = Object.keys(rest);
  if (extra.length > 0) throw new ControlError("bad_request", `unknown params: ${extra}`);
  if (typeof name !== "string" || !LAN_NAME.test(name)) {
    throw new ControlError("bad_request", "params.name is an account's name");
  }
  return removedWith(db, name, hubIsOn);
}

/** What goes with the account `name`, as a person is shown it. Throws ControlError. */
export function removedWith(
  db: DatabaseSync,
  name: string,
  hubIsOn: (devices: readonly string[]) => boolean,
): UserRemoveParams {
  const r = removing(db, name, hubIsOn);
  return {
    name,
    devices: r.devices.map((device) => ({ device, check_code: checkCode(device) })),
    owns: r.owns,
    takes_part: r.takesPart.map(({ line, owner }) => ({
      line,
      owner: stableIdOf(db, owner) ?? "?",
    })),
    name_kept: nameKept(db, name),
  };
}

/**
 * What a confirmed user.remove removes, as it is now, in the confirmation's transaction. Refused
 * (lines_changed) when it would take more of other people's than the page showed, or (name_kept) the
 * name could be given again there and cannot now; whatever else changed goes along.
 */
export function toRemove(
  db: DatabaseSync,
  p: UserRemoveParams,
  hubIsOn: (devices: readonly string[]) => boolean,
): Removing {
  const now = removing(db, p.name, hubIsOn);
  for (const { line, collaborators } of now.owns) {
    const shown = p.owns.find((o) => o.line === line)?.collaborators ?? [];
    const more = collaborators.some(
      (c) => c.devices > (shown.find((s) => s.user === c.user)?.devices ?? -1),
    );
    if (more) {
      throw new ControlError(
        "lines_changed",
        `more of other people's on ${line} would go than was shown: ask again`,
      );
    }
  }
  if (!p.name_kept && nameKept(db, p.name)) {
    throw new ControlError(
      "name_kept",
      `the name ${p.name} could be given again when this was asked for, and cannot now: ask again`,
    );
  }
  return now;
}

/**
 * The rest of an account, once its devices are revoked and its lines gone: the invitations to it,
 * who knew its computers, its codes, the joins waiting to be approved into it, its notices, and
 * the account itself. Its revoked devices stay, so that their keys never come in again.
 */
export function forgetUser(
  db: DatabaseSync,
  r: Removing,
  by: string | null,
  now: number,
): RemovedUser {
  const { user, stable } = r;
  db.prepare(
    "DELETE FROM lan_invite_opens WHERE invite_id IN (SELECT id FROM invites WHERE bind = ?)",
  ).run(stable);
  db.prepare("UPDATE invites SET state = 'revoked' WHERE bind = ? AND state = 'open'").run(stable);
  db.prepare(
    `DELETE FROM lan_known_devices WHERE owner = ?1
       OR device IN (SELECT id FROM devices WHERE user = ?1)`,
  ).run(user);
  db.prepare("DELETE FROM lan_pair_codes WHERE user_id = ?").run(user);
  db.prepare("DELETE FROM lan_reset_codes WHERE user_id = ?").run(user);
  db.prepare(
    `UPDATE lan_joins SET voided = ? WHERE voided IS NULL AND device_code_hash IN
       (SELECT device_code_hash FROM device_authorizations WHERE user_id = ?)`,
  ).run(now, user);
  db.prepare("DELETE FROM lan_handovers WHERE target_user = ? AND state = 'staged'").run(user);
  db.prepare("DELETE FROM user_notices WHERE user_id = ?").run(user);
  db.prepare("DELETE FROM notice_counters WHERE user_id = ?").run(user);
  db.prepare("DELETE FROM user_ids WHERE user_id = ?").run(user);
  db.prepare("DELETE FROM lan_accounts WHERE user_id = ?").run(user);
  const admin = lanAdmin(db);
  if (admin !== null) {
    addNotice(db, admin, { event: "user.removed", account: stable, lines: null, by }, now);
  }
  for (const owner of new Set(r.takesPart.map((l) => l.owner))) {
    // The administrator has been told, by the notice above.
    if (owner === admin) continue;
    const lines = r.takesPart.filter((l) => l.owner === owner).map((l) => l.line);
    addNotice(db, owner, { event: "user.removed", account: stable, lines, by: null }, now);
  }
  return {
    devices: r.devices.length,
    owned: r.owns.map((o) => o.line),
    left: r.takesPart.map((l) => l.line),
  };
}

/**
 * An account that a person says was removed since the backup a hub is restored from (decision
 * 0052): removed again, as `p` showed it, in the caller's transaction, before that hub is ever
 * started.
 */
export function removeAgain(
  db: DatabaseSync,
  ops: ConfirmedOps,
  p: UserRemoveParams,
  o: { by: string | null; now: number },
): RemovedUser {
  // The hub is on the administrator's computer from here on.
  const r = toRemove(db, p, () => false);
  // Of no proposal: those are not in a backup. A device looks its own up by this, and finds none.
  const proposalId = randomBytes(16).toString("base64url");
  takeAway(ops, r, {
    lineGone: (line, gone) =>
      tellLineGone(db, line, gone, { proposalId, by: null, removed: r.stable, now: o.now }),
  });
  return forgetUser(db, r, o.by, o.now);
}

/** `name` is not given again, though there is no account of it here (one made and removed since). */
export function keepName(db: DatabaseSync, name: string, now: number): void {
  db.prepare(
    "INSERT INTO lan_kept_names (stable, since) VALUES (?, ?) ON CONFLICT (stable) DO NOTHING",
  ).run(`${LAN}:${name}`, now);
}

/** Whether `name` is an account's no more and never again (user.add). */
export function refuseKept(db: DatabaseSync, name: string): void {
  if (userOfStableId(db, `${LAN}:${name}`) !== null || !nameKept(db, name)) return;
  throw new ControlError(
    "not_allowed",
    `the name "${name}" belonged to an account that owned a line or was let into somebody's rules: computers that are off may still take a new one for it. Choose another name`,
    { why: "add_kept" },
  );
}
