// The LAN hub's process (5.11 "中枢进程", decision 0028): the core, put together with the LAN's
// own accounts and no web side. It listens with TLS and its own certificate on 127.0.0.1 and on
// its LAN address, at one port; devices get tokens (renewal; joining is a later step's) and
// connect over wss. Its files (hub.json, the certificate and key) are made by `batolin hub
// start` before this runs; this only reads them.

import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { sweepReplaceTemps } from "../../files.ts";
import { prepareHome } from "../../home.ts";
import { acquirePidLock, releasePidLock } from "../../local/lock.ts";
import { openDatabase } from "../../sqlite.ts";
import { ControlPlane } from "../control/plane.ts";
import { DeviceAuth } from "../device/auth.ts";
import { Notices } from "../device/notices.ts";
import { DeviceServer } from "../device/server.ts";
import { TokenEndpoint } from "../device/token-endpoint.ts";
import {
  ADDR_FILE,
  handle,
  holderAnswers,
  hostForUrl,
  LOCK_FILE,
  type Route,
  recordAddr,
  removeOwnAddr,
} from "../process.ts";
import { Proposals } from "../proposals/proposals.ts";
import { Relay } from "../relay/relay.ts";
import { CONTROL_MIGRATIONS, migrateChain, RELAY_MIGRATIONS } from "../storage.ts";
import { LAN_CHAIN, lanAdmission, lanProviders } from "./accounts.ts";
import { pemOf } from "./certificate.ts";
import { readHub } from "./hub-data.ts";

/** How often the sweeps run (expired tokens, proposals, notices, relay messages). */
export const LAN_SWEEP_MS = 10_000;

/** How often decisions made by another process are looked for, to tell their devices. */
export const LAN_ANNOUNCE_MS = 1_000;

/** The LAN hub cannot start: a refusal, with the reason. */
export class LanHubStartError extends Error {}

export interface LanHub {
  /** The data directory's real path. */
  dataDir: string;
  /** The port listened on (hub.json's, or the one picked for 0). */
  port: number;
  /** Every origin it answers on now: 127.0.0.1's first, then its LAN address's. */
  origins(): string[];
  control: DatabaseSync;
  relay: DatabaseSync;
  deviceAuth: DeviceAuth;
  controlPlane: ControlPlane;
  proposals: Proposals;
  notices: Notices;
  close(): Promise<void>;
}

export interface LanHubOptions {
  log?: (line: string) => void;
  /** The clock (tests). */
  now?: () => number;
  /** Tests only: how often the sweeps run (default LAN_SWEEP_MS). */
  sweepMs?: number;
  /** Tests only: how long a device may be gone before it is lost (default GRACE_MS, 5.5). */
  graceMs?: number;
}

/**
 * Opens the LAN hub's control.db (the core chain, then the LAN chain) and relay.db in `dir`.
 * Throws StoreError.
 */
export function openLanStores(dir: string): { control: DatabaseSync; relay: DatabaseSync } {
  const path = join(dir, "control.db");
  const control = openDatabase(path, { migrations: CONTROL_MIGRATIONS });
  let relay: DatabaseSync;
  try {
    migrateChain(control, path, LAN_CHAIN);
    relay = openDatabase(join(dir, "relay.db"), { migrations: RELAY_MIGRATIONS });
  } catch (err) {
    control.close();
    throw err;
  }
  return { control, relay };
}

/**
 * Starts the LAN hub whose files are in `dir`. Refuses (throws) when the directory fails its
 * check, another process holds its lock, the hub is not initialized or its files do not agree,
 * a database fails to open, or an address cannot be listened on. Nothing is left held after a
 * refusal.
 */
export async function startLanHub(dir: string, options: LanHubOptions = {}): Promise<LanHub> {
  const log = options.log ?? ((line: string) => process.stderr.write(`batolin hub: ${line}\n`));
  const now = options.now === undefined ? {} : { now: options.now };
  const checked = prepareHome(dir, undefined, { socket: false });
  const lockPath = join(checked.path, LOCK_FILE);
  // Nothing is written in the data directory before the lock is ours.
  const locked = await acquirePidLock({
    path: lockPath,
    answers: (pid) => holderAnswers(checked.path, pid),
  });
  if (!locked) throw new LanHubStartError(`another hub process holds ${lockPath}`);
  const cleanup: (() => void)[] = [() => releasePidLock(lockPath)];
  const undo = () => {
    for (const f of cleanup.reverse()) f();
  };
  let hub: ReturnType<typeof readHub>;
  let stores: { control: DatabaseSync; relay: DatabaseSync };
  try {
    sweepReplaceTemps(checked.path, ADDR_FILE);
    hub = readHub(checked.path);
    if (hub === null) {
      throw new LanHubStartError(`${checked.path} has no hub: batolin hub start initializes it`);
    }
    stores = openLanStores(checked.path);
  } catch (err) {
    undo();
    throw err;
  }
  const { control: db, relay: relayDb } = stores;
  cleanup.push(() => {
    relayDb.close();
    db.close();
  });
  const token = randomBytes(16).toString("hex");
  // 127.0.0.1 and the LAN address (none while it is gone, 5.11), at one port.
  const hosts = [
    "127.0.0.1",
    ...(hub.file.listen.address === null ? [] : [hub.file.listen.address]),
  ];
  let port = hub.file.port;
  const origins = () => hosts.map((h) => `https://${hostForUrl(h)}:${port}`);
  const deviceAuth = new DeviceAuth({
    origin: `https://127.0.0.1:${port}`,
    origins,
    db,
    admission: lanAdmission(db),
    ...now,
  });
  // Events to devices go through the connection layer, made below.
  let devices: DeviceServer | null = null;
  const admission = lanAdmission(db);
  const controlPlane = new ControlPlane({
    db,
    log,
    toDevice: (device, event) => devices?.deliver(device, event),
    providers: lanProviders,
    admits: (user) => admission.admits(user),
    ...now,
  });
  const notices = new Notices(db, options.now, log);
  // A LAN hub has several addresses: its proposals name the network (5.11).
  const proposals = new Proposals({
    db,
    origin: `lan:${hub.file.network_id}`,
    control: controlPlane,
    log,
    ...now,
  });
  // No device authorization (the device code flow is a public deployment's): renewal only.
  const tokens = new TokenEndpoint(deviceAuth, options.now, null);
  const relay = new Relay({ db: relayDb, view: controlPlane, log, ...now });
  devices = new DeviceServer({
    authenticate: (req) => deviceAuth.authenticate(req),
    auth: deviceAuth,
    proposals: {
      submit: (device, jws) => proposals.submitProposal(device, jws),
      state: async (device, id) => proposals.proposalState(device, id),
      onDecided: (listener) => proposals.onDecided(listener),
    },
    control: controlPlane,
    channel: controlPlane,
    relay,
    notices,
    log,
    ...now,
    ...(options.graceMs === undefined ? {} : { graceMs: options.graceMs }),
  });
  cleanup.push(() => {
    proposals.close();
    devices?.close();
  });
  // 5.11: no web pages and no login on a LAN hub.
  const routes: Route[] = [(q, r, path) => tokens.handle(q, r, path)];
  const servers: Server[] = [];
  try {
    for (const host of hosts) {
      const server = createServer({ cert: pemOf(hub.der), key: hub.keyPem }, (req, res) => {
        void handle(req, res, token, routes, log);
      });
      servers.push(server);
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        // The first listen picks the port for 0; the others take the same one.
        server.listen(port, host, () => {
          server.off("error", reject);
          resolve();
        });
      });
      if (servers.length === 1) port = (server.address() as AddressInfo).port;
    }
  } catch (err) {
    for (const s of servers) s.close();
    undo();
    throw new LanHubStartError(
      `cannot listen on ${hosts.map((h) => `${hostForUrl(h)}:${port}`).join(", ")}: ${(err as Error).message}`,
    );
  }
  for (const s of servers) devices.attach(s);
  try {
    recordAddr(checked.path, { pid: process.pid, host: "127.0.0.1", port, token, tls: true });
  } catch (err) {
    for (const s of servers) s.close();
    undo();
    throw err;
  }
  log(`listening on ${origins().join(", ")}, data directory ${checked.path}`);
  const sweeping = setInterval(() => {
    // Each on its own: one failing does not keep the others from running.
    const sweeps: [string, () => void][] = [
      ["devices", () => deviceAuth.sweep()],
      ["proposals", () => proposals.sweep()],
      ["notices", () => notices.purge()],
      ["relay", () => relay.sweep()],
    ];
    for (const [name, sweep] of sweeps) {
      try {
        sweep();
      } catch (err) {
        log(`sweep (${name}): ${String(err)}`);
      }
    }
  }, options.sweepMs ?? LAN_SWEEP_MS);
  sweeping.unref();
  const announcing = setInterval(() => {
    try {
      proposals.announceDecided();
    } catch (err) {
      log(`announcing decisions: ${String(err)}`);
    }
  }, LAN_ANNOUNCE_MS);
  announcing.unref();
  let closing: Promise<void> | null = null;
  return {
    dataDir: checked.path,
    port,
    origins,
    control: db,
    relay: relayDb,
    deviceAuth,
    controlPlane,
    proposals,
    notices,
    close() {
      clearInterval(sweeping);
      clearInterval(announcing);
      closing ??= Promise.all(
        servers.map(
          (s) =>
            new Promise<void>((resolve) => {
              s.close(() => resolve());
              s.closeAllConnections();
            }),
        ),
      )
        .then(() => {})
        .finally(() => {
          removeOwnAddr(checked.path, token);
          undo();
        });
      return closing;
    },
  };
}
