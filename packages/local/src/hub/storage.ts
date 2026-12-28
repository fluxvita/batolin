// The hub's two databases (decision 0009, 0028): `control.db` for the control plane, `relay.db`
// for the relay, each with its migrations counted in PRAGMA user_version, opened as the local
// store is (sqlite.ts: files checked, settings read back, a database newer than this code
// refused). The core's chain only: a public deployment adds its web chain to control.db, and
// converts a database of the single chain from before (the public deployment's storage).

import type { DatabaseSync } from "node:sqlite";
import { runSteps, StoreError } from "../sqlite.ts";

/** Version 1 records only when the database was created: the schemas come with their steps. */
export const CREATED = `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
INSERT INTO meta (key, value) VALUES ('created', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));`;

/**
 * The control plane (5.0, 5.10; decision 0009): users and devices as far as the control plane
 * needs them (whose a device is, whether it is revoked; authentication adds its own), lines
 * with their authoritative rules and version, which lines each device takes part in, the names
 * with the device each belongs to and its holder number, the holder counters (kept when a name
 * goes, so the next holder counts on), and the subscriptions.
 */
export const CONTROL_PLANE = `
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
 * The relay's queues (5.10 "中继队列"): one per device, its items numbered by the device's
 * sequence; what a recipient seat holds in them (for the queue limits and for clearing a
 * released name); and the dedup records of accepted messages and of rejections.
 */
export const RELAY_QUEUES = `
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
 * The meta key marking a control.db as having two migration chains (decision 0028): written by
 * the core chain's NOTICES step, read and written by the cloud's conversion of a single-chain
 * database (the public deployment's storage). One name, here.
 */
export const CHAINS_MARK = "chains";

/**
 * The core's half of PASSKEYS (decision 0028): notices for all of a user's devices, with how far
 * each device has had them; and the mark that this database has the two migration chains.
 */
export const NOTICES = `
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
  INSERT INTO meta (key, value) VALUES ('${CHAINS_MARK}', '2');
`;

/**
 * What an item was pushed as (5.10): an item pushed once is pushed again as it was, not checked
 * again, so it is marked with the line version it was pushed at (null: never pushed); kept
 * across restarts. And the record of each msg.send's reply, by message id (it holds refusals
 * too), replacing the earlier table with a redundant key.
 */
export const RELAY_PUSHED = `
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
 * Devices' tokens (5.10): access tokens, opaque and kept by their hash, bound to the device's
 * key (the record holds its thumbprint, cnf.jkt); the replay table of DPoP proofs and renewal
 * assertions, by (device thumbprint, jti); when each device last renewed (the offline limit).
 */
export const DEVICE_TOKENS = `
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
export const PROPOSALS = `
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
export const JOIN_KEYS = `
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
export const NOTICE_SEQ = `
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
export const DEVICE_CODES = `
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
export const PROPOSAL_ANNOUNCED = `
  ALTER TABLE proposals ADD COLUMN announced INTEGER NOT NULL DEFAULT 0;
  UPDATE proposals SET announced = 1 WHERE state != 'pending';
  CREATE INDEX proposals_unannounced ON proposals (decided)
    WHERE announced = 0 AND state != 'pending' AND initiator_device IS NOT NULL;
`;

/**
 * A line's rules version (5.10 sync.pull `rules_version`): opaque, changed only when its rules
 * are. Lines from before get one now.
 */
export const RULES_VERSION = `
  ALTER TABLE lines ADD COLUMN rules_version TEXT NOT NULL DEFAULT '';
  UPDATE lines SET rules_version = lower(hex(randomblob(16)));
`;

/**
 * A line's collaborators (6.1): each a user with the name prefix that is theirs, written when
 * they accept an invitation, removed when they leave or are removed. And the invitations
 * (5.10 invite.create): the code kept by its hash only, a state of open, used, revoked or
 * expired.
 */
export const COLLABORATORS = `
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
 * Who each user is in the rules (4.15 `grants`, decision 0028): the stable identifier
 * `<provider>:<account>` (`lan:<name>` on a LAN hub) and the display name. The core's own, so
 * that collaborators are named without the public deployment's login tables: written with a
 * login (or a LAN account), one identifier to one user (a second user for the same identifier is
 * refused, never written over).
 */
export const USER_IDS = `
  CREATE TABLE user_ids (
    user_id TEXT PRIMARY KEY REFERENCES users (id),
    stable  TEXT NOT NULL UNIQUE,
    name    TEXT
  ) STRICT;
`;

/**
 * When each device's last connection was accepted (5.10 device.list `last_seen`, Unix
 * milliseconds); null for one never connected since.
 */
export const DEVICE_LAST_SEEN = `
  ALTER TABLE devices ADD COLUMN last_seen INTEGER;
`;

/**
 * The seat name prefixes devices hold (5.10 name.hold, 4.8 wildcard seats): a name matching
 * one is that device's to register, the relay registering it for the device as a message to it
 * is taken; at most max_names names of the device under it.
 */
export const NAME_HOLDS = `
  CREATE TABLE name_holds (
    line      TEXT NOT NULL REFERENCES lines (name),
    prefix    TEXT NOT NULL,
    device    TEXT NOT NULL REFERENCES devices (id),
    max_names INTEGER NOT NULL,
    held_at   TEXT NOT NULL,
    PRIMARY KEY (line, prefix)
  ) STRICT;
  CREATE INDEX name_holds_by_device ON name_holds (device);
`;

/**
 * The lines that were removed (5.10 line.remove, decision 0047): the version each had last, so
 * that a line made later under the same name goes on from it, and a device long offline does not
 * take the new line for the one in its cache. Nothing else of the line is kept here; its names'
 * last holder numbers stay in name_holders.
 */
export const REMOVED_LINES = `
  CREATE TABLE removed_lines (
    line    TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    removed TEXT NOT NULL
  ) STRICT;
`;

/**
 * Changes no table: name_holds goes with a hand-over from here on (5.11, HANDED_OVER). An older
 * batolin refuses a table it does not expect, so this counts as a storage version of its own, and
 * a hand-over between the two is refused before anything freezes (decision 0040).
 */
export const NAME_HOLDS_HANDED_OVER = `
  SELECT 1;
`;

/**
 * What the notices' numbering is called (5.10 hello's `notices_id`): at most one row, none while
 * the numbers have gone on from the first. A hub whose storage has gone back, restored from a
 * backup, gives some of its numbers again: it takes a new name for them, and its devices begin anew.
 */
export const NOTICES_NUMBERING = `
  CREATE TABLE notices_numbering (
    one INTEGER PRIMARY KEY CHECK (one = 1),
    id  TEXT NOT NULL
  ) STRICT;
`;

/**
 * A line's name and description (5.10 line.describe, decision 0058), with the line: they go when it
 * is removed, and along in a hand-over and a backup. `described_by`: the name of the device they
 * were last changed on, as it was then; it and `described_at` are null until they are first set.
 */
export const LINE_DESCRIPTIONS = `
  ALTER TABLE lines ADD COLUMN title TEXT;
  ALTER TABLE lines ADD COLUMN about TEXT;
  ALTER TABLE lines ADD COLUMN described_by TEXT;
  ALTER TABLE lines ADD COLUMN described_at TEXT;
`;

/**
 * The invitations go along in a hand-over (0053). No table changes: an earlier batolin would refuse
 * a table it does not expect only once the hub is frozen, another version is refused before (0040).
 */
export const INVITES_HANDED_OVER = "SELECT 1;";

/**
 * The version a line made from here on is past, one the hub knows nothing of included: at most one
 * row, none but on a hub restored from a backup (decision 0052). A line made since the backup is
 * not in it, nor is that it was removed, and a device still has the version it had.
 */
export const VERSIONS_FLOOR = `
  CREATE TABLE versions_floor (
    one     INTEGER PRIMARY KEY CHECK (one = 1),
    version INTEGER NOT NULL
  ) STRICT;
`;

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
  DEVICE_LAST_SEEN,
  NAME_HOLDS,
  REMOVED_LINES,
  NAME_HOLDS_HANDED_OVER,
  NOTICES_NUMBERING,
  LINE_DESCRIPTIONS,
  INVITES_HANDED_OVER,
  VERSIONS_FLOOR,
];

/**
 * When the record of a send goes (5.10): fixed when the relay took the message, the line's
 * retention from the later of then and the message's `ts`; a later change of the retention does
 * not move it. Records from before are given the initial 14 days from when they were taken.
 */
export const RELAY_SEND_EXPIRY = `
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
export const RELAY_SOURCE_DEDUP = `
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

/**
 * The envelope versions each device said it reads in its last hello (5.10 `envelope_versions`, a
 * JSON array): asked when a message from or to a person is routed, its device connected or not.
 */
export const RELAY_ENVELOPE_VERSIONS = `
  ALTER TABLE relay_devices ADD COLUMN envelope_versions TEXT NOT NULL DEFAULT '[1]';
`;

export const RELAY_MIGRATIONS: readonly string[] = [
  CREATED,
  RELAY_QUEUES,
  RELAY_PUSHED,
  RELAY_SEND_EXPIRY,
  RELAY_SOURCE_DEDUP,
  RELAY_ENVELOPE_VERSIONS,
];

/**
 * A chain of steps beside the core's (decision 0028: the public deployment's web chain, a LAN
 * hub's own), counted in meta under `key` rather than in user_version, which is the core's.
 */
export interface MetaChain {
  /** The meta key holding how many steps have run. */
  key: string;
  /** For messages: "web", "LAN". */
  name: string;
  steps: readonly string[];
}

/**
 * Runs `chain` on `db` from its count on (runSteps: all of it or nothing). Throws StoreError for
 * a count newer than the steps, or a step that fails (rolled back).
 */
export function migrateChain(db: DatabaseSync, path: string, chain: MetaChain): void {
  runSteps(db, path, {
    steps: chain.steps,
    count: () => {
      const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(chain.key) as
        | { value: string }
        | undefined;
      if (row === undefined) return 0;
      const version = Number(row.value);
      // A count that is not a whole number from 0 (a meta row written by hand, say) is not skipped.
      if (!/^(0|[1-9]\d*)$/.test(row.value) || !Number.isSafeInteger(version)) {
        throw new StoreError(
          `${path} has ${chain.name} schema version ${JSON.stringify(row.value)}, not a count of steps`,
        );
      }
      if (version > chain.steps.length) {
        throw new StoreError(
          `${path} has ${chain.name} schema version ${version}, newer than this batolin knows`,
        );
      }
      return version;
    },
    ran: (version) => {
      db.prepare(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      ).run(chain.key, String(version));
    },
    named: `${chain.name} version`,
  });
}
