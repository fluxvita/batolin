// The cloud's two databases (decision 0009): `control.db` for the control plane, `relay.db` for
// the relay, each with its own migrations by PRAGMA user_version, opened as the local store is
// (`@fluxvita/batolin` sqlite.ts: files checked, settings read back, a database newer than this code
// refused).

import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createOwnFile } from "@fluxvita/batolin/src/files.ts";
import { openDatabase, StoreError } from "@fluxvita/batolin/src/sqlite.ts";

/** Version 1 records only when the database was created: the schemas come with their steps. */
const CREATED = `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
INSERT INTO meta (key, value) VALUES ('created', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));`;

/**
 * The control plane (5.0, 5.10; decision 0009): users and devices as far as the control plane
 * needs them (whose a device is, whether it is revoked; authentication adds its own), lines
 * with their authoritative rules and version, which lines each device takes part in, the names
 * with the device each belongs to and its holder number, the holder counters (kept when a name
 * goes, so the next holder counts on), and the subscriptions.
 */
const CONTROL_PLANE = `
  CREATE TABLE users (
    id      TEXT PRIMARY KEY,
    created TEXT NOT NULL
  ) STRICT;
  CREATE TABLE devices (
    id         TEXT PRIMARY KEY,
    user       TEXT NOT NULL REFERENCES users (id),
    name       TEXT NOT NULL,
    created    TEXT NOT NULL,
    revoked_at TEXT
  ) STRICT;
  CREATE INDEX devices_by_user ON devices (user);
  CREATE TABLE lines (
    name           TEXT PRIMARY KEY,
    owner          TEXT NOT NULL REFERENCES users (id),
    version        INTEGER NOT NULL,
    retention_days INTEGER NOT NULL DEFAULT 14,
    created        TEXT NOT NULL
  ) STRICT;
  CREATE TABLE line_rules (
    line    TEXT PRIMARY KEY REFERENCES lines (name),
    text    TEXT NOT NULL,
    adopted TEXT NOT NULL
  ) STRICT;
  CREATE TABLE device_lines (
    device TEXT NOT NULL REFERENCES devices (id),
    line   TEXT NOT NULL REFERENCES lines (name),
    PRIMARY KEY (device, line)
  ) STRICT;
  CREATE INDEX device_lines_by_line ON device_lines (line);
  CREATE TABLE names (
    line       TEXT NOT NULL REFERENCES lines (name),
    name       TEXT NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('seat', 'source')),
    device     TEXT NOT NULL REFERENCES devices (id),
    holder     INTEGER NOT NULL,
    registered TEXT NOT NULL,
    PRIMARY KEY (line, name)
  ) STRICT;
  CREATE INDEX names_by_device ON names (device);
  CREATE TABLE name_holders (
    line TEXT NOT NULL,
    name TEXT NOT NULL,
    last INTEGER NOT NULL,
    PRIMARY KEY (line, name)
  ) STRICT;
  CREATE TABLE subscriptions (
    line     TEXT NOT NULL REFERENCES lines (name),
    seat     TEXT NOT NULL,
    pattern  TEXT NOT NULL,
    fallback INTEGER NOT NULL,
    created  TEXT NOT NULL,
    PRIMARY KEY (line, seat, pattern)
  ) STRICT;
`;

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
 * The relay's queues (5.10 "中继队列"): one per device, its items numbered by the device's
 * sequence; what a recipient seat holds in them (for the queue limits and for clearing a
 * released name); and the dedup records of accepted messages and of rejections.
 */
const RELAY_QUEUES = `
  CREATE TABLE relay_devices (
    device  TEXT PRIMARY KEY,
    max_seq INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE items (
    device        TEXT NOT NULL,
    seq           INTEGER NOT NULL,
    kind          TEXT NOT NULL CHECK (kind IN ('deliver', 'expired', 'rejected')),
    line          TEXT NOT NULL,
    message_id    TEXT NOT NULL,
    sender_device TEXT,
    accepted_at   TEXT NOT NULL,
    expires_at    TEXT NOT NULL,
    payload       TEXT NOT NULL,
    PRIMARY KEY (device, seq)
  ) STRICT;
  CREATE INDEX items_by_expiry ON items (expires_at);
  CREATE TABLE item_seats (
    device TEXT NOT NULL,
    seq    INTEGER NOT NULL,
    line   TEXT NOT NULL,
    seat   TEXT NOT NULL,
    holder INTEGER NOT NULL,
    sender TEXT NOT NULL,
    bytes  INTEGER NOT NULL,
    PRIMARY KEY (device, seq, seat),
    FOREIGN KEY (device, seq) REFERENCES items (device, seq) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX item_seats_by_seat ON item_seats (line, seat);
  CREATE TABLE accepted (
    sender_device TEXT NOT NULL,
    id            TEXT NOT NULL UNIQUE,
    line          TEXT NOT NULL,
    result        TEXT NOT NULL,
    accepted_at   TEXT NOT NULL,
    PRIMARY KEY (sender_device, id)
  ) STRICT;
  CREATE INDEX accepted_by_time ON accepted (accepted_at);
  CREATE TABLE rejects (
    message_id TEXT NOT NULL,
    seat       TEXT NOT NULL,
    at         TEXT NOT NULL,
    PRIMARY KEY (message_id, seat)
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

/**
 * The core's half of PASSKEYS (decision 0028): notices for all of a user's devices, with how far
 * each device has had them; and the mark that this database has the two migration chains.
 */
const NOTICES = `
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
  INSERT INTO meta (key, value) VALUES ('chains', '2');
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
 * What an item was pushed as (5.10): an item pushed once is pushed again as it was, not checked
 * again, so it is marked with the line version it was pushed at (null: never pushed); kept
 * across restarts. And the record of each msg.send's reply, by message id (it holds refusals
 * too), replacing the earlier table with a redundant key.
 */
const RELAY_PUSHED = `
  ALTER TABLE items ADD COLUMN pushed_version INTEGER;
  CREATE TABLE sends (
    id            TEXT PRIMARY KEY,
    sender_device TEXT NOT NULL,
    line          TEXT NOT NULL,
    result        TEXT NOT NULL,
    accepted_at   TEXT NOT NULL
  ) STRICT;
  INSERT INTO sends (id, sender_device, line, result, accepted_at)
    SELECT id, sender_device, line, result, accepted_at FROM accepted;
  DROP TABLE accepted;
  CREATE INDEX sends_by_time ON sends (accepted_at);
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
 * Devices' tokens (5.10): access tokens, opaque and kept by their hash, bound to the device's
 * key (the record holds its thumbprint, cnf.jkt); the replay table of DPoP proofs and renewal
 * assertions, by (device thumbprint, jti); when each device last renewed (the offline limit).
 */
const DEVICE_TOKENS = `
  CREATE TABLE access_tokens (
    token_hash TEXT PRIMARY KEY,
    device     TEXT NOT NULL REFERENCES devices (id),
    jkt        TEXT NOT NULL,
    issued     INTEGER NOT NULL,
    expires    INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX access_tokens_by_device ON access_tokens (device);
  CREATE INDEX access_tokens_by_expiry ON access_tokens (expires);
  CREATE TABLE dpop_jti (
    jkt     TEXT NOT NULL,
    jti     TEXT NOT NULL,
    expires INTEGER NOT NULL,
    PRIMARY KEY (jkt, jti)
  ) STRICT;
  CREATE INDEX dpop_jti_by_expiry ON dpop_jti (expires);
  ALTER TABLE devices ADD COLUMN last_renewed INTEGER;
`;

/**
 * Proposals (5.1, 5.10): each operation a person confirms. `content` is the proposal object's
 * RFC 8785 form, fixed at creation; the page and the execution use only it. `user_id` is who
 * may confirm it; `initiator_device` the device that submitted it (null from the web).
 * `reason` is set for `failed` (the error performing it met) and `cancelled` (initiator_revoked).
 */
const PROPOSALS = `
  CREATE TABLE proposals (
    id               TEXT PRIMARY KEY,
    kind             TEXT NOT NULL,
    content          TEXT NOT NULL,
    user_id          TEXT NOT NULL REFERENCES users (id),
    initiator_device TEXT REFERENCES devices (id),
    created          INTEGER NOT NULL,
    expires          INTEGER NOT NULL,
    state            TEXT NOT NULL DEFAULT 'pending'
                     CHECK (state IN
                       ('pending', 'confirmed', 'rejected', 'expired', 'failed', 'cancelled')),
    reason           TEXT,
    decided          INTEGER
  ) STRICT;
  CREATE INDEX proposals_by_device ON proposals (initiator_device, state);
  CREATE INDEX proposals_pending ON proposals (state, expires);
`;

/**
 * Join keys (5.1, 5.10): a one-time key a person issues for an unattended device, by its hash
 * only; it registers one device as `user_id`'s, bound to `device_name` when one is given, until
 * `expires`; `used` records when it was taken (once).
 */
const JOIN_KEYS = `
  CREATE TABLE join_keys (
    key_hash    TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users (id),
    device_name TEXT,
    proposal_id TEXT NOT NULL,
    created     INTEGER NOT NULL,
    expires     INTEGER NOT NULL,
    used        INTEGER
  ) STRICT;
  CREATE INDEX join_keys_by_expiry ON join_keys (expires);
`;

/**
 * Notices' sequence numbers (5.10): counted per user, so a device acknowledges up to one
 * (notice.ack) and drops repeats; the existing ones numbered in the order they were recorded.
 * `device_notice_cursors.delivered_to` is the seq a device has acknowledged; `notice_counters`
 * the last seq given per user (never reused, whatever is purged).
 */
const NOTICE_SEQ = `
  ALTER TABLE user_notices ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
  UPDATE user_notices SET seq = (
    SELECT count(*) FROM user_notices AS earlier
    WHERE earlier.user_id = user_notices.user_id AND earlier.id <= user_notices.id);
  CREATE UNIQUE INDEX user_notices_by_seq ON user_notices (user_id, seq);
  CREATE INDEX user_notices_by_time ON user_notices (at);
  CREATE TABLE notice_counters (
    user_id TEXT PRIMARY KEY REFERENCES users (id),
    last    INTEGER NOT NULL
  ) STRICT;
  INSERT INTO notice_counters (user_id, last)
    SELECT user_id, max(seq) FROM user_notices GROUP BY user_id;
`;

/**
 * The device code flow (RFC 8628, 5.10): a device's authorization pending until a person enters
 * its user code and confirms the device.approve proposal that makes; the device code kept by its
 * hash; `consumed` when its token was given (once). Wrong user codes counted by user, web session
 * and source address, each locked for a while after too many; and counters for rate limits (per
 * scope and key, in a fixed window). The counts and limits are guardrails.
 */
const DEVICE_CODES = `
  CREATE TABLE device_authorizations (
    device_code_hash TEXT PRIMARY KEY,
    user_code        TEXT NOT NULL UNIQUE,
    device           TEXT NOT NULL,
    device_name      TEXT NOT NULL,
    source           TEXT NOT NULL,
    created          INTEGER NOT NULL,
    expires          INTEGER NOT NULL,
    interval_s       INTEGER NOT NULL,
    last_poll        INTEGER,
    user_id          TEXT REFERENCES users (id),
    proposal_id      TEXT,
    consumed         INTEGER
  ) STRICT;
  CREATE INDEX device_authorizations_by_expiry ON device_authorizations (expires);
  CREATE TABLE code_failures (
    scope        TEXT NOT NULL,
    key          TEXT NOT NULL,
    failures     INTEGER NOT NULL,
    locked_until INTEGER NOT NULL DEFAULT 0,
    updated      INTEGER NOT NULL,
    PRIMARY KEY (scope, key)
  ) STRICT;
  CREATE TABLE rate_counts (
    scope        TEXT NOT NULL,
    key          TEXT NOT NULL,
    window_start INTEGER NOT NULL,
    count        INTEGER NOT NULL,
    PRIMARY KEY (scope, key)
  ) STRICT;
`;

/**
 * Whether a decided proposal's device was told (proposal.decided, 5.10). Decisions made in the
 * cloud's process are marked as they are made; another process's (the administrator's passkey
 * reset) are found by polling. Proposals decided before this are taken as told.
 */
const PROPOSAL_ANNOUNCED = `
  ALTER TABLE proposals ADD COLUMN announced INTEGER NOT NULL DEFAULT 0;
  UPDATE proposals SET announced = 1 WHERE state != 'pending';
  CREATE INDEX proposals_unannounced ON proposals (decided)
    WHERE announced = 0 AND state != 'pending' AND initiator_device IS NOT NULL;
`;

/**
 * A line's rules version (5.10 sync.pull `rules_version`): opaque, changed only when its rules
 * are. Lines from before get one now.
 */
const RULES_VERSION = `
  ALTER TABLE lines ADD COLUMN rules_version TEXT NOT NULL DEFAULT '';
  UPDATE lines SET rules_version = lower(hex(randomblob(16)));
`;

/**
 * A line's collaborators (6.1): each a user with the name prefix that is theirs, written when
 * they accept an invitation, removed when they leave or are removed. And the invitations
 * (5.10 invite.create): the code kept by its hash only, a state of open, used, revoked or
 * expired.
 */
const COLLABORATORS = `
  CREATE TABLE collaborators (
    line    TEXT NOT NULL REFERENCES lines (name),
    user_id TEXT NOT NULL REFERENCES users (id),
    prefix  TEXT NOT NULL,
    added   TEXT NOT NULL,
    PRIMARY KEY (line, user_id)
  ) STRICT;
  CREATE TABLE invites (
    id          TEXT PRIMARY KEY,
    code_hash   TEXT NOT NULL UNIQUE,
    line        TEXT NOT NULL REFERENCES lines (name),
    inviter     TEXT NOT NULL REFERENCES users (id),
    prefix      TEXT NOT NULL,
    bind        TEXT,
    proposal_id TEXT NOT NULL,
    created     INTEGER NOT NULL,
    expires     INTEGER NOT NULL,
    state       TEXT NOT NULL CHECK (state IN ('open', 'used', 'revoked'))
  ) STRICT;
  CREATE INDEX invites_by_line ON invites (line);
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

/**
 * Who each user is in the rules (4.15 `grants`, decision 0028): the stable identifier
 * `<provider>:<account>` (`lan:<name>` on a LAN hub) and the display name. The core's own, so
 * that collaborators are named without the public deployment's login tables: written with a
 * login (or a LAN account), one identifier to one user (a second user for the same identifier is
 * refused, never written over).
 */
const USER_IDS = `
  CREATE TABLE user_ids (
    user_id TEXT PRIMARY KEY REFERENCES users (id),
    stable  TEXT NOT NULL UNIQUE,
    name    TEXT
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
 * control.db's core chain (decision 0028): what the hub needs, LAN or public; counted in
 * user_version. Its third step marks the database as having two chains.
 */
export const CONTROL_MIGRATIONS: readonly string[] = [
  CREATED,
  CONTROL_PLANE,
  NOTICES,
  DEVICE_TOKENS,
  PROPOSALS,
  JOIN_KEYS,
  NOTICE_SEQ,
  DEVICE_CODES,
  PROPOSAL_ANNOUNCED,
  RULES_VERSION,
  COLLABORATORS,
  USER_IDS,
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

/** How long the core chain was when the single chain was split (what a converted one is at). */
const CORE_AT_SPLIT = 11;
/** How long the web chain was then. */
const WEB_AT_SPLIT = 4;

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
      version >= 3 && db.prepare("SELECT 1 FROM meta WHERE key = 'chains'").get() !== undefined;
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
    db.prepare("INSERT INTO meta (key, value) VALUES ('web_schema', ?)").run(String(WEB_AT_SPLIT));
    db.prepare("INSERT INTO meta (key, value) VALUES ('chains', '2')").run();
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
  const row = db.prepare("SELECT value FROM meta WHERE key = 'web_schema'").get() as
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
        "INSERT INTO meta (key, value) VALUES ('web_schema', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      ).run(String(v + 1));
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw new StoreError(
        `migrating ${path} to web version ${v + 1} failed: ${(err as Error).message}`,
      );
    }
  }
}

/**
 * When the record of a send goes (5.10): fixed when the relay took the message, the line's
 * retention from the later of then and the message's `ts`; a later change of the retention does
 * not move it. Records from before are given the initial 14 days from when they were taken.
 */
const RELAY_SEND_EXPIRY = `
  ALTER TABLE sends ADD COLUMN expires_at TEXT NOT NULL DEFAULT '';
  UPDATE sends SET expires_at =
    coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', accepted_at, '+14 days'), accepted_at);
  DROP INDEX sends_by_time;
  CREATE INDEX sends_by_expiry ON sends (expires_at);
`;

/**
 * A source's messages by their dedup_key (4.6, 5.10 msg.send `duplicate`): another message from
 * the same source with the same (line, subject, dedup_key) within the line's retention is a
 * duplicate, kept as long as the first one's send record.
 */
const RELAY_SOURCE_DEDUP = `
  CREATE TABLE source_dedup (
    line       TEXT NOT NULL,
    source     TEXT NOT NULL,
    subject    TEXT NOT NULL,
    dedup_key  TEXT NOT NULL,
    message_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (line, source, subject, dedup_key)
  ) STRICT;
  CREATE INDEX source_dedup_by_expiry ON source_dedup (expires_at);
`;

export const RELAY_MIGRATIONS: readonly string[] = [
  CREATED,
  RELAY_QUEUES,
  RELAY_PUSHED,
  RELAY_SEND_EXPIRY,
  RELAY_SOURCE_DEDUP,
];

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
