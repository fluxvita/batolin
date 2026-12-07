// The store's cache of the cloud's lines (migration CLOUD_LINES; 5.0, 5.5, 5.10 sync.pull):
// which lines this device takes part in, and the snapshot of each it last pulled. The cloud's
// copy is the authority; this one is what the device works by while it cannot reach the cloud.

import type { DatabaseSync } from "node:sqlite";

/** A name in a line (5.10 sync.pull `names`), as checked when pulled. */
export interface CachedName {
  kind: "seat" | "source";
  name: string;
  device: string;
  holder: number;
}
/** A subscription (5.10 sync.pull `subscriptions`), as checked when pulled. */
export interface CachedSubscription {
  seat: string;
  subject: string;
  fallback: boolean;
}

/** A line's snapshot as pulled whole (its pages put together). */
export interface PulledSnapshot {
  line: string;
  /** The cloud's version, compared only for equality. */
  version: unknown;
  retention_days: number;
  /** The rules as text (the 4.15 document the cloud sent, as JSON). */
  rulesText: string;
  /** Whether those rules can be read (null), or why not: they are then not adopted (4.15). */
  rulesProblem: string | null;
  names: CachedName[];
  subscriptions: CachedSubscription[];
}

/** The rules part of a cached line (what the rules store reads, without names). */
export interface CloudLineRules {
  goodRulesText: string | null;
  goodAt: number | null;
  rulesProblem: string | null;
  pulledAt: number | null;
}

/** A line taken part in, with what was last pulled of it (null fields: not pulled yet). */
export interface CachedLine {
  line: string;
  version: unknown | null;
  retentionDays: number | null;
  /** The latest rules the cloud sent. */
  rulesText: string | null;
  /** The latest rules that could be read, and their version: what is in effect. */
  goodRulesText: string | null;
  goodVersion: unknown | null;
  /** When the rules in effect were adopted (Unix ms): first pulled with that text. */
  goodAt: number | null;
  /** Why the latest rules could not be read; null when they could. */
  rulesProblem: string | null;
  names: CachedName[];
  subscriptions: CachedSubscription[];
  /** When it was last pulled (Unix ms), or null. */
  pulledAt: number | null;
}

interface Row {
  line: string;
  version: string | null;
  retention_days: number | null;
  rules_text: string | null;
  good_rules_text: string | null;
  good_version: string | null;
  good_at: number | null;
  rules_problem: string | null;
  names: string;
  subscriptions: string;
  pulled_at: number | null;
}

export class CloudLines {
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  /** Moves on with every write: readers keep what they derived while it stands. */
  private rev = 0;
  /** The lines taken part in, as last read (null: read again). */
  private joinedSet: Set<string> | null = null;

  constructor(db: DatabaseSync, now: () => number) {
    this.db = db;
    this.now = now;
  }

  /** A number that changes whenever anything cached changes (only this store writes it). */
  revision(): number {
    return this.rev;
  }

  private changed(): void {
    this.rev++;
    this.joinedSet = null;
  }

  /** The rules part of `line`'s cache, read alone (no names, no subscriptions); or null. */
  rulesOf(line: string): CloudLineRules | null {
    const r = this.db
      .prepare(
        "SELECT good_rules_text, good_at, rules_problem, pulled_at FROM cloud_lines WHERE line = ?",
      )
      .get(line) as
      | {
          good_rules_text: string | null;
          good_at: number | null;
          rules_problem: string | null;
          pulled_at: number | null;
        }
      | undefined;
    if (r === undefined) return null;
    return {
      goodRulesText: r.good_rules_text,
      goodAt: r.good_at,
      rulesProblem: r.rules_problem,
      pulledAt: r.pulled_at,
    };
  }

  /** The lines taken part in, sorted. */
  joined(): string[] {
    const rows = this.db.prepare("SELECT line FROM cloud_lines ORDER BY line").all() as {
      line: string;
    }[];
    return rows.map((r) => r.line);
  }

  /** Whether `line` is taken part in. */
  isJoined(line: string): boolean {
    if (this.joinedSet === null) this.joinedSet = new Set(this.joined());
    return this.joinedSet.has(line);
  }

  /**
   * Sets the lines taken part in (hello's `lines`, lines.changed): the others' rows go, new ones
   * get an empty row. Returns the lines added and removed.
   */
  setJoined(lines: readonly string[]): { added: string[]; removed: string[] } {
    const before = new Set(this.joined());
    const after = new Set(lines);
    const added = [...after].filter((l) => !before.has(l)).sort();
    const removed = [...before].filter((l) => !after.has(l)).sort();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const del = this.db.prepare("DELETE FROM cloud_lines WHERE line = ?");
      const undeclare = this.db.prepare("DELETE FROM cloud_declared WHERE line = ?");
      for (const l of removed) {
        del.run(l);
        undeclare.run(l);
      }
      const ins = this.db.prepare("INSERT INTO cloud_lines (line) VALUES (?)");
      for (const l of added) ins.run(l);
      this.db.exec("COMMIT");
      this.changed();
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return { added, removed };
  }

  /** Forgets every line, and whose cache it was. */
  clear(): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec(
        "DELETE FROM cloud_lines; DELETE FROM cloud_cache_owner; DELETE FROM cloud_declared;",
      );
      this.db.exec("COMMIT");
      this.changed();
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /**
   * Makes the cache this cloud's and device's: if it was another's, everything in it is
   * forgotten first. True when something was forgotten.
   */
  claim(origin: string, deviceId: string): boolean {
    const owner = this.db
      .prepare("SELECT origin, device_id FROM cloud_cache_owner WHERE id = 1")
      .get() as { origin: string; device_id: string } | undefined;
    if (owner?.origin === origin && owner.device_id === deviceId) return false;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec("DELETE FROM cloud_lines; DELETE FROM cloud_declared;");
      this.db
        .prepare(
          `INSERT INTO cloud_cache_owner (id, origin, device_id) VALUES (1, ?, ?)
           ON CONFLICT (id) DO UPDATE SET origin = excluded.origin, device_id = excluded.device_id`,
        )
        .run(origin, deviceId);
      this.db.exec("COMMIT");
      this.changed();
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return owner !== undefined;
  }

  /** The seats this device registered on the cloud as declared ones (5.10 step 3). */
  declared(): { line: string; name: string }[] {
    const rows = this.db
      .prepare("SELECT line, name FROM cloud_declared ORDER BY line, name")
      .all() as { line: string; name: string }[];
    return rows.map((r) => ({ line: r.line, name: r.name }));
  }

  /** Records that `name` on `line` was registered as a declared seat. */
  addDeclared(line: string, name: string): void {
    this.db
      .prepare("INSERT INTO cloud_declared (line, name) VALUES (?, ?) ON CONFLICT DO NOTHING")
      .run(line, name);
  }

  /** Forgets that `name` on `line` was registered as a declared seat. */
  removeDeclared(line: string, name: string): void {
    this.db.prepare("DELETE FROM cloud_declared WHERE line = ? AND name = ?").run(line, name);
  }

  /** Forgets `line` (not taken part in any more). */
  remove(line: string): void {
    this.db.prepare("DELETE FROM cloud_lines WHERE line = ?").run(line);
    this.db.prepare("DELETE FROM cloud_declared WHERE line = ?").run(line);
    this.changed();
  }

  /** What is cached of `line`, or null when it is not taken part in. */
  get(line: string): CachedLine | null {
    const r = this.db.prepare("SELECT * FROM cloud_lines WHERE line = ?").get(line) as
      | Row
      | undefined;
    if (r === undefined) return null;
    return {
      line: r.line,
      version: r.version === null ? null : JSON.parse(r.version),
      retentionDays: r.retention_days,
      rulesText: r.rules_text,
      goodRulesText: r.good_rules_text,
      goodVersion: r.good_version === null ? null : JSON.parse(r.good_version),
      goodAt: r.good_at,
      rulesProblem: r.rules_problem,
      names: JSON.parse(r.names) as CachedName[],
      subscriptions: JSON.parse(r.subscriptions) as CachedSubscription[],
      pulledAt: r.pulled_at,
    };
  }

  /**
   * Replaces the snapshot of `s.line` with what was pulled, in one statement. Rules that cannot
   * be read leave the last ones that could in effect (4.15). Ignored (false) when the line is
   * not taken part in any more.
   */
  put(s: PulledSnapshot): boolean {
    const version = JSON.stringify(s.version);
    const good = s.rulesProblem === null;
    const result = this.db
      .prepare(
        `UPDATE cloud_lines SET version = ?, retention_days = ?, rules_text = ?,
           good_at = CASE WHEN ? AND (good_at IS NULL OR good_rules_text IS NULL
                                      OR good_rules_text != ?)
                          THEN ? ELSE good_at END,
           good_rules_text = CASE WHEN ? THEN ? ELSE good_rules_text END,
           good_version = CASE WHEN ? THEN ? ELSE good_version END,
           rules_problem = ?, names = ?, subscriptions = ?, pulled_at = ?
         WHERE line = ?`,
      )
      .run(
        version,
        s.retention_days,
        s.rulesText,
        good ? 1 : 0,
        s.rulesText,
        this.now(),
        good ? 1 : 0,
        s.rulesText,
        good ? 1 : 0,
        version,
        s.rulesProblem,
        JSON.stringify(s.names),
        JSON.stringify(s.subscriptions),
        this.now(),
        s.line,
      );
    this.changed();
    return Number(result.changes) > 0;
  }
}
