// The target's half of a LAN hub's hand-over (5.11 "移交时交出状态", the local process's part of
// `batolin hub accept`): after the person on this device confirmed the hand-over second, the
// local process here
//
//   1. initializes the new hub's directory: a new certificate, the network id kept, nothing
//      listening, nothing advertised;
//   2. opens hub.transfer on its connection to the old hub (its certificate pinned), writes every
//      chunk into the new hub's databases and checks the digest;
//   3. sends hub.transfer.commit; checks the hub.moved it answers (the old certificate's
//      signature, the address and fingerprint it gave, the epoch one more);
//   4. only then: the new hub's files at the new epoch (and the administrator's identity moved to
//      this device's account when it is another's), its process started, listening; this
//      device's cloud.json pointed at it through 127.0.0.1 (5.11 "地址与监听").
//
// Where it stands is in `hub/handover.json` (the owner's only): `initialized`, `transferred`,
// `committing`, `committed`, `started`. Before the commit is sent, any failure removes what was
// made (the network is still the old hub's, and the old hub unfreezes in time). A commit sent
// with no answer stays `committing`: `hub accept` again sends the same commit (the old hub
// answers the same hub.moved, or transfer_failed if it unfroze), or takes the hub.moved the old
// hub pushes (followMoved). From `committed`, `hub accept` again goes on with step 4. A hub
// whose handover.json is short of `committed` is not started (start.ts).
//
// One hand-over at a time per data directory: a second hub.accept while one runs (its command
// line interrupted, say, and run again) is refused with the stage the first is at, and touches
// nothing. Only a run removes what it made itself; a leftover `initialized` (a local process
// that ended mid-way) is begun again. A retired hub removes handover.json with its other files.
//
// Handed back to the machine it came from (5.11 "移回来"): the hub handed over from here, which
// still tells devices where the network went, is stopped and set aside before the new one is made;
// put back and started when the hand-over does not come about; and, once it is committed, signs
// the new hub's hub.moved and goes (hand-back.ts).

import { createHash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { type CloudFile, writeCloudFile } from "../cloud/cloud-file.ts";
import type { HubOp } from "../cloud/line-names.ts";
import { theRegistration } from "../cloud/registrations.ts";
import type { StreamHandlers } from "../cloud/streams.ts";
import { prepareHome } from "../home.ts";
import {
  type AcceptRecord,
  HANDOVER_FILE,
  nextStep,
  readAcceptRecord,
  writeAcceptRecord,
} from "../hub/lan/accept-record.ts";
import { listenProblem } from "../hub/lan/addresses.ts";
import { enableHub, hubDir, hubEnabled, runningHubAt, spawnHub } from "../hub/lan/control.ts";
import { handedOverHub, isSetAside, setAside, settle } from "../hub/lan/hand-back.ts";
import { chunkBytes, HANDED_OVER, TRANSFER_MS } from "../hub/lan/handover.ts";
import { initHub, type Listen, readHub, readHubFile, writeHubFile } from "../hub/lan/hub-data.ts";
import {
  hubSchema,
  mismatch,
  mismatchError,
  parseHubSchema,
  reportedVersion,
} from "../hub/lan/hub-schema.ts";
import { keepMoved, readKeptMoved } from "../hub/lan/kept-moved.ts";
import {
  type AddressCheck,
  checkMoved,
  type Moved,
  type MovedContent,
  movedAddressProblem,
} from "../hub/lan/moved.ts";
import { openLanStores } from "../hub/lan/start.ts";
import { VERSION } from "../version.ts";
import { operatorOnly } from "./cloud-proposals.ts";
import type { RequestContext, RequestHandler } from "./connections.ts";

/** The control channel to the old hub (CloudLink): requests, and streams opened on it. */
export interface HubPort {
  request(op: HubOp, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** The hub's `hub` in its last hello reply (0040): null before one, undefined if it had none. */
  hubOfHello?(): unknown;
  openStream(
    op: HubOp,
    params: Record<string, unknown>,
    handlers: StreamHandlers,
  ): Promise<{ close(): void }>;
}

export interface AcceptOptions {
  /** The checked data directory. */
  home: string;
  hub: HubPort;
  /** Starts the new hub's process (control.ts spawnHub by default). */
  spawn?: (home: string) => Promise<{ ok: true; pid: number } | { ok: false; reason: string }>;
  /**
   * The new hub's process running now and the epoch it runs at (control.ts runningHubAt by
   * default; tests).
   */
  running?: (dir: string) => Promise<{ pid: number; epoch: number | null } | null>;
  /** Stops and sets aside the hub handed over from here (hand-back.ts by default; tests). */
  setAside?: (home: string) => Promise<void>;
  /** How the new hub's address is checked (moved.ts AddressCheck); in-process only (tests). */
  addressCheck?: AddressCheck;
  /** Tests only: how long the transfer may take (TRANSFER_MS) and bring (TRANSFER_MAX_BYTES). */
  transferMs?: number;
  transferMaxBytes?: number;
  now?: () => number;
  log?: (line: string) => void;
}

/** What a hand-over makes in the hub's directory, removed when it fails before its commit. */
const MADE = [
  "hub.json",
  "cert.pem",
  "key.pem",
  HANDOVER_FILE,
  "control.db",
  "control.db-wal",
  "control.db-shm",
  "relay.db",
  "relay.db-wal",
  "relay.db-shm",
];

/**
 * What a hand-over made, removed. Interrupted half-way, what is left must not be gone on with:
 * handover.json is first rewritten `initialized` (a hand-over begun again from nothing, never a
 * commit sent for a hub whose files are gone) and removed last.
 */
function wipe(dir: string): void {
  const r = readAcceptRecord(dir);
  if (r !== null && r.stage !== "initialized")
    writeAcceptRecord(dir, { ...r, stage: "initialized" });
  for (const name of MADE) {
    if (name !== HANDOVER_FILE) rmSync(join(dir, name), { force: true });
  }
  rmSync(join(dir, HANDOVER_FILE), { force: true });
}

/** Whether the new hub's files a commit hands the network to are all there. */
function madeWhole(dir: string): boolean {
  return (
    readHub(dir) !== null &&
    ["key.pem", "cert.pem", "control.db"].every((f) => existsSync(join(dir, f)))
  );
}

/**
 * The most a transfer may bring (its chunks' JCS bytes together). A LAN hub's state is far
 * smaller; more is refused before it is written, and the stream closed.
 */
export const TRANSFER_MAX_BYTES = 256 * 1024 * 1024;

/** Hand-overs under way in this process, by the hub's directory: one at a time. */
const underWay = new Set<string>();

/** Where a hand-over to this machine stands, for a person: its proposal and stage. */
export interface UnderWay {
  proposal_id: string;
  stage: AcceptRecord["stage"];
}

/**
 * What hub.accept would go on from, checked and nothing done: the hand-over under way here
 * (its record), or null when one may begin. Throws not_allowed when this machine is a hub
 * already, when a hub.accept runs now, or when another proposal's hand-over is under way.
 * A record `started` whose hub is gone (handed over again and retired) is removed first.
 */
export function acceptCheck(home: string, proposalId?: string): UnderWay | null {
  const dir = prepareHome(hubDir(home), undefined, { socket: false }).path;
  let record = readAcceptRecord(dir);
  if (record?.stage === "started" && readHub(dir) === null) {
    rmSync(join(dir, HANDOVER_FILE), { force: true });
    record = null;
  }
  // The network handed over from here and coming back: that hub is set aside, its own record of
  // how it came here with it.
  if (!underWay.has(dir) && comesBack(home, dir, record)) return null;
  if (underWay.has(dir)) {
    throw new ProtocolError(
      "not_allowed",
      `a hand-over to this machine is under way in the local process now (${record?.stage ?? "beginning"}): batolin hub status shows where it stands`,
    );
  }
  if (record === null) {
    if (readHub(dir) !== null) {
      throw new ProtocolError("not_allowed", "this machine is a hub already");
    }
    return null;
  }
  if (record.stage === "started") {
    throw new ProtocolError(
      "not_allowed",
      `this machine is the hub already (hand-over ${record.proposal_id} done)`,
    );
  }
  if (proposalId !== undefined && record.proposal_id !== proposalId) {
    throw new ProtocolError(
      "not_allowed",
      `a hand-over (${record.proposal_id}, ${record.stage}) to this machine is under way here already: ${nextStep(record.stage)}`,
    );
  }
  return { proposal_id: record.proposal_id, stage: record.stage };
}

/**
 * Whether the hub in `dir` is one handed over from here, of the network this device is in: it may
 * come back (5.11 "移回来"). Of another network: not_allowed, saying which.
 */
function comesBack(home: string, dir: string, record: AcceptRecord | null): boolean {
  if (record !== null && record.stage !== "started") return false;
  const hub = readHub(dir);
  if (hub === null) return false;
  const cloud = theRegistration(home).cloud;
  const network = cloud.kind === "present" ? cloud.file.network_id : undefined;
  if (network !== undefined && hub.file.network_id !== network) {
    throw new ProtocolError(
      "not_allowed",
      `this machine keeps a hub of another network (${hub.file.network_id}): remove it first with batolin hub remove`,
    );
  }
  return handedOverHub(dir) !== null;
}

/** How often a hub set aside is looked at while the local process runs (initial value). */
const SETTLE_MS = 3600_000;

/**
 * Goes on with a hand-over back to this machine (hand-back.ts settle) now, and every `everyMs`: a
 * hub set aside does not outlive its exp because this process runs on. Not while a hub.accept runs
 * here: it does so itself. `back`: that hub is in its place again, to be started. Until the
 * function returned is called.
 */
export function keepSettled(
  home: string,
  o: { log: (line: string) => void; back: () => void; everyMs?: number; now?: () => number },
): () => void {
  const look = () => {
    if (underWay.has(hubDir(home))) return;
    try {
      if (settle(home, o.log, o.now?.()) === "put_back") o.back();
    } catch (err) {
      o.log(`hub: the hub handed over from here not settled: ${String(err)}`);
    }
  };
  look();
  const timer = setInterval(look, o.everyMs ?? SETTLE_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/** What a hand-over made, removed; the hub set aside for it, put back and started (5.11). */
async function undo(
  o: Pick<AcceptOptions, "home" | "spawn" | "log" | "now">,
  dir: string,
): Promise<void> {
  wipe(dir);
  const log = o.log ?? (() => {});
  if (settle(o.home, log, o.now?.()) !== "put_back" || !hubEnabled(dir)) return;
  const r = await (o.spawn ?? ((home) => spawnHub(home)))(o.home);
  if (!r.ok) log(`hub: the hub handed over from here did not start again: ${r.reason}`);
}

const failed = (message: string) => new ProtocolError("internal", message);

/** What batolin hub accept --abandon removed: the hand-over's proposal and the stage it was at. */
export interface Abandoned {
  proposal_id: string;
  stage: AcceptRecord["stage"];
}

/**
 * Gives up the hand-over to this machine (5.11 "放弃接手"; `proposalId` when given must be its
 * own), removing what it made, only: before the commit was sent; or, the commit sent with no
 * answer, when the old hub says the hand-over failed (transfer_failed: it unfroze), read only
 * (proposal.show: the commit is never sent again, which would complete it), or when the old hub
 * cannot be reached and the person said it is gone (`oldHubGone`). Otherwise not_allowed and
 * nothing touched; offline when the old hub cannot be reached and the person has not said so.
 */
export async function abandonHandover(
  o: { home: string; hub: HubPort | null } & Pick<AcceptOptions, "spawn" | "log" | "now">,
  proposalId: string | undefined,
  oldHubGone: boolean,
): Promise<Abandoned> {
  const dir = prepareHome(hubDir(o.home), undefined, { socket: false }).path;
  if (underWay.has(dir)) {
    throw new ProtocolError(
      "not_allowed",
      "a hand-over to this machine is under way in the local process now: batolin hub status shows where it stands",
    );
  }
  const r = readAcceptRecord(dir);
  if (
    r === null ||
    r.stage === "started" ||
    (proposalId !== undefined && r.proposal_id !== proposalId)
  ) {
    throw new ProtocolError("not_found", "no hand-over to this machine to give up");
  }
  const done = async (): Promise<Abandoned> => {
    await undo(o, dir);
    return { proposal_id: r.proposal_id, stage: r.stage };
  };
  if (r.stage === "initialized" || r.stage === "transferred") return done();
  if (r.stage === "committed") {
    throw new ProtocolError(
      "not_allowed",
      `the hand-over cannot be given up: ${nextStep(r.stage)}`,
    );
  }
  // Committing: the old hub asked, read only.
  underWay.add(dir);
  try {
    let shown: Record<string, unknown>;
    try {
      if (o.hub === null) throw new ProtocolError("offline", "no link to a LAN hub here");
      shown = result(
        await o.hub.request("proposal.show", { proposal_id: r.proposal_id }),
        "proposal.show",
      );
    } catch (err) {
      if (!(err instanceof ProtocolError && err.code === "offline")) throw err;
      // The old hub pushed its hub.moved meanwhile (followMoved): the network is this machine's.
      const now = readAcceptRecord(dir);
      if (now?.proposal_id !== r.proposal_id || now.stage !== "committing") {
        throw new ProtocolError(
          "not_allowed",
          `the hand-over cannot be given up: ${nextStep(now?.stage ?? "started")}`,
        );
      }
      if (!oldHubGone) {
        throw new ProtocolError(
          "offline",
          "the old hub cannot be reached: give the hand-over up only if it is gone and the hand-over did not complete",
        );
      }
      return done();
    }
    // The old hub's answer is for this hand-over, or nothing is taken from it.
    if (shown["proposal_id"] !== r.proposal_id || shown["kind"] !== "hub.handover") {
      throw failed("the old hub showed another proposal than this hand-over's: nothing removed");
    }
    if (shown["state"] === "failed" && shown["reason"] === "transfer_failed") return done();
    throw new ProtocolError(
      "not_allowed",
      "the old hub is still waiting for this commit (up to 10 minutes from when both confirmed): give it up once it has unfrozen, or finish it with batolin hub accept",
    );
  } finally {
    underWay.delete(dir);
  }
}

/** The result of a request on the hub, or its error as a ProtocolError. */
function result(reply: Record<string, unknown>, op: string): Record<string, unknown> {
  if (reply["ok"] === true) return (reply["result"] ?? {}) as Record<string, unknown>;
  const error = (reply["error"] ?? {}) as { code?: unknown; message?: unknown };
  const code = typeof error.code === "string" ? error.code : "internal";
  const message = `the old hub refused ${op}: ${typeof error.message === "string" ? error.message : code}`;
  const known = ["transfer_failed", "not_allowed", "bad_request", "hub_moving"] as const;
  throw new ProtocolError(
    known.includes(code as (typeof known)[number]) ? (code as (typeof known)[number]) : "internal",
    message,
  );
}

/**
 * The target's half of hand-over `proposalId` to this machine, listening on `listen` at `port`
 * (an address, never 127.0.0.1 alone: other devices are to reach it). Resumes from handover.json
 * when it is this proposal's. The new hub's address, fingerprint and epoch.
 */
export async function acceptHandover(
  o: AcceptOptions,
  proposalId: string,
  listen: Listen,
  port: number,
): Promise<{ address: string; fingerprint: string; epoch: number; pid: number }> {
  const log = o.log ?? (() => {});
  const cloud = theRegistration(o.home).cloud;
  if (cloud.kind !== "present" || cloud.file.mode !== "lan") {
    throw new ProtocolError("not_found", "this device has not joined a LAN hub");
  }
  // Checked and taken in one step, before any await: two hub.accept never run together here.
  const under = acceptCheck(o.home, proposalId);
  const dir = prepareHome(hubDir(o.home), undefined, { socket: false }).path;
  underWay.add(dir);
  try {
    let record = under === null ? null : readAcceptRecord(dir);
    // Nothing under way, or one left `initialized` by a local process that ended: begun (again)
    // by this run, which alone may then remove what it made.
    if (record === null || record.stage === "initialized") {
      if (listen.address === null || port === 0) {
        throw new ProtocolError(
          "bad_request",
          "the new hub needs an address other devices reach, and a port (not 0)",
        );
      }
      // Handed back here: the hub handed over from here lets go of its port and of hub/.
      if (record === null && handedOverHub(dir) !== null) {
        try {
          await (o.setAside ?? setAside)(o.home);
        } catch (err) {
          throw new ProtocolError("internal", `${(err as Error).message}: nothing was handed over`);
        }
        prepareHome(dir, undefined, { socket: false });
      }
      // Before anything is made or handed over: a port taken now would fail the new hub after.
      const busy = await listenProblemNow(listen.address, port);
      if (busy !== null) {
        if (isSetAside(o.home)) await undo(o, dir);
        throw new ProtocolError("bad_request", `${busy}: give another with --listen`);
      }
      try {
        record = begin(dir, cloud.file, proposalId, listen, port);
      } catch (err) {
        await undo(o, dir);
        throw err;
      }
      // The transfer's stream is opened once: one that broke cannot be opened again (5.11).
      // What this run made goes; the old hub unfreezes in its time.
      try {
        record = await transfer(o, dir, record);
      } catch (err) {
        await undo(o, dir);
        throw err;
      }
    }
    if (record.stage === "transferred" || record.stage === "committing") {
      record = await commit(o, dir, record);
    }
    if (record.stage !== "committed") throw failed(`the hand-over is ${record.stage}`);
    return await finish(o, dir, record, log);
  } finally {
    underWay.delete(dir);
  }
}

/** Step 1: the new hub's directory, nothing listening; handover.json `initialized`. */
function begin(
  dir: string,
  file: CloudFile,
  proposalId: string,
  listen: Listen,
  port: number,
): AcceptRecord {
  wipe(dir);
  const hub = initHub(dir, { networkId: file.network_id as string, port, listen });
  const record: AcceptRecord = {
    v: 1,
    proposal_id: proposalId,
    stage: "initialized",
    address: originOf(listen.address as string, port),
    fingerprint: hub.file.certificate.fingerprint,
    port,
    old_certificate: file.certificate as string,
    old_epoch: file.epoch as number,
  };
  try {
    writeAcceptRecord(dir, record);
  } catch (err) {
    wipe(dir);
    throw err;
  }
  return record;
}

/**
 * Step 2: hub.transfer on the old hub's connection; every chunk kept in order, their digest
 * computed here and compared with the stream's; then written into the new hub's databases (one
 * transaction each). handover.json `transferred`, with the digest.
 */
async function transfer(o: AcceptOptions, dir: string, r: AcceptRecord): Promise<AcceptRecord> {
  const hub = readHub(dir);
  if (hub === null) throw failed("the new hub's files are gone");
  const chunks: { seq: number; table: string; rows: Record<string, unknown>[] }[] = [];
  const hash = createHash("sha256");
  let bytes = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let opened: Promise<{ close(): void }> | undefined;
  const done = new Promise<string>((resolve, reject) => {
    // The old hub unfreezes after TRANSFER_MS: a transfer not done by then never commits.
    timer = setTimeout(
      () => reject(failed("the transfer was not done in time")),
      o.transferMs ?? TRANSFER_MS,
    );
    const handlers: StreamHandlers = {
      onEvent: (f) => {
        if (f["event"] !== "hub.chunk") return;
        if (f["done"] === true) {
          resolve(typeof f["digest"] === "string" ? f["digest"] : "");
          return;
        }
        const chunk = {
          seq: f["seq"] as number,
          table: f["table"] as string,
          rows: f["rows"] as Record<string, unknown>[],
        };
        if (chunk.seq !== chunks.length + 1 || !Array.isArray(chunk.rows)) {
          reject(failed("the transfer's chunks are not in order"));
          return;
        }
        const body = chunkBytes(chunk);
        bytes += body.length;
        const most = o.transferMaxBytes ?? TRANSFER_MAX_BYTES;
        if (bytes > most) {
          reject(failed(`the transfer is larger than ${most} bytes`));
          return;
        }
        hash.update(body);
        chunks.push(chunk);
      },
      onEnd: (reason) => reject(failed(`the transfer ended before it was done (${reason})`)),
    };
    opened = o.hub.openStream(
      "hub.transfer",
      {
        proposal_id: r.proposal_id,
        address: r.address,
        fingerprint: r.fingerprint,
        certificate: hub.der.toString("base64url"),
      },
      handlers,
    );
    opened.catch(reject);
  });
  let digest: string;
  try {
    digest = await done;
  } catch (err) {
    // Refused here: the stream is closed, not left to run.
    opened?.then((s) => s.close()).catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (digest !== hash.digest("base64url")) throw failed("the transfer's digest is not its chunks'");
  const stores = openLanStores(dir);
  try {
    write(stores.control, stores.relay, chunks);
  } finally {
    stores.relay.close();
    stores.control.close();
  }
  const next: AcceptRecord = { ...r, stage: "transferred", digest };
  writeAcceptRecord(dir, next);
  return next;
}

/** The chunks into the new hub's databases, each in one transaction. */
function write(
  control: DatabaseSync,
  relay: DatabaseSync,
  chunks: { table: string; rows: Record<string, unknown>[] }[],
): void {
  const where = new Map(HANDED_OVER.map((h) => [h.table, h.db]));
  // The rows a table is handed over with (HANDED_OVER's where), checked here too: an old hub
  // giving others (another meta key, a pending proposal) is refused before anything is kept.
  const only = new Map(
    HANDED_OVER.flatMap((h) => (h.where === undefined ? [] : [[h.table, h.where] as const])),
  );
  for (const [db, name] of [
    [control, "control"],
    [relay, "relay"],
  ] as const) {
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const c of chunks) {
        if (!where.has(c.table)) throw failed(`a table not handed over: ${c.table}`);
        if (where.get(c.table) !== name) continue;
        for (const row of c.rows) {
          const cols = Object.keys(row);
          if (!cols.every((k) => /^[a-z_]+$/.test(k))) throw failed(`a column of ${c.table}`);
          const condition = only.get(c.table);
          if (
            condition !== undefined &&
            db
              .prepare(
                `SELECT 1 AS ok FROM (SELECT ${cols.map((k) => `? AS ${k}`).join(", ")}) WHERE ${condition}`,
              )
              .get(...cols.map((k) => row[k] as never)) === undefined
          ) {
            throw failed(`a row of ${c.table} not handed over (only ${condition})`);
          }
          db.prepare(
            `INSERT OR REPLACE INTO ${c.table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
          ).run(...cols.map((k) => row[k] as never));
        }
      }
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }
}

/**
 * Step 3: hub.transfer.commit; the hub.moved it answers checked against the old hub as pinned
 * when this began (its signature, this network, the epoch one more, the address and the
 * fingerprint this side gave). handover.json `committing` before it is sent (no answer: the same
 * commit again later), `committed` with the hub.moved once checked.
 */
async function commit(o: AcceptOptions, dir: string, r: AcceptRecord): Promise<AcceptRecord> {
  // The network is never handed to a hub whose files are not all there (a removal interrupted
  // by an older batolin, say): before the commit, what is left goes; once sent, it is kept.
  if (!madeWhole(dir)) {
    if (r.stage === "transferred") await undo(o, dir);
    throw failed(
      `the new hub's files are not all there (${r.stage}): nothing was sent; batolin hub status shows where it stands`,
    );
  }
  const sending: AcceptRecord = { ...r, stage: "committing" };
  writeAcceptRecord(dir, sending);
  let moved: unknown;
  try {
    const reply = await o.hub.request("hub.transfer.commit", {
      proposal_id: r.proposal_id,
      digest: r.digest,
    });
    moved = result(reply, "hub.transfer.commit")["moved"];
  } catch (err) {
    if (err instanceof ProtocolError && err.code === "transfer_failed") {
      // Unfrozen (or not ours): the network is the old hub's still; what was made goes.
      await undo(o, dir);
    }
    if (err instanceof ProtocolError && err.code === "offline") {
      // Whether the old hub took it is not known; asked again, it answers the same (5.11).
      throw new ProtocolError(
        "offline",
        `${err.message}. Run batolin hub accept again on this computer: it goes on from here and finishes the hand-over`,
        err.extra,
      );
    }
    throw err;
  }
  return committed(o, dir, sending, moved);
}

/** A hub.moved for this hand-over, checked and recorded (`committed`); throws if not ours. */
function committed(o: AcceptOptions, dir: string, r: AcceptRecord, moved: unknown): AcceptRecord {
  const network = theRegistration(o.home).cloud;
  const networkId = network.kind === "present" ? (network.file.network_id as string) : "";
  const now = Math.floor((o.now ?? Date.now)() / 1000);
  const c = checkMoved(
    moved,
    {
      certificate: Buffer.from(r.old_certificate, "base64url"),
      network_id: networkId,
      epoch: r.old_epoch,
    },
    now,
    o.addressCheck,
  );
  if (typeof c === "string") throw failed(`the old hub's hub.moved does not check: ${c}`);
  if (c.epoch !== r.old_epoch + 1 || c.address !== r.address || c.fingerprint !== r.fingerprint) {
    throw failed("the old hub's hub.moved is not for this new hub (address, fingerprint, epoch)");
  }
  const next: AcceptRecord = { ...r, stage: "committed", moved: moved as Moved };
  writeAcceptRecord(dir, next);
  return next;
}

/** The origin of `address` (an IP) at `port`: https://<IPv4>:<port> or https://[<IPv6>]:<port>. */
function originOf(address: string, port: number): string {
  return `https://${address.includes(":") ? `[${address}]` : address}:${port}`;
}

/**
 * A hub.moved pushed by the old hub for this machine's hand-over (followMoved, when a commit's
 * answer was lost): recorded as the commit's when handover.json is `committing` and it checks.
 * The origin this device then reaches the new hub at (127.0.0.1), or null when it is not ours.
 */
export function ownMoved(
  home: string,
  moved: unknown,
  content: MovedContent,
  addressCheck?: AddressCheck,
): string | null {
  const dir = hubDir(home);
  // The hub here with a new certificate (hub.rekey): its own device stays on 127.0.0.1.
  const kept = readKeptMoved(dir);
  if (kept !== null && kept.content === (moved as { content?: unknown } | null)?.content) {
    const port = readHubFile(dir)?.port;
    if (port !== undefined) return `https://127.0.0.1:${port}`;
  }
  const r = readAcceptRecord(dir);
  if (r === null || r.fingerprint !== content.fingerprint || r.address !== content.address) {
    return null;
  }
  // Before the commit was sent, no hub.moved for this new hub can be ours.
  if (!["committing", "committed", "started"].includes(r.stage)) return null;
  if (r.stage === "committing") {
    try {
      committed(
        { home, hub: undefined as never, ...(addressCheck === undefined ? {} : { addressCheck }) },
        dir,
        r,
        moved,
      );
    } catch {
      return null;
    }
  }
  return `https://127.0.0.1:${r.port}`;
}

/**
 * Step 4, after hub.moved: the new hub's files at the new epoch, the administrator's identity
 * moved to this device's account when it is another's (5.11), the enabled mark, its process
 * started; this device's cloud.json pointed at it through 127.0.0.1. handover.json `started`.
 */
async function finish(
  o: AcceptOptions,
  dir: string,
  r: AcceptRecord,
  log: (line: string) => void,
): Promise<{ address: string; fingerprint: string; epoch: number; pid: number }> {
  const hub = readHub(dir);
  if (hub === null || r.moved === undefined) throw failed("the new hub's files are gone");
  const content = JSON.parse(
    Buffer.from(r.moved.content, "base64url").toString("utf8"),
  ) as MovedContent;
  writeHubFile(dir, { ...hub.file, epoch: content.epoch });
  keepMoved(dir, r.moved);
  try {
    settle(o.home, log, o.now?.());
  } catch (err) {
    // The network is here all the same: gone on with when the local process next starts.
    log(`hub: the hub handed over from here is not removed yet: ${String(err)}`);
  }
  const { dir: place, cloud } = theRegistration(o.home);
  if (cloud.kind !== "present") throw failed("cloud.json is gone");
  const stores = openLanStores(dir);
  try {
    const me = stores.control
      .prepare("SELECT user FROM devices WHERE id = ?")
      .get(cloud.file.device_id) as { user: string } | undefined;
    if (me === undefined) throw failed("this device is not among the devices handed over");
    // The administrator's identity goes with the hub to the target's account (5.11).
    stores.control
      .prepare(
        "INSERT INTO meta (key, value) VALUES ('lan_admin', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      )
      .run(me.user);
  } finally {
    stores.relay.close();
    stores.control.close();
  }
  enableHub(dir);
  // Started by an earlier run already (its start timed out, then it came up): that one.
  const running = o.running ?? runningHubAt;
  // A hub running here is taken only if it runs at the hand-over's epoch: one started at the
  // old epoch (by hand, before this step) would sign its next hub.moved for an epoch every
  // device refuses.
  const atEpoch = (h: { pid: number; epoch: number | null }): number => {
    if (h.epoch !== content.epoch) {
      throw failed(
        `a hub runs here at epoch ${String(h.epoch)}, not the hand-over's ${content.epoch}: batolin hub stop, then batolin hub accept again`,
      );
    }
    return h.pid;
  };
  const up = await running(dir);
  let started =
    up !== null
      ? ({ ok: true, pid: atEpoch(up) } as const)
      : await (o.spawn ?? ((home) => spawnHub(home)))(o.home);
  if (!started.ok) {
    const late = await running(dir);
    if (late === null) throw failed(`the new hub did not start: ${started.reason}`);
    started = { ok: true, pid: atEpoch(late) };
  }
  writeCloudFile(place, {
    ...cloud.file,
    origin: `https://127.0.0.1:${r.port}`,
    certificate: content.certificate,
    fingerprint: content.fingerprint,
    epoch: content.epoch,
  });
  writeAcceptRecord(dir, { ...r, stage: "started" });
  log(`hand-over ${r.proposal_id}: this machine is the hub now (${r.address})`);
  return { address: r.address, fingerprint: r.fingerprint, epoch: content.epoch, pid: started.pid };
}

/**
 * Why the new hub could not listen on `address`:`port`, or null: bound once and let go (5.11:
 * the port is written into hub.moved, so it is never changed afterwards; found taken before the
 * hand-over freezes the old hub, or before its state is handed over).
 */
export async function listenProblemNow(address: string, port: number): Promise<string | null> {
  const why = await listenErrorNow(address, port);
  return why === null ? null : `${address} port ${port} cannot be listened on (${why})`;
}

/** The same, the system's code alone (EADDRINUSE), for who says it in the person's language. */
export function listenErrorNow(address: string, port: number): Promise<string | null> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", (err) => resolve((err as NodeJS.ErrnoException).code ?? err.message));
    server.listen(port, address, () => server.close(() => resolve(null)));
  });
}

/** A proposal id as the hub makes them. */
const PROPOSAL_ID = /^[A-Za-z0-9_-]{22}$/;

/**
 * Decision 0040, check 2: this device's hub storage version against the hub's (its hello reply),
 * before the second confirmation. Throws schema_mismatch, naming whose batolin to upgrade (the
 * hub's when it did not say); offline when there has been no reply to compare with yet.
 */
function sameHubSchema(home: string, hub: HubPort): void {
  // null: no reply yet; undefined: a reply without `hub` (a hub from before 0040).
  const said = hub.hubOfHello === undefined ? null : hub.hubOfHello();
  if (said === null) {
    throw new ProtocolError(
      "offline",
      "not connected to the hub yet: its hub storage version is not known (decision 0040)",
    );
  }
  const s = (typeof said === "object" ? said : {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  const cloud = theRegistration(home).cloud;
  const m = mismatch(
    {
      device_name: text(s["device_name"]),
      version: reportedVersion(s["version"]),
      hub_schema: parseHubSchema(s["hub_schema"]),
    },
    {
      device_name: cloud.kind === "present" ? cloud.file.device_name : null,
      version: VERSION,
      hub_schema: hubSchema(),
    },
  );
  if (m !== null) throw mismatchError(m);
}

/**
 * The local request `hub.accept {proposal_id, listen, port}` (operators only): the target's half
 * of a hand-over the person on this device has just confirmed (batolin hub accept). Without a
 * link to a LAN hub: not_found.
 */
export function hubAcceptHandlers(o: {
  home: string;
  hub: HubPort | null;
  addressCheck?: AddressCheck;
  log?: (line: string) => void;
}): [string, RequestHandler][] {
  const addressCheck = o.addressCheck ?? movedAddressProblem;
  return [
    [
      "hub.accept",
      async ({ caller, request }: RequestContext) => {
        operatorOnly(caller, "hub.accept");
        const f = request.frame;
        const id = f["proposal_id"];
        const port = f["port"];
        const listen = f["listen"] as Listen | undefined;
        if (f["abandon"] === true) {
          if (id !== undefined && (typeof id !== "string" || !PROPOSAL_ID.test(id))) {
            throw new ProtocolError("bad_request", "proposal_id");
          }
          return {
            abandoned: await abandonHandover(
              { home: o.home, hub: o.hub, ...(o.log === undefined ? {} : { log: o.log }) },
              id as string | undefined,
              f["old_hub_gone"] === true,
            ),
          };
        }
        if (f["check"] === true) {
          // Checked, nothing done (the command line, before it confirms anything).
          if (id !== undefined && (typeof id !== "string" || !PROPOSAL_ID.test(id))) {
            throw new ProtocolError("bad_request", "proposal_id");
          }
          const under = acceptCheck(o.home, id as string | undefined);
          // 0040: confirmed here only between equal hub storage versions, before anything
          // freezes; one under way was checked when it was confirmed.
          if (under === null && o.hub !== null) sameHubSchema(o.home, o.hub);
          return { under_way: under };
        }
        if (typeof id !== "string" || !PROPOSAL_ID.test(id)) {
          throw new ProtocolError("bad_request", "proposal_id");
        }
        if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
          throw new ProtocolError("bad_request", "port: 1 to 65535 (the address is given out)");
        }
        const address = listen?.address;
        // The address the old hub's hub.transfer and every device check it by (moved.ts).
        if (
          typeof address !== "string" ||
          listenProblem(address) !== null ||
          addressCheck(originOf(address, port)) !== null
        ) {
          throw new ProtocolError(
            "bad_request",
            "listen.address: one of this machine's addresses other devices reach",
          );
        }
        if (o.hub === null) throw new ProtocolError("not_found", "no link to a LAN hub here");
        const listened: Listen = {
          address,
          explicit: listen?.explicit === true,
          interface: typeof listen?.interface === "string" ? listen.interface : null,
          network: typeof listen?.network === "string" ? listen.network : null,
          gateway: typeof listen?.gateway === "string" ? listen.gateway : null,
        };
        return acceptHandover(
          {
            home: o.home,
            hub: o.hub,
            addressCheck,
            ...(o.log === undefined ? {} : { log: o.log }),
          },
          id,
          listened,
          port,
        );
      },
    ],
  ];
}
