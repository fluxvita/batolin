// A hub's storage from before an upgrade, made fit to be restored (4.13, decision 0066): what was
// closed since stays closed. Restored as it was, it would let in again whoever was put out: a person
// off a line, seats opened no more, a confirm key that was reset because somebody else had it. Only
// ever taken away from, never added to: what cannot be told is taken away, and is opened anew by hand.
// Devices revoked and accounts removed are not done here but named: the version before does it as it
// restores (hub restore --revoke, --removed-user), before the hub is ever started.

import type { DatabaseSync } from "node:sqlite";
import { newRulesVersion } from "../control/plane.ts";
import { canonicalize } from "../proposals/jcs.ts";

/** What was closed since, as the person is told of it; names, and ids where a command takes one. */
export interface Tightened {
  /** For the command: `--revoke`, `--removed-user`. */
  revoke: { id: string; name: string }[];
  removedUsers: string[];
  /** Taken out here. */
  lines: string[];
  collaborators: { line: string; account: string }[];
  /** Lines with openings that are not there now, or not as they were: closed. */
  closed: string[];
  /** Lines whose rules differ from those of then in more than what they open: these come back. */
  rules: string[];
  /** Whose confirm keys of then are not taken any more: they set a passphrase anew. */
  keys: string[];
  /** Came in since: they have to join, or be invited, again. */
  since: { accounts: string[]; devices: string[] };
}

type Row = Record<string, string | number | null>;
const all = (db: DatabaseSync, sql: string, ...given: string[]) =>
  db.prepare(sql).all(...given) as Row[];
const text = (v: unknown) => String(v);

/** The hub as it is now cannot be read, or is another than the copy's: nothing can be told. */
export class NotComparable extends Error {}

/**
 * Takes out of `copy`, from before the upgrade, what is closed in `now`; in one transaction. What
 * it comes to is looked at as the version before looks at it; not sound, it throws and changes
 * nothing.
 */
export function tighten(now: DatabaseSync, copy: DatabaseSync): Tightened {
  const admin = (db: DatabaseSync) =>
    text(all(db, "SELECT value FROM meta WHERE key = 'lan_admin'")[0]?.["value"]);
  if (admin(now) !== admin(copy)) throw new NotComparable("another administrator");
  copy.exec("PRAGMA foreign_keys = ON");
  copy.exec("BEGIN IMMEDIATE");
  try {
    const done: Tightened = {
      ...accounts(now, copy),
      lines: linesGone(now, copy),
      collaborators: offLines(now, copy),
      rules: otherRules(now, copy),
      closed: closeOpenings(now, copy),
      keys: oldKeys(now, copy),
    };
    fewerDevicesOnLines(now, copy);
    others(now, copy);
    sound(copy);
    copy.exec("COMMIT");
    return done;
  } catch (err) {
    if (copy.isTransaction) copy.exec("ROLLBACK");
    throw err;
  }
}

/** Devices and accounts that went, or came, since. */
function accounts(now: DatabaseSync, copy: DatabaseSync) {
  const names = "SELECT user_id, name FROM lan_accounts ORDER BY name";
  const devices = "SELECT id, user, name, revoked_at FROM devices ORDER BY name, id";
  const [people, then] = [all(now, names), all(copy, names)];
  const [theirs, before] = [all(now, devices), all(copy, devices)];
  const has = (rows: Row[], key: string, v: unknown) => rows.some((r) => r[key] === v);
  const gone = then.filter((a) => !has(people, "user_id", a["user_id"]));
  const revoke = before.filter((d) => {
    if (d["revoked_at"] !== null || has(gone, "user_id", d["user"])) return false;
    const it = theirs.find((n) => n["id"] === d["id"]);
    return it === undefined || it["revoked_at"] !== null;
  });
  // Names nobody is to have again (0053), those of accounts made and removed since too. Not of one
  // that is there: kept as soon as a rule names it, and whoever came in since is to be let in anew.
  const kept = `SELECT stable, since FROM lan_kept_names
    WHERE stable NOT IN (SELECT 'lan:' || name FROM lan_accounts)`;
  for (const k of all(now, kept)) {
    copy
      .prepare("INSERT INTO lan_kept_names (stable, since) VALUES (?, ?) ON CONFLICT DO NOTHING")
      .run(text(k["stable"]), Number(k["since"]));
  }
  return {
    revoke: revoke.map((d) => ({ id: text(d["id"]), name: text(d["name"]) })),
    removedUsers: gone.map((a) => text(a["name"])),
    since: {
      accounts: people
        .filter((a) => !has(then, "user_id", a["user_id"]))
        .map((a) => text(a["name"])),
      devices: theirs
        .filter((d) => d["revoked_at"] === null && !has(before, "id", d["id"]))
        .map((d) => text(d["name"])),
    },
  };
}

/** Everything a line has, in each table that names one. */
const OF_LINE = [
  ...["collaborators", "device_lines", "invites", "line_rules", "name_holders", "name_holds"],
  ...["names", "subscriptions"],
] as const;

/** Lines removed since, or removed and made again: another one, though it has the name. */
function linesGone(now: DatabaseSync, copy: DatabaseSync): string[] {
  const is = new Map(all(now, "SELECT name, created FROM lines").map((l) => [l["name"], l]));
  const gone = all(copy, "SELECT name, created FROM lines ORDER BY name")
    .filter((l) => is.get(l["name"] as string)?.["created"] !== l["created"])
    .map((l) => text(l["name"]));
  for (const line of gone) {
    copy
      .prepare(
        "DELETE FROM lan_invite_opens WHERE invite_id IN (SELECT id FROM invites WHERE line = ?)",
      )
      .run(line);
    for (const table of OF_LINE) copy.prepare(`DELETE FROM ${table} WHERE line = ?`).run(line);
    copy.prepare("DELETE FROM lines WHERE name = ?").run(line);
  }
  // What tells a device that was away that a line of its is removed, and not only not listed.
  for (const r of all(now, "SELECT line, version, removed FROM removed_lines")) {
    copy
      .prepare(
        `INSERT INTO removed_lines (line, version, removed) VALUES (?, ?, ?)
         ON CONFLICT (line) DO UPDATE SET version = excluded.version, removed = excluded.removed
         WHERE excluded.version > version`,
      )
      .run(text(r["line"]), Number(r["version"]), text(r["removed"]));
  }
  return gone;
}

const pair = (a: unknown, b: unknown) => JSON.stringify([a, b]);

/** Rows of `table` whose `keys` are in the copy and not in the hub now. */
function notNow(now: DatabaseSync, copy: DatabaseSync, table: string, a: string, b: string): Row[] {
  const sql = `SELECT * FROM ${table} ORDER BY ${a}, ${b}`;
  const there = new Set(all(now, sql).map((r) => pair(r[a], r[b])));
  return all(copy, sql).filter((r) => !there.has(pair(r[a], r[b])));
}

/** People who are off a line now. Their devices are too, as any device is (fewerDevicesOnLines). */
function offLines(now: DatabaseSync, copy: DatabaseSync): Tightened["collaborators"] {
  return notNow(now, copy, "collaborators", "line", "user_id").map((c) => {
    const [line, user] = [text(c["line"]), text(c["user_id"])];
    copy.prepare("DELETE FROM collaborators WHERE line = ? AND user_id = ?").run(line, user);
    const who = all(copy, "SELECT name FROM lan_accounts WHERE user_id = ?", user)[0];
    return { line, account: text(who?.["name"] ?? user) };
  });
}

function offLine(copy: DatabaseSync, line: string, device: string): void {
  const names = "SELECT name FROM names WHERE line = ?1 AND device = ?2";
  copy
    .prepare(`DELETE FROM subscriptions WHERE line = ?1 AND seat IN (${names})`)
    .run(line, device);
  for (const table of ["names", "name_holds", "device_lines"]) {
    copy.prepare(`DELETE FROM ${table} WHERE line = ? AND device = ?`).run(line, device);
  }
}

/** Devices that are on a line no more: off it, with the names they hold there. */
function fewerDevicesOnLines(now: DatabaseSync, copy: DatabaseSync): void {
  for (const d of notNow(now, copy, "device_lines", "device", "line")) {
    offLine(copy, text(d["line"]), text(d["device"]));
  }
}

/**
 * What the rules open between people stays only where the rules now have the very same entry. One
 * written otherwise may be narrower: which of the two is not judged, it is closed.
 */
function closeOpenings(now: DatabaseSync, copy: DatabaseSync): string[] {
  const closed: string[] = [];
  for (const r of all(copy, "SELECT line, text FROM line_rules ORDER BY line")) {
    const line = text(r["line"]);
    const is = all(now, "SELECT text FROM line_rules WHERE line = ?", line)[0];
    if (is?.["text"] === r["text"]) continue;
    const [doc, current] = [JSON.parse(text(r["text"])), JSON.parse(text(is?.["text"] ?? "{}"))];
    let fewer = false;
    for (const key of ["open", "grants"]) {
      if (!Array.isArray(doc[key])) continue;
      const kept = new Set(
        (Array.isArray(current[key]) ? current[key] : []).map((e: unknown) => canonicalize(e)),
      );
      const left = doc[key].filter((e: unknown) => kept.has(canonicalize(e)));
      if (left.length === doc[key].length) continue;
      doc[key] = left;
      fewer = true;
    }
    if (!fewer) continue;
    copy
      .prepare("UPDATE line_rules SET text = ? WHERE line = ?")
      .run(`${JSON.stringify(doc, null, 2)}\n`, line);
    copy.prepare("UPDATE lines SET rules_version = ? WHERE name = ?").run(newRulesVersion(), line);
    closed.push(line);
  }
  return closed;
}

/**
 * Limits added since (deny, narrower subjects, lower numbers) are not taken over: between people
 * nothing goes without an opening. Only told of.
 */
function otherRules(now: DatabaseSync, copy: DatabaseSync): string[] {
  const rest = (text: unknown) => {
    const { open: _, grants: __, version: ___, ...r } = JSON.parse(String(text ?? "{}"));
    return canonicalize(r);
  };
  const is = new Map(all(now, "SELECT line, text FROM line_rules").map((r) => [r["line"], r]));
  return all(copy, "SELECT line, text FROM line_rules ORDER BY line")
    .filter((r) => rest(r["text"]) !== rest(is.get(r["line"] as string)?.["text"]))
    .map((r) => text(r["line"]));
}

/** Confirm keys of then that are not in force now: revoked. Whose they are. */
function oldKeys(now: DatabaseSync, copy: DatabaseSync): string[] {
  const inForce = "SELECT thumbprint FROM confirm_keys WHERE revoked_at IS NULL";
  const still = new Set(all(now, inForce).map((k) => k["thumbprint"]));
  const whose = new Set<string>();
  const rows = all(
    copy,
    `SELECT k.thumbprint, a.name, d.revoked_at AS gone FROM confirm_keys k
     JOIN devices d ON d.id = k.device LEFT JOIN lan_accounts a ON a.user_id = d.user
     WHERE k.revoked_at IS NULL ORDER BY a.name`,
  );
  const live = new Set(
    all(now, "SELECT id FROM devices WHERE revoked_at IS NULL").map((d) => d["id"]),
  );
  for (const k of rows) {
    if (still.has(k["thumbprint"] as string)) continue;
    const at = new Date().toISOString();
    copy
      .prepare("UPDATE confirm_keys SET revoked_at = ? WHERE thumbprint = ?")
      .run(at, text(k["thumbprint"]));
    // Of a device that is revoked anyway nothing more is to be said.
    const its = all(
      copy,
      "SELECT device FROM confirm_keys WHERE thumbprint = ?",
      text(k["thumbprint"]),
    )[0];
    if (k["name"] !== null && live.has(its?.["device"] as string)) whose.add(text(k["name"]));
  }
  return [...whose];
}

/** Invitations not open any more, and computers whose owner's look at them is not taken now. */
function others(now: DatabaseSync, copy: DatabaseSync): void {
  const open = new Set(all(now, "SELECT id FROM invites WHERE state = 'open'").map((i) => i["id"]));
  for (const i of all(copy, "SELECT id FROM invites WHERE state = 'open'")) {
    if (open.has(i["id"] as string)) continue;
    copy.prepare("DELETE FROM lan_invite_opens WHERE invite_id = ?").run(text(i["id"]));
    copy.prepare("UPDATE invites SET state = 'revoked' WHERE id = ?").run(text(i["id"]));
  }
  for (const k of notNow(now, copy, "lan_known_devices", "owner", "device")) {
    copy
      .prepare("DELETE FROM lan_known_devices WHERE owner = ? AND device = ?")
      .run(text(k["owner"]), text(k["device"]));
  }
}

/** As the version before looks at it before it restores (backup.ts `checked`, controlOf). */
function sound(copy: DatabaseSync): void {
  if (copy.prepare("PRAGMA foreign_key_check").get() !== undefined) {
    throw new Error("the copy does not hold together once what was closed since is taken out");
  }
  const { integrity_check: it } = copy.prepare("PRAGMA integrity_check").get() as {
    integrity_check: string;
  };
  if (it !== "ok") throw new Error(`the copy is not whole: ${it}`);
}
