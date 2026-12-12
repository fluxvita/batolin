// A public deployment's control.db and relay.db (decision 0009, 0028): the hub's core chain
// (@fluxvita/batolin hub/storage.ts), then the web chain of this deployment's own tables (logins,
// web sessions, passkeys, their resets, the providers' ids), counted in meta's web_schema; and a
// database of the single chain from before decision 0028 converted once.

import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createOwnFile } from "@fluxvita/batolin/src/files.ts";
import {
  CHAINS_MARK,
  COLLABORATORS,
  CONTROL_MIGRATIONS,
  CONTROL_PLANE,
  CREATED,
  DEVICE_CODES,
  DEVICE_TOKENS,
  JOIN_KEYS,
  NOTICE_SEQ,
  PROPOSAL_ANNOUNCED,
  PROPOSALS,
  RELAY_MIGRATIONS,
  RULES_VERSION,
  USER_IDS,
} from "@fluxvita/batolin/src/hub/storage.ts";
import { openDatabase, StoreError } from "@fluxvita/batolin/src/sqlite.ts";

export { CONTROL_MIGRATIONS, RELAY_MIGRATIONS } from "@fluxvita/batolin/src/hub/storage.ts";

/**
 * People's side (5.1, 5.10): each user's identity at its provider (one per user, never merged;
 * the organisations it reported at the last login), web sessions (only the cookie's hash is
 * kept), and logins in progress (`state` bound to a cookie, single use). `sessions_valid_after`
 * voids a user's web sessions created before it (a passkey reset).
 */
const WEB_LOGIN = `
  CREATE TABLE user_identities (
    user_id        TEXT PRIMARY KEY REFERENCES users (id),
    issuer         TEXT NOT NULL,
    subject        TEXT NOT NULL,
    provider       TEXT NOT NULL,
    display_name   TEXT,
    email          TEXT,
    email_verified INTEGER NOT NULL,
    orgs           TEXT NOT NULL,
    last_login     INTEGER NOT NULL,
    UNIQUE (issuer, subject)
  ) STRICT;
  ALTER TABLE users ADD COLUMN sessions_valid_after INTEGER;
  CREATE TABLE web_sessions (
    id_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (id),
    created INTEGER NOT NULL,
    expires INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX web_sessions_by_user ON web_sessions (user_id);
  CREATE TABLE login_flows (
    state_hash    TEXT PRIMARY KEY,
    binding_hash  TEXT NOT NULL,
    provider      TEXT NOT NULL,
    pkce_verifier TEXT NOT NULL,
    nonce         TEXT,
    return_to     TEXT NOT NULL,
    created       INTEGER NOT NULL,
    expires       INTEGER NOT NULL,
    used          INTEGER NOT NULL DEFAULT 0
  ) STRICT;
`;

/**
 * Passkeys (5.1, 5.10): each credential with its public key (COSE), algorithm, sign count, and
 * what the authenticator reported of itself (AAGUID, whether it can be and is backed up); a
 * credential id is unique across the deployment. WebAuthn challenges, single use, bound to a user
 * and a web session (and, for adding a passkey, a reserved proposal id). Notices for all of a
 * user's devices (5.10 `passkey.added` and the like), with how far each device has had them.
 */
const PASSKEYS = `
  CREATE TABLE passkeys (
    credential_id   TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL REFERENCES users (id),
    public_key      BLOB NOT NULL,
    alg             INTEGER NOT NULL,
    sign_count      INTEGER NOT NULL,
    aaguid          TEXT NOT NULL,
    backup_eligible INTEGER NOT NULL,
    backup_state    INTEGER NOT NULL,
    transports      TEXT NOT NULL,
    created         INTEGER NOT NULL,
    last_used       INTEGER
  ) STRICT;
  CREATE INDEX passkeys_by_user ON passkeys (user_id);
  CREATE TABLE webauthn_challenges (
    challenge_hash   TEXT PRIMARY KEY,
    purpose          TEXT NOT NULL,
    user_id          TEXT NOT NULL REFERENCES users (id),
    web_session_hash TEXT NOT NULL,
    proposal_id      TEXT,
    nonce            TEXT NOT NULL,
    created          INTEGER NOT NULL,
    expires          INTEGER NOT NULL,
    used             INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE user_notices (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users (id),
    event   TEXT NOT NULL,
    at      INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX user_notices_by_user ON user_notices (user_id, id);
  CREATE TABLE device_notice_cursors (
    device       TEXT PRIMARY KEY REFERENCES devices (id),
    delivered_to INTEGER NOT NULL
  ) STRICT;
`;

/** The web's half of PASSKEYS (decision 0028): passkeys and WebAuthn challenges. */
const PASSKEYS_WEB = `
  CREATE TABLE passkeys (
    credential_id   TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL REFERENCES users (id),
    public_key      BLOB NOT NULL,
    alg             INTEGER NOT NULL,
    sign_count      INTEGER NOT NULL,
    aaguid          TEXT NOT NULL,
    backup_eligible INTEGER NOT NULL,
    backup_state    INTEGER NOT NULL,
    transports      TEXT NOT NULL,
    created         INTEGER NOT NULL,
    last_used       INTEGER
  ) STRICT;
  CREATE INDEX passkeys_by_user ON passkeys (user_id);
  CREATE TABLE webauthn_challenges (
    challenge_hash   TEXT PRIMARY KEY,
    purpose          TEXT NOT NULL,
    user_id          TEXT NOT NULL REFERENCES users (id),
    web_session_hash TEXT NOT NULL,
    proposal_id      TEXT,
    nonce            TEXT NOT NULL,
    created          INTEGER NOT NULL,
    expires          INTEGER NOT NULL,
    used             INTEGER NOT NULL DEFAULT 0
  ) STRICT;
`;

/**
 * Passkey resets (5.1, 5.10): the code an administrator's command printed, by its hash, for one
 * user, single use, an hour, void after 5 wrong tries. Once a user has one, their next first
 * passkey needs it.
 */
const PASSKEY_RESETS = `
  CREATE TABLE passkey_resets (
    user_id   TEXT PRIMARY KEY REFERENCES users (id),
    code_hash TEXT NOT NULL,
    created   INTEGER NOT NULL,
    expires   INTEGER NOT NULL,
    failures  INTEGER NOT NULL DEFAULT 0,
    used      INTEGER NOT NULL DEFAULT 0
  ) STRICT;
`;

/**
 * The identity providers once used (5.10 configuration, providers): an id is bound to its kind,
 * issuer and, for Feishu and OIDC, client id from its first use on; startup checks them.
 */
const PROVIDER_IDS = `
  CREATE TABLE provider_ids (
    id        TEXT PRIMARY KEY,
    kind      TEXT NOT NULL,
    issuer    TEXT NOT NULL,
    client_id TEXT,
    recorded  TEXT NOT NULL
  ) STRICT;
`;

/** user_ids filled from the logins recorded before it (decision 0028; once, in the web chain). */
const USER_IDS_BACKFILL = `
  INSERT INTO user_ids (user_id, stable, name)
    SELECT user_id, provider || ':' || subject, display_name FROM user_identities;
`;

/**
 * control.db's single chain as it was before decision 0028 split it: frozen, never changed, only
 * to bring a database of that shape to its end before converting it (convertLegacy).
 */
export const LEGACY_CONTROL_MIGRATIONS: readonly string[] = [
  CREATED,
  CONTROL_PLANE,
  WEB_LOGIN,
  PASSKEYS,
  PASSKEY_RESETS,
  DEVICE_TOKENS,
  PROPOSALS,
  JOIN_KEYS,
  NOTICE_SEQ,
  DEVICE_CODES,
  PROPOSAL_ANNOUNCED,
  RULES_VERSION,
  COLLABORATORS,
  PROVIDER_IDS,
];

/**
 * control.db's web chain (decision 0028): the public deployment's own tables (logins, web
 * sessions, passkeys, their resets, the providers' ids), after the core chain; counted in meta's
 * `web_schema`. A LAN hub's database has none of them.
 */
export const WEB_CONTROL_MIGRATIONS: readonly string[] = [
  WEB_LOGIN,
  PASSKEYS_WEB,
  PASSKEY_RESETS,
  PROVIDER_IDS,
  USER_IDS_BACKFILL,
];

/** The meta key counting the web chain's steps (the core chain counts in user_version). */
const WEB_SCHEMA = "web_schema";

/**
 * How long the core chain was when the single chain was split (what a converted one is at): up to
 * USER_IDS, the core's first step after it. Taken from the chain, not written down again.
 */
const CORE_AT_SPLIT = CONTROL_MIGRATIONS.indexOf(USER_IDS);

/** How long the web chain was then: up to USER_IDS_BACKFILL, its first step after it. */
const WEB_AT_SPLIT = WEB_CONTROL_MIGRATIONS.indexOf(USER_IDS_BACKFILL);

/** Test-only: runs inside the conversion's transaction, after the legacy chain is completed. */
export const conversionHooks = { mid: () => {} };

/**
 * A control.db of the single chain (decision 0028): at step 3 or later of it (it has the
 * web's user_identities) and without the two chains' mark. Converted, once:
 *
 * 1. a copy, `control.db.bak-<time>-<pid>-<random>`, the owner's only: written to a temporary
 *    name (VACUUM INTO), made durable through SQLite's own full sync (F_FULLFSYNC on macOS),
 *    renamed, the directory synced: a `.bak-` file is always a whole copy;
 * 2. the write lock taken (BEGIN IMMEDIATE, waiting as every write does), the version and the mark
 *    read again: converted meanwhile by another process (the cloud starting while an operator
 *    runs reset-passkeys), nothing more to do and the copy goes;
 * 3. in that transaction the old chain completed; refused, as a whole, when two identities give
 *    one stable identifier (`<provider>:<account>`, which user_ids keeps unique: possible when a
 *    provider's issuer was changed before provider ids were recorded); user_version set to the
 *    core chain's length at the split, meta's web_schema to the web chain's, and the mark.
 *
 * A failure rolls back: the database is as it was, the copy is there, the next open tries again.
 * A database before step 3 is the same in both shapes: nothing to convert. An earlier version of
 * batolin cannot open a converted one (its migrations would create tables that are there).
 */
export function convertLegacy(db: DatabaseSync, path: string, now: () => number = Date.now): void {
  const state = () => {
    const version = Number(
      (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version,
    );
    // meta is there from step 1; only from step 3 on is there anything to look for.
    const marked =
      version >= 3 && db.prepare("SELECT 1 FROM meta WHERE key = ?").get(CHAINS_MARK) !== undefined;
    return { version, marked };
  };
  const before = state();
  if (before.version < 3 || before.marked) return;
  if (before.version > LEGACY_CONTROL_MIGRATIONS.length) {
    throw new StoreError(
      `${path} has schema version ${before.version}, newer than this batolin knows`,
    );
  }
  const stamp = new Date(now()).toISOString().replaceAll(":", "");
  const backup = `${path}.bak-${stamp}-${process.pid}-${randomBytes(4).toString("hex")}`;
  writeBackup(db, backup);
  db.exec("BEGIN IMMEDIATE");
  try {
    const locked = state();
    if (locked.marked) {
      // Converted by another process while the copy was made: its copy is the one kept.
      db.exec("ROLLBACK");
      rmSync(backup, { force: true });
      return;
    }
    for (let v = locked.version; v < LEGACY_CONTROL_MIGRATIONS.length; v++) {
      db.exec(LEGACY_CONTROL_MIGRATIONS[v] as string);
    }
    const clashes = db
      .prepare(
        `SELECT provider || ':' || subject AS stable, group_concat(user_id || ' (' || issuer || ')', ', ') AS who
         FROM user_identities GROUP BY stable HAVING count(*) > 1 ORDER BY stable`,
      )
      .all() as { stable: string; who: string }[];
    if (clashes.length > 0) {
      throw new Error(
        `two identities give one user identifier (${clashes.map((c) => `${c.stable}: users ${c.who}`).join("; ")}); keep one identity per provider id and account in user_identities, then start again`,
      );
    }
    conversionHooks.mid();
    db.exec(`PRAGMA user_version = ${CORE_AT_SPLIT}`);
    db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(WEB_SCHEMA, String(WEB_AT_SPLIT));
    db.prepare("INSERT INTO meta (key, value) VALUES (?, '2')").run(CHAINS_MARK);
    db.exec("COMMIT");
  } catch (err) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw new StoreError(
      `converting ${path} to the two migration chains failed (it is as it was; ${backup} is a copy): ${(err as Error).message}`,
    );
  }
}

/** Test-only: runs between writing the copy to its temporary name and renaming it. */
export const backupHooks = { beforeRename: () => {} };

/**
 * A whole, durable copy of `db` at `backup`: written to `<backup>.tmp` (created new, the owner's
 * only), synced through SQLite with fullfsync on (VACUUM INTO does not sync), renamed, and the
 * directory synced. Interrupted at any point, `backup` either is not there or is whole.
 */
function writeBackup(db: DatabaseSync, backup: string): void {
  const tmp = `${backup}.tmp`;
  if (!createOwnFile(tmp, "")) throw new StoreError(`${tmp} is already there: not copying over it`);
  try {
    db.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`);
    const copy = new DatabaseSync(tmp);
    try {
      // A write commits with a full sync: the whole file reaches the disk (F_FULLFSYNC on macOS).
      copy.exec("PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA fullfsync = ON;");
      const v = Number(
        (copy.prepare("PRAGMA user_version").get() as { user_version: number }).user_version,
      );
      copy.exec(`BEGIN IMMEDIATE; PRAGMA user_version = ${v}; COMMIT;`);
    } finally {
      copy.close();
    }
    backupHooks.beforeRename();
    renameSync(tmp, backup);
    const dir = openSync(dirname(backup), "r");
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** Runs the web chain from meta's web_schema on: each step and its count in one transaction. */
export function migrateWeb(db: DatabaseSync, path: string): void {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(WEB_SCHEMA) as
    | { value: string }
    | undefined;
  const version = row === undefined ? 0 : Number(row.value);
  if (version > WEB_CONTROL_MIGRATIONS.length) {
    throw new StoreError(
      `${path} has web schema version ${version}, newer than this batolin knows`,
    );
  }
  for (let v = version; v < WEB_CONTROL_MIGRATIONS.length; v++) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(WEB_CONTROL_MIGRATIONS[v] as string);
      db.prepare(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      ).run(WEB_SCHEMA, String(v + 1));
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw new StoreError(
        `migrating ${path} to web version ${v + 1} failed: ${(err as Error).message}`,
      );
    }
  }
}

export interface CloudStores {
  control: DatabaseSync;
  relay: DatabaseSync;
  close(): void;
}

/**
 * Opens a public deployment's control.db: a single-chain one converted first, then the core
 * chain, then the web chain (decision 0028). Throws StoreError.
 */
export function openControl(path: string): DatabaseSync {
  const db = openDatabase(path, {
    migrations: CONTROL_MIGRATIONS,
    beforeMigrate: (d) => convertLegacy(d, path),
  });
  try {
    migrateWeb(db, path);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

/** Opens both databases in the checked data directory `dir`; throws StoreError. */
export function openStores(dir: string): CloudStores {
  const control = openControl(join(dir, "control.db"));
  let relay: DatabaseSync;
  try {
    relay = openDatabase(join(dir, "relay.db"), { migrations: RELAY_MIGRATIONS });
  } catch (err) {
    control.close();
    throw err;
  }
  return {
    control,
    relay,
    close() {
      if (relay.isOpen) relay.close();
      if (control.isOpen) control.close();
    },
  };
}
