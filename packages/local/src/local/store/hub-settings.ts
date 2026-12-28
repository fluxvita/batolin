// What is remembered of a hub besides its lines (decision 0043): when it was last reached, that it was
// seen restored from a backup, and the certificates followed (hub-follows.ts). A row each for every
// registration, by its place (registrations.ts): in one for them all, what is written of one hub took
// the place of another's. A place may be another network's later, so each says which it is of.

import type { DatabaseSync } from "node:sqlite";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";
import type { CloudNotices } from "./cloud-notices.ts";
import { HubFollows } from "./hub-follows.ts";

/** The rows of one registration. */
export class HubRows {
  private readonly db: DatabaseSync;
  private readonly hub: string;

  constructor(db: DatabaseSync, hub: string) {
    this.db = db;
    this.hub = hub;
  }

  /** What `key` holds, when it is of the network `link`; null: none, or another network's. */
  read(key: string, link: string): Record<string, unknown> | null {
    const r = this.db
      .prepare("SELECT value FROM hub_settings WHERE hub = ? AND key = ?")
      .get(this.hub, key) as { value: string } | undefined;
    const v = r === undefined ? null : parseJson(r.value);
    if (v === null || !v.ok || typeof v.value !== "object" || v.value === null) return null;
    const kept = v.value as Record<string, unknown>;
    return kept["link"] === link ? kept : null;
  }

  /** `value` in the place of what `key` held, of this network or of one joined here before. */
  write(key: string, value: { readonly link: string; readonly [more: string]: unknown }): void {
    this.db
      .prepare(
        `INSERT INTO hub_settings (hub, key, value) VALUES (?, ?, ?)
         ON CONFLICT (hub, key) DO UPDATE SET value = excluded.value`,
      )
      .run(this.hub, key, JSON.stringify(value));
  }

  /** Takes out what `key` holds, when it is of the network `link`. */
  drop(key: string, link: string): void {
    if (this.read(key, link) === null) return;
    this.db.prepare("DELETE FROM hub_settings WHERE hub = ? AND key = ?").run(this.hub, key);
  }
}

const LAST_CONNECTED = "last_connected_at";
const WENT_BACK = "went_back_at";

export class HubSettings {
  readonly follows: HubFollows;
  private readonly rows: HubRows;

  constructor(db: DatabaseSync, now: () => number, notices: CloudNotices, hub: string) {
    this.rows = new HubRows(db, hub);
    this.follows = new HubFollows(this.rows, now, notices, (link) =>
      this.rows.drop(WENT_BACK, link),
    );
  }

  /**
   * When a connection to `link` (cloud-link.ts linkOf: a LAN hub's network, or a public
   * deployment's origin) was last accepted, in Unix milliseconds; null when never, or when the
   * one recorded is another's (joined elsewhere since: its time is not this one's). Kept across
   * restarts (5.11 "中枢不在线": a laptop back after long is when it matters).
   */
  lastConnectedAt(link: string): number | null {
    return this.at(LAST_CONNECTED, link);
  }

  setLastConnectedAt(link: string, ms: number): void {
    this.rows.write(LAST_CONNECTED, { link, at: ms });
  }

  /**
   * When the LAN hub of network `link` was first seen back at an earlier state, restored from a
   * backup (decision 0052), in Unix milliseconds; null when it was not.
   */
  wentBackAt(link: string): number | null {
    return this.at(WENT_BACK, link);
  }

  setWentBackAt(link: string, ms: number): void {
    this.rows.write(WENT_BACK, { link, at: ms });
  }

  private at(key: string, link: string): number | null {
    const at = this.rows.read(key, link)?.["at"];
    return Number.isSafeInteger(at) ? (at as number) : null;
  }
}
