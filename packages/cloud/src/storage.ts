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

export const CONTROL_MIGRATIONS: readonly string[] = [CREATED];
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
