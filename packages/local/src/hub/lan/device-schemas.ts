// What each device last said in its hello about the hub's storage version (decision 0040): its
// batolin's version and device.hub_schema (null: not said). Kept across the hub's restarts, so a
// hand-over to a device offline now is checked against what it last said. Not handed over: the
// new hub learns each device's from its next hello.

import type { DatabaseSync } from "node:sqlite";
import type { HubSchema } from "./hub-schema.ts";

/** The LAN chain's step that makes it. */
export const LAN_DEVICE_SCHEMAS = `
  CREATE TABLE lan_device_schemas (
    device     TEXT PRIMARY KEY,
    version    TEXT,
    hub_schema TEXT,
    seen       INTEGER NOT NULL
  ) STRICT;
`;

/**
 * Records `device`'s hello: its batolin's version (reportedVersion: null when not printable and
 * short) and its hub_schema (null: not said).
 */
export function recordDeviceSchema(
  db: DatabaseSync,
  device: string,
  version: string | null,
  schema: HubSchema | null,
  now: number,
): void {
  db.prepare(
    `INSERT INTO lan_device_schemas (device, version, hub_schema, seen) VALUES (?, ?, ?, ?)
     ON CONFLICT (device) DO UPDATE SET version = excluded.version,
       hub_schema = excluded.hub_schema, seen = excluded.seen`,
  ).run(device, version, schema === null ? null : JSON.stringify(schema), now);
}

/** What `device` last said; null when it has not said hello to this hub. */
export function deviceSchemaOf(
  db: DatabaseSync,
  device: string,
): { version: string | null; hub_schema: HubSchema | null } | null {
  const row = db
    .prepare("SELECT version, hub_schema FROM lan_device_schemas WHERE device = ?")
    .get(device) as { version: string | null; hub_schema: string | null } | undefined;
  if (row === undefined) return null;
  return {
    version: row.version,
    hub_schema: row.hub_schema === null ? null : (JSON.parse(row.hub_schema) as HubSchema),
  };
}
