// The control plane (5.0, 5.10): lines and their authoritative rules, which lines each device
// takes part in, the names in a line with the device each belongs to and its holder number. It
// works on control.db and is called in process: by the connection layer with a caller already
// identified (a device of a user; authentication is not here), by the confirmation of a
// proposal (create a line, set a device's lines, revoke a device), and by the relay through
// ControlView (decision 0009). A line's version changes whenever its rules, names,
// subscriptions or retention change; devices only compare it for equality.
//
// The checks done here for a device (taking part in the line, owning a name, the rules) are
// boundaries (section 8): a compromised device is held by them.

import type { DatabaseSync } from "node:sqlite";
import { LIMITS } from "@batolin/protocol/limits.ts";
import { DEFAULT_LINE, isName } from "@batolin/protocol/names.ts";
import {
  maySubscribeByRules,
  nameListed,
  type Rules,
  validateRules,
} from "@batolin/protocol/rules.ts";
import { ControlError } from "./errors.ts";

/** A device as the connection layer identified it. */
export interface Caller {
  device: string;
  user: string;
}

export type NameKind = "seat" | "source";

/** One name in a line: what it is, the device it belongs to, its holder number. */
export interface NameRecord {
  kind: NameKind;
  name: string;
  device: string;
  holder: number;
}

export interface SubscriptionRecord {
  seat: string;
  subject: string;
  fallback: boolean;
}

/** A line as the relay reads it (decision 0009): everything with the version it is at. */
export interface LineSnapshot {
  line: string;
  version: number;
  retention_days: number;
  /** The rules as parsed, for checking against (not a 4.15 document: see rules_text). */
  rules: Rules;
  /** The rules as adopted, in the 4.15 format (what a device is given). */
  rules_text: string;
  names: NameRecord[];
  subscriptions: SubscriptionRecord[];
}

/** What a device is told (5.10): the connection layer sends it, or keeps it while offline. */
export type DeviceEvent =
  | { event: "sync.changed"; line: string; version: number }
  | { event: "lines.changed"; lines: string[] };

/**
 * The relay's way into the control plane (decision 0009): a snapshot with its version, and
 * changes.
 */
export interface ControlView {
  /** The line as it is now, or null if there is no such line. */
  snapshot(line: string): LineSnapshot | null;
  /** The devices taking part in the line (a revoked one takes part in none). */
  devicesOf(line: string): string[];
  /** A line's version changed (rules, names, subscriptions, retention). */
  onChange(listener: (line: string, version: number) => void): () => void;
  /**
   * Names of a line were released (unregistered, the device left the line or was revoked):
   * what the relay holds for them goes, and their senders are told (5.10, `unregistered`).
   */
  onReleased(listener: (line: string, names: string[]) => void): () => void;
}

export interface ControlPlaneOptions {
  db: DatabaseSync;
  /** Delivers an event to a device (the connection layer). */
  toDevice?: (device: string, event: DeviceEvent) => void;
  /** The largest reply frame (bytes): sync.pull pages to stay under it. Default LIMITS.frame. */
  frameLimit?: number;
  now?: () => number;
  /** Where a listener's or a delivery's failure is written (stderr by default). */
  log?: (line: string) => void;
}

/**
 * One part of a line's snapshot in a sync.pull page (5.10). A line that does not fit in one
 * page goes on in the next ones, in order, with the same line and version: `rules` only in its
 * first part; the device appends `names` and `subscriptions`.
 */
export interface SnapshotPart {
  line: string;
  version: number;
  retention_days: number;
  rules?: unknown;
  names: NameRecord[];
  subscriptions: SubscriptionRecord[];
}

/** Where a paged sync.pull goes on (the opaque `next`, decoded). */
interface PullCursor {
  /** The lines of this pull with the versions their snapshot was fixed at. */
  lines: [string, number][];
  /** Where the next page starts: the line, then the item in its names, then subscriptions. */
  at: [number, number];
}

/** Room left in a frame for the reply's own fields (id, ok, result, next). */
const PAGE_OVERHEAD = 1024;

/**
 * The keys a line's first rules may have (5.10 `line.create`): only ones that tighten. Giving a
 * name or prefix more than the default needs `devices` (4.15, reserved), which step 3 does not
 * define yet.
 */
const FIRST_RULES_TOP = new Set(["version", "names", "limits", "seats"]);
const FIRST_RULES_SEAT = new Set(["match", "publish", "subscribe", "limits"]);
const FIRST_RULES_LISTS = new Set(["deny"]);

export class ControlPlane implements ControlView {
  private readonly db: DatabaseSync;
  private readonly toDevice: (device: string, event: DeviceEvent) => void;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly frameLimit: number;
  private readonly changeListeners = new Set<(line: string, version: number) => void>();
  private readonly releaseListeners = new Set<(line: string, names: string[]) => void>();

  constructor(o: ControlPlaneOptions) {
    this.db = o.db;
    this.toDevice = o.toDevice ?? (() => {});
    this.now = o.now ?? Date.now;
    this.log = o.log ?? ((line) => process.stderr.write(`batolin-cloud: ${line}\n`));
    this.frameLimit = o.frameLimit ?? LIMITS.frame;
  }

  // ---- users and devices (as far as the control plane needs them) ----

  /** Records a user (idempotent). Authentication owns everything else about users. */
  addUser(id: string): void {
    this.db
      .prepare("INSERT INTO users (id, created) VALUES (?, ?) ON CONFLICT (id) DO NOTHING")
      .run(id, this.ts());
  }

  /**
   * Records a device of `user`; again for the same user changes nothing. A device recorded for
   * another user, or revoked, is refused (not_allowed): it is never moved or recorded again
   * (5.10). Whether to approve it is authentication's; this only does not hide the mismatch.
   */
  addDevice(d: { id: string; user: string; name: string }): void {
    this.tx(() => {
      const had = this.db.prepare("SELECT user, revoked_at FROM devices WHERE id = ?").get(d.id) as
        | { user: string; revoked_at: string | null }
        | undefined;
      if (had === undefined) {
        this.db
          .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)")
          .run(d.id, d.user, d.name, this.ts());
        return;
      }
      if (had.user !== d.user) {
        throw new ControlError("not_allowed", "the device is recorded for another user");
      }
      if (had.revoked_at !== null) throw new ControlError("not_allowed", "the device is revoked");
    });
  }

  // ---- what a confirmed proposal does ----

  /**
   * `line.create`, confirmed (5.0, 5.10): a line named `name`, owned by `user`, with `rules` as
   * its first authoritative rules (4.15, and only keys that tighten). The name is unique in
   * the deployment; `default` is every device's own and cannot be created here.
   */
  createLine(user: string, line: { name: string; rules: string }): void {
    if (!isName(line.name)) throw new ControlError("bad_request", "the line name is not a name");
    if (line.name === DEFAULT_LINE) {
      throw new ControlError("not_allowed", "the default line is every device's own");
    }
    const validated = validateRules(line.rules, line.name, `${line.name}.json`);
    if (validated.rules === null) {
      throw new ControlError("bad_request", "the rules are not valid (4.15)", {
        problems: validated.problems,
      });
    }
    const beyond = firstRulesBeyond(line.rules);
    if (beyond !== null) {
      throw new ControlError(
        "not_allowed",
        `a line's first rules may only tighten: ${beyond} is not allowed yet (5.10)`,
      );
    }
    const ts = this.ts();
    this.tx(() => {
      if (this.db.prepare("SELECT 1 FROM users WHERE id = ?").get(user) === undefined) {
        throw new ControlError("not_found", `no user ${user}`);
      }
      const taken = this.db.prepare("SELECT 1 FROM lines WHERE name = ?").get(line.name);
      // In use: whose is not said (5.10).
      if (taken !== undefined) throw new ControlError("line_taken", "the line name is in use");
      this.db
        .prepare("INSERT INTO lines (name, owner, version, created) VALUES (?, ?, 1, ?)")
        .run(line.name, user, ts);
      this.db
        .prepare("INSERT INTO line_rules (line, text, adopted) VALUES (?, ?, ?)")
        .run(line.name, line.rules, ts);
    });
  }

  /**
   * `device.lines`, confirmed (5.10): the lines the device takes part in become `lines`. Each
   * must be one its user owns (collaborators come with 6.1). On a line it leaves, its names are
   * unregistered (5.0): their subscriptions go, and the relay is told.
   */
  setDeviceLines(device: string, lines: string[]): void {
    const wanted = [...new Set(lines)];
    const released: { line: string; names: string[]; version: number }[] = [];
    let before: string[] = [];
    let after: string[] = [];
    this.tx(() => {
      const d = this.device(device);
      // A revoked device takes part in nothing again (its pending proposals are void, 5.10).
      if (d.revoked) throw new ControlError("not_allowed", `the device ${d.name} is revoked`);
      for (const line of wanted) {
        const owner = this.db.prepare("SELECT owner FROM lines WHERE name = ?").get(line) as
          | { owner: string }
          | undefined;
        if (owner === undefined || owner.owner !== d.user) {
          throw new ControlError("not_allowed", `the device's user does not own the line ${line}`);
        }
      }
      before = this.linesOf(device);
      const left = before.filter((l) => !wanted.includes(l));
      this.db.prepare("DELETE FROM device_lines WHERE device = ?").run(device);
      const put = this.db.prepare("INSERT INTO device_lines (device, line) VALUES (?, ?)");
      for (const line of wanted) put.run(device, line);
      for (const line of left) {
        const names = this.releaseNames(line, device);
        if (names.length > 0) released.push({ line, names, version: this.bump(line) });
      }
      after = this.linesOf(device);
    });
    for (const r of released) this.changed(r.line, r.version, r.names);
    // Told when they changed (5.10), not on every confirmation.
    if (after.join("\n") !== before.join("\n")) {
      this.deliver(device, { event: "lines.changed", lines: after });
    }
  }

  /**
   * `device.revoke`, confirmed (5.10 "设备被吊销之后"): the device's names on every line are
   * unregistered and free for others (the holder number counts on), and it takes part in no
   * line. Refusing it afterwards (renewal, a new registration) is authentication's.
   */
  revokeDevice(device: string): void {
    const released: { line: string; names: string[]; version: number }[] = [];
    this.tx(() => {
      this.device(device);
      // Every line it holds a name on, whether or not it still takes part in it.
      const held = this.db
        .prepare("SELECT DISTINCT line FROM names WHERE device = ? ORDER BY line")
        .all(device) as { line: string }[];
      for (const { line } of held) {
        const names = this.releaseNames(line, device);
        released.push({ line, names, version: this.bump(line) });
      }
      this.db.prepare("DELETE FROM device_lines WHERE device = ?").run(device);
      // Revoked once: a second revocation keeps the first time.
      this.db
        .prepare("UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
        .run(this.ts(), device);
    });
    for (const r of released) this.changed(r.line, r.version, r.names);
  }

  // ---- the control channel's names (5.10 name.register, name.unregister) ----

  /**
   * `name.register`: the name becomes the caller device's in the line, with the next holder
   * number. Already the caller's: its holder number, unchanged (a retry after a lost reply
   * does not retire the running instance). Another device's: name_taken, naming that device
   * only to the same user (5.0).
   */
  nameRegister(c: Caller, p: { line: string; kind: NameKind; name: string }): { holder: number } {
    if (p.kind !== "seat" && p.kind !== "source") {
      throw new ControlError("bad_request", "kind must be seat or source");
    }
    if (!isName(p.name)) throw new ControlError("bad_request", "name must be a name");
    let result: { holder: number; version: number | null } = { holder: 0, version: null };
    this.tx(() => {
      const rules = this.joinedRules(c, p.line);
      // Sources are named in the rules (4.1), and a line's first rules cannot name any (5.10).
      if (p.kind === "source") {
        throw new ControlError("not_allowed", "sources cannot be registered on this line yet");
      }
      if (!nameListed(rules, p.name)) {
        throw new ControlError(
          "not_allowed",
          `the rules of ${p.line} do not allow the name ${p.name}`,
        );
      }
      const held = this.db
        .prepare("SELECT kind, device, holder FROM names WHERE line = ? AND name = ?")
        .get(p.line, p.name) as { kind: NameKind; device: string; holder: number } | undefined;
      if (held !== undefined) {
        if (held.device === c.device && held.kind === p.kind) {
          result = { holder: held.holder, version: null };
          return;
        }
        throw this.taken(c, held.device, p.name);
      }
      const last = this.db
        .prepare("SELECT last FROM name_holders WHERE line = ? AND name = ?")
        .get(p.line, p.name) as { last: number } | undefined;
      const holder = (last?.last ?? 0) + 1;
      this.db
        .prepare(
          `INSERT INTO name_holders (line, name, last) VALUES (?, ?, ?)
           ON CONFLICT (line, name) DO UPDATE SET last = excluded.last`,
        )
        .run(p.line, p.name, holder);
      this.db
        .prepare(
          "INSERT INTO names (line, name, kind, device, holder, registered) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(p.line, p.name, p.kind, c.device, holder, this.ts());
      result = { holder, version: this.bump(p.line) };
    });
    if (result.version !== null) this.changed(p.line, result.version, []);
    return { holder: result.holder };
  }

  /**
   * `name.unregister`: only the caller device's own name (not_owner otherwise). Its
   * subscriptions go with it, and the relay is told (5.0).
   */
  nameUnregister(c: Caller, p: { line: string; kind: NameKind; name: string }): void {
    if (p.kind !== "seat" && p.kind !== "source") {
      throw new ControlError("bad_request", "kind must be seat or source");
    }
    if (!isName(p.name)) throw new ControlError("bad_request", "name must be a name");
    let version = 0;
    this.tx(() => {
      this.joinedRules(c, p.line);
      const held = this.db
        .prepare("SELECT kind, device FROM names WHERE line = ? AND name = ?")
        .get(p.line, p.name) as { kind: NameKind; device: string } | undefined;
      if (held === undefined || held.device !== c.device || held.kind !== p.kind) {
        throw new ControlError("not_owner", `${p.name} is not this device's ${p.kind}`);
      }
      this.release(p.line, p.name);
      version = this.bump(p.line);
    });
    this.changed(p.line, version, [p.name]);
  }

  // ---- the control channel's subscriptions (5.10 sub.add, sub.remove) ----

  /**
   * `sub.add`: as the local protocol's (4.4, 4.14), for a seat of the caller's device in the
   * line (not_owner otherwise: the device is the unit of trust, 8.1). Doing it again gives the
   * same result; a new `fallback` replaces the old.
   */
  subAdd(
    c: Caller,
    p: { line: string; seat: string; subject: string; fallback?: boolean },
  ): { seat: string; subject: string; fallback: boolean; static: false } {
    const fallback = p.fallback ?? false;
    if (typeof p.subject !== "string")
      throw new ControlError("bad_request", "subject must be a string");
    if (typeof fallback !== "boolean") {
      throw new ControlError("bad_request", "fallback must be a boolean");
    }
    let version: number | null = null;
    this.tx(() => {
      const rules = this.joinedRules(c, p.line);
      this.ownSeat(c, p.line, p.seat);
      const verdict = maySubscribeByRules(rules, p.seat, p.subject);
      if (!verdict.ok) throw new ControlError(verdict.code, verdict.reason);
      const had = this.db
        .prepare("SELECT fallback FROM subscriptions WHERE line = ? AND seat = ? AND pattern = ?")
        .get(p.line, p.seat, p.subject) as { fallback: number } | undefined;
      if (had !== undefined && (had.fallback === 1) === fallback) return;
      this.db
        .prepare(
          `INSERT INTO subscriptions (line, seat, pattern, fallback, created) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (line, seat, pattern) DO UPDATE SET fallback = excluded.fallback`,
        )
        .run(p.line, p.seat, p.subject, fallback ? 1 : 0, this.ts());
      version = this.bump(p.line);
    });
    if (version !== null) this.changed(p.line, version, []);
    return { seat: p.seat, subject: p.subject, fallback, static: false };
  }

  /** `sub.remove`: the seat (the caller device's) no longer subscribes; none to remove is fine. */
  subRemove(c: Caller, p: { line: string; seat: string; subject: string }): null {
    if (typeof p.subject !== "string")
      throw new ControlError("bad_request", "subject must be a string");
    let version: number | null = null;
    this.tx(() => {
      this.joinedRules(c, p.line);
      this.ownSeat(c, p.line, p.seat);
      const gone = this.db
        .prepare("DELETE FROM subscriptions WHERE line = ? AND seat = ? AND pattern = ?")
        .run(p.line, p.seat, p.subject);
      if (Number(gone.changes) > 0) version = this.bump(p.line);
    });
    if (version !== null) this.changed(p.line, version, []);
    return null;
  }

  // ---- sync.pull (5.10) ----

  /**
   * `sync.pull`: a full snapshot of each line (`lines`, or all the device takes part in), with
   * what this user sees of it: the rules, and of names and subscriptions only those of the
   * user's own devices (6.2: another user's are shown only when the owner opens them, not in
   * step 3). Paged under the frame limit; `next` fixes the versions, and a version that changes
   * between pages is snapshot_changed (the device pulls again from the start).
   */
  syncPull(
    c: Caller,
    p: { lines?: string[]; next?: string } = {},
  ): { snapshots: SnapshotPart[]; next?: string } {
    // One read transaction: the versions checked are the ones the page is read at.
    return this.read(() => this.pullNow(c, p));
  }

  private pullNow(
    c: Caller,
    p: { lines?: string[]; next?: string },
  ): { snapshots: SnapshotPart[]; next?: string } {
    let cursor: PullCursor;
    if (p.next !== undefined) {
      cursor = decodeCursor(p.next);
      for (const [line, version] of cursor.lines) {
        this.joinedRules(c, line);
        if (this.versionOf(line) !== version) {
          throw new ControlError("snapshot_changed", `${line} changed while it was paged`);
        }
      }
    } else {
      const lines = p.lines === undefined ? this.linesOf(c.device) : [...new Set(p.lines)];
      for (const line of lines) this.joinedRules(c, line);
      cursor = { lines: lines.map((l) => [l, this.versionOf(l)]), at: [0, 0] };
    }
    const budget = this.frameLimit - PAGE_OVERHEAD;
    const out: SnapshotPart[] = [];
    let size = 2;
    let [li, item] = cursor.at;
    for (; li < cursor.lines.length; li++, item = 0) {
      const [line] = cursor.lines[li] as [string, number];
      const full = this.visibleSnapshot(c, line);
      const items: ({ names: NameRecord } | { subscriptions: SubscriptionRecord })[] = [
        ...full.names.map((n) => ({ names: n })),
        ...full.subscriptions.map((s) => ({ subscriptions: s })),
      ];
      const part: SnapshotPart = {
        line,
        version: full.version,
        retention_days: full.retention_days,
        ...(item === 0 ? { rules: full.rulesDoc } : {}),
        names: [],
        subscriptions: [],
      };
      size += byteSize(part) + 1;
      // Not even the part's head fits after what is in this page: the next page starts here.
      if (size > budget && out.length > 0) {
        return { snapshots: out, next: encodeCursor({ lines: cursor.lines, at: [li, item] }) };
      }
      out.push(part);
      for (; item < items.length; item++) {
        const it = items[item] as { names: NameRecord } | { subscriptions: SubscriptionRecord };
        const add = byteSize("names" in it ? it.names : it.subscriptions) + 1;
        if (size + add > budget) {
          return { snapshots: out, next: encodeCursor({ lines: cursor.lines, at: [li, item] }) };
        }
        size += add;
        if ("names" in it) part.names.push(it.names);
        else part.subscriptions.push(it.subscriptions);
      }
    }
    return { snapshots: out };
  }

  // ---- ControlView (decision 0009) ----

  snapshot(line: string): LineSnapshot | null {
    return this.read(() => this.snapshotNow(line));
  }

  /** The snapshot, read inside the caller's transaction. */
  private snapshotNow(line: string): LineSnapshot | null {
    const l = this.db
      .prepare("SELECT version, retention_days FROM lines WHERE name = ?")
      .get(line) as { version: number; retention_days: number } | undefined;
    if (l === undefined) return null;
    const names = (
      this.db
        .prepare("SELECT kind, name, device, holder FROM names WHERE line = ? ORDER BY name")
        .all(line) as { kind: NameKind; name: string; device: string; holder: number }[]
    ).map((r) => ({ kind: r.kind, name: r.name, device: r.device, holder: Number(r.holder) }));
    const subscriptions = (
      this.db
        .prepare(
          "SELECT seat, pattern, fallback FROM subscriptions WHERE line = ? ORDER BY seat, pattern",
        )
        .all(line) as { seat: string; pattern: string; fallback: number }[]
    ).map((r) => ({ seat: r.seat, subject: r.pattern, fallback: r.fallback === 1 }));
    return {
      line,
      version: Number(l.version),
      retention_days: Number(l.retention_days),
      ...this.rulesOf(line),
      names,
      subscriptions,
    };
  }

  devicesOf(line: string): string[] {
    return (
      this.db
        .prepare("SELECT device FROM device_lines WHERE line = ? ORDER BY device")
        .all(line) as { device: string }[]
    ).map((r) => r.device);
  }

  onChange(listener: (line: string, version: number) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  onReleased(listener: (line: string, names: string[]) => void): () => void {
    this.releaseListeners.add(listener);
    return () => this.releaseListeners.delete(listener);
  }

  // ---- helpers ----

  /** The lines the device takes part in. */
  linesOf(device: string): string[] {
    return (
      this.db
        .prepare("SELECT line FROM device_lines WHERE device = ? ORDER BY line")
        .all(device) as { line: string }[]
    ).map((r) => r.line);
  }

  /** The line's version now. */
  private versionOf(line: string): number {
    const r = this.db.prepare("SELECT version FROM lines WHERE name = ?").get(line) as
      | { version: number }
      | undefined;
    return r === undefined ? -1 : Number(r.version);
  }

  /**
   * The line as `c`'s user sees it (5.8, 6.2): the rules (as written), and of names and
   * subscriptions only those of this user's devices.
   */
  private visibleSnapshot(c: Caller, line: string): LineSnapshot & { rulesDoc: unknown } {
    const full = this.snapshotNow(line) as LineSnapshot;
    const mine = new Set(
      (
        this.db
          .prepare(
            "SELECT n.name FROM names n JOIN devices d ON d.id = n.device WHERE n.line = ? AND d.user = ?",
          )
          .all(line, c.user) as { name: string }[]
      ).map((r) => r.name),
    );
    return {
      ...full,
      names: full.names.filter((n) => mine.has(n.name)),
      subscriptions: full.subscriptions.filter((s) => mine.has(s.seat)),
      rulesDoc: JSON.parse(full.rules_text) as unknown,
    };
  }

  /** The seat must be the caller device's in the line: not_owner otherwise. */
  private ownSeat(c: Caller, line: string, seat: string): void {
    if (!isName(seat)) throw new ControlError("bad_request", "seat must be a name");
    const held = this.db
      .prepare("SELECT 1 FROM names WHERE line = ? AND name = ? AND kind = 'seat' AND device = ?")
      .get(line, seat, c.device);
    if (held === undefined)
      throw new ControlError("not_owner", `${seat} is not this device's seat`);
  }

  private device(id: string): { user: string; name: string; revoked: boolean } {
    const d = this.db.prepare("SELECT user, name, revoked_at FROM devices WHERE id = ?").get(id) as
      | { user: string; name: string; revoked_at: string | null }
      | undefined;
    if (d === undefined) throw new ControlError("not_found", `no device ${id}`);
    return { user: d.user, name: d.name, revoked: d.revoked_at !== null };
  }

  /** The line's rules, if the caller's device takes part in it (not_joined otherwise, 5.10). */
  private joinedRules(c: Caller, line: string): Rules {
    if (!isName(line)) throw new ControlError("bad_request", "line must be a name");
    const joined = this.db
      .prepare("SELECT 1 FROM device_lines WHERE device = ? AND line = ?")
      .get(c.device, line);
    // Not taking part, or no such line: the same answer (whether it exists is not told).
    if (joined === undefined) throw new ControlError("not_joined", `not taking part in ${line}`);
    return this.rulesOf(line).rules;
  }

  private rulesOf(line: string): { rules: Rules; rules_text: string } {
    const r = this.db.prepare("SELECT text FROM line_rules WHERE line = ?").get(line) as {
      text: string;
    };
    const v = validateRules(r.text, line, `${line}.json`);
    // Validated when adopted; a version of this code that reads them otherwise is a bug.
    if (v.rules === null)
      throw new ControlError("internal", `the rules of ${line} do not validate`);
    return { rules: v.rules, rules_text: r.text };
  }

  /** name_taken: the holding device is named only to the same user (5.0). */
  private taken(c: Caller, holding: string, name: string): ControlError {
    const d = this.device(holding);
    return d.user === c.user
      ? new ControlError("name_taken", `${name} belongs to the device ${d.name}`, {
          device: d.name,
        })
      : new ControlError("name_taken", `${name} is taken`);
  }

  /** Unregisters one name and its subscriptions (inside a transaction). */
  private release(line: string, name: string): void {
    this.db.prepare("DELETE FROM names WHERE line = ? AND name = ?").run(line, name);
    this.db.prepare("DELETE FROM subscriptions WHERE line = ? AND seat = ?").run(line, name);
  }

  /** Unregisters every name of `device` in `line` (inside a transaction); returns them. */
  private releaseNames(line: string, device: string): string[] {
    const names = (
      this.db
        .prepare("SELECT name FROM names WHERE line = ? AND device = ? ORDER BY name")
        .all(line, device) as { name: string }[]
    ).map((r) => r.name);
    for (const n of names) this.release(line, n);
    return names;
  }

  /** The line's version, one more (inside the transaction that changed the line). */
  private bump(line: string): number {
    const r = this.db
      .prepare("UPDATE lines SET version = version + 1 WHERE name = ? RETURNING version")
      .get(line) as { version: number };
    return Number(r.version);
  }

  /**
   * After a committed change: the relay and the line's devices are told. The change stands
   * whatever a listener or a delivery does, so each is on its own: one that throws is logged
   * and the rest are still told, and the caller is not failed for it.
   */
  private changed(line: string, version: number, released: string[]): void {
    if (released.length > 0) {
      for (const l of [...this.releaseListeners]) {
        this.guard(`a released listener (${line})`, () => l(line, released));
      }
    }
    for (const l of [...this.changeListeners]) {
      this.guard(`a change listener (${line})`, () => l(line, version));
    }
    for (const device of this.devicesOf(line)) {
      this.deliver(device, { event: "sync.changed", line, version });
    }
  }

  private deliver(device: string, event: DeviceEvent): void {
    this.guard(`${event.event} to ${device}`, () => this.toDevice(device, event));
  }

  private guard(what: string, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.log(`${what} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Reads in one transaction (or in the caller's), so the reads agree with each other. */
  private read<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.db.exec("BEGIN");
    try {
      return fn();
    } finally {
      this.db.exec("COMMIT");
    }
  }

  private tx(fn: () => void): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      fn();
      this.db.exec("COMMIT");
    } catch (err) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private ts(): string {
    return new Date(this.now()).toISOString();
  }
}

/**
 * The first key of a line's first rules beyond what 5.10 allows, as a JSON Pointer-like path,
 * or null. Only `version`, `names`, `limits`, and `seats` entries with `match`, `publish.deny`,
 * `subscribe.deny` and `limits` ($comment keys aside): everything that only tightens.
 */
function firstRulesBeyond(text: string): string | null {
  const doc = JSON.parse(text) as Record<string, unknown>;
  const keys = (o: object) => Object.keys(o).filter((k) => !k.startsWith("$comment"));
  for (const k of keys(doc)) if (!FIRST_RULES_TOP.has(k)) return `/${k}`;
  const seats = Array.isArray(doc["seats"]) ? (doc["seats"] as Record<string, unknown>[]) : [];
  for (const [i, seat] of seats.entries()) {
    for (const k of keys(seat)) {
      if (!FIRST_RULES_SEAT.has(k)) return `/seats/${i}/${k}`;
      if (k === "publish" || k === "subscribe") {
        for (const l of keys(seat[k] as object)) {
          if (!FIRST_RULES_LISTS.has(l)) return `/seats/${i}/${k}/${l}`;
        }
      }
    }
  }
  return null;
}

/** A value's size in a JSON frame, in bytes. */
function byteSize(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

function encodeCursor(c: PullCursor): string {
  return Buffer.from(JSON.stringify(c)).toString("base64url");
}

/** The `next` a device brought back: bad_request if it is not one this plane gave. */
function decodeCursor(next: unknown): PullCursor {
  try {
    if (typeof next !== "string") throw new Error();
    const c = JSON.parse(Buffer.from(next, "base64url").toString()) as PullCursor;
    const ok =
      Array.isArray(c.lines) &&
      c.lines.every(
        (l) => Array.isArray(l) && typeof l[0] === "string" && Number.isInteger(l[1]),
      ) &&
      Array.isArray(c.at) &&
      c.at.length === 2 &&
      c.at.every((n) => Number.isInteger(n) && n >= 0);
    if (!ok) throw new Error();
    return c;
  } catch {
    throw new ControlError("bad_request", "next is not one this cloud gave");
  }
}
