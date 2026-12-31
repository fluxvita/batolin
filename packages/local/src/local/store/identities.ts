import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Capabilities } from "../../protocol/hello.ts";
import {
  type ProcessStart,
  type RecordedStart,
  readStart,
  sameStart,
  startText,
} from "../process-start.ts";

// Seats, instances, sources and credentials in the local store (migration 2).

/** Credentials look like `bt1.<id>.<secret>`: the id finds the record, the secret proves it. */
const CREDENTIAL_PREFIX = "bt1";

/**
 * Instance numbers are `<holder>.<local sequence>` (4.14 `from` as of !227, !234): the holder is
 * 1 on a line only here, the control plane's on a line on the cloud (Identities.holderOf).
 */
export function instanceName(seq: number, holder = 1): string {
  return `${holder}.${seq}`;
}

/** The local sequence of an instance number, by which the store has it (NaN for none). */
export function instanceSeqOf(name: string): number {
  return Number(name.split(".")[1]);
}

/**
 * A seat on a line on the cloud whose name this device does not hold there (not registered,
 * or not yet): no instance is made for it (4.14 `from` as of !234).
 */
export class NoHolder extends Error {
  constructor(line: string, name: string) {
    super(`${name} is not registered on line ${line}'s control plane for this device`);
  }
}

/** The host session recorded for an instance of a seat a session registered (4.14). */
export interface RecordedSession {
  host: string | null;
  sessionId: string | null;
  hostPid: number | null;
  /** The host process's start time, recorded with its pid. */
  hostStart: RecordedStart | null;
}

export interface InstanceRecord extends RecordedSession {
  seq: number;
  instance: string;
  capabilities: Capabilities;
  ended: string | null;
  /** Its account environment (4.14 "账号环境"); null when unknown. */
  hostEnv: Record<string, string> | null;
  /** The host's own id for its session (4.14 `host_id`); null when none was reported. */
  hostId: string | null;
  /**
   * What its adapter can push and confirm, as reported when the instance began (claim, started)
   * or its adapter's defaults (a session handed to the adapter): push comes back to this when
   * the adapter does (4.14).
   */
  reported: Pick<Capabilities, "push" | "confirms"> | null;
  /** On what ground its seat was judged to skip confirmation (4.11), or null. */
  skipsConfirmation: string | null;
  /** Its last turn ended with a host error (4.11, 4.16): the report's seq and the class. */
  hostError: { at: number; error: string } | null;
  /** When it began. */
  created: string;
  /** The holder its name carries, fixed when it was made (4.14 `from`). */
  holder: number;
  /**
   * The session name it was claimed by (4.2, a rename after a claim); null when it was not
   * claimed by its session's name (launched, registered, rebound, or claimed before this was
   * recorded), and then it never follows a rename.
   */
  claimedName: string | null;
  /**
   * How it became its seat, when it joined it or was given it, and its session's name then (null:
   * the host had given none); no rename moves it (4.2, 0057). Null: neither.
   */
  became: Became | null;
}

/** By an operator's seat rebind, or registered by the session itself (4.2). */
export interface Became {
  by: "rebound" | "registered";
  name: string | null;
}

/**
 * What a renewed instance has from the one before it, beside its session and capabilities.
 * host_start as it is written: an older batolin's (WallStart) is never written again otherwise.
 */
const KEPT_BY_RENEWAL =
  "host_start, host_env, host_id, reported_caps, skips_confirmation, host_error_at, host_error, claimed_name, became, became_name";

export interface SeatRecord {
  line: string;
  name: string;
  registeredBy: "operator" | "session" | "declared";
  /** The capabilities it was registered with (seat.register), or null if it never was. */
  registeredCaps: Capabilities | null;
  /** The current instance, if any. */
  instance: InstanceRecord | null;
}

/**
 * Where a launch stands (4.14): settled once started, failed, orphaned, or superseded (a later
 * launch of the seat was issued, or its credential was revoked, before it started; it can
 * never start).
 */
export type LaunchState = "pending" | "started" | "failed" | "orphaned" | "superseded";

/** Why a launch did not start: the adapter said so, the time ran out, or the adapter left. */
export type LaunchFailure = "failed" | "timeout" | "adapter_gone";

export interface LaunchRecord {
  id: string;
  line: string;
  seat: string;
  credentialId: string;
  resumeSession: string | null;
  state: LaunchState;
  instanceSeq: number | null;
}

/** What adapter.started reports (4.14), plus the host process's start time when known. */
export interface StartedReport {
  host: string;
  sessionId: string;
  /** Null for a per_batch host's conversation with no process now (4.14). */
  pid: number | null;
  /** The process's start time from the process table, recorded against pid reuse. */
  start?: ProcessStart | null;
  capabilities?: Capabilities;
}

export interface CredentialHolder {
  id: string;
  kind: "seat" | "source";
  line: string;
  name: string;
}

function sha256(text: string): Buffer {
  return createHash("sha256").update(text).digest();
}

/** Compared against when no record matches, so a miss takes as long as a mismatch. */
const DUMMY_HASH = sha256("no such credential");
/** The `reason` of the row that says a credential issued again was used: no launch of its own. */
const AGAIN = "issued_again";
/** Of a seat's credentials (its line, its name), those not revoked. */
const VALID = "kind = 'seat' AND line = ? AND name = ? AND revoked IS NULL";
/** Of credentials, but that of a launch that may still be bound: it goes with that launch. */
const SETTLED =
  "id NOT IN (SELECT credential_id FROM launches WHERE state IN ('pending', 'orphaned'))";

export class Identities {
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private rev = 0;
  /** Whether a host kind's instances are conversations run one batch per process (4.14). */
  perBatch: (host: string) => boolean = () => false;

  /**
   * Tells the store which host kinds declared `instances: per_batch` (4.14). Their instances are
   * the host's conversations, not its processes: no host pid or start time is ever recorded for
   * them, so a batch's process ending, or the next batch running under another pid, never tells
   * the instance apart (4.7). They are known by their session id alone, so one without a session
   * id is refused.
   *
   * The declarations it reads are the ones on record: the last of each host kind, kept across an
   * adapter going away and a restart of the local process until that host's adapter says hello
   * again (adapter-declarations.ts). An instance made meanwhile (seat.register, rebind) follows
   * the host's last declaration.
   */
  usePerBatch(perBatch: (host: string) => boolean): void {
    this.perBatch = perBatch;
  }

  /** The host process to record for a session of `host`: none for a per_batch host. */
  private hostProcess(
    host: string | null,
    hostPid: number | null,
    hostStart: RecordedStart | null,
  ): { hostPid: number | null; hostStart: string | null } {
    return host !== null && this.perBatch(host)
      ? { hostPid: null, hostStart: null }
      : { hostPid, hostStart: startText(hostStart) };
  }
  /** Settlement of launches pending in this process: held hellos wait on these. */
  private readonly waiters = new Map<
    string,
    { promise: Promise<LaunchState>; resolve: (s: LaunchState) => void }
  >();

  /**
   * Increases whenever registered seats change: a registration (a new instance), a credential
   * issued or revoked. The rules (SeatDirectory.revision) judge shelved rules again on a
   * change. Kept in memory: it only has to differ from the last value seen in this process.
   */
  get revision(): number {
    return this.rev;
  }

  /** The seats registered on `line`, by name. */
  seatsOf(line: string): string[] {
    return (
      this.db.prepare("SELECT name FROM seats WHERE line = ? ORDER BY name").all(line) as {
        name: string;
      }[]
    ).map((r) => r.name);
  }

  /** The lines with a registered source. */
  sourceLines(): string[] {
    return (
      this.db.prepare("SELECT DISTINCT line FROM sources ORDER BY line").all() as {
        line: string;
      }[]
    ).map((r) => r.line);
  }

  /** The lines with a registered seat. */
  seatLines(): string[] {
    return (
      this.db.prepare("SELECT DISTINCT line FROM seats ORDER BY line").all() as { line: string }[]
    ).map((r) => r.line);
  }

  /** The sources registered on `line`, by name. */
  sourcesOf(line: string): string[] {
    return (
      this.db.prepare("SELECT name FROM sources WHERE line = ? ORDER BY name").all(line) as {
        name: string;
      }[]
    ).map((r) => r.name);
  }

  /** SeatDirectory.isRegistered: a seat registered (4.1) that still exists. */
  isRegistered(line: string, name: string): boolean {
    return (
      this.db.prepare("SELECT 1 FROM seats WHERE line = ? AND name = ?").get(line, name) !==
      undefined
    );
  }

  /** SeatDirectory.lineHasSeats, for registered seats (declared ones come from the launcher). */
  lineHasSeats(line: string): boolean {
    return this.db.prepare("SELECT 1 FROM seats WHERE line = ? LIMIT 1").get(line) !== undefined;
  }

  constructor(db: DatabaseSync, now: () => number) {
    this.db = db;
    this.now = now;
  }

  /**
   * The holder a new instance of a seat carries in its name: the control plane's current one
   * for the name on a line on the cloud (5.10 name.register's), 1 otherwise. Set by the local
   * process; an instance keeps the holder it was made with.
   */
  holderOf: (line: string, name: string) => number | null = () => 1;

  private readonly listeners = new Set<(line: string, seat: string) => void>();

  /**
   * Called when a seat's instance or its capabilities change (the state object, 4.7). Returns
   * the function that removes it.
   */
  onSeatChange(listener: (line: string, seat: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private readonly sourceListeners = new Set<(line: string, source: string) => void>();

  /**
   * Called when a source is registered for the first time (its name new on the line, 4.14
   * status.follow following a whole line). Returns the function that removes it.
   */
  onSourceAdded(listener: (line: string, source: string) => void): () => void {
    this.sourceListeners.add(listener);
    return () => this.sourceListeners.delete(listener);
  }

  private readonly endedListeners = new Set<(seq: number) => void>();

  /** Called when an instance ends (endInstance), with its seq. Returns what removes it. */
  onInstanceEnded(listener: (seq: number) => void): () => void {
    this.endedListeners.add(listener);
    return () => this.endedListeners.delete(listener);
  }

  /**
   * A line's seats, sources and instances were taken away in the store (Store.clearLine): told as
   * for each seat removed and each instance of `live` ended.
   */
  lineCleared(line: string, seats: readonly string[], live: readonly number[]): void {
    this.rev++;
    for (const seat of seats) this.changed(line, seat);
    for (const seq of live) {
      for (const l of [...this.endedListeners]) {
        try {
          l(seq);
        } catch {
          // A listener's failure is its own.
        }
      }
    }
  }

  private changed(line: string, seat: string): void {
    for (const l of [...this.listeners]) {
      try {
        l(line, seat);
      } catch {
        // A listener's failure is its own.
      }
    }
  }

  private ts(): string {
    return new Date(this.now()).toISOString();
  }

  seat(line: string, name: string): SeatRecord | null {
    const row = this.db
      .prepare(
        "SELECT registered_by, registered_caps, instance_seq FROM seats WHERE line = ? AND name = ?",
      )
      .get(line, name) as
      | {
          registered_by: "operator" | "session" | "declared";
          registered_caps: string | null;
          instance_seq: number | null;
        }
      | undefined;
    if (row === undefined) return null;
    return {
      line,
      name,
      registeredBy: row.registered_by,
      registeredCaps:
        row.registered_caps === null ? null : (JSON.parse(row.registered_caps) as Capabilities),
      instance: row.instance_seq === null ? null : this.instance(row.instance_seq),
    };
  }

  instance(seq: number): InstanceRecord | null {
    const r = this.db.prepare("SELECT * FROM instances WHERE seq = ?").get(seq) as
      | Record<string, string | number | null>
      | undefined;
    if (r === undefined) return null;
    return {
      seq,
      instance: instanceName(seq, Number(r["holder"] ?? 1)),
      holder: Number(r["holder"] ?? 1),
      host: r["host"] as string | null,
      sessionId: r["session_id"] as string | null,
      hostPid: r["host_pid"] as number | null,
      hostStart: readStart(r["host_start"] as string | null),
      capabilities: JSON.parse(r["capabilities"] as string) as Capabilities,
      ended: r["ended"] as string | null,
      hostEnv:
        r["host_env"] === null || r["host_env"] === undefined
          ? null
          : (JSON.parse(r["host_env"] as string) as Record<string, string>),
      hostId: (r["host_id"] as string | null | undefined) ?? null,
      reported:
        r["reported_caps"] === null || r["reported_caps"] === undefined
          ? null
          : (JSON.parse(r["reported_caps"] as string) as Pick<Capabilities, "push" | "confirms">),
      skipsConfirmation: (r["skips_confirmation"] as string | null | undefined) ?? null,
      hostError:
        r["host_error_at"] === null || r["host_error_at"] === undefined
          ? null
          : { at: Number(r["host_error_at"]), error: String(r["host_error"]) },
      created: r["created"] as string,
      claimedName: (r["claimed_name"] as string | null | undefined) ?? null,
      became:
        r["became"] === "rebound" || r["became"] === "registered"
          ? { by: r["became"], name: (r["became_name"] as string | null | undefined) ?? null }
          : null,
    };
  }

  /** The seat an instance is (or was) of, or null without the instance. */
  instanceSeat(seq: number): { line: string; seat: string } | null {
    return (
      (this.db.prepare("SELECT line, seat FROM instances WHERE seq = ?").get(seq) as
        | { line: string; seat: string }
        | undefined) ?? null
    );
  }

  /** Records an instance's account environment and the host's own id for it (4.14). */
  setHost(seq: number, part: { hostEnv?: Record<string, string>; hostId?: string | null }): void {
    if (part.hostEnv !== undefined) {
      this.db
        .prepare("UPDATE instances SET host_env = ? WHERE seq = ?")
        .run(JSON.stringify(part.hostEnv), seq);
    }
    if (part.hostId !== undefined) {
      this.db.prepare("UPDATE instances SET host_id = ? WHERE seq = ?").run(part.hostId, seq);
    }
  }

  /** The session name the instance was claimed by (4.2), or null. */
  setClaimedName(seq: number, name: string | null): void {
    this.db.prepare("UPDATE instances SET claimed_name = ? WHERE seq = ?").run(name, seq);
  }

  /** How the instance became its seat (4.2), or null: by its session's name from now on. */
  setBecame(seq: number, became: Became | null): void {
    this.db
      .prepare("UPDATE instances SET became = ?, became_name = ? WHERE seq = ?")
      .run(became?.by ?? null, became?.name ?? null, seq);
  }

  /** What the instance's adapter reports it can push and confirm (4.14), part by part. */
  setReported(seq: number, part: Partial<Pick<Capabilities, "push" | "confirms">>): void {
    const current = this.instance(seq);
    if (current === null) return;
    const next = { ...(current.reported ?? { push: [], confirms: false }), ...part };
    this.db
      .prepare("UPDATE instances SET reported_caps = ? WHERE seq = ?")
      .run(JSON.stringify(next), seq);
  }

  /** Its last turn ended with a host error (4.16), or (null) that no longer holds. */
  setHostError(seq: number, value: { at: number; error: string } | null): void {
    this.db
      .prepare("UPDATE instances SET host_error_at = ?, host_error = ? WHERE seq = ?")
      .run(value?.at ?? null, value?.error ?? null, seq);
  }

  /** That judgement taken back. */
  clearSkipsConfirmation(seq: number): void {
    this.db.prepare("UPDATE instances SET skips_confirmation = NULL WHERE seq = ?").run(seq);
  }

  /** Its seat was judged to skip confirmation (4.11): kept with the instance, on `reason`. */
  setSkipsConfirmation(seq: number, reason: string): void {
    this.db
      .prepare(
        "UPDATE instances SET skips_confirmation = ? WHERE seq = ? AND skips_confirmation IS NULL",
      )
      .run(reason, seq);
  }

  /**
   * Forgets a registered seat (seat.unregister, 4.14): its live instance ended, its record
   * gone, so the name can be registered again. Its credentials are revoked by the caller first
   * (revokeSeatCredentials). False when there was no such seat.
   */
  removeSeat(line: string, name: string): boolean {
    // Its name and description are the seat's (0057): the next of that name says its own. One
    // declared and never started has no record, and may have them all the same.
    this.db.prepare("DELETE FROM seat_descriptions WHERE line = ? AND seat = ?").run(line, name);
    const seat = this.seat(line, name);
    if (seat === null) return false;
    if (seat.instance !== null && seat.instance.ended === null) this.endInstance(seat.instance.seq);
    this.db.prepare("DELETE FROM seats WHERE line = ? AND name = ?").run(line, name);
    this.rev++;
    this.changed(line, name);
    return true;
  }

  /** The seat stays, as registered by `by`: it is no longer declared (4.8). */
  setRegisteredBy(line: string, name: string, by: "operator" | "session"): void {
    this.db
      .prepare("UPDATE seats SET registered_by = ? WHERE line = ? AND name = ?")
      .run(by, line, name);
    this.rev++;
    this.changed(line, name);
  }

  /**
   * An instance exited (4.8, 4.14 adapter.exited): it is ended; the seat keeps its name and its
   * queue, and has no live instance until the next one.
   */
  endInstance(seq: number): void {
    const r = this.db
      .prepare(
        "UPDATE instances SET ended = ? WHERE seq = ? AND ended IS NULL RETURNING line, seat",
      )
      .get(this.ts(), seq) as { line: string; seat: string } | undefined;
    if (r === undefined) return;
    this.rev++;
    if (this.issuedAgain(r.line, r.seat)) {
      this.onRevoked(this.revokeAllBut(r.line, r.seat, null));
    }
    this.changed(r.line, r.seat);
    for (const l of [...this.endedListeners]) {
      try {
        l(seq);
      } catch {
        // A listener's failure is its own.
      }
    }
  }

  /** What the seat was registered with (seat.register, 4.14). */
  setRegisteredCaps(line: string, name: string, caps: Capabilities): void {
    this.db
      .prepare("UPDATE seats SET registered_caps = ? WHERE line = ? AND name = ?")
      .run(JSON.stringify(caps), line, name);
  }

  /**
   * Seats' current instances that are a session recorded by its process or its session id and
   * no adapter serves (no account environment): registered by a session, or rebound by pid
   * (4.14 seat.register, seat.rebind).
   */
  recordedInstances(): { line: string; seat: string; instance: InstanceRecord }[] {
    const rows = this.db
      .prepare(
        `SELECT i.seq, s.line, s.name FROM seats s JOIN instances i ON i.seq = s.instance_seq
         WHERE i.ended IS NULL AND i.host_env IS NULL
           AND (i.host_pid IS NOT NULL OR i.session_id IS NOT NULL)
         ORDER BY i.seq`,
      )
      .all() as { seq: number; line: string; name: string }[];
    return rows.map((r) => ({
      line: r.line,
      seat: r.name,
      instance: this.instance(r.seq) as InstanceRecord,
    }));
  }

  /**
   * A recorded session its host's adapter now lists becomes that adapter's (4.14): its host,
   * session id and process, push and confirms the adapter's defaults (also what push comes back
   * to), take kept; push stays off for a seat judged to skip confirmation (4.11: until the
   * instance changes, which this is not). One step; the credential and the queue are untouched.
   */
  handToAdapter(
    seq: number,
    to: {
      host: string;
      sessionId: string;
      hostPid: number | null;
      /** Its process's start time, when the process table has it. */
      hostStart: ProcessStart | null;
      defaults: Pick<Capabilities, "push" | "confirms">;
    },
  ): InstanceRecord | null {
    const current = this.instance(seq);
    if (current === null || current.ended !== null) return null;
    const recordedProcess = this.hostProcess(to.host, to.hostPid, to.hostStart);
    const caps: Capabilities = {
      push: current.skipsConfirmation !== null ? [] : to.defaults.push,
      take: current.capabilities.take,
      confirms: to.defaults.confirms,
    };
    const r = this.db
      .prepare(
        `UPDATE instances SET host = ?, session_id = ?, host_pid = ?, host_start = ?,
           capabilities = ?, reported_caps = ? WHERE seq = ? AND ended IS NULL RETURNING line, seat`,
      )
      .get(
        to.host,
        to.sessionId,
        recordedProcess.hostPid,
        recordedProcess.hostStart,
        JSON.stringify(caps),
        JSON.stringify(to.defaults),
        seq,
      ) as { line: string; seat: string } | undefined;
    if (r === undefined) return null;
    this.rev++;
    this.changed(r.line, r.seat);
    return this.instance(seq);
  }

  /**
   * Replaces part of an instance's capabilities (4.14: `push` belongs to the adapter, `take` to
   * the taker, each replaced whole). Returns the new capabilities, or null without the instance.
   */
  updateCapabilities(seq: number, part: Partial<Capabilities>): Capabilities | null {
    const current = this.instance(seq);
    if (current === null) return null;
    const next: Capabilities = { ...current.capabilities, ...part };
    this.db
      .prepare("UPDATE instances SET capabilities = ? WHERE seq = ?")
      .run(JSON.stringify(next), seq);
    const where = this.db.prepare("SELECT line, seat FROM instances WHERE seq = ?").get(seq) as {
      line: string;
      seat: string;
    };
    this.changed(where.line, where.seat);
    return next;
  }

  /** The instances of `host` that have not ended, with their seats (an adapter going away). */
  /** The live instance a host session is, of any host kind (4.2: one seat at a time), or null. */
  liveInstanceOfSession(
    sessionId: string,
  ): { line: string; seat: string; instance: InstanceRecord } | null {
    const r = this.db
      .prepare(
        "SELECT seq, line, seat FROM instances WHERE session_id = ? AND ended IS NULL ORDER BY seq LIMIT 1",
      )
      .get(sessionId) as { seq: number; line: string; seat: string } | undefined;
    if (r === undefined) return null;
    return { line: r.line, seat: r.seat, instance: this.instance(r.seq) as InstanceRecord };
  }

  liveInstancesOf(host: string): { line: string; seat: string; instance: InstanceRecord }[] {
    const rows = this.db
      .prepare(
        "SELECT seq, line, seat FROM instances WHERE host = ? AND ended IS NULL ORDER BY seq",
      )
      .all(host) as { seq: number; line: string; seat: string }[];
    return rows.map((r) => ({
      line: r.line,
      seat: r.seat,
      instance: this.instance(r.seq) as InstanceRecord,
    }));
  }

  /** The seats whose last instance was of `host` and has ended, with it. */
  endedSeatsOf(host: string): { line: string; seat: string; instance: InstanceRecord }[] {
    const rows = this.db
      .prepare(
        `SELECT line, name FROM seats s WHERE EXISTS
           (SELECT 1 FROM instances i WHERE i.line = s.line AND i.seat = s.name AND i.host = ?)`,
      )
      .all(host) as { line: string; name: string }[];
    return rows.flatMap(({ line, name }) => {
      const instance = this.seat(line, name)?.instance ?? null;
      const its = instance !== null && instance.ended !== null && instance.host === host;
      return its ? [{ line, seat: name, instance }] : [];
    });
  }

  /** Whether the instance was started by the launcher (a launch bound to it, 4.14). */
  launched(seq: number): boolean {
    return (
      this.db
        .prepare("SELECT 1 FROM launches WHERE instance_seq = ? AND state = 'started'")
        .get(seq) !== undefined
    );
  }

  /** Whether batolin started this session, for whatever seat it was or is. */
  startedSession(host: string, sessionId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 FROM launches l JOIN instances i ON i.seq = l.instance_seq
           WHERE i.host = ? AND i.session_id = ? AND l.state = 'started' LIMIT 1`,
      )
      .get(host, sessionId);
    return row !== undefined;
  }

  /**
   * The seat batolin started this session for, the last one if several; null: it did not, or that
   * seat was removed since.
   */
  startedAs(host: string, sessionId: string): { line: string; seat: string } | null {
    const row = this.db
      .prepare(
        `SELECT i.line, i.seat FROM launches l JOIN instances i ON i.seq = l.instance_seq
           JOIN seats s ON s.line = i.line AND s.name = i.seat
           WHERE i.host = ? AND i.session_id = ? AND l.state = 'started' ORDER BY i.seq DESC LIMIT 1`,
      )
      .get(host, sessionId) as { line: string; seat: string } | undefined;
    return row === undefined ? null : { line: row.line, seat: row.seat };
  }

  /** Records a session id an instance reports for itself (a harness, for resuming), if it has none. */
  reportSessionId(seq: number, sessionId: string): void {
    this.db
      .prepare("UPDATE instances SET session_id = ? WHERE seq = ? AND session_id IS NULL")
      .run(sessionId, seq);
  }

  /**
   * The seat's live instance ends and the same host session goes on as a new one, with the holder
   * its name has now (5.0): all that is known of the session is kept, its credentials too.
   */
  renewInstance(line: string, name: string): InstanceRecord {
    const seat = this.seat(line, name);
    const old = seat?.instance ?? null;
    if (seat === null || old === null || old.ended !== null) {
      throw new Error(`${name} on ${line} has no live instance to renew`);
    }
    return this.newInstance(line, name, seat.registeredBy, old.capabilities, old, old.seq);
  }

  /**
   * Creates the seat if it does not exist and gives it a new current instance (ending the
   * previous one): with `session` recorded for a seat a session registered.
   */
  newInstance(
    line: string,
    name: string,
    registeredBy: "operator" | "session" | "declared",
    capabilities: Capabilities,
    session: RecordedSession,
    renews: number | null = null,
  ): InstanceRecord {
    const ts = this.ts();
    // 4.14 as of !234: on a line on the cloud, no instance before the name is registered there.
    const holder = this.holderOf(line, name);
    if (holder === null) throw new NoHolder(line, name);
    const recordedProcess = this.hostProcess(session.host, session.hostPid, session.hostStart);
    // Known by neither a process nor an id, it could never be told apart or seen to end.
    if (session.host !== null && this.perBatch(session.host) && session.sessionId === null) {
      throw new Error(`an instance of ${session.host} needs its session id`);
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `INSERT INTO seats (line, name, registered_by, created) VALUES (?, ?, ?, ?)
           ON CONFLICT (line, name) DO NOTHING`,
        )
        .run(line, name, registeredBy, ts);
      this.db
        .prepare(
          `UPDATE instances SET ended = ? WHERE seq = (SELECT instance_seq FROM seats WHERE line = ? AND name = ?)
           AND ended IS NULL`,
        )
        .run(ts, line, name);
      const seq = Number(
        this.db
          .prepare(
            `INSERT INTO instances (line, seat, host, session_id, host_pid, host_start, capabilities, reported_caps, created, holder)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            line,
            name,
            session.host,
            session.sessionId,
            recordedProcess.hostPid,
            recordedProcess.hostStart,
            JSON.stringify(capabilities),
            JSON.stringify({ push: capabilities.push, confirms: capabilities.confirms }),
            ts,
            holder,
          ).lastInsertRowid,
      );
      this.db
        .prepare("UPDATE seats SET instance_seq = ?, registered_by = ? WHERE line = ? AND name = ?")
        .run(seq, registeredBy, line, name);
      if (renews !== null) {
        this.db
          .prepare(
            `UPDATE instances SET (${KEPT_BY_RENEWAL}) =
               (SELECT ${KEPT_BY_RENEWAL} FROM instances WHERE seq = ?) WHERE seq = ?`,
          )
          .run(renews, seq);
      }
      this.db.exec("COMMIT");
      this.rev++;
      this.changed(line, name);
      return this.instance(seq) as InstanceRecord;
    } catch (err) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /**
   * The seat whose current instance recorded this host session: by host pid and the start time
   * recorded with it (a reused pid does not match), or by (host, session id).
   */
  seatByRecordedPid(pid: number, start: ProcessStart | null): SeatRecord | null {
    const rows = this.db
      .prepare(
        `SELECT s.line, s.name, i.host_start FROM seats s JOIN instances i ON i.seq = s.instance_seq
         WHERE i.host_pid = ? AND i.ended IS NULL`,
      )
      .all(pid) as { line: string; name: string; host_start: string | null }[];
    // The same process only if it started when the recorded one did: a reused pid is not it.
    const row = rows.find((r) => sameStart(readStart(r.host_start), start));
    return row === undefined ? null : this.seat(row.line, row.name);
  }

  seatByRecordedSession(host: string, sessionId: string): SeatRecord | null {
    return this.seatOfInstance(
      this.db
        .prepare(
          `SELECT s.line, s.name FROM seats s JOIN instances i ON i.seq = s.instance_seq
           WHERE i.host = ? AND i.session_id = ? AND i.ended IS NULL`,
        )
        .get(host, sessionId),
    );
  }

  private seatOfInstance(row: unknown): SeatRecord | null {
    const r = row as { line: string; name: string } | undefined;
    return r === undefined ? null : this.seat(r.line, r.name);
  }

  sourceExists(line: string, name: string): boolean {
    return (
      this.db.prepare("SELECT 1 FROM sources WHERE line = ? AND name = ?").get(line, name) !==
      undefined
    );
  }

  /**
   * Issues a credential for a seat or a source and revokes the holder's earlier ones. Returns
   * the credential (to hand out once) and the ids revoked (whose connections must go).
   */
  issueCredential(
    kind: "seat" | "source",
    line: string,
    name: string,
  ): { credential: string; id: string; revoked: string[] } {
    this.db.exec("BEGIN IMMEDIATE");
    let issued: { credential: string; id: string; revoked: string[]; superseded: string[] };
    try {
      issued = this.issueCredentialIn(kind, line, name);
      this.db.exec("COMMIT");
    } catch (err) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
    this.afterIssue(issued.superseded);
    return { credential: issued.credential, id: issued.id, revoked: issued.revoked };
  }

  /**
   * Revokes a seat's credentials and supersedes the launches still waiting on them (`seat
   * rebind`: the seat is given to another session, which is identified by its process). Returns
   * the ids revoked (whose connections must go).
   */
  revokeSeatCredentials(line: string, name: string): string[] {
    const ts = this.ts();
    let revoked: string[] = [];
    const superseded: string[] = [];
    this.db.exec("BEGIN IMMEDIATE");
    try {
      revoked = (
        this.db
          .prepare(
            "SELECT id FROM credentials WHERE kind = 'seat' AND line = ? AND name = ? AND revoked IS NULL",
          )
          .all(line, name) as { id: string }[]
      ).map((r) => r.id);
      this.db
        .prepare(
          "UPDATE credentials SET revoked = ? WHERE kind = 'seat' AND line = ? AND name = ? AND revoked IS NULL",
        )
        .run(ts, line, name);
      for (const c of revoked) superseded.push(...this.supersede("credential_id = ?", [c], ts));
      this.db.exec("COMMIT");
    } catch (err) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
    this.afterIssue(superseded);
    return revoked;
  }

  /**
   * issueCredential inside the caller's transaction. Launches still waiting on a revoked
   * credential (pending or orphaned) are superseded: they can never start, so an adapter's late
   * started cannot bind them and their held hellos are refused (settled after the commit).
   */
  private issueCredentialIn(
    kind: "seat" | "source",
    line: string,
    name: string,
    revokeEarlier = true,
  ): { credential: string; id: string; revoked: string[]; superseded: string[] } {
    const ts = this.ts();
    const id = randomBytes(9).toString("base64url");
    const secret = randomBytes(32).toString("base64url");
    if (kind === "source") {
      const added = this.db
        .prepare(
          "INSERT INTO sources (line, name, created) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
        )
        .run(line, name, ts).changes;
      if (Number(added) > 0) {
        for (const l of [...this.sourceListeners]) {
          try {
            l(line, name);
          } catch {
            // A listener's failure is its own.
          }
        }
      }
    }
    const revoked = revokeEarlier
      ? (
          this.db
            .prepare(
              "SELECT id FROM credentials WHERE kind = ? AND line = ? AND name = ? AND revoked IS NULL",
            )
            .all(kind, line, name) as { id: string }[]
        ).map((r) => r.id)
      : [];
    if (revokeEarlier) {
      this.db
        .prepare(
          "UPDATE credentials SET revoked = ? WHERE kind = ? AND line = ? AND name = ? AND revoked IS NULL",
        )
        .run(ts, kind, line, name);
    }
    this.db
      .prepare(
        "INSERT INTO credentials (id, hash, kind, line, name, created) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(id, sha256(secret), kind, line, name, ts);
    const superseded: string[] = [];
    for (const c of revoked) superseded.push(...this.supersede("credential_id = ?", [c], ts));
    return { credential: `${CREDENTIAL_PREFIX}.${id}.${secret}`, id, revoked, superseded };
  }

  /** After a commit that issued or superseded: wakes the held hellos, marks the change. */
  private afterIssue(superseded: string[]): void {
    for (const l of superseded) this.settle(l, "superseded");
    this.rev++;
  }

  /** Marks the matching launches still pending or orphaned as superseded; returns their ids. */
  private supersede(where: string, args: string[], ts: string): string[] {
    const ids = (
      this.db
        .prepare(`SELECT id FROM launches WHERE ${where} AND state IN ('pending', 'orphaned')`)
        .all(...args) as { id: string }[]
    ).map((r) => r.id);
    for (const l of ids) {
      this.db
        .prepare(
          "UPDATE launches SET state = 'superseded', reason = 'superseded', settled = ? WHERE id = ?",
        )
        .run(ts, l);
      // A launch superseded never binds: the credential issued for it goes. A session a superseded
      // resume would have continued keeps the one it had (4.2 item 1).
      this.db
        .prepare(
          `UPDATE credentials SET revoked = ? WHERE revoked IS NULL AND id =
             (SELECT credential_id FROM launches WHERE id = ?)`,
        )
        .run(ts, l);
    }
    return ids;
  }

  /** Whether a valid credential of the seat's was issued again: one more is there, or was used. */
  private issuedAgain(line: string, seat: string): boolean {
    const r = this.db
      .prepare(
        `SELECT count(*) AS valid, count((SELECT 1 FROM launches
             WHERE credential_id = c.id AND reason = '${AGAIN}')) AS again
           FROM credentials c WHERE ${VALID} AND ${SETTLED}`,
      )
      .get(line, seat) as { valid: number; again: number };
    return r.valid > 1 || r.again > 0;
  }
  /** Told the ids of the credentials that go by themselves (not at a call that returns them). */
  onRevoked: (ids: string[]) => void = () => {};

  /**
   * One more credential for a seat whose instance goes on (4.11): its host's commands are known by
   * nothing else, and what was issued is kept nowhere. `ref` names it, and is no secret. The one
   * that a batch last went into the session with stays, as that batch may still run; any other
   * goes, so that two at most are valid.
   */
  issueCredentialAgain(line: string, seat: string): { credential: string; ref: string } {
    this.db.exec("BEGIN IMMEDIATE");
    let issued: { credential: string; id: string };
    let revoked: string[];
    try {
      revoked = this.revokeAllBut(line, seat, this.lastUsed(line, seat));
      issued = this.issueCredentialIn("seat", line, seat, false);
      this.db.exec("COMMIT");
    } catch (err) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
    this.rev++;
    if (revoked.length > 0) this.onRevoked(revoked);
    return { credential: issued.credential, ref: issued.id };
  }

  /**
   * A batch with the credential `ref` names went into the session, or (`done`) ended as it should:
   * then those issued before it go. One that is not the seat's, or valid no more, is nothing.
   */
  credentialUsed(line: string, seat: string, ref: string, done: boolean): void {
    if (
      this.db
        .prepare(`SELECT 1 FROM credentials WHERE id = ? AND ${VALID}`)
        .get(ref, line, seat) === undefined
    )
      return;
    if (this.db.prepare("SELECT 1 FROM launches WHERE credential_id = ?").get(ref) === undefined) {
      // Beside the launch its session was started by: a credential without one was never used.
      const now = this.ts();
      this.db
        .prepare(
          `INSERT INTO launches (id, line, seat, credential_id, state, reason, instance_seq, created, settled)
           SELECT ?, line, name, ?, 'started', '${AGAIN}', instance_seq, ?, ?
             FROM seats WHERE line = ? AND name = ?`,
        )
        .run(randomBytes(9).toString("base64url"), ref, now, now, line, seat);
    }
    if (!done) return;
    // Never one issued after it: a batch that ends late, its adapter come again meanwhile, would
    // take away what the next ones have.
    const revoked = this.revoke(
      line,
      seat,
      "rowid < (SELECT rowid FROM credentials WHERE id = ?)",
      ref,
    );
    if (revoked.length > 0) {
      this.rev++;
      this.onRevoked(revoked);
    }
  }

  /** The valid credential of a seat's that its launch, or a batch since, was last begun with. */
  private lastUsed(line: string, seat: string): string | null {
    const r = this.db
      .prepare(
        `SELECT credential_id AS id FROM launches WHERE state = 'started' AND credential_id IN
           (SELECT id FROM credentials WHERE ${VALID}) ORDER BY rowid DESC LIMIT 1`,
      )
      .get(line, seat) as { id: string } | undefined;
    return r?.id ?? null;
  }

  private revokeAllBut(line: string, seat: string, kept: string | null): string[] {
    return this.revoke(line, seat, "id IS NOT ?", kept);
  }

  private revoke(line: string, seat: string, which: string, id: string | null): string[] {
    const rows = this.db
      .prepare(
        `UPDATE credentials SET revoked = ? WHERE ${VALID} AND ${SETTLED} AND ${which} RETURNING id`,
      )
      .all(this.ts(), line, seat, id) as { id: string }[];
    return rows.map((r) => r.id);
  }

  /**
   * The holder of a valid (known, not revoked) credential, or null. Never says why not: an
   * unknown id, a wrong secret, a revoked credential and a malformed string all give null, and
   * the secret's hash is compared in constant time (a miss compares against a dummy).
   */
  verifyCredential(credential: string): CredentialHolder | null {
    const parts = credential.split(".");
    const [prefix, id, secret] = parts;
    const wellFormed =
      parts.length === 3 && prefix === CREDENTIAL_PREFIX && id !== "" && secret !== "";
    const row = wellFormed
      ? (this.db
          .prepare("SELECT hash, kind, line, name, revoked FROM credentials WHERE id = ?")
          .get(id as string) as
          | {
              hash: Uint8Array;
              kind: "seat" | "source";
              line: string;
              name: string;
              revoked: string | null;
            }
          | undefined)
      : undefined;
    const given = sha256(secret ?? "");
    const stored = row === undefined ? DUMMY_HASH : Buffer.from(row.hash);
    const same = timingSafeEqual(given, stored);
    if (!same || row === undefined || row.revoked !== null) return null;
    return { id: id as string, kind: row.kind, line: row.line, name: row.name };
  }

  /** Whether the credential with this id is still valid (not revoked). */
  credentialValid(id: string): boolean {
    const row = this.db.prepare("SELECT revoked FROM credentials WHERE id = ?").get(id) as
      | { revoked: string | null }
      | undefined;
    return row !== undefined && row.revoked === null;
  }

  // ---- launches (4.8, 4.14): the launcher issues, adapters report, held hellos wait ----

  /**
   * Prepares a launch of a declared seat and returns its handle and a new credential, to be put
   * in `start.env`. A fresh start (or a restart) revokes the seat's earlier credentials. A resume
   * (of the seat's current session) keeps them until the resumed run is bound (bindStarted):
   * its credential reaches that run through the session's settings file, which the host reads
   * again (4.2 item 1, 4.11), and a resume that does not happen revokes only its own. Until the
   * launch settles, a hello carrying its credential is held (4.14).
   */
  issueLaunchCredential(
    line: string,
    seat: string,
    resume: { sessionId: string } | null,
  ): { credential: string; launch: string; revoked: string[] } {
    const ts = this.ts();
    const launch = randomBytes(9).toString("base64url");
    let credential = "";
    let revoked: string[] = [];
    const superseded: string[] = [];
    // The seat, the credential (and the revocations) and the launch: all or nothing.
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `INSERT INTO seats (line, name, registered_by, created) VALUES (?, ?, 'declared', ?)
           ON CONFLICT (line, name) DO UPDATE SET registered_by = 'declared'`,
        )
        .run(line, seat, ts);
      if (resume !== null) {
        const current = this.seat(line, seat)?.instance;
        if (current?.sessionId !== resume.sessionId) {
          throw new Error(
            `cannot resume ${resume.sessionId}: it is not the current session of ${seat}`,
          );
        }
      }
      const issued = this.issueCredentialIn("seat", line, seat, resume === null);
      credential = issued.credential;
      const credentialId = issued.id;
      revoked = issued.revoked;
      superseded.push(...issued.superseded);
      // Only the latest launch of a seat may start (or be claimed later): earlier ones still
      // waiting are superseded.
      superseded.push(...this.supersede("line = ? AND seat = ?", [line, seat], ts));
      this.db
        .prepare(
          `INSERT INTO launches (id, line, seat, credential_id, resume_session, state, created)
           VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
        )
        .run(launch, line, seat, credentialId, resume?.sessionId ?? null, ts);
      this.db.exec("COMMIT");
    } catch (err) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
    let resolve: (s: LaunchState) => void = () => {};
    const promise = new Promise<LaunchState>((r) => {
      resolve = r;
    });
    this.waiters.set(launch, { promise, resolve });
    this.afterIssue(superseded);
    return { credential, launch, revoked };
  }

  launch(id: string): LaunchRecord | null {
    const r = this.db.prepare("SELECT * FROM launches WHERE id = ?").get(id) as
      | Record<string, string | number | null>
      | undefined;
    return r === undefined ? null : toLaunch(r);
  }

  /**
   * The launch that decides this credential, if any: its latest launch, except that a resume
   * that failed, was orphaned or was superseded does not count. The credential belongs to the
   * session (4.2), and a resume that did not happen leaves it as the launch before left it.
   */
  launchOfCredential(credentialId: string): LaunchRecord | null {
    const rows = this.db
      .prepare("SELECT * FROM launches WHERE credential_id = ? ORDER BY created DESC, rowid DESC")
      .all(credentialId) as Record<string, string | number | null>[];
    for (const r of rows) {
      const l = toLaunch(r);
      if (l.resumeSession !== null && l.state !== "pending" && l.state !== "started") continue;
      return l;
    }
    return null;
  }

  /** The seat's latest launch, or null: not a credential issued again, which is no launch. */
  latestLaunch(line: string, seat: string): LaunchRecord | null {
    const r = this.db
      .prepare(
        `SELECT * FROM launches WHERE line = ? AND seat = ? AND reason IS NOT '${AGAIN}'
           ORDER BY created DESC, rowid DESC LIMIT 1`,
      )
      .get(line, seat) as Record<string, string | number | null> | undefined;
    return r === undefined ? null : toLaunch(r);
  }

  /**
   * adapter.started: the launch's instance runs as this session. Creates the instance (with
   * the session id, pid and start time) and binds the credential to it; held hellos are then
   * answered. Reporting the same launch again with the same session returns the same instance;
   * with another session it is an error. A resume reported with another session id is an error
   * (the host made a copy, 4.2). Only the seat's latest launch, with its credential still
   * valid, can start: a late started for a launch that was superseded (a later launch, or the
   * credential revoked by a registration or a rebind) is an error and creates nothing.
   */
  bindStarted(launch: string, started: StartedReport): { instance: string } {
    const l = this.launch(launch);
    if (l === null) throw new Error(`no launch ${launch}`);
    if (l.state === "started") {
      const bound = this.instance(l.instanceSeq as number);
      if (bound?.sessionId !== started.sessionId) {
        throw new Error(
          `launch ${launch} started as ${bound?.sessionId}, not ${started.sessionId}`,
        );
      }
      return { instance: (bound as InstanceRecord).instance };
    }
    if (l.state === "failed") throw new Error(`launch ${launch} failed; it cannot start`);
    if (l.state === "superseded") throw new Error(`launch ${launch} was superseded`);
    if (!this.credentialValid(l.credentialId)) {
      throw new Error(`the credential of launch ${launch} was revoked`);
    }
    if (this.latestLaunch(l.line, l.seat)?.id !== l.id) {
      throw new Error(`launch ${launch} is not the latest launch of ${l.seat}`);
    }
    if (l.resumeSession !== null && l.resumeSession !== started.sessionId) {
      throw new Error(`launch ${launch} resumed ${l.resumeSession}, not ${started.sessionId}`);
    }
    const instance = this.newInstance(
      l.line,
      l.seat,
      "declared",
      started.capabilities ?? { push: [], take: [], confirms: false },
      {
        host: started.host,
        sessionId: started.sessionId,
        hostPid: started.pid,
        hostStart: started.start ?? null,
      },
    );
    this.db
      .prepare("UPDATE launches SET state = 'started', instance_seq = ?, settled = ? WHERE id = ?")
      .run(instance.seq, this.ts(), launch);
    if (l.resumeSession !== null) {
      // The resumed run is bound: the seat's earlier credentials go (4.2 item 1).
      this.db
        .prepare(
          `UPDATE credentials SET revoked = ?
           WHERE kind = 'seat' AND line = ? AND name = ? AND revoked IS NULL AND id <> ?`,
        )
        .run(this.ts(), l.line, l.seat, l.credentialId);
    }
    this.settle(launch, "started");
    return { instance: instance.instance };
  }

  /**
   * The launch did not start. `failed` (the adapter knows it did not) revokes the credential
   * issued for it; for a resume, the session keeps the credential it had.
   * `timeout` and `adapter_gone` leave the launch orphaned without revoking anything: the
   * instance may still have come up, and an adapter claiming it later binds this launch
   * (orphanedLaunch, 4.14). Held hellos are refused. Settling a settled launch does nothing.
   */
  failLaunch(launch: string, reason: LaunchFailure): void {
    const l = this.launch(launch);
    if (l === null || l.state !== "pending") return;
    const ts = this.ts();
    if (reason === "failed") {
      this.db
        .prepare("UPDATE credentials SET revoked = ? WHERE id = ? AND revoked IS NULL")
        .run(ts, l.credentialId);
      this.db
        .prepare("UPDATE launches SET state = 'failed', reason = ?, settled = ? WHERE id = ?")
        .run(reason, ts, launch);
      this.settle(launch, "failed");
    } else {
      this.db
        .prepare("UPDATE launches SET state = 'orphaned', reason = ?, settled = ? WHERE id = ?")
        .run(reason, ts, launch);
      this.settle(launch, "orphaned");
    }
    this.rev++;
  }

  /**
   * The orphaned launch an adapter claiming the seat binds: only the seat's latest launch,
   * when it is orphaned and its credential still valid. An older one never displaces what
   * started after it.
   */
  orphanedLaunch(line: string, seat: string): string | null {
    const l = this.latestLaunch(line, seat);
    if (l === null || l.state !== "orphaned" || !this.credentialValid(l.credentialId)) return null;
    return l.id;
  }

  /** Resolves when the launch settles (at once if it already has). */
  settled(launch: string): Promise<LaunchState> {
    const w = this.waiters.get(launch);
    if (w !== undefined) return w.promise;
    return Promise.resolve(this.launch(launch)?.state ?? "failed");
  }

  /**
   * Launches still pending in the store were left by an earlier local process: no adapter
   * will report them to this one. They become orphaned (an adapter may still claim them).
   */
  orphanLeftoverLaunches(): number {
    return Number(
      this.db
        .prepare(
          "UPDATE launches SET state = 'orphaned', reason = 'restart', settled = ? WHERE state = 'pending'",
        )
        .run(this.ts()).changes,
    );
  }

  private settle(launch: string, state: LaunchState): void {
    this.waiters.get(launch)?.resolve(state);
    this.waiters.delete(launch);
  }
}

function toLaunch(r: Record<string, string | number | null>): LaunchRecord {
  return {
    id: r["id"] as string,
    line: r["line"] as string,
    seat: r["seat"] as string,
    credentialId: r["credential_id"] as string,
    resumeSession: r["resume_session"] as string | null,
    state: r["state"] as LaunchState,
    instanceSeq: r["instance_seq"] as number | null,
  };
}
