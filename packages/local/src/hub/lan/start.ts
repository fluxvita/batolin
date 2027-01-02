// The LAN hub's process (5.11 "中枢进程", decision 0028): the core, put together with the LAN's
// own accounts and no web side. It listens with TLS and its own certificate on 127.0.0.1 and on
// its LAN address, at one port; devices get tokens (renewal; joining is a later step's) and
// connect over wss. Its files (hub.json, the certificate and key) are made by `batolin hub
// start` before this runs; this only reads them.

import { rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { dropCopy } from "../../before-upgrade.ts";
import { readOwnFile, sweepReplaceTemps } from "../../files.ts";
import { prepareHome } from "../../home.ts";
import { acquirePidLock, releasePidLock } from "../../local/lock.ts";
import { isLocalOrigin } from "../../protocol/admission.ts";
import { openDatabase } from "../../sqlite.ts";
import { VERSION } from "../../version.ts";
import { ControlPlane } from "../control/plane.ts";
import { DeviceAuth } from "../device/auth.ts";
import { addNotice, Notices } from "../device/notices.ts";
import { Registration } from "../device/registration.ts";
import type { LanOps } from "../device/server.ts";
import { DeviceServer } from "../device/server.ts";
import { TokenEndpoint } from "../device/token-endpoint.ts";
import { readJson, sendJson } from "../http.ts";
import { type PublicJwk, publicKey } from "../jws.ts";
import {
  ADDR_FILE,
  HolderRequests,
  handle,
  holderAnswers,
  LOCK_FILE,
  newHolderKey,
  type Route,
  recordAddr,
  removeOwnAddr,
} from "../process.ts";
import { LAN_REFUSED_KINDS, Proposals } from "../proposals/proposals.ts";
import { Relay } from "../relay/relay.ts";
import { CONTROL_MIGRATIONS, migrateChain, RELAY_MIGRATIONS } from "../storage.ts";
import { readAcceptRecord } from "./accept-record.ts";
import { lanUser } from "./account-rows.ts";
import { LAN_CHAIN, lanAdmin, lanAdmission, lanProviders } from "./accounts.ts";
import { listenProblem } from "./addresses.ts";
import { Admissions } from "./admissions.ts";
import { admit } from "./admitting.ts";
import { type Awake, keepAwake } from "./awake.ts";
import { keepHubBefore } from "./before-upgrade.ts";
import { revokeConfirmKeysOfDevice } from "./confirm-keys.ts";
import { Confirming } from "./confirming.ts";
import { recordDeviceSchema } from "./device-schemas.ts";
import { FirstKey } from "./first-key.ts";
import { clearOver } from "./go-back.ts";
import {
  HANDED_OVER_FILE,
  type HandedOver,
  handedOverRecord,
  handingOver,
  pastExp,
  writeHandedOver,
} from "./handed-over.ts";
import { HANDOVER_OPS, Handover } from "./handover.ts";
import { ownStart } from "./holder.ts";
import { readHub } from "./hub-data.ts";
import { hubSchema } from "./hub-schema.ts";
import {
  accepted,
  checkAccept,
  checkAlong,
  checkInvite,
  checkRevoke,
  Invites,
  invite,
  openSeats,
  stillOpen,
  sweepInvites,
} from "./invites.ts";
import { Joining } from "./joining.ts";
import { KeptCopy } from "./kept-copy.ts";
import { expOf, readKeptMoved } from "./kept-moved.ts";
import { LineContentsOps } from "./line-contents.ts";
import { LinesAvailable } from "./lines-available.ts";
import { LanHubStartError, Listening } from "./listening.ts";
import { LocalResetRefused, resetAdminLocally } from "./local-reset.ts";
import { advertisable, discover, type Found, type MdnsTransport } from "./mdns/service.ts";
import type { AddressCheck } from "./moved.ts";
import { type ObservedHub, observeHub } from "./observe.ts";
import { approvedBy, checkOpen, leftLine, rulesConfirmed, unknownIn } from "./openings.ts";
import { PAIR_CODE_GRANT } from "./pair-grant.ts";
import { addUser, checkUserAdd, pairCodeGrant } from "./pairing.ts";
import { checkRejoin, clearRejoin, markRejoin, rejoined } from "./rejoins.ts";
import { Rekey, settleRekey } from "./rekey.ts";
import { checkUserRemove, forgetUser, toRemove } from "./removal.ts";
import { checkUserReset, ResetCodes, resetUser } from "./reset-codes.ts";
import { LOOK_MS, lookForOthers, type Other, othersSeen, unanswered } from "./superseded.ts";
import { Users } from "./users.ts";

/** The process's own status for `batolin hub status` (127.0.0.1 only, the holder's request). */
export const HUB_STATUS_PATH = "/v1/hub/status";
export const STATUS_REQUEST = { method: "GET", path: HUB_STATUS_PATH };

/**
 * `batolin hub user reset --local` (5.11 "忘了口令"): 127.0.0.1 only, the holder's request; the
 * running hub checks the device is connected from this machine and changes its own state.
 */
export const HUB_USER_RESET_PATH = "/v1/hub/user-reset";

/** How often the sweeps run (expired tokens, proposals, notices, relay messages). */
export const LAN_SWEEP_MS = 10_000;

/** How often decisions made by another process are looked for, to tell their devices. */
export const LAN_ANNOUNCE_MS = 1_000;

/**
 * It has seen another hub made with its key, and a person answers first (0052): what runs until
 * then is waiting.ts.
 */
export class LanHubWaits extends LanHubStartError {}

/** Why a hub does not start that has seen another made with its key: a person answers first. */
export const supersededWhy = (others: readonly Other[]): string =>
  `another hub of this network was made with this one's key (${others.map((o) => `certificate ${o.code}, at ${o.origin}`).join("; ")}): batolin hub superseded asks whether it is yours`;

export interface LanHub {
  /** The data directory's real path. */
  dataDir: string;
  /** The port listened on (hub.json's, or the one picked for 0). */
  port: number;
  /** Every origin it answers on now: 127.0.0.1's first, then its LAN address's. */
  origins(): string[];
  /** What each server is bound to, as the system says (`<address>:<port>`, IPv6 in brackets). */
  bound(): string[];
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
  /**
   * Handed over and past hub.moved's exp (5.11): the hub closed itself and removed its key and
   * state. The process exits then (main.ts).
   */
  onRetired?: () => void;
  /**
   * Its certificate replaced (hub.rekey, rekey.ts), its devices told: to be closed and started
   * anew, in the same process (main.ts).
   */
  onRekeyed?: () => void;
  /**
   * The data directory in which the hub is kept as it was, before its storage takes a new form (4.13);
   * not given: it is not kept (a hub in a test).
   */
  keepIn?: string;
  /** Not kept, its person does without (batolin start --no-copy). */
  noCopy?: boolean;
  /** Tests only: connections' peer addresses (DeviceServerOptions.peerAddress). */
  peerAddress?: (req: IncomingMessage) => string;
  /**
   * How a new hub's address is checked at hub.transfer (moved.ts AddressCheck). In-process only
   * (tests on one machine); main.ts gives none.
   */
  addressCheck?: AddressCheck;
  /**
   * Tests only: the network mDNS is advertised on (mdns/service.ts; the real one by default). A
   * hub listening on loopback alone advertises nothing whatever is given (5.11).
   */
  mdns?: MdnsTransport;
  /** Tests only: the interfaces as the system gives them, and how often they are looked at. */
  interfaces?: () => ReturnType<typeof networkInterfaces>;
  followMs?: number;
  /**
   * Started by the hub that waited, a person having just answered (waiting.ts): it does not look
   * first, so that its devices do not miss it meanwhile. It looks while it runs.
   */
  answered?: boolean;
  /** Tests only: how other hubs of this network are found and seen, and how often. */
  others?: {
    discover?: () => Promise<Found[]>;
    observe?: (origin: string) => Promise<ObservedHub>;
    everyMs?: number;
  };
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
 * The name of this machine's own device (0040's details): its cloud.json, next to the hub's
 * data directory (`<data directory>/hub`); null when it cannot be read.
 */
export function hubDeviceName(dir: string): string | null {
  // Read here, not through cloud-file.ts: the hub's core stays apart from the device's (0028).
  try {
    const text = readOwnFile(join(dirname(dir), "cloud.json"));
    const name = text === null ? null : (JSON.parse(text) as { device_name?: unknown }).device_name;
    return typeof name === "string" ? name : null;
  } catch {
    return null;
  }
}

/**
 * The hub's directory `dir`, checked, its lock this process's until `release`. Throws when another
 * process holds it: nothing is written in the directory before the lock is ours.
 */
export async function holdHub(dir: string): Promise<{ path: string; release: () => void }> {
  const { path } = prepareHome(dir, undefined, { socket: false });
  const lockPath = join(path, LOCK_FILE);
  const start = await ownStart();
  const locked = await acquirePidLock({
    path: lockPath,
    answers: (pid) => holderAnswers(path, pid),
    ...(start === undefined ? {} : { start }),
  });
  if (!locked) throw new LanHubStartError(`another hub process holds ${lockPath}`);
  return { path, release: () => releasePidLock(lockPath) };
}

/**
 * A route of the holder's own (a process of this user, with the recorded key: process.ts), on
 * 127.0.0.1 alone: `path`, asked with `method`.
 */
export function holderRoute(
  requests: HolderRequests,
  at: { method: string; path: string },
  answer: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
): Route {
  return async (req, res, path) => {
    if (path !== at.path) return false;
    if (req.method !== at.method) sendJson(res, 405, { error: "method_not_allowed" });
    else if (!requests.check(req.headers.authorization, req.method, req.url ?? "/")) {
      sendJson(res, 401, { error: "unauthorized" });
    } else await answer(req, res);
    return true;
  };
}

/**
 * GET /lan/moved (5.11 "地址变了"): the hub.moved of the hub in `dir` itself (a new hub's after a
 * hand-over, a restored one's), as written in its directory; no token (a device asking has none
 * for this hub yet). None: 404. Read at each request: it is written while the hub runs.
 */
export function movedRoute(dir: string, now: () => number): Route {
  return (req, res, path) => {
    if (path !== "/lan/moved") return false;
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "method_not_allowed" });
      return true;
    }
    const moved = readKeptMoved(dir);
    if (moved === null) {
      sendJson(res, 404, { error: "not_found" });
      return true;
    }
    // Signed by an earlier certificate too (handed back here), until the content's exp.
    const { also, ...own } = moved;
    sendJson(res, 200, also !== undefined && expOf(moved) * 1000 > now() ? moved : own);
    return true;
  };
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
  const checked = await holdHub(dir);
  const cleanup: (() => void)[] = [checked.release];
  const undo = () => {
    for (const f of cleanup.reverse()) f();
  };
  let listening: Listening | null = null;
  // Everything from here on is undone if any of it fails: nothing is left held.
  try {
    sweepReplaceTemps(checked.path, ADDR_FILE);
    settleRekey(checked.path, log);
    const hub = readHub(checked.path);
    if (hub === null) {
      throw new LanHubStartError(`${checked.path} has no hub: batolin hub start initializes it`);
    }
    // hub.json, under a name retire() does not shadow.
    const hubFile = hub.file;
    // A hand-over to this machine not yet committed (5.11): nothing listens before the old hub's
    // hub.moved exists.
    const accepting = readAcceptRecord(checked.path);
    if (accepting !== null && !["committed", "started"].includes(accepting.stage)) {
      throw new LanHubStartError(
        `a hand-over to this machine (${accepting.proposal_id}) is not committed yet: batolin hub accept goes on with it`,
      );
    }
    // Committed, but its files not yet at the new epoch (hub accept's last step): a hub started
    // now would run at the old epoch, its next hand-over's hub.moved refused by every device.
    if (accepting?.stage === "committed" && hub.file.epoch !== movedEpoch(accepting)) {
      throw new LanHubStartError(
        `the hand-over to this machine (${accepting.proposal_id}) is not finished: batolin hub accept finishes it`,
      );
    }
    // readHub checked it; checked again where it is listened on: never 0.0.0.0 or :: (5.11).
    const lanAddress = hub.file.listen.address;
    if (lanAddress !== null && listenProblem(lanAddress) !== null) {
      throw new LanHubStartError(`cannot listen on ${lanAddress}: ${listenProblem(lanAddress)}`);
    }
    // Before this version changes the form of its storage (4.13, decision 0066): what it was.
    if (options.keepIn !== undefined) {
      clearOver(options.keepIn);
      // Of one handed over there is nothing to go back to (#1226), and a copy has its key in it.
      const over = handingOver(checked.path);
      const gone = over !== null && over !== "moving";
      if (gone) dropCopy(options.keepIn, "hub");
      const kept =
        !gone &&
        (await keepHubBefore(checked.path, {
          ...{ home: options.keepIn, to: VERSION, without: options.noCopy === true },
          ...now,
        }));
      if (kept) log("kept the hub from before this upgrade in before-upgrade/hub/");
    }
    const stores = openLanStores(checked.path);
    const { control: db, relay: relayDb } = stores;
    cleanup.push(() => {
      relayDb.close();
      db.close();
    });
    startHooks.afterStores();
    // Past its hand-over's exp while this machine was off (5.11 step 4): retired now, before
    // anything listens or is advertised, and never started again.
    if (pastExp(db, options.now?.() ?? Date.now())) {
      throw new Retiring(handedOverRecord(db, hub.file.network_id));
    }
    // Another hub made with this one's key (0052): seen before and not answered for, or seen now,
    // before anything listens. One handed over has a successor by right.
    const lookingFor = {
      discover: options.others?.discover ?? (() => startHooks.discover()),
      observe: options.others?.observe ?? ((origin: string) => observeHub(origin)),
      ...(options.addressCheck === undefined ? {} : { addressCheck: options.addressCheck }),
      ...now,
    };
    const handedOver =
      db.prepare("SELECT 1 FROM lan_handovers WHERE state IN ('moving', 'moved')").get() !==
      undefined;
    if (!handedOver) {
      const waiting = () => unanswered(othersSeen(checked.path, hub, options.addressCheck));
      if (options.answered !== true && waiting().length === 0 && advertisable(lanAddress)) {
        // Not kept from starting by a look that fails: what it finds is a guardrail.
        await lookForOthers(checked.path, hub, lookingFor).catch((err: unknown) =>
          log(`looking for another hub of this network: ${String(err)}`),
        );
      }
      const others = waiting();
      if (others.length > 0) throw new LanHubWaits(supersededWhy(others));
    }
    // The holder's key (process.ts ADDR_FILE): in the recorded address only, never sent.
    const key = newHolderKey();
    const holderRequests = new HolderRequests(key, options.now);
    // 127.0.0.1 and the LAN address (none while it is gone, 5.11), at one port.
    const network = new Listening({
      ...{ dir: checked.path, hub, log },
      answer: (host, req, res) => {
        // The health check answers a nonce (the holder's MAC) on 127.0.0.1, where a process of this
        // user judges the lock; on the LAN address, {ok} alone.
        const own = host === "127.0.0.1";
        void handle(req, res, own ? key : null, own ? [status, userReset, ...routes] : routes, log);
      },
      attach: (s) => deviceServer.attach(s),
      ...(options.mdns === undefined ? {} : { mdns: options.mdns }),
      ...(options.interfaces === undefined ? {} : { interfaces: options.interfaces }),
      ...(options.followMs === undefined ? {} : { followMs: options.followMs }),
    });
    listening = network;
    const origins = () => network.origins();
    const admission = lanAdmission(db);
    const deviceAuth = new DeviceAuth({
      origin: `https://127.0.0.1:${hub.file.port}`,
      origins,
      // A renewal names the network, not an address (5.11).
      audience: `lan:${hub.file.network_id}`,
      db,
      admission,
      ...now,
    });
    // Events to devices go through the connection layer, made below.
    let devices: DeviceServer | null = null;
    const controlPlane = new ControlPlane({
      db,
      log,
      toDevice: (device, event) => devices?.deliver(device, event),
      providers: lanProviders,
      admits: (user) => admission.admits(user),
      // A revoked device's confirm key goes with it (its account told, with who revoked it), and
      // its mark for rejoining, in the revocation's transaction (5.11).
      revokingIn: (device, by) => {
        revokeConfirmKeysOfDevice(db, device, undefined, by);
        clearRejoin(db, device);
      },
      ...now,
    });
    const notices = new Notices(db, options.now, log);
    // Past hub.moved's exp (5.11): closed, then the key and all the state removed; once.
    let self: LanHub | null = null;
    let retiring = false;
    const retire = () => {
      if (retiring || self === null) return;
      retiring = true;
      const hub = self;
      // What it leaves (handed-over.json), read while its database is open.
      let record: HandedOver | null = null;
      try {
        record = handedOverRecord(db, hubFile.network_id);
      } catch (err) {
        log(`retiring: the hand-over's record not read: ${String(err)}`);
      }
      void hub
        .close()
        .catch((err: unknown) => log(`retiring: closing: ${String(err)}`))
        .then(() => {
          // Each on its own: one that cannot be removed does not keep the others.
          leaveRecord(checked.path, record, log);
          log("retired: this hub's key and state are removed");
        })
        .finally(() => options.onRetired?.());
    };
    // The hand-over (5.11 "移交中枢"): made below, once the proposals are; reached through these.
    let handover: Handover | null = null;
    const handing = (): Handover => handover as Handover;
    let rekey: Rekey | null = null;
    const rekeying = (): Rekey => rekey as Rekey;
    // Whether this computer is one of those: its local process is connected over 127.0.0.1. While it is
    // not, that cannot be told (a guardrail).
    const hubIsOn = (ids: readonly string[]) => ids.some((d) => devices?.fromLoopback(d) === true);
    const kept = new KeptCopy({ db, home: options.keepIn ?? null, log });
    controlPlane.onLineRemoved((_, owner) => kept.lineRemoved(owner));
    // A LAN hub has several addresses: its proposals name the network (5.11).
    const proposals = new Proposals({
      db,
      origin: `lan:${hub.file.network_id}`,
      control: controlPlane,
      refused: { kinds: LAN_REFUSED_KINDS, why: "a LAN hub does not take this kind of proposal" },
      // A joined device's confirm key, registered with it (5.11 "设备加入").
      approvingIn: (id, params, by) => {
        joining.approvingIn(id, params, by);
        // The same device again (5.11 "移交中枢") is known to whom it was.
        if (params.rejoin !== true) approvedBy(db, params.device, by);
      },
      lanKinds: {
        checkHandover: (by, params) => handing().kinds().checkHandover(by, params),
        handover: (id, params, at) => handing().kinds().handover(id, params, at),
        checkRekey: (by, params) => rekeying().check(by, params),
        rekey: (id, by, at) => rekeying().prepare(id, by, at),
        // device.rejoin (5.11 "移交中枢", rejoins.ts).
        checkRejoin: (by, params) => checkRejoin(db, by, params),
        rejoin: (id, params, at) => markRejoin(db, id, params, at),
        rejoined: (device, at) => rejoined(db, device, at),
        // user.add (5.11 "人", pairing.ts).
        checkUserAdd: (by, params) => checkUserAdd(db, by, params),
        addUser: (params, at) => addUser(db, params, hub.file.certificate.fingerprint, at),
        // user.reset (5.11 "忘了口令", reset-codes.ts).
        checkUserReset: (by, params) => checkUserReset(db, by, params),
        resetUser: (params, at, by) =>
          resetUser(db, params, hub.file.certificate.fingerprint, at, by),
        // user.remove (5.11 "删除账号", removal.ts).
        checkUserRemove: (by, params) => checkUserRemove(db, by, params, hubIsOn),
        toRemove: (params) => toRemove(db, params, hubIsOn),
        forgetUser: (r, by, at) => {
          // Once it is committed: what is kept from before the upgrade has all of it still (4.13).
          setImmediate(() => {
            if (lanUser(db, r.stable.slice("lan:".length)) === null) kept.drop("an account");
          });
          return forgetUser(db, r, by, at);
        },
        admit: (ops, user, params, id, at) => admit(db, ops, user, params, id, at),
        // 5.11 "邀请", invites.ts.
        invites: {
          check: (by, params, at) => checkInvite(db, by, params, at),
          checkAlong: (by, params, at) => checkAlong(db, by, params, at),
          invite: (ops, user, params, id, at) => invite(db, ops, user, params, id, at),
          checkRevoke: (params, at) => checkRevoke(db, params, at),
          stillOpen: (id, at) => stillOpen(db, id, at),
          checkAccept: (by, params, at) => checkAccept(db, by, params, at),
          accepted: (ops, id, at) => accepted(db, ops, id, at),
          checkOpen: (user, p, at) => checkOpen(db, user, p, at),
          open: (ops, user, p, at) => openSeats(db, ops, user, p, at),
          left: (line, user) => leftLine(db, line, user),
          unknownIn: (user, previous, rules) => unknownIn(db, user, previous, rules),
          rulesConfirmed: (user, p, at) => rulesConfirmed(db, user, p, at),
        },
      },
      log,
      ...now,
    });
    let awake: Awake | null = null;
    handover = new Handover({
      db,
      relayDb,
      ownSide: () => ({
        device_name: hubDeviceName(checked.path),
        version: VERSION,
        hub_schema: hubSchema(),
      }),
      proposals,
      networkId: hub.file.network_id,
      epoch: hub.file.epoch,
      keyPem: hub.keyPem,
      movedAll: (event) => devices?.movedAll(event),
      moved: () => {
        kept.handedOver();
        awake?.release("hub handed over");
      },
      resume: () => relay.resume(),
      retire: () => retire(),
      ...(options.addressCheck === undefined ? {} : { addressCheck: options.addressCheck }),
      log,
      ...now,
    });
    const handOver = handover;
    rekey = new Rekey({
      ...{ db, dir: checked.path, hub, proposals, log },
      handing: () => handOver.frozen(),
      movedAll: (event) => devices?.movedAll(event),
      again: () => options.onRekeyed?.(),
      ...(options.addressCheck === undefined ? {} : { addressCheck: options.addressCheck }),
      ...now,
    });
    const newKey = rekey;
    const closeProposals = once(() => proposals.close());
    cleanup.push(closeProposals);
    // Proposals confirmed on the devices (5.11 "人在场").
    const confirming = new Confirming({
      db,
      proposals,
      networkId: hub.file.network_id,
      handover: handOver,
      rekeyed: (id) => newKey.carryOut(id),
      ...now,
    });
    // Devices join with a committed check code (5.11): its endpoints, the device code they poll
    // with, join.claim on a member's device. No device authorization, no join key.
    const registration = new Registration({
      origin: `https://127.0.0.1:${hub.file.port}`,
      origins,
      db,
      auth: deviceAuth,
      control: controlPlane,
      proposals,
      clientIpHeader: null,
      lan: {
        tokenExtras: (device, hash) => joining.tokenExtras(device, hash),
        invited: (hash) => joining.invited(hash),
        voided: (hash) => joining.voided(hash),
        grant: (grant, req, form) =>
          grant === PAIR_CODE_GRANT
            ? pairCodeGrant(
                {
                  db,
                  registration,
                  fingerprint: hub.file.certificate.fingerprint,
                  extras: (device) => joining.tokenExtras(device),
                  frozen: () => handing().frozen(),
                  now: options.now ?? Date.now,
                },
                req,
                form,
              )
            : null,
      },
      ...now,
    });
    const joining: Joining = new Joining({
      db,
      registration,
      proposals,
      control: controlPlane,
      fingerprint: hub.file.certificate.fingerprint,
      networkId: hub.file.network_id,
      epoch: hub.file.epoch,
      ...now,
    });
    // A join's approval decided (or a proposal of it withdrawn) changes the joins waiting; the
    // first look sets the expiry to wait for (5.11 joins.changed).
    proposals.onPendingChanged(() => joining.recheck());
    joining.recheck();
    cleanup.push(() => joining.close());
    const tokens = new TokenEndpoint(deviceAuth, options.now, registration);
    // Handing over: nothing delivered (5.11); resumed if it is unfrozen.
    const relay = new Relay({
      db: relayDb,
      view: controlPlane,
      log,
      paused: () => handOver.frozen() || newKey.done(),
      ...now,
    });
    const deviceServer = new DeviceServer({
      ...(options.peerAddress === undefined ? {} : { peerAddress: options.peerAddress }),
      authenticate: (req) => deviceAuth.authenticate(req),
      auth: deviceAuth,
      proposals: {
        submit: (device, jws, versions) => proposals.submitProposal(device, jws, versions),
        state: async (device, id) => proposals.proposalState(device, id),
        onDecided: (listener) => proposals.onDecided(listener),
      },
      // proposals.changed (5.11): to the accounts that may decide the proposal, before and after
      // the change: its confirmer's, and a hand-over's target's (who confirms second).
      onProposalsChanged: (listener) =>
        proposals.onPendingChanged((id) => listener(proposalAccounts(db, proposals, id))),
      // joins.changed (5.11): to every member; a join's approval decided leaves the list too.
      onJoinsChanged: (listener) => joining.onChanged(listener),
      // accounts.changed (5.11): to the user's other devices.
      onAccountsChanged: (listener) => controlPlane.onAccountsChanged(listener),
      control: controlPlane,
      channel: controlPlane,
      lanOps: lanOpsOf(
        confirming,
        joining,
        new LinesAvailable(db),
        new Admissions({
          db,
          fingerprint: hub.file.certificate.fingerprint,
          reachable: () => {
            const { address } = (readHub(checked.path)?.file ?? hub.file).listen;
            const host = address?.includes(":") === true ? `[${address}]` : address;
            // On this computer alone: another one is this computer too.
            return host === null || host === undefined || isLocalOrigin(`https://${host}:7443`);
          },
          changed: () => joining.recheck(),
          cancel: (id) => proposals.cancel(id, "join_rejected"),
          ...now,
        }),
        new FirstKey(db, options.now ?? Date.now),
        new Invites(db, options.now ?? Date.now),
        new Users(db, hub.file.certificate.fingerprint, options.now ?? Date.now),
        new ResetCodes({
          db,
          fingerprint: hub.file.certificate.fingerprint,
          now: options.now ?? Date.now,
        }),
        new LineContentsOps({
          db,
          connected: (device) => deviceServer.connectionOf(device) !== null,
          queued: (line) => relay.queuedOn(line),
        }),
        kept,
        {
          ops: new Set(["line.leave"]),
          handle: (c, _op, p) => {
            proposals.leaveLine({ user: c.user, device: c.device }, p["line"]);
            return {};
          },
        },
        {
          ops: HANDOVER_OPS,
          handle: (c, op, params, streams) => handOver.handle(c, op, params, streams),
        },
      ),
      // What each device says of the hub's storage version, and the hub's own (0040).
      lanHello: {
        hub: () => ({
          device_name: hubDeviceName(checked.path),
          version: VERSION,
          hub_schema: hubSchema(),
        }),
        seen: (device, version, schema) =>
          recordDeviceSchema(
            db,
            device,
            version,
            schema,
            Math.floor((options.now?.() ?? Date.now()) / 1000),
          ),
      },
      // Handing over: every change refused; handed over: hub.moved to whoever connects.
      frozen: () => handOver.frozen() || newKey.done(),
      movedEvent: () => handOver.movedEvent() ?? newKey.movedEvent(),
      relay,
      notices,
      log,
      ...now,
      ...(options.graceMs === undefined ? {} : { graceMs: options.graceMs }),
    });
    devices = deviceServer;
    // 5.11 hub stop: every device connection ends with `shutdown`.
    const closeDevices = once(() => deviceServer.close("shutdown"));
    cleanup.push(closeDevices);
    // 5.11: no web pages and no login on a LAN hub.
    const routes: Route[] = [
      (q, r, path) => tokens.handle(q, r, path),
      (q, r, path) => joining.route(q, r, path),
      movedRoute(checked.path, () => options.now?.() ?? Date.now()),
    ];
    // What only the process knows, for `batolin hub status`: on 127.0.0.1 only, to a request
    // authorized with the holder's key (process.ts holderAuthorization: a MAC over the method,
    // the path, a time and a nonce; the key is never sent). Only a process of the same user can
    // read the key (the recorded address, the owner's only).
    // Not to sleep while idle, unless hub.json allows it (5.11) or this hub is already handed
    // over and only points stragglers to its successor (#1311).
    const startedAwake = keepAwake({
      allow: hub.file.allow_idle_sleep === true,
      ...(handOver.handedOver() ? { notNeeded: "hub handed over" } : {}),
      log,
    });
    awake = startedAwake;
    cleanup.push(() => startedAwake.stop());
    const status = holderRoute(holderRequests, STATUS_REQUEST, (_req, res) => {
      sendJson(res, 200, {
        pid: process.pid,
        // What this process runs: an update of batolin does not change it until it is restarted.
        version: VERSION,
        // The epoch this process runs at (the hand-over's signing and checks use it).
        epoch: hub.file.epoch,
        online_devices: deviceServer.connectedCount(),
        // The joins waiting for approval (join.list's), for hub status (5.11).
        pending_joins: joining.waitingCount(),
        idle_sleep: startedAwake.status(),
      });
    });
    const resetRequest = { method: "POST", path: HUB_USER_RESET_PATH };
    const userReset = holderRoute(holderRequests, resetRequest, async (req, res) => {
      const body = await readJson(req, 16 * 1024);
      const name = body?.["name"];
      const device = body?.["device_id"];
      let jwk: PublicJwk;
      try {
        jwk = publicKey(body?.["public_jwk"]).jwk as PublicJwk;
      } catch {
        sendJson(res, 400, {
          error: "bad_request",
          message: "public_jwk is not a P-256 public JWK",
        });
        return;
      }
      if (typeof name !== "string" || typeof device !== "string") {
        sendJson(res, 400, { error: "bad_request", message: "name and device_id are strings" });
        return;
      }
      try {
        const done = resetAdminLocally(db, {
          name,
          device,
          jwk,
          onThisMachine: (d) => deviceServer.fromLoopback(d),
          ...(options.now === undefined ? {} : { now: new Date(options.now()) }),
        });
        log(`the administrator ${name}'s confirm key reset locally (device ${device})`);
        sendJson(res, 200, done);
      } catch (e) {
        if (!(e instanceof LocalResetRefused)) throw e;
        sendJson(res, 409, { error: e.code, message: e.message });
      }
    });
    await network.open();
    cleanup.push(() => void network.stopAdvertising());
    // The same while it runs: it goes on as it is, and the administrator is told, once for each.
    let looked: Promise<void> | null = null;
    const lookOut = async (): Promise<void> => {
      if (network.closed || handOver.frozen() || newKey.done()) return;
      if (!advertisable(network.now.address)) return;
      try {
        for (const o of await lookForOthers(checked.path, hub, lookingFor)) {
          log(`another hub made with this one's key: certificate ${o.code}, at ${o.origin}`);
          const admin = lanAdmin(db);
          if (network.closed || admin === null) continue;
          const { code, origin: address, at: since } = o;
          const of = hub.file.certificate.fingerprint;
          const event = { event: "hub.superseded", of, code, address, since };
          addNotice(db, admin, event, options.now?.() ?? Date.now());
        }
      } catch (err) {
        log(`looking for another hub of this network: ${String(err)}`);
      }
    };
    const lookTimer = setInterval(() => {
      looked ??= lookOut().finally(() => {
        looked = null;
      });
    }, options.others?.everyMs ?? LOOK_MS);
    lookTimer.unref();
    cleanup.push(() => clearInterval(lookTimer));
    const { port } = network;
    recordAddr(checked.path, { pid: process.pid, host: "127.0.0.1", port, key, tls: true });
    cleanup.push(() => removeOwnAddr(checked.path, key));
    return running();

    function running(): LanHub {
      log(`listening on ${origins().join(", ")}, data directory ${checked.path}`);
      const sweeping = setInterval(() => {
        // Each on its own: one failing does not keep the others from running.
        // Handing over (5.11): the state handed over is left as it is (no expiry, no purge), the
        // hand-over's own clock alone runs; tokens still expire.
        const frozen = handOver.frozen();
        const sweeps: [string, () => void][] = [
          ["devices", () => deviceAuth.sweep()],
          ...(frozen
            ? []
            : ([
                ["proposals", () => proposals.sweep()],
                ["invites", () => sweepInvites(db, options.now?.() ?? Date.now())],
                ["notices", () => notices.purge()],
                ["relay", () => relay.sweep()],
              ] as [string, () => void][])),
          ["handover", () => handOver.sweep()],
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
      self = {
        dataDir: checked.path,
        port,
        origins,
        bound: () => network.bound(),
        control: db,
        relay: relayDb,
        deviceAuth,
        controlPlane,
        proposals,
        notices,
        close() {
          clearInterval(sweeping);
          clearInterval(announcing);
          // The device connections end first (their own close, 5.10), then the servers: an open
          // wss connection is not one closeAllConnections drops, and server.close() would wait.
          closing ??= (async () => {
            // A look at the LAN address under way, waited for (none starts after).
            await network.stopFollowing();
            clearInterval(lookTimer);
            await looked;
            closeProposals();
            closeDevices();
            // Its goodbye sent before its sockets close (5.11).
            await network.stopAdvertising();
            await network.closeServers();
            undo();
          })();
          return closing;
        },
      };
      return self;
    }
  } catch (err) {
    await listening?.stopFollowing();
    await listening?.closeServers();
    undo();
    if (err instanceof Retiring) {
      leaveRecord(checked.path, err.record, log);
      log("retired at start: handed over, past its exp: this hub's key and state are removed");
      throw new LanHubStartError(
        "this hub was handed over and its hand-over is past its exp: it is retired (batolin hub status)",
      );
    }
    throw err;
  }
}

/** Thrown inside startLanHub: the hub is to retire (past its hand-over's exp), with its record. */
class Retiring extends Error {
  readonly record: HandedOver | null;
  constructor(record: HandedOver | null) {
    super("retiring");
    this.record = record;
  }
}

/**
 * The hub retired (5.11 step 4): its record written (handed-over.json), then its key and every
 * file only the hub uses removed, each on its own (one that cannot be does not keep the others).
 * hub.log stays.
 */
export function leaveRecord(
  dir: string,
  record: HandedOver | null,
  log: (line: string) => void,
): void {
  if (record !== null) {
    try {
      writeHandedOver(dir, record);
    } catch (err) {
      log(`retiring: ${HANDED_OVER_FILE} not written: ${String(err)}`);
    }
  }
  for (const name of RETIRED_FILES) {
    try {
      rmSync(join(dir, name), { force: true });
    } catch (err) {
      log(`retiring: ${name} not removed: ${String(err)}`);
    }
  }
}

/**
 * What a hub retiring removes (5.11: its certificate's private key and all its state): the hub
 * is then as if it had never been one here; hub.log stays.
 */
const RETIRED_FILES = [
  "key.pem",
  "cert.pem",
  "hub.json",
  "enabled", // control.ts ENABLED_FILE (which imports this file)
  "control.db",
  "control.db-wal",
  "control.db-shm",
  "relay.db",
  "relay.db-wal",
  "relay.db-shm",
  // A hand-over to this machine, done long ago (accept-record.ts HANDOVER_FILE, moved.json):
  // with the hub gone, this machine may take a hub over again.
  "handover.json",
  "moved.json",
  "rekey.json",
  "superseded.json",
];

/** The epoch a recorded hand-over's hub.moved moves to, or null when there is none to read. */
function movedEpoch(r: { moved?: { content: string } }): number | null {
  try {
    const c = JSON.parse(Buffer.from(r.moved?.content ?? "", "base64url").toString("utf8")) as {
      epoch?: unknown;
    };
    return typeof c.epoch === "number" ? c.epoch : null;
  } catch {
    return null;
  }
}

/** `f`, run the first time only. */
function once(f: () => void): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    f();
  };
}

/**
 * Test-only: `afterStores` runs once the databases are open, before anything else is put together;
 * `discover` finds the hubs of the network, by mDNS.
 */
export const startHooks = { afterStores: () => {}, discover: () => discover() };

/** One LanOps of several: each op to the part that has it, a connection's end to all. */
function lanOpsOf(...parts: LanOps[]): LanOps {
  const byOp = new Map<string, LanOps>();
  for (const p of parts) for (const op of p.ops) byOp.set(op, p);
  return {
    ops: new Set(byOp.keys()),
    handle: (c, op, params, streams) => (byOp.get(op) as LanOps).handle(c, op, params, streams),
    closed: (c) => {
      for (const p of parts) p.closed?.(c);
    },
  };
}

/**
 * The accounts that may confirm or reject proposal `id` at some point (5.11 proposals.changed):
 * its confirmer's (user_id: who confirms it, the initiator for a hand-over), and for a
 * hub.handover the target device's account, which confirms second.
 */
function proposalAccounts(db: DatabaseSync, proposals: Proposals, id: string): string[] {
  const p = proposals.get(id);
  if (p === null) return [];
  const users = [p.userId];
  if (p.content.kind === "hub.handover") {
    const target = (p.content.params as { device?: unknown }).device;
    const row =
      typeof target === "string"
        ? (db.prepare("SELECT user FROM devices WHERE id = ?").get(target) as
            | { user: string }
            | undefined)
        : undefined;
    if (row !== undefined) users.push(row.user);
  }
  return users;
}
