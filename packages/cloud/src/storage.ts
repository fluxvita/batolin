// The cloud's two databases (decision 0009): `control.db` for the control plane, `relay.db` for
// the relay, each with its own migrations by PRAGMA user_version, opened as the local store is
// (`@batolin/local` sqlite.ts: files checked, settings read back, a database newer than this code
// refused).

import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "@batolin/local/src/sqlite.ts";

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

export const CONTROL_MIGRATIONS: readonly string[] = [CREATED, CONTROL_PLANE];
export const RELAY_MIGRATIONS: readonly string[] = [CREATED];

export interface CloudStores {
  control: DatabaseSync;
  relay: DatabaseSync;
  close(): void;
}

/** Opens both databases in the checked data directory `dir`; throws StoreError. */
export function openStores(dir: string): CloudStores {
  const control = openDatabase(join(dir, "control.db"), { migrations: CONTROL_MIGRATIONS });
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
