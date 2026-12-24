// The names config.json's `seats` declares, as last seen adopted (migration DECLARED_NAMES; 4.8,
// decision 0051): one gone from there since is known by it, after a restart too, until its seat is
// let go (undeclared.ts).

import type { DatabaseSync } from "node:sqlite";

export interface DeclaredName {
  line: string;
  name: string;
  /** Who had registered a seat of that name before it was declared; null: nobody. */
  registered_by: "operator" | "session" | null;
}

export class DeclaredNames {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  all(): DeclaredName[] {
    return this.db
      .prepare("SELECT line, name, registered_by FROM declared_names ORDER BY line, name")
      .all() as unknown as DeclaredName[];
  }

  get(line: string, name: string): DeclaredName | null {
    const r = this.db
      .prepare("SELECT line, name, registered_by FROM declared_names WHERE line = ? AND name = ?")
      .get(line, name);
    return r === undefined ? null : (r as unknown as DeclaredName);
  }

  /** Kept as first seen: who had it before does not change while it is declared. */
  add(d: DeclaredName): void {
    this.db
      .prepare(
        `INSERT INTO declared_names (line, name, registered_by) VALUES (?, ?, ?)
         ON CONFLICT (line, name) DO NOTHING`,
      )
      .run(d.line, d.name, d.registered_by);
  }

  remove(line: string, name: string): void {
    this.db.prepare("DELETE FROM declared_names WHERE line = ? AND name = ?").run(line, name);
  }
}
