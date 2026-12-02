// The local store's schema, as an ordered list of migrations (PRAGMA user_version counts the
// ones applied). Each later step adds its tables by appending a migration; existing ones are
// never edited once released.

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
];
