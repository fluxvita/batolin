// The store's record of the names wildcard seats made seats of (migration WILDCARD_NAMES; 4.8,
// decision 0031): each under the prefix it matched, with when it was registered and when it
// last had a message (the seven idle days after which it goes).

import type { DatabaseSync } from "node:sqlite";

/** A name a wildcard seat made a seat of. */
export interface WildcardName {
  line: string;
  name: string;
  prefix: string;
  registered_at: number;
  last_message: number;
}

export class WildcardNames {
  private readonly db: DatabaseSync;
  private readonly now: () => number;

  constructor(db: DatabaseSync, now: () => number) {
    this.db = db;
    this.now = now;
  }

  /** Every name, by line and name. */
  all(): WildcardName[] {
    return this.db
      .prepare("SELECT * FROM wildcard_names ORDER BY line, name")
      .all() as unknown as WildcardName[];
  }

  /** The names of `line` under `prefix`. */
  under(line: string, prefix: string): string[] {
    return (
      this.db
        .prepare("SELECT name FROM wildcard_names WHERE line = ? AND prefix = ? ORDER BY name")
        .all(line, prefix) as { name: string }[]
    ).map((r) => r.name);
  }

  /** Whether `name` of `line` is one. */
  has(line: string, name: string): boolean {
    return (
      this.db
        .prepare("SELECT 1 FROM wildcard_names WHERE line = ? AND name = ?")
        .get(line, name) !== undefined
    );
  }

  /** Records `name` under `prefix`; true if it was not there. */
  add(line: string, name: string, prefix: string): boolean {
    const now = this.now();
    return (
      Number(
        this.db
          .prepare(
            `INSERT INTO wildcard_names (line, name, prefix, registered_at, last_message)
             VALUES (?, ?, ?, ?, ?) ON CONFLICT (line, name) DO NOTHING`,
          )
          .run(line, name, prefix, now, now).changes,
      ) === 1
    );
  }

  /** A message for `name` now (its idle days start again). */
  touch(line: string, name: string): void {
    this.db
      .prepare("UPDATE wildcard_names SET last_message = ? WHERE line = ? AND name = ?")
      .run(this.now(), line, name);
  }

  /** Forgets `name`; true if it was there. */
  remove(line: string, name: string): boolean {
    return (
      Number(
        this.db.prepare("DELETE FROM wildcard_names WHERE line = ? AND name = ?").run(line, name)
          .changes,
      ) === 1
    );
  }
}

/** The prefixes this device holds on the cloud (migration CLOUD_HOLDS; 5.10 name.hold). */
export class CloudHolds {
  private readonly db: DatabaseSync;
  /** The registration these are held at (decision 0043); null: all, written as the first's. */
  private readonly hub: string | null;

  constructor(db: DatabaseSync, hub: string | null = null) {
    this.db = db;
    this.hub = hub;
  }

  /** Those held at one registration. */
  of(hub: string): CloudHolds {
    return new CloudHolds(this.db, hub);
  }

  all(): { line: string; prefix: string }[] {
    return this.db
      .prepare(
        "SELECT line, prefix FROM cloud_holds WHERE hub IS coalesce(?, hub) ORDER BY line, prefix",
      )
      .all(this.hub) as { line: string; prefix: string }[];
  }

  add(line: string, prefix: string): void {
    this.db
      .prepare(
        "INSERT INTO cloud_holds (line, prefix, hub) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
      )
      .run(line, prefix, this.hub ?? "");
  }

  remove(line: string, prefix: string): void {
    this.db
      .prepare("DELETE FROM cloud_holds WHERE line = ? AND prefix = ? AND hub IS coalesce(?, hub)")
      .run(line, prefix, this.hub);
  }
}
