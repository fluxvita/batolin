// The local store's schema, as an ordered list of migrations (PRAGMA user_version counts the
// ones applied). Each later step adds its tables by appending a migration; existing ones are
// never edited once released. Those not yet applied run in one transaction (sqlite.ts runSteps,
// which says what a step may therefore not hold).

import { SEAT_DESCRIPTIONS } from "./descriptions.ts";
import { FOR_PERSON, FOR_PERSON_COUNTED } from "./for-person.ts";
import { LINE_DESCRIPTIONS, LINE_SHARES } from "./line-descriptions.ts";

/**
 * The run log's `file` field, and `line` made optional (4.14): `files` events name the
 * rules file or the local configuration whose adoption state changed, and device-wide events
 * (the local configuration's `files`, the launcher limits' `degraded`) carry no line. SQLite
 * cannot drop NOT NULL in place, so the table is rebuilt, its rows and indexes kept.
 */
const EVENTS_FILE_AND_OPTIONAL_LINE = `
  CREATE TABLE events_new (
    seq        INTEGER PRIMARY KEY,
    ts         TEXT NOT NULL,
    type       TEXT NOT NULL,
    line       TEXT,
    seat       TEXT,
    subject    TEXT,
    message_id TEXT,
    from_json  TEXT,
    mode       TEXT,
    limited_by TEXT,
    reason     TEXT,
    file       TEXT
  ) STRICT;
  INSERT INTO events_new (seq, ts, type, line, seat, subject, message_id, from_json, mode, limited_by, reason)
    SELECT seq, ts, type, line, seat, subject, message_id, from_json, mode, limited_by, reason FROM events;
  DROP TABLE events;
  ALTER TABLE events_new RENAME TO events;
  CREATE INDEX events_by_ts ON events (ts);
  CREATE INDEX events_by_seat ON events (seat, ts);
  CREATE INDEX events_by_subject ON events (subject, ts);
`;

/**
 * 4: launches by the launcher (4.8, 4.14 launch / adapter.started), and seats declared in the
 * local configuration. SQLite cannot change a CHECK in place, so `seats` is rebuilt (copied,
 * dropped, renamed) inside this migration's transaction.
 */
const LAUNCHES = `
  CREATE TABLE seats_new (
    line          TEXT NOT NULL,
    name          TEXT NOT NULL,
    registered_by TEXT NOT NULL CHECK (registered_by IN ('operator', 'session', 'declared')),
    instance_seq  INTEGER,
    created       TEXT NOT NULL,
    PRIMARY KEY (line, name)
  ) STRICT;
  INSERT INTO seats_new (line, name, registered_by, instance_seq, created)
    SELECT line, name, registered_by, instance_seq, created FROM seats;
  DROP TABLE seats;
  ALTER TABLE seats_new RENAME TO seats;

  CREATE TABLE launches (
    id             TEXT PRIMARY KEY,
    line           TEXT NOT NULL,
    seat           TEXT NOT NULL,
    credential_id  TEXT NOT NULL,
    -- The session resumed, or null for a fresh start.
    resume_session TEXT,
    state          TEXT NOT NULL CHECK (state IN ('pending', 'started', 'failed', 'orphaned', 'superseded')),
    reason         TEXT,
    instance_seq   INTEGER,
    created        TEXT NOT NULL,
    settled        TEXT
  ) STRICT;
  CREATE INDEX launches_by_seat ON launches (line, seat, created);
  CREATE INDEX launches_by_credential ON launches (credential_id, created);
`;

/**
 * The launcher's records (4.8): each seat's control state and the single values of its history,
 * the restarts inside the backoff window (persisted so a local process that keeps crashing
 * cannot reset the window), and every launch, keyed by the launch handle the identities issue
 * (the identities). Times are Unix milliseconds.
 */
const LAUNCHER = `
  CREATE TABLE launcher_seats (
    line               TEXT NOT NULL,
    name               TEXT NOT NULL,
    paused             INTEGER NOT NULL DEFAULT 0,
    failed_json        TEXT,
    failed_at          INTEGER,
    last_session_id    TEXT,
    last_start         TEXT,
    last_launch_start  TEXT,
    resume_failed      TEXT,
    last_exit_at       INTEGER,
    last_exit_abnormal INTEGER,
    PRIMARY KEY (line, name)
  ) STRICT;

  CREATE TABLE launcher_restarts (
    line TEXT NOT NULL,
    name TEXT NOT NULL,
    at   INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX launcher_restarts_by_seat ON launcher_restarts (line, name, at);

  CREATE TABLE launcher_launches (
    launch         TEXT PRIMARY KEY,
    line           TEXT NOT NULL,
    name           TEXT NOT NULL,
    kind           TEXT NOT NULL,
    mode           TEXT NOT NULL CHECK (mode IN ('fresh', 'resume')),
    resume_session TEXT,
    start          TEXT NOT NULL,
    requested      INTEGER NOT NULL,
    result         TEXT NOT NULL DEFAULT 'pending'
                   CHECK (result IN ('pending', 'started', 'failed', 'timeout', 'adapter_gone')),
    result_at      INTEGER,
    instance       TEXT,
    session_id     TEXT,
    stopped_by_us  INTEGER NOT NULL DEFAULT 0,
    exited_at      INTEGER
  ) STRICT;
  CREATE INDEX launcher_launches_by_requested ON launcher_launches (requested);
  CREATE INDEX launcher_launches_by_instance ON launcher_launches (instance);
`;

/**
 * Messaging (4.4, 4.6, 4.10, 4.14): subscriptions (static ones copied from the rules file),
 * the seats' own caps (`cap.set`), one delivery row per message and recipient seat with its
 * stage, and the union of the adapters' declared `host_tags`. A delivery's `sender` is
 * `seat:<name>`, `source:<name>` or `system` (the queue share counts by it; system notices
 * count towards nothing); `bytes` is the body's UTF-8 size.
 */
const MESSAGING = `
  CREATE TABLE subscriptions (
    line     TEXT NOT NULL,
    seat     TEXT NOT NULL,
    pattern  TEXT NOT NULL,
    fallback INTEGER NOT NULL,
    static   INTEGER NOT NULL,
    created  TEXT NOT NULL,
    PRIMARY KEY (line, seat, pattern)
  ) STRICT;

  CREATE TABLE caps (
    line    TEXT NOT NULL,
    seat    TEXT NOT NULL,
    pattern TEXT NOT NULL,
    mode    TEXT NOT NULL CHECK (mode IN ('now', 'turn', 'passive', 'hold')),
    PRIMARY KEY (line, seat, pattern)
  ) STRICT;

  CREATE TABLE deliveries (
    message_id TEXT NOT NULL,
    line       TEXT NOT NULL,
    seat       TEXT NOT NULL,
    sender     TEXT NOT NULL,
    bytes      INTEGER NOT NULL,
    ceiling    TEXT NOT NULL CHECK (ceiling IN ('now', 'turn', 'passive', 'hold')),
    stage      TEXT NOT NULL
               CHECK (stage IN ('queued', 'handed', 'confirmed', 'failed', 'unconfirmed')),
    attempts   INTEGER NOT NULL DEFAULT 0,
    updated    TEXT NOT NULL,
    PRIMARY KEY (message_id, seat)
  ) STRICT;
  CREATE INDEX deliveries_by_seat ON deliveries (line, seat, stage);

  CREATE TABLE host_tags (
    tag TEXT PRIMARY KEY
  ) STRICT;
`;

/**
 * Queries (4.12, 4.14 msg.recent with a pattern): messages of a line by time, newest first.
 */
const MESSAGES_BY_TIME = `
  CREATE INDEX messages_by_time ON messages (line, ts, id);
`;

/**
 * Handoff briefs (4.14 seat.brief, 8.2):
 * - `messages_by_from`: recent messages sent by a seat on a line, newest first.
 * - `deliveries_by_seat_msg`: covering index for recent non-system deliveries to a seat, newest
 *   ULID first, eliminating per-subquery temp B-tree sorts on large delivery histories.
 * - `messages.provenance`: durable accept-time trust classification (`local` | `relayed_own` |
 *   `relayed_other`; NULL for pre-migration rows) so removing the last collaborator or leaving a
 *   cloud line never elevates historical collaborator traffic into `From person` handoff briefs.
 */
const SEAT_HANDOFF = `
  CREATE INDEX messages_by_from ON messages (line, from_kind, from_name, ts, id);
  CREATE INDEX deliveries_by_seat_msg ON deliveries (line, seat, message_id DESC, sender);
  ALTER TABLE messages ADD COLUMN provenance TEXT CHECK (provenance IN ('local', 'relayed_own', 'relayed_other'));
`;

/**
 * Delivery (4.6, 4.14 "收件的各步"): per delivery, the mode actually used when it was handed
 * over, when, whether the host could confirm then (awaits_ack: an inbox.ack decides it), and
 * whether the start of a turn was seen after it (turn_seen: on a host that cannot confirm, a
 * handed delivery is finished once a turn started after it; until then a restart or the
 * taking side going away marks it unconfirmed).
 */
const DELIVERY = `
  ALTER TABLE deliveries ADD COLUMN mode_used TEXT;
  ALTER TABLE deliveries ADD COLUMN handed_at TEXT;
  ALTER TABLE deliveries ADD COLUMN awaits_ack INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE deliveries ADD COLUMN turn_seen INTEGER NOT NULL DEFAULT 0;
`;

/**
 * Turn boundaries from the synthesized state (4.14 "收件的各步", the end of a delivery): whether
 * the seat was busy when a delivery was pushed (handed_busy), and whether it has been idle since
 * (idle_after). A delivery pushed while idle finishes when the seat next turns busy; one pushed
 * while busy, once it has been idle and turns busy again (or, for mode now, once it goes idle).
 */
const TURN_BOUNDARIES = `
  ALTER TABLE deliveries ADD COLUMN handed_busy INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE deliveries ADD COLUMN idle_after INTEGER NOT NULL DEFAULT 0;
`;

/**
 * When a turn first started after a delivery was handed over (4.14 "结束"'s rule, also on a host
 * that can confirm): seat.wait's `after` compares the seat's states from this moment on.
 */
const TURN_STARTED_AT = `
  ALTER TABLE deliveries ADD COLUMN turn_started_at TEXT;
`;

/**
 * Deliveries finished before turn_started_at was recorded: their turn start is taken to be their
 * hand-over, or for one read without being handed over, its last change (the read). Both are
 * before this process, so seat.wait's `after` answers not_found for them, rather than counting
 * from a turn start recorded later or waiting for one that will not come.
 */
const TURN_STARTED_BACKFILL = `
  UPDATE deliveries SET turn_started_at = coalesce(handed_at, updated)
    WHERE turn_started_at IS NULL AND (stage = 'confirmed' OR turn_seen = 1);
`;

/** line.list counts a line's accepted and limited events of the last hour. */
const EVENTS_BY_LINE = `
  CREATE INDEX events_by_line ON events (line, type, ts);
`;

/**
 * An instance's account environment (4.14 "账号环境": the adapter's `account_env` variables, as
 * JSON) and the host's own id for its session (4.14 `host_id`, which `open_command` may use).
 */
const INSTANCE_HOST = `
  ALTER TABLE instances ADD COLUMN host_env TEXT;
  ALTER TABLE instances ADD COLUMN host_id TEXT;
`;

/**
 * A launch whose instance is no longer its seat's (`seat rebind` gave the seat another session):
 * the launcher stops it once it is idle (4.8, 4.14).
 */
const LAUNCH_DETACHED = `
  ALTER TABLE launcher_launches ADD COLUMN detached INTEGER NOT NULL DEFAULT 0;
`;

/**
 * What the adapters declared (4.14 `adapter`), kept while they are offline and across restarts:
 * each host's latest declaration as JSON, read back at start; and every session-only variable
 * any adapter of a host has declared (4.11 `session_only_env`), only ever added to, which
 * instances never get and the local process clears from its own environment.
 */
const ADAPTER_DECLARATIONS = `
  CREATE TABLE adapter_declarations (
    host        TEXT PRIMARY KEY,
    declaration TEXT NOT NULL,
    declared    TEXT NOT NULL
  ) STRICT;

  CREATE TABLE session_only_env (
    host TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (host, name)
  ) STRICT;
`;

/**
 * What an instance's adapter can push, kept apart from its capabilities (push falls to nothing
 * while the adapter is away and comes back to this, 4.14), and the ground on which its seat was
 * judged to skip confirmation (4.11): push stays off across a restart.
 */
const INSTANCE_PUSH = `
  ALTER TABLE instances ADD COLUMN reported_caps TEXT;
  ALTER TABLE instances ADD COLUMN skips_confirmation TEXT;
  UPDATE instances SET reported_caps = json_object(
    'push', json_extract(capabilities, '$.push'),
    'confirms', json(CASE WHEN json_extract(capabilities, '$.confirms') THEN 'true' ELSE 'false' END)
  );
`;

/**
 * The first launch of each session (4.14 launch `first_launch`), which names its settings file
 * (4.11): with each launch, and with the seat's last session, since launch rows are pruned and a
 * resume names it.
 */
const LAST_SESSION_FIRST_LAUNCH = `
  ALTER TABLE launcher_seats ADD COLUMN last_session_first_launch TEXT;
  ALTER TABLE launcher_launches ADD COLUMN first_launch TEXT;
`;

/**
 * What a seat was registered with (4.14 seat.register: its capabilities, or the defaults): a
 * seat with no host session whose instance exited starts its next one with them.
 */
const SEAT_REGISTERED_CAPS = `
  ALTER TABLE seats ADD COLUMN registered_caps TEXT;
`;

/**
 * The wakes the usage limits count (4.10): one row per wake with no sender, one per waking
 * sender; kept a day. And whether a delivery's `limited` entry (lowered by a usage limit) has
 * been written: once per message and seat.
 */
const WAKES = `
  CREATE TABLE wakes (
    ts       TEXT NOT NULL,
    line     TEXT NOT NULL,
    seat     TEXT NOT NULL,
    sender   TEXT,
    external INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX wakes_by_seat ON wakes (line, seat, sender, ts);
  CREATE INDEX wakes_by_line ON wakes (line, sender, ts);
  CREATE INDEX wakes_by_line_external ON wakes (line, sender, external, ts);
  ALTER TABLE deliveries ADD COLUMN limited_logged INTEGER NOT NULL DEFAULT 0;
`;

/** A message's device signature (4.14 `sig`, 5.6): kept as received; null on the local layer. */
const MESSAGE_SIG = `
  ALTER TABLE messages ADD COLUMN sig TEXT;
`;

/**
 * The last turn of an instance ended with a host error (4.11, 4.16): the seq of the report that
 * said so and the error's class, kept across a restart (4.16 keeps it as it keeps attention).
 */
const INSTANCE_HOST_ERROR = `
  ALTER TABLE instances ADD COLUMN host_error_at INTEGER;
  ALTER TABLE instances ADD COLUMN host_error TEXT;
`;

// The lines this device takes part in on the cloud and the snapshot of each it last pulled
// (5.0, 5.5, 5.10 sync.pull): a row per line taken part in, its snapshot fields null until the
// first pull. `version` is the cloud's, kept as JSON text (compared only for equality).
// `rules_text` is the latest rules the cloud sent; `good_rules_text` the latest that could be
// read (a version this implementation does not read is not adopted, 4.15), with its version.
const CLOUD_LINES = `
  CREATE TABLE cloud_lines (
    line            TEXT PRIMARY KEY,
    version         TEXT,
    retention_days  INTEGER,
    rules_text      TEXT,
    good_rules_text TEXT,
    good_version    TEXT,
    rules_problem   TEXT,
    names           TEXT NOT NULL DEFAULT '[]',
    subscriptions   TEXT NOT NULL DEFAULT '[]',
    pulled_at       INTEGER
  ) STRICT;
  -- Whose cache it is: the cloud and the device cloud.json named when it was kept.
  CREATE TABLE cloud_cache_owner (
    id        INTEGER PRIMARY KEY CHECK (id = 1),
    origin    TEXT NOT NULL,
    device_id TEXT NOT NULL
  ) STRICT;
`;

// When the rules in effect on a cloud line were adopted (line.list's rules.since, 4.14).
const CLOUD_LINES_GOOD_AT = `
  ALTER TABLE cloud_lines ADD COLUMN good_at INTEGER;
`;

// A cloud line's rules version (5.10 sync.pull `rules_version`, opaque, compared only for
// equality), and its rules draft (4.14 rules.pull, rules.push): `draft_base` the rules version
// rules.pull wrote the draft from (moved on when a pull brings the rules last submitted), and
// `draft_pushed` the rules last submitted, as canonical JSON. Gone with the line's row.
const CLOUD_LINES_RULES_DRAFT = `
  ALTER TABLE cloud_lines ADD COLUMN rules_version TEXT;
  ALTER TABLE cloud_lines ADD COLUMN draft_base TEXT;
  ALTER TABLE cloud_lines ADD COLUMN draft_pushed TEXT;
`;

// Who a cloud line is shared with (5.10 sync.pull `view`, `owner`, `collaborators`; 6.1, 6.2):
// `view` owner or collaborator, `owner` the owner's stable user identifier, `collaborators`
// [{user, name, prefix}] as JSON (all of them on the owner's device, only its own entry on a
// collaborator's); null and empty from a cloud before collaborators. `user` of the cache's owner
// row: this device's user (hello's reply), kept for when it is offline.
const CLOUD_LINES_PARTIES = `
  ALTER TABLE cloud_lines ADD COLUMN view TEXT;
  ALTER TABLE cloud_lines ADD COLUMN owner TEXT;
  ALTER TABLE cloud_lines ADD COLUMN collaborators TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE cloud_cache_owner ADD COLUMN user TEXT;
`;

// The run log's setup events (4.13 "接入命令", 4.14 setup.record): who changed what, kept as
// one JSON object (caller, command, files, accounts, outcome, message).
const EVENTS_SETUP = `
  ALTER TABLE events ADD COLUMN setup_json TEXT;
`;

// The run log's instance (4.14 degraded instance_not_stopped: which instance local.stop with
// instances could not stop).
const EVENTS_INSTANCE = `
  ALTER TABLE events ADD COLUMN instance TEXT;
`;

// The local process's own settings that outlive it, by key (4.13 "当前 line": `current_line`).
const LOCAL_SETTINGS = `
  CREATE TABLE local_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;
`;

// The names a wildcard seat of config.json made seats of (4.8, decision 0031): which prefix each
// came under, and when it was registered and last had a message, for the seven idle days after
// which it is unregistered.
const WILDCARD_NAMES = `
  CREATE TABLE wildcard_names (
    line          TEXT NOT NULL,
    name          TEXT NOT NULL,
    prefix        TEXT NOT NULL,
    registered_at INTEGER NOT NULL,
    last_message  INTEGER NOT NULL,
    PRIMARY KEY (line, name)
  ) STRICT;
`;

// The prefixes held on a cloud line, as last pulled (5.10 sync.pull `holds`).
const CLOUD_LINES_HOLDS = `
  ALTER TABLE cloud_lines ADD COLUMN holds TEXT NOT NULL DEFAULT '[]';
`;

// The last instance there was on this device when a line was joined (5.0): one no newer was here
// before, and gets a successor when joining changes its name's holder. 0 for a line joined before
// this was recorded: none is taken to have been here.
const CLOUD_LINES_INSTANCES_BEFORE = `
  ALTER TABLE cloud_lines ADD COLUMN instances_before INTEGER NOT NULL DEFAULT 0;
`;

// How an instance came to its seat, when not by its session's name (4.2): `rebound` (seat rebind)
// or `registered` (the session itself, by the command); and the session's name then, null until
// the host gives one. Renamed to another seat's name since, it follows. Both null for any other,
// and for one from before this was recorded: it does not follow.
const INSTANCE_BECAME = `
  ALTER TABLE instances ADD COLUMN became TEXT;
  ALTER TABLE instances ADD COLUMN became_name TEXT;
`;

// Sessions that joined a seat explicitly (4.2, 0045), by session id: a session opened again is that
// seat again. `account` is its account environment as the host's adapter lists it (canonical JSON).
// `since` orders those that wait for the same seat: when it was first seen open since it was last
// closed; null while it is closed. `superseded_by`: the seat went to that session since ('' when
// not known), and this one does not come back to it; kept until it has been opened once, to be told.
// And those that left: not taken by their name again.
const JOINS = `
  CREATE TABLE joins (
    host       TEXT NOT NULL,
    account    TEXT NOT NULL,
    session_id TEXT NOT NULL,
    line       TEXT NOT NULL,
    seat       TEXT NOT NULL,
    joined_by  TEXT NOT NULL CHECK (joined_by IN ('session', 'operator')),
    name       TEXT,
    pid        INTEGER,
    pid_start  TEXT,
    since      INTEGER,
    seen       INTEGER NOT NULL,
    superseded_by TEXT,
    PRIMARY KEY (host, account, session_id)
  ) STRICT;
  CREATE INDEX joins_by_seat ON joins (line, seat);
  CREATE TABLE departures (
    host       TEXT NOT NULL,
    account    TEXT NOT NULL,
    session_id TEXT NOT NULL,
    name       TEXT,
    pid        INTEGER,
    pid_start  TEXT,
    seen       INTEGER NOT NULL,
    PRIMARY KEY (host, account, session_id)
  ) STRICT;
`;

// The processes whose session left its seat (4.2 "离开"): the seat that their environment says
// (BATOLIN_SEAT) is theirs no more, whatever they join since; another process's is.
const LEFT_PROCESSES = `
  CREATE TABLE left_processes (
    host       TEXT NOT NULL,
    session_id TEXT NOT NULL,
    pid        INTEGER,
    pid_start  TEXT,
    seen       INTEGER NOT NULL,
    PRIMARY KEY (host, session_id)
  ) STRICT;
`;

// Which seat a session left, and why (`left`: by itself; `rebound`: an operator gave the seat to
// another), to tell a person why one still named for it is not that seat. Null: not recorded.
const DEPARTED_SEAT = `
  ALTER TABLE departures ADD COLUMN line TEXT;
  ALTER TABLE departures ADD COLUMN seat TEXT;
  ALTER TABLE departures ADD COLUMN why TEXT;
`;

// When a delivery was first queued here (4.6 "攒一下再送"): what it waits counts from then, across a
// restart, and not anew when it failed and went back to the queue (`updated` moves then).
const DELIVERY_QUEUED_AT = `
  ALTER TABLE deliveries ADD COLUMN queued_at TEXT NOT NULL DEFAULT '';
  UPDATE deliveries SET queued_at = updated;
`;

// `urgent` (4.6): as the message says it; per delivery, whether it is taken so here (not from
// another user's seat); and in the run log's accepted and handed events.
const URGENT = `
  ALTER TABLE messages ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE deliveries ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE events ADD COLUMN urgent INTEGER;
  ALTER TABLE events ADD COLUMN urgent_ignored INTEGER;
`;

// What the sender says its message is (4.14 `mark`, 0042); null for none.
const MARK = `
  ALTER TABLE messages ADD COLUMN mark TEXT;
`;

// What stopped at `failed` because its session could not take it (4.14 "停在 failed 的"): `again` is
// 1 while one more round is owed it, 2 once given; `failed_instance` the instance (seq) it stopped
// at. `told`: its sender was told that it stopped (1), and how it ended (2).
const FAILED_AGAIN = `
  ALTER TABLE deliveries ADD COLUMN again INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE deliveries ADD COLUMN failed_instance INTEGER;
  ALTER TABLE deliveries ADD COLUMN told INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX deliveries_again ON deliveries (line, seat) WHERE again = 1;
  CREATE INDEX deliveries_told ON deliveries (line, seat) WHERE told = 1;
`;

// The sessions a line was removed under (4.13 "清掉什么", step 2), each by the instance (seq) it was
// there: told once that it is a seat no more, whatever is cleared of the line.
const LINE_GONE = `
  CREATE TABLE line_gone (
    instance   INTEGER PRIMARY KEY,
    line       TEXT NOT NULL,
    seat       TEXT NOT NULL,
    host       TEXT,
    session_id TEXT,
    host_pid   INTEGER,
    host_start TEXT,
    noted      INTEGER NOT NULL,
    told       INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX line_gone_by_session ON line_gone (session_id);
  CREATE INDEX line_gone_by_pid ON line_gone (host_pid);
`;

// The conversations that wait for their messages in their window (4.11, decision 0050), with the
// window's process when they first did.
const WINDOW_LISTENS = `
  CREATE TABLE window_listens (
    host       TEXT NOT NULL,
    session_id TEXT NOT NULL,
    pid        INTEGER NOT NULL,
    start      TEXT,
    used       INTEGER NOT NULL,
    PRIMARY KEY (host, session_id)
  ) STRICT;
`;

/**
 * Messages whose sender is to be told when the recipient has finished (4.14 `notify`, 0046): until
 * when that is waited for (Unix ms); when the turn it went into started, and in which instance (its
 * seq), null until then: kept here, as a finished delivery may be pruned while that turn goes on;
 * and whether the sender was told that the recipient is stuck.
 */
const FINISH_WAITS = `
  CREATE TABLE finish_waits (
    message_id TEXT PRIMARY KEY,
    line       TEXT NOT NULL,
    sender     TEXT NOT NULL,
    recipient  TEXT NOT NULL,
    until      INTEGER NOT NULL,
    started    TEXT,
    instance   INTEGER,
    stuck_told INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX finish_waits_by_recipient ON finish_waits (line, recipient);
`;

// A confirm_key.added notice's key (5.11): JSON {device_id, key, first}, null when the hub did not
// say (an older one), and for every other notice.
const CLOUD_NOTICE_KEY = `
  ALTER TABLE cloud_notices ADD COLUMN key_json TEXT;
`;

// The devices approved on this one (5.11): the proposal confirmed here, the device in it and its
// confirm key's thumbprint. The notices of these are not told of here; which device, proposal and
// key a notice is of is in its key_json.
const OWN_APPROVALS = `
  CREATE TABLE own_approvals (
    proposal_id TEXT PRIMARY KEY,
    device_id   TEXT NOT NULL,
    confirm_key TEXT NOT NULL,
    at          INTEGER NOT NULL
  ) STRICT;
`;

// What a launch started with, for the later batches of a per_batch host's instance (4.8, 4.14
// \`instances\`): JSON {argv, cwd, permission_mode, prompt, env, env_pass}, env as config.json
// writes it and env_pass by name only: no credential, no value taken from the environment.
const LAUNCH_RUN_SPEC = `
  ALTER TABLE launcher_launches ADD COLUMN run_spec TEXT;
`;

// A seat's last launch failed (4.14 launcher start_failed): JSON {at, reason, message}, until a
// launch of it starts or seat clear.
const LAUNCHER_START_FAILED = `
  ALTER TABLE launcher_seats ADD COLUMN start_failed_json TEXT;
`;

// The prefixes this device holds on the cloud for its wildcard seats (5.10 name.hold): only these
// are let go once the wildcard seat is gone from config.json, or its line left.
const CLOUD_HOLDS = `
  CREATE TABLE cloud_holds (
    line   TEXT NOT NULL,
    prefix TEXT NOT NULL,
    PRIMARY KEY (line, prefix)
  ) STRICT;
`;

// The names this device registered on the cloud as seats declared in config.json (5.10 "重连之后
// 的顺序" step 3): only these are unregistered once the declaration is gone, never a seat
// registered for the moment, which the cache alone cannot tell apart.
const CLOUD_DECLARED = `
  CREATE TABLE cloud_declared (
    line TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (line, name)
  ) STRICT;
`;

// Run log events carry the device holding a name and what failed (registration, 4.14 as of
// !211, !216).
const EVENTS_DEVICE = `
  ALTER TABLE events ADD COLUMN device TEXT;
  ALTER TABLE events ADD COLUMN action TEXT;
`;

// The notices the cloud pushes to all of a user's devices (5.10 "给这个用户的所有设备推…的通知"):
// kept per device (the cloud numbers them per user, and a device that joins again starts its
// cursor afresh), so that each is recorded once (by seq), acknowledged as the contiguous
// highest, and shown once on the command line. `acked` is the seq last acknowledged.
const CLOUD_NOTICES = `
  CREATE TABLE cloud_notices (
    device_id   TEXT NOT NULL,
    seq         INTEGER NOT NULL,
    event       TEXT NOT NULL,
    at          INTEGER NOT NULL,
    device_name TEXT,
    method      TEXT,
    received_at INTEGER NOT NULL,
    shown_at    INTEGER,
    PRIMARY KEY (device_id, seq)
  ) STRICT;
  CREATE TABLE cloud_notice_cursor (
    device_id TEXT PRIMARY KEY,
    acked     INTEGER NOT NULL
  ) STRICT;
`;

// Subscription changes made while the cloud could not be reached (5.0 "上行队列"), sent in order
// after the next hello (5.10 "重连之后的顺序" step 4). Kept across restarts: a change answered to
// the seat is not lost.
const CLOUD_SUB_QUEUE = `
  CREATE TABLE cloud_sub_queue (
    seq      INTEGER PRIMARY KEY AUTOINCREMENT,
    line     TEXT NOT NULL,
    seat     TEXT NOT NULL,
    subject  TEXT NOT NULL,
    action   TEXT NOT NULL CHECK (action IN ('add', 'remove')),
    fallback INTEGER NOT NULL CHECK (fallback IN (0, 1))
  ) STRICT;
`;

// The holder an instance's name carries (4.14 `from` as of !227): the control plane's for its
// name on a line on the cloud, fixed when the instance is made; 1 on a line only here.
const INSTANCE_HOLDER = `
  ALTER TABLE instances ADD COLUMN holder INTEGER NOT NULL DEFAULT 1;
`;

// The session name an instance was claimed by (4.2, a rename after a claim): only instances
// claimed by their session's name follow a rename; null for every other, and for instances
// claimed before this column (not filled in: they do not follow until claimed again).
const INSTANCE_CLAIMED_NAME = `
  ALTER TABLE instances ADD COLUMN claimed_name TEXT;
`;

// When a launch's instance was ended for a stale holder (4.14 `from` as of !245): it is stopped
// at its next idle, or once STALE_STOP_MAX_MS has passed, and its seat waits for it.
const LAUNCH_STALE = `
  ALTER TABLE launcher_launches ADD COLUMN stale_since INTEGER;
`;

// Messages accepted here for the relay, not yet answered by it (5.3 "本机待发出", 5.10 msg.send):
// sent in the order of their ts; one the relay could not take for now waits until next_at.
const CLOUD_OUTBOX = `
  CREATE TABLE cloud_outbox (
    message_id TEXT PRIMARY KEY,
    line       TEXT NOT NULL,
    ts         TEXT NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 0,
    next_at    INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX cloud_outbox_by_ts ON cloud_outbox (ts, message_id);
`;

// What comes down from the relay (5.10 "中继队列" 下行):
// - cloud_delivered: the deliveries made here for messages on lines on the cloud, by (id, seat),
//   whether made from the relay or here (a Thread to the subscribers here while offline), and
//   those refused (msg.reject sent again when the relay sends it again): a message the relay
//   sends again (a queue realigned, a replay) is not delivered twice. `at` is when the relay
//   accepted it (Unix ms); kept for the longer of the dedup window and the line's retention.
// - cloud_queue_cursor: the relay queue position last made durable, by device (hello's queue).
// - cloud_relay_notices: msg.expired and msg.rejected already told, by (kind, id, seat).
const CLOUD_INBOX = `
  CREATE TABLE cloud_delivered (
    message_id TEXT NOT NULL,
    seat       TEXT NOT NULL,
    line       TEXT NOT NULL,
    at         INTEGER NOT NULL,
    rejected   TEXT,
    PRIMARY KEY (message_id, seat)
  ) STRICT;
  CREATE INDEX cloud_delivered_by_line ON cloud_delivered (line, at);
  CREATE TABLE cloud_queue_cursor (
    device_id TEXT PRIMARY KEY,
    queue_id  TEXT NOT NULL,
    seq       INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE cloud_relay_notices (
    kind       TEXT NOT NULL,
    message_id TEXT NOT NULL,
    seat       TEXT NOT NULL,
    at         INTEGER NOT NULL,
    PRIMARY KEY (kind, message_id, seat)
  ) STRICT;
  CREATE INDEX cloud_relay_notices_by_at ON cloud_relay_notices (at);
`;

// Removing a line from this device (4.13, decision 0047): the removals under way, each with the
// last step done (line-removals.ts REMOVAL_STEPS) and what it took away so far (JSON), to go on
// after a restart; the lines removed here, which no session's name alone makes again (4.2); and the
// line.remove proposals this device submitted, with the line each is about: a hub says of a
// proposal that it was confirmed, not what it was.
const LINE_REMOVALS = `
  CREATE TABLE line_removals (
    line     TEXT PRIMARY KEY,
    step     TEXT NOT NULL
             CHECK (step IN ('begun', 'let_go', 'cleared', 'undeclared', 'moved')),
    use_line TEXT,
    since    INTEGER NOT NULL,
    result   TEXT NOT NULL
  ) STRICT;
  CREATE TABLE removed_lines (
    line TEXT PRIMARY KEY,
    at   INTEGER NOT NULL
  ) STRICT;
  -- Removed on another of the user's computers (5.0): still here, until clears_at (null: for good).
  CREATE TABLE ending_lines (
    line       TEXT PRIMARY KEY,
    removed_by TEXT,
    at         INTEGER NOT NULL,
    learned_at INTEGER NOT NULL,
    clears_at  INTEGER
  ) STRICT;
  -- The line's version when the message was queued (JSON), to tell it from one made again.
  ALTER TABLE cloud_outbox ADD COLUMN line_version TEXT;
  -- done: when this computer had cleared the line by it; it is good for no other after that.
  CREATE TABLE removal_proposals (
    proposal_id TEXT PRIMARY KEY,
    line        TEXT NOT NULL,
    at          INTEGER NOT NULL,
    done        INTEGER
  ) STRICT;
  -- The lines here that were shared once and are not any more, each with its last version (JSON):
  -- only such a one can be what a hub's line.removed is about. Gone with the line, so that one
  -- made since under its name is not taken for it.
  CREATE TABLE former_lines (
    line    TEXT PRIMARY KEY,
    version TEXT
  ) STRICT;
`;

// The names config.json declares as seats, as last seen adopted, and who had registered the seat
// before (null: nobody): one gone from the file since (gone_at, Unix ms when it was first seen so; 0:
// taken out by a person who was asked) is let go (4.8, decision 0051).
const DECLARED_NAMES = `
  CREATE TABLE declared_names (
    line          TEXT NOT NULL,
    name          TEXT NOT NULL,
    registered_by TEXT CHECK (registered_by IN ('operator', 'session')),
    gone_at       INTEGER,
    PRIMARY KEY (line, name)
  ) STRICT;
`;

// What the hub calls the numbering of its notices (5.10 hello's `notices_id`), as it last said, by
// this device's id there. Another one: its storage went back, and it gives the numbers again.
const CLOUD_NOTICES_NUMBERING = `
  CREATE TABLE cloud_notice_numbering (
    device_id  TEXT PRIMARY KEY,
    notices_id TEXT NOT NULL
  ) STRICT;
`;

// What a person's message quotes and sends along, and the other seats it was written to (4.14
// `parts`, `also_to`, 0059), as JSON; null for none.
const PARTS = `
  ALTER TABLE messages ADD COLUMN parts TEXT;
  ALTER TABLE messages ADD COLUMN also_to TEXT;
`;

// The person said that a session named for a seat it left, or lost, is not to be asked about it any
// more (4.2 "离开", #866); and when it was last told of it, by a hook that has to ask whether to
// (session.tell_was_seat). Both go with the departure: named otherwise, or a seat again, no more.
const ASKED_NO_MORE = `
  ALTER TABLE departures ADD COLUMN asked_no_more INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE departures ADD COLUMN told_at INTEGER;
`;

// The salt of the digests kept in the place of start.env's values (4.8), and whether the file is
// still to be cleared of the values it had (start-values.ts, which makes the one row).
const START_VALUES = `
  CREATE TABLE start_values (
    id       INTEGER PRIMARY KEY CHECK (id = 1),
    salt     BLOB NOT NULL,
    to_clear INTEGER NOT NULL
  ) STRICT;
`;

// Lines of another person's that this user is no longer on, still here (5.0 "不再是协作者"): said by
// status until a person clears the line, keeps it, or takes part in it again. quiet: this is where
// they left it, and were told so: status does not say it, only what refuses a message to it.
const LEFT_LINES = `
  CREATE TABLE left_lines (
    line  TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    at    INTEGER NOT NULL,
    quiet INTEGER NOT NULL
  ) STRICT;
`;

// Which registration's each is (decision 0043), by its place (registrations.ts); '' is the first, the
// only one until now. What waits for a hub, or is held at one, says so itself, and not by its line
// alone: it may outlast that (a name registered just as its line was left), and has to go with it.
const HUBS = `
  ALTER TABLE cloud_lines ADD COLUMN hub TEXT NOT NULL DEFAULT '';
  ALTER TABLE cloud_sub_queue ADD COLUMN hub TEXT NOT NULL DEFAULT '';
  ALTER TABLE cloud_outbox ADD COLUMN hub TEXT NOT NULL DEFAULT '';
  -- Two hubs may each have one of the same name: the hub is in the key.
  CREATE TABLE of_hub_declared (
    hub TEXT NOT NULL, line TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (hub, line, name)
  ) STRICT;
  INSERT INTO of_hub_declared SELECT '', line, name FROM cloud_declared;
  DROP TABLE cloud_declared;
  ALTER TABLE of_hub_declared RENAME TO cloud_declared;
  CREATE TABLE of_hub_holds (
    hub TEXT NOT NULL, line TEXT NOT NULL, prefix TEXT NOT NULL, PRIMARY KEY (hub, line, prefix)
  ) STRICT;
  INSERT INTO of_hub_holds SELECT '', line, prefix FROM cloud_holds;
  DROP TABLE cloud_holds;
  ALTER TABLE of_hub_holds RENAME TO cloud_holds;
  -- seq: the order they were left in, for which hub a line was last on.
  CREATE TABLE of_hub_former (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    hub TEXT NOT NULL, line TEXT NOT NULL, version TEXT, UNIQUE (hub, line)
  ) STRICT;
  INSERT INTO of_hub_former (hub, line, version)
    SELECT '', line, version FROM former_lines ORDER BY rowid;
  DROP TABLE former_lines;
  ALTER TABLE of_hub_former RENAME TO former_lines;
  -- Whose the cache is, one row for each: before, one row in all.
  CREATE TABLE cloud_owners (
    hub       TEXT PRIMARY KEY,
    origin    TEXT NOT NULL,
    device_id TEXT NOT NULL,
    user      TEXT
  ) STRICT;
  INSERT INTO cloud_owners (hub, origin, device_id, user)
    SELECT '', origin, device_id, user FROM cloud_cache_owner;
  DROP TABLE cloud_cache_owner;
`;

// What the page puts a notice away by (4.14 notice.dismiss), and when it did. By an id of its own:
// the hub may number its notices anew (cloud-notices.ts countAnew), and the same seq is then
// another's. The ones there are named by their row, so that one store comes out the same always.
const NOTICE_IDS = `
  ALTER TABLE cloud_notices ADD COLUMN id TEXT;
  ALTER TABLE cloud_notices ADD COLUMN put_away_at INTEGER;
  UPDATE cloud_notices SET id = 'n' || rowid;
  CREATE UNIQUE INDEX cloud_notices_id ON cloud_notices (id);
`;

// What is remembered of a hub besides its lines, a row for each registration (as HUBS; hub-settings.ts):
// it was one row in local_settings, the first registration's.
const HUB_SETTINGS = `
  CREATE TABLE hub_settings (
    hub   TEXT NOT NULL,
    key   TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (hub, key)
  ) STRICT;
  INSERT INTO hub_settings (hub, key, value)
    SELECT '', CASE key
      WHEN 'cloud_last_connected_at' THEN 'last_connected_at'
      WHEN 'hub_went_back_at' THEN 'went_back_at'
      ELSE 'follows' END, value
    FROM local_settings
    WHERE key IN ('cloud_last_connected_at', 'hub_went_back_at', 'hub_follows');
  DELETE FROM local_settings
    WHERE key IN ('cloud_last_connected_at', 'hub_went_back_at', 'hub_follows');
`;

export const MIGRATIONS: readonly string[] = [
  // 1: messages (the 4.6 envelope plus what the local process fills in: line, ts,
  // redelivered), dedup records by dedup_key and by id (4.6; their `ts` is the arrival time),
  // and the run log (4.12; fields of 4.14's run log event).
  `
  CREATE TABLE messages (
    id            TEXT PRIMARY KEY,
    line          TEXT NOT NULL,
    ts            TEXT NOT NULL,
    subject       TEXT NOT NULL,
    from_kind     TEXT NOT NULL,
    from_name     TEXT,
    from_instance TEXT,
    origin        TEXT NOT NULL,
    deliver       TEXT NOT NULL,
    reply_to      TEXT,
    refs          TEXT NOT NULL,
    author        TEXT,
    dedup_key     TEXT,
    body          TEXT NOT NULL,
    redelivered   INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX messages_by_subject ON messages (line, subject, ts, id);

  CREATE TABLE dedup (
    line       TEXT NOT NULL,
    source     TEXT NOT NULL,
    subject    TEXT NOT NULL,
    dedup_key  TEXT NOT NULL,
    message_id TEXT NOT NULL,
    ts         TEXT NOT NULL,
    PRIMARY KEY (line, source, subject, dedup_key)
  ) STRICT;
  CREATE INDEX dedup_by_ts ON dedup (ts);

  -- Message ids seen, kept as long as dedup records: dedup by id must outlive the message
  -- itself, which is pruned sooner (4.12 keeps 200 per subject).
  CREATE TABLE seen_ids (
    id TEXT PRIMARY KEY,
    ts TEXT NOT NULL
  ) STRICT;
  CREATE INDEX seen_ids_by_ts ON seen_ids (ts);

  CREATE TABLE events (
    seq        INTEGER PRIMARY KEY,
    ts         TEXT NOT NULL,
    type       TEXT NOT NULL,
    line       TEXT NOT NULL,
    seat       TEXT,
    subject    TEXT,
    message_id TEXT,
    from_json  TEXT,
    mode       TEXT,
    limited_by TEXT,
    reason     TEXT
  ) STRICT;
  CREATE INDEX events_by_ts ON events (ts);
  CREATE INDEX events_by_seat ON events (seat, ts);
  CREATE INDEX events_by_subject ON events (subject, ts);
  `,

  // 2: seats, their instances, sources and credentials (4.1, 4.2, 4.14 seat.register and
  // source.register). An instance's number is `1.<seq>`: one counter for the whole device
  // (AUTOINCREMENT never reuses a value). Credentials are stored as the SHA-256 of their secret
  // only; whoever registered got the credential itself, once.
  `
  CREATE TABLE seats (
    line          TEXT NOT NULL,
    name          TEXT NOT NULL,
    registered_by TEXT NOT NULL CHECK (registered_by IN ('operator', 'session')),
    instance_seq  INTEGER,
    created       TEXT NOT NULL,
    PRIMARY KEY (line, name)
  ) STRICT;

  CREATE TABLE instances (
    seq          INTEGER PRIMARY KEY AUTOINCREMENT,
    line         TEXT NOT NULL,
    seat         TEXT NOT NULL,
    -- The host session recorded when a session registered the seat (4.14): its host pid with
    -- that process's start time (so a reused pid is not taken for it), and its session id.
    host         TEXT,
    session_id   TEXT,
    host_pid     INTEGER,
    host_start   TEXT,
    capabilities TEXT NOT NULL,
    created      TEXT NOT NULL,
    ended        TEXT
  ) STRICT;
  CREATE INDEX instances_by_session ON instances (host, session_id);
  CREATE INDEX instances_by_pid ON instances (host_pid);

  CREATE TABLE sources (
    line    TEXT NOT NULL,
    name    TEXT NOT NULL,
    created TEXT NOT NULL,
    PRIMARY KEY (line, name)
  ) STRICT;

  CREATE TABLE credentials (
    id           TEXT PRIMARY KEY,
    hash         BLOB NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('seat', 'source')),
    line         TEXT NOT NULL,
    name         TEXT NOT NULL,
    created      TEXT NOT NULL,
    revoked      TEXT
  ) STRICT;
  CREATE INDEX credentials_by_holder ON credentials (kind, line, name);
  `,
  EVENTS_FILE_AND_OPTIONAL_LINE,
  LAUNCHES,
  LAUNCHER,
  MESSAGING,
  MESSAGES_BY_TIME,
  DELIVERY,
  TURN_BOUNDARIES,
  TURN_STARTED_AT,
  TURN_STARTED_BACKFILL,
  EVENTS_BY_LINE,
  INSTANCE_HOST,
  LAUNCH_DETACHED,
  ADAPTER_DECLARATIONS,
  INSTANCE_PUSH,
  LAST_SESSION_FIRST_LAUNCH,
  SEAT_REGISTERED_CAPS,
  WAKES,
  MESSAGE_SIG,
  INSTANCE_HOST_ERROR,
  CLOUD_LINES,
  CLOUD_LINES_GOOD_AT,
  CLOUD_DECLARED,
  EVENTS_DEVICE,
  CLOUD_NOTICES,
  CLOUD_SUB_QUEUE,
  INSTANCE_HOLDER,
  LAUNCH_STALE,
  CLOUD_OUTBOX,
  CLOUD_INBOX,
  CLOUD_LINES_RULES_DRAFT,
  LOCAL_SETTINGS,
  EVENTS_INSTANCE,
  INSTANCE_CLAIMED_NAME,
  CLOUD_LINES_PARTIES,
  EVENTS_SETUP,
  WILDCARD_NAMES,
  CLOUD_HOLDS,
  CLOUD_LINES_HOLDS,
  LAUNCH_RUN_SPEC,
  LAUNCHER_START_FAILED,
  CLOUD_LINES_INSTANCES_BEFORE,
  INSTANCE_BECAME,
  CLOUD_NOTICE_KEY,
  JOINS,
  LEFT_PROCESSES,
  DEPARTED_SEAT,
  DELIVERY_QUEUED_AT,
  URGENT,
  OWN_APPROVALS,
  FAILED_AGAIN,
  LINE_GONE,
  LINE_REMOVALS,
  WINDOW_LISTENS,
  DECLARED_NAMES,
  FINISH_WAITS,
  CLOUD_NOTICES_NUMBERING,
  MARK,
  FOR_PERSON,
  FOR_PERSON_COUNTED,
  SEAT_DESCRIPTIONS,
  LINE_DESCRIPTIONS,
  LINE_SHARES,
  PARTS,
  ASKED_NO_MORE,
  START_VALUES,
  LEFT_LINES,
  HUBS,
  NOTICE_IDS,
  HUB_SETTINGS,
  SEAT_HANDOFF,
];

/** The index of TURN_STARTED_BACKFILL in MIGRATIONS (tests build the store before it). */
export const TURN_STARTED_BACKFILL_INDEX = MIGRATIONS.indexOf(TURN_STARTED_BACKFILL);

/** The index of EVENTS_FILE_AND_OPTIONAL_LINE in MIGRATIONS (tests build the store before it). */
export const EVENTS_FILE_AND_OPTIONAL_LINE_INDEX = MIGRATIONS.indexOf(
  EVENTS_FILE_AND_OPTIONAL_LINE,
);

/**
 * The index in MIGRATIONS of the launches migration: the schema version before it is this
 * number. Kept in one place so renumbering (when another migration lands first) is one move.
 */
export const LAUNCH_MIGRATION = MIGRATIONS.indexOf(LAUNCHES);

/** The index of START_VALUES in MIGRATIONS (tests build the store before it). */
export const START_VALUES_INDEX = MIGRATIONS.indexOf(START_VALUES);

/** The index of LAUNCHER in MIGRATIONS (tests build the store before it). */
export const LAUNCHER_INDEX = MIGRATIONS.indexOf(LAUNCHER);

/** The index of MESSAGING in MIGRATIONS (tests build the store before it). */
export const MESSAGING_INDEX = MIGRATIONS.indexOf(MESSAGING);

/** The index of MESSAGES_BY_TIME in MIGRATIONS (tests build the store before it). */
export const MESSAGES_BY_TIME_INDEX = MIGRATIONS.indexOf(MESSAGES_BY_TIME);

/** The index of DELIVERY in MIGRATIONS (tests build the store before it). */
export const DELIVERY_INDEX = MIGRATIONS.indexOf(DELIVERY);

/** The index of DELIVERY_QUEUED_AT in MIGRATIONS (tests build the store before it). */
export const DELIVERY_QUEUED_AT_INDEX = MIGRATIONS.indexOf(DELIVERY_QUEUED_AT);

/** The index of TURN_BOUNDARIES in MIGRATIONS (tests build the store before it). */
export const TURN_BOUNDARIES_INDEX = MIGRATIONS.indexOf(TURN_BOUNDARIES);

/** The index of INSTANCE_HOLDER in MIGRATIONS (tests build the store before it). */
export const INSTANCE_HOLDER_INDEX = MIGRATIONS.indexOf(INSTANCE_HOLDER);

/** The index of CLOUD_LINES_PARTIES in MIGRATIONS (tests build the store before it). */
export const CLOUD_LINES_PARTIES_INDEX = MIGRATIONS.indexOf(CLOUD_LINES_PARTIES);
