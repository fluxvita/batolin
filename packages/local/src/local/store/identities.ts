import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Capabilities } from "../../protocol/hello.ts";
import { sameStart } from "../proctree.ts";

// Seats, instances, sources and credentials in the local store (migration 2).

/** Instance numbers are `<holder>.<local sequence>`; with only the local layer the holder is 1 (4.14). */
const HOLDER = "1";

/** Credentials look like `bt1.<id>.<secret>`: the id finds the record, the secret proves it. */
const CREDENTIAL_PREFIX = "bt1";

export function instanceName(seq: number): string {
  return `${HOLDER}.${seq}`;
}

/** The host session recorded for an instance of a seat a session registered (4.14). */
export interface RecordedSession {
  host: string | null;
  sessionId: string | null;
  hostPid: number | null;
  /** The host process's start time, recorded with its pid. */
  hostStart: string | null;
}

export interface InstanceRecord extends RecordedSession {
  seq: number;
  instance: string;
  capabilities: Capabilities;
  ended: string | null;
}

export interface SeatRecord {
  line: string;
  name: string;
  registeredBy: "operator" | "session";
  /** The current instance, if any. */
  instance: InstanceRecord | null;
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

export class Identities {
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private rev = 0;

  /**
   * Increases whenever registered seats change: a registration (a new instance), a credential
   * issued or revoked. The rules (B3b, SeatDirectory.revision) judge shelved rules again on a
   * change. Kept in memory: it only has to differ from the last value seen in this process.
   */
  get revision(): number {
    return this.rev;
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

  private ts(): string {
    return new Date(this.now()).toISOString();
  }

  seat(line: string, name: string): SeatRecord | null {
    const row = this.db
      .prepare("SELECT registered_by, instance_seq FROM seats WHERE line = ? AND name = ?")
      .get(line, name) as
      | { registered_by: "operator" | "session"; instance_seq: number | null }
      | undefined;
    if (row === undefined) return null;
    return {
      line,
      name,
      registeredBy: row.registered_by,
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
      instance: instanceName(seq),
      host: r["host"] as string | null,
      sessionId: r["session_id"] as string | null,
      hostPid: r["host_pid"] as number | null,
      hostStart: r["host_start"] as string | null,
      capabilities: JSON.parse(r["capabilities"] as string) as Capabilities,
      ended: r["ended"] as string | null,
    };
  }

  /**
   * Creates the seat if it does not exist and gives it a new current instance (ending the
   * previous one): with `session` recorded for a seat a session registered.
   */
  newInstance(
    line: string,
    name: string,
    registeredBy: "operator" | "session",
    capabilities: Capabilities,
    session: RecordedSession,
  ): InstanceRecord {
    const ts = this.ts();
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
            `INSERT INTO instances (line, seat, host, session_id, host_pid, host_start, capabilities, created)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            line,
            name,
            session.host,
            session.sessionId,
            session.hostPid,
            session.hostStart,
            JSON.stringify(capabilities),
            ts,
          ).lastInsertRowid,
      );
      this.db
        .prepare("UPDATE seats SET instance_seq = ?, registered_by = ? WHERE line = ? AND name = ?")
        .run(seq, registeredBy, line, name);
      this.db.exec("COMMIT");
      this.rev++;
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
  seatByRecordedPid(pid: number, start: string): SeatRecord | null {
    const rows = this.db
      .prepare(
        `SELECT s.line, s.name, i.host_start FROM seats s JOIN instances i ON i.seq = s.instance_seq
         WHERE i.host_pid = ? AND i.ended IS NULL`,
      )
      .all(pid) as { line: string; name: string; host_start: string | null }[];
    // The same process only if it started when the recorded one did: a reused pid is not it.
    const row = rows.find((r) => sameStart(r.host_start, start));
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
    const ts = this.ts();
    const id = randomBytes(9).toString("base64url");
    const secret = randomBytes(32).toString("base64url");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (kind === "source") {
        this.db
          .prepare(
            "INSERT INTO sources (line, name, created) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
          )
          .run(line, name, ts);
      }
      const revoked = (
        this.db
          .prepare(
            "SELECT id FROM credentials WHERE kind = ? AND line = ? AND name = ? AND revoked IS NULL",
          )
          .all(kind, line, name) as { id: string }[]
      ).map((r) => r.id);
      this.db
        .prepare(
          "UPDATE credentials SET revoked = ? WHERE kind = ? AND line = ? AND name = ? AND revoked IS NULL",
        )
        .run(ts, kind, line, name);
      this.db
        .prepare(
          "INSERT INTO credentials (id, hash, kind, line, name, created) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(id, sha256(secret), kind, line, name, ts);
      this.db.exec("COMMIT");
      this.rev++;
      return { credential: `${CREDENTIAL_PREFIX}.${id}.${secret}`, id, revoked };
    } catch (err) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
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
}
