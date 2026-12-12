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

import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { type CloudFile, readCloudFile, writeCloudFile } from "../cloud/cloud-file.ts";
import type { StreamHandlers } from "../cloud/streams.ts";
import { replaceOwnFile } from "../files.ts";
import { prepareHome } from "../home.ts";
import {
  type AcceptRecord,
  HANDOVER_FILE,
  readAcceptRecord,
  writeAcceptRecord,
} from "../hub/lan/accept-record.ts";
import { listenProblem } from "../hub/lan/addresses.ts";
import { enableHub, hubDir, spawnHub } from "../hub/lan/control.ts";
import { chunkBytes, HANDED_OVER } from "../hub/lan/handover.ts";
import { initHub, type Listen, readHub, writeHubFile } from "../hub/lan/hub-data.ts";
import {
  type AddressCheck,
  checkMoved,
  type Moved,
  type MovedContent,
  movedAddressProblem,
} from "../hub/lan/moved.ts";
import { openLanStores } from "../hub/lan/start.ts";
import { operatorOnly } from "./cloud-proposals.ts";
import type { RequestContext, RequestHandler } from "./connections.ts";

/** The control channel to the old hub (CloudLink): requests, and streams opened on it. */
export interface HubPort {
  request(op: string, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  openStream(
    op: string,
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
  /** How the new hub's address is checked (moved.ts AddressCheck); in-process only (tests). */
  addressCheck?: AddressCheck;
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

function wipe(dir: string): void {
  for (const name of MADE) rmSync(join(dir, name), { force: true });
}

const failed = (message: string) => new ProtocolError("internal", message);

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
  const cloud = readCloudFile(o.home);
  if (cloud.kind !== "present" || cloud.file.mode !== "lan") {
    throw new ProtocolError("not_found", "this device has not joined a LAN hub");
  }
  const dir = prepareHome(hubDir(o.home), undefined, { socket: false }).path;
  let record = readAcceptRecord(dir);
  if (record !== null && record.proposal_id !== proposalId) {
    throw new ProtocolError(
      "not_allowed",
      `a hand-over (${record.proposal_id}) to this machine is under way here already`,
    );
  }
  if (record === null && readHub(dir) !== null) {
    throw new ProtocolError("not_allowed", "this machine is a hub already");
  }
  if (record === null) {
    if (listen.address === null || port === 0) {
      throw new ProtocolError(
        "bad_request",
        "the new hub needs an address other devices reach, and a port (not 0)",
      );
    }
    record = begin(dir, cloud.file, proposalId, listen, port);
  }
  if (record.stage === "initialized") {
    // Before the state is handed over: a port taken now would fail the new hub after it.
    const busy = await listenProblemNow(listen.address ?? "", record.port);
    if (busy !== null) {
      wipe(dir);
      throw new ProtocolError("bad_request", `${busy}: give another with --listen`);
    }
    // The transfer's stream is opened once: one that broke cannot be opened again (5.11). What
    // was made goes; the old hub unfreezes in its time.
    try {
      record = await transfer(o, dir, record);
    } catch (err) {
      wipe(dir);
      throw err;
    }
  }
  if (record.stage === "transferred" || record.stage === "committing") {
    record = await commit(o, dir, record);
  }
  if (record.stage === "committed") {
    return finish(o, dir, record, log);
  }
  const hub = readHub(dir);
  return {
    address: record.address,
    fingerprint: record.fingerprint,
    epoch: hub?.file.epoch ?? record.old_epoch + 1,
    pid: 0,
  };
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
  const done = new Promise<string>((resolve, reject) => {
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
        hash.update(chunkBytes(chunk));
        chunks.push(chunk);
      },
      onEnd: (reason) => reject(failed(`the transfer ended before it was done (${reason})`)),
    };
    o.hub
      .openStream(
        "hub.transfer",
        {
          proposal_id: r.proposal_id,
          address: r.address,
          fingerprint: r.fingerprint,
          certificate: hub.der.toString("base64url"),
        },
        handlers,
      )
      .catch(reject);
  });
  const digest = await done;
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
      wipe(dir);
    }
    throw err;
  }
  return committed(o, dir, sending, moved);
}

/** A hub.moved for this hand-over, checked and recorded (`committed`); throws if not ours. */
function committed(o: AcceptOptions, dir: string, r: AcceptRecord, moved: unknown): AcceptRecord {
  const network = readCloudFile(o.home);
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
  const r = readAcceptRecord(dir);
  if (r === null || r.fingerprint !== content.fingerprint || r.address !== content.address) {
    return null;
  }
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
  replaceOwnFile(dir, "moved.json", `${JSON.stringify(r.moved)}\n`);
  const cloud = readCloudFile(o.home);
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
  const started = await (o.spawn ?? ((home) => spawnHub(home)))(o.home);
  if (!started.ok) throw failed(`the new hub did not start: ${started.reason}`);
  writeCloudFile(o.home, {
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
export function listenProblemNow(address: string, port: number): Promise<string | null> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", (err) =>
      resolve(
        `${address} port ${port} cannot be listened on (${(err as NodeJS.ErrnoException).code ?? err.message})`,
      ),
    );
    server.listen(port, address, () => server.close(() => resolve(null)));
  });
}

/** A proposal id as the hub makes them. */
const PROPOSAL_ID = /^[A-Za-z0-9_-]{22}$/;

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
