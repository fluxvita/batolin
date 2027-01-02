// What hangs on one connection to a cloud or a LAN hub: everything that is a registration's own
// (decision 0043), made together, so that a device in several hubs has it once for each. What is
// the computer's (its store, its configuration, what follows local.status) is given. Moved from
// localParts (process.ts); how a connection's steps follow each other is here.

import { join } from "node:path";
import { AccountLink } from "../cloud/account-link.ts";
import { CloudLink, type CloudLinkOptions } from "../cloud/cloud-link.ts";
import { Confirmable } from "../cloud/confirmable.ts";
import { DeclaredSeats } from "../cloud/declared.ts";
import { DeclaredHolds } from "../cloud/declared-holds.ts";
import { ExistingSeats } from "../cloud/existing.ts";
import { CloudInbox } from "../cloud/inbox.ts";
import { LanInbox } from "../cloud/lan-inbox.ts";
import { LeavingLines } from "../cloud/leaving.ts";
import { CloudNames, type NameLocks } from "../cloud/names.ts";
import { type LineRemovedNotice, makeNoticeKeeper, type OffLineNotice } from "../cloud/notices.ts";
import { CloudOutbox } from "../cloud/outbox.ts";
import { ownHub } from "../cloud/own-hub.ts";
import { registrationIn } from "../cloud/registrations.ts";
import { RemoteFollows } from "../cloud/remote-follow.ts";
import { RemoteSeatNotices } from "../cloud/remote-notices.ts";
import { RemoteSeats, StatusReporter } from "../cloud/status-link.ts";
import { adoptLocalSubscriptions, CloudSubs } from "../cloud/subscriptions.ts";
import { CloudSync } from "../cloud/sync.ts";
import { WaitingInvites } from "../cloud/waiting-invites.ts";
import type { AddressCheck } from "../hub/lan/moved.ts";
import { readRulesFile } from "../rules-text.ts";
import { VERSION } from "../version.ts";
import type { AccountStatus } from "./admin.ts";
import { proposalState } from "./cloud-proposals.ts";
import type { ConfigStore } from "./config-store.ts";
import type { NoticeFrom } from "./ending-lines.ts";
import { ownMoved } from "./hub-accept.ts";
import { LINES_DIR } from "./line-files.ts";
import { LineSender } from "./line-send.ts";
import type { ChangeSignal } from "./local-follow.ts";
import type { Signals } from "./signals.ts";
import type { Store } from "./store/store.ts";

/** What rules.pull needs of the cloud's sync (CloudSync). */
export interface LineRemovedSink {
  take: (n: LineRemovedNotice, from: NoticeFrom) => { own: boolean };
  /** A collaborator.removed notice's. */
  left: (n: OffLineNotice, from: NoticeFrom) => void;
}

/** A refused sync.ready: connecting again after this at the least, doubling, up to the most. */
const READY_RETRY_FIRST_MS = 5_000;
const READY_RETRY_MAX_MS = 30 * 60_000;

export interface HubPartsOptions {
  /** What its rows in the store are kept under: '' for the first (schema.ts HUBS). */
  hub: string;
  /** The registration's directory (registrations.ts): its files, and the lines it is leaving. */
  dir: string;
  /** The data directory. */
  home: string;
  store: Store;
  config: Pick<ConfigStore, "view">;
  log: (line: string) => void;
  signals: Pick<Signals, "onQuota">;
  /** The process's locks on names: every registration's parts are given the same (NameLocks). */
  locks: NameLocks;
  /** The computer's accounts and their quotas, as reported (5.10 account.report). */
  accounts: () => AccountStatus[];
  /** What local.follow follows changed (4.14). */
  localChanges: ChangeSignal;
  /** What a notice of a line gone does here: the local process's (EndingLines, set there). */
  lineRemovedSink: LineRemovedSink;
  makeLink?: CloudLinkOptions["makeLink"];
  addressCheck?: AddressCheck;
  findHub?: CloudLinkOptions["findHub"];
}

export type HubParts = ReturnType<typeof hubParts>;

/** The parts of one registration, not started. */
export function hubParts(o: HubPartsOptions) {
  const { dir, home, store, config, log, signals, accounts, localChanges, lineRemovedSink } = o;
  const { makeLink, addressCheck, findHub } = o;
  // The cache of this registration's lines alone, and the prefixes held at it.
  const lines = store.cloudLines.of(o.hub);
  const settings = store.hubSettings(o.hub);
  // The cache of the cloud's lines (5.0, 5.10): kept from each connection's hello and events;
  // after the pulls at each hello, the declared seats are registered and unregistered (step
  // 3), then the subscription changes queued while offline are sent (step 4).
  let declaredSeats: DeclaredSeats | null = null;
  let existingSeats: ExistingSeats | null = null;
  let cloudSubs: CloudSubs | null = null;
  /** sync.ready refused this many times in a row. */
  let readyRefusals = 0;
  const step = (what: string, fn: () => void) => {
    try {
      fn();
    } catch (err) {
      log(`cloud: ${what}: ${String(err)}`);
    }
  };
  const stepAsync = async (what: string, fn: () => Promise<void> | undefined) => {
    try {
      await fn();
    } catch (err) {
      log(`cloud: ${what}: ${String(err)}`);
    }
  };
  // The lines this device is leaving without the hub (0035): left here, told when it can be.
  // Bound to this device (cloud.json's id), known once the link below is made.
  let deviceId: () => string | null = () => null;
  // The connection is one registration's: its files and the lines left are in its directory (0043).
  const leaving = new LeavingLines(dir, log, () => deviceId());
  const sync = new CloudSync({
    lines,
    notAsked: (line) => {
      log(`cloud: not taking part in ${line}: a line of this computer's own, not asked for here`);
      const ts = new Date().toISOString();
      store.appendEvent({ ts, type: "rejected", line, reason: "not_asked_for" });
    },
    leaving,
    log,
    // The rules file there, for the draft's base on a line newly taken part in (5.0).
    draftText: (line) => {
      // Its size looked at first (rules-text.ts); one that cannot be read (too large, not the
      // owner's regular file) is no draft to compare.
      try {
        return readRulesFile(join(home, LINES_DIR, line, "rules.json"));
      } catch {
        return null;
      }
    },
    // What a notice says of a line may be known only now (4.14 `opening`).
    pulled: () => localChanges.touch(),
    // A new hello: seats that failed are tried again.
    afterPull: async () => {
      // Lines joined before a crash between joining and adopting, or by an older version,
      // still have subscriptions here: adopted now (adopting again finds none).
      step("adopting subscriptions", () => adoptLocalSubscriptions(store, lines.joined()));
      cloudSubs?.bringWaiting();
      // Step 3, then step 4: a failure of one does not hold up the next (5.10).
      // The wildcard seats' prefixes first (5.10 name.hold), then the names.
      await stepAsync("step 3, the prefixes", () => declaredHolds.reconcile());
      await stepAsync("step 3", () => declaredSeats?.afterHello());
      await stepAsync("step 3, the seats here before", () => existingSeats?.afterHello());
      await stepAsync("step 4", () => cloudSubs?.flush());
    },
    // Step 5 (5.10 sync.ready): the relay starts sending down; the ready hooks follow.
    ready: async (port) => {
      const reply = await port.request("sync.ready", {});
      if (reply["ok"] === true) {
        readyRefusals = 0;
        return true;
      }
      // Taken as the connection failing: made again, so the steps start over; later each time
      // in a row (a cloud that never takes it is not looped on).
      const afterMs = Math.min(READY_RETRY_FIRST_MS * 2 ** readyRefusals, READY_RETRY_MAX_MS);
      readyRefusals++;
      log(
        `cloud: sync.ready refused (${JSON.stringify(reply["error"] ?? null)}); connecting again`,
      );
      cloud.reconnectLater("sync.ready refused", afterMs);
      return false;
    },
    afterJoin: async () => {
      await stepAsync("step 3's prefixes for lines joined", () => declaredHolds.reconcile());
      await stepAsync("step 3 for lines joined", () => declaredSeats?.reconcile());
      await stepAsync("step 3 for the seats there", () => existingSeats?.reconcile());
      await stepAsync("step 4 for lines joined", () => cloudSubs?.flush());
    },
    // 5.0 "第一次参加一条 line": the line's own subscriptions here become requests to the
    // control plane (queued, sent at step 4); the local table keeps none for it.
    joined: (lines) => {
      adoptLocalSubscriptions(store, lines);
      cloudSubs?.bring(lines);
    },
  });
  // The cloud's notices to this user's devices (5.10): kept once, acknowledged, recorded in the
  // run log (notice), shown to the operator (helloExtra). On the cloud link made just below.
  // What a notice of a line gone does here is the local process's (EndingLines, set there), told whose
  // word it is: this hub's, of its own lines alone.
  const from: NoticeFrom = {
    hub: o.hub,
    lines,
    deviceId: () => cloud.deviceId(),
    leaving,
    gone: (line) => sync.gone(line),
  };
  const notices = makeNoticeKeeper(store, () => cloud, log, {
    lineRemoved: (n) => lineRemovedSink.take(n, from),
    offLine: (n) => lineRemovedSink.left(n, from),
    // A hub restored from a backup has the lines removed since again (0052): one that is gone
    // here is left, as a person leaves one (0035), and does not come back by itself. One taken
    // part in now was made anew under the name, and stays.
    wentBack: (named) => {
      const link = cloud.linkName();
      // One that joined a hub restored before has nothing to be told.
      if (link !== null && !cloud.firstConnection()) settings.setWentBackAt(link, Date.now());
      for (const line of named) {
        const { lineRemovals } = store;
        const gone = lineRemovals.wasRemoved(line) || lineRemovals.get(line) !== null;
        if (!gone || lines.isJoined(line)) continue;
        leaving.add(line);
        log(`cloud: line ${line} was removed, and the hub has it again: left`);
      }
    },
  });
  // This device's seat states (5.10 status.report): each change while ready, and every seat
  // held here once after sync.ready (step 6, a ready hook). The state objects come from the
  // local process's Status, made later (useStatus).
  const statusReporter = new StatusReporter({
    lines,
    deviceId: () => cloud.deviceId(),
    send: (report) => cloud.request("status.report", { ...report }),
    ownHub: () => {
      try {
        const { cloud: its } = registrationIn(dir);
        return its.kind === "present" && ownHub(home, its.file) !== null;
      } catch {
        // Not to be read: not known to be one's own.
        return false;
      }
    },
    tellOthers: () => store.hours.usual().hours.tell_others,
    log,
  });
  // The accounts' quotas (5.10 account.report, 0033): each once per connection, and on change;
  // the other devices' for local.status's remote_accounts (account.list).
  const accountLink = new AccountLink({
    accounts,
    request: (op, params) => cloud.request(op, params),
    log,
  });
  signals.onQuota(() => {
    accountLink.changed().catch((err: Error) => log(`cloud: account.report: ${err.message}`));
  });
  // A pull landing: seats it shows held here for the first time are reported then.
  store.cloudLines.onLineChanged((line) => {
    statusReporter.lineChanged(line).catch((err: Error) => {
      log(`cloud: status.report after a pull: ${err.message}`);
    });
  });
  // The messages accepted for the relay (5.3 "本机待发出"): sent at once while connected, and
  // all again at step 6 (the first ready hook, before the states are reported). The ready hooks
  // run once sync.ready is sent, which comes with the relay's messages being taken (MR4b).
  // What the relay sends down (5.10): taken in order, made durable with the queue position,
  // acknowledged. Messages is the local process's (set there).
  const inbox = new CloudInbox({
    lines,
    leaving: (line) => leaving.has(line),
    deviceId: () => cloud.deviceId(),
    request: (op, params) => cloud.request(op, params),
    ensureVersion: (line, version) => sync.ensureVersion(line, version),
    holds: (line, seat) => cloudNames.holds(line, "seat", seat),
    transaction: (fn) => store.transaction(fn),
    reconnect: (afterMs) => cloud.reconnectLater("a relay item keeps failing", afterMs),
    log,
  });
  const outbox = new CloudOutbox({
    lines,
    message: (id) => store.getMessage(id),
    request: (op, params) => cloud.request(op, params),
    connected: () => cloud.status().state === "connected",
    takesParts: () => cloud.takesParts(),
    log,
  });
  // A line left while a message of it is out for the relay: its answer says what became of it.
  lines.sending = (id) => outbox.sending(id);
  sync.onReady(() => outbox.ready());
  sync.onReady(() => statusReporter.ready());
  // A line shared from here: its name and description, once it is on the hub (0058).
  const lineSender = new LineSender({
    store,
    proposalState: (id) => proposalState(home, cloud, id),
    request: (op, params) => cloud.request(op, params),
    log,
  });
  sync.onReady(() => lineSender.look());
  // Lines asked for here whose proposal came to something meanwhile (5.0). Confirmed, the list that
  // has them may be on its way: they are let go only by a hello after this without them.
  sync.onReady(async () => {
    for (const id of store.cloudLines.asked.open(lines.link() ?? "")) {
      const { state } = await proposalState(home, cloud, id);
      if (state === "confirmed") store.cloudLines.asked.confirmed(id);
      else if (state !== "pending") store.cloudLines.asked.ended(id);
    }
  });
  sync.onReady(() => accountLink.ready());
  // How many proposals wait for this device's confirmation (4.13): asked at each connection
  // and on each proposals.changed (5.11).
  // The wildcard seats' prefixes held on the cloud (5.10 name.hold, 4.8).
  const declaredHolds = new DeclaredHolds({
    request: (op, params) => cloud.request(op, params),
    joined: () => lines.joined(),
    wildcards: () => {
      const c = config.view().config;
      return c === null
        ? null
        : c.wildcards.map((w) => ({ line: w.line, prefix: w.prefix, max_names: w.max_names }));
    },
    held: store.cloudHolds.of(o.hub),
    log,
  });
  const confirmable = new Confirmable({
    request: (op, params) => cloud.request(op, params),
    lan: () => cloud.status().mode === "lan",
    log,
    changed: () => localChanges.touch(),
  });
  const waitingInvites = new WaitingInvites({
    request: (op, params) => cloud.request(op, params),
    lan: () => cloud.status().mode === "lan",
    log,
    changed: () => localChanges.touch(),
  });
  // The decision inbox's counts on a LAN hub (local.status cloud.joins_waiting, inbox_rev).
  const lanInbox = new LanInbox({
    request: (op, params) => cloud.request(op, params),
    lan: () => cloud.status().mode === "lan",
    log,
    changed: () => localChanges.touch(),
  });
  const cloud: CloudLink = new CloudLink({
    home: dir,
    version: VERSION,
    log,
    // The cache keeps itself from each connection's hello and events; further handlers
    // (notices, messages, status) hang on the same list.
    cache: sync,
    handlers: [
      // Before sync: a line removed is known to be before the lines of the same hello (5.0).
      notices.first,
      sync,
      // Before the notices, which take those of an invitation.
      waitingInvites,
      notices,
      { state: (s) => statusReporter.state(s) },
      // Revoked: nothing is left to tell the hub of the lines it was leaving (0035).
      { state: (s) => (s === "revoked" ? leaving.clear() : undefined) },
      { state: (s) => accountLink.state(s), event: (f) => accountLink.event(f) },
      { state: (s) => outbox.state(s) },
      { state: (s) => (s === "connected" ? undefined : declaredHolds.offline()) },
      inbox,
      // The connection's state is in local.status's cloud (local.follow).
      { state: () => localChanges.touch() },
      // Before Confirmable: they see proposals.changed too (and leave it to Confirmable).
      lanInbox,
      confirmable,
    ],
    // Declarations changed while connected: registered or unregistered then too.
    onConnectedLook: () => {
      void (async () => {
        await stepAsync("the declared seats", () => declaredSeats?.reconcile());
        await stepAsync("the seats here before", () => existingSeats?.reconcile());
        // What waited for a name registered since (here, by a claim or seat.register).
        await stepAsync("the subscriptions", () => cloudSubs?.flush());
      })();
      void declaredHolds.reconcile().catch((err) => log(`cloud: the prefixes: ${String(err)}`));
    },
    // Where the relay's queue was made durable to (hello's queue).
    queue: (deviceId) => lines.cursor(deviceId),
    ...(makeLink === undefined ? {} : { makeLink }),
    follows: settings.follows,
    lineNames: () => settings.lineNames(lines.link()),
    // Never let in under a name that is another line's here: not sent is better than sent wrong.
    refused: (event) =>
      store.appendEvent({
        ts: new Date().toISOString(),
        ...{ type: "rejected", reason: "line_name_taken", message: event },
      }),
    // When a connection was last accepted, kept across restarts (5.11 "中枢不在线").
    lastConnected: {
      get: (link) => settings.lastConnectedAt(link),
      set: (link, ms) => settings.setLastConnectedAt(link, ms),
    },
    // This machine's own hand-over (5.11): its hub.moved claimed, and 127.0.0.1 followed.
    ownMoved: (moved, content) => ownMoved(home, moved, content, addressCheck),
    ...(addressCheck === undefined ? {} : { movedAddress: addressCheck }),
    ...(findHub === undefined ? {} : { findHub }),
  });
  deviceId = () => cloud.deviceId();
  const cloudNames = new CloudNames({
    locks: o.locks,
    upstream: () => cloud.upstream(),
    lines,
    deviceId: () => cloud.deviceId(),
    request: (op, params) => cloud.request(op, params),
  });

  const isDeclared = (line: string, seat: string) =>
    config.view().config?.seats.some((s) => s.line === line && s.name === seat) === true;
  const subs = new CloudSubs({
    upstream: () => cloud.upstream(),
    lines,
    deviceId: () => cloud.deviceId(),
    request: (op, params) => cloud.request(op, params),
    unregistered: (line, seat) =>
      !cloudNames.holds(line, "seat", seat) &&
      (store.identities.seat(line, seat) !== null || isDeclared(line, seat)),
    log,
  });
  cloudSubs = subs;
  // Seats on other devices (5.10); the $sys.seat notices of those subscribed to here are
  // followed again at step 6 (what an offline ended).
  const remoteFollows = new RemoteFollows({ link: cloud, log });
  const remote = {
    seats: new RemoteSeats({
      lines,
      deviceId: () => cloud.deviceId(),
      holds: (line, seat) => cloudNames.holds(line, "seat", seat),
      channel: cloud,
    }),
    follows: remoteFollows,
    notices: new RemoteSeatNotices({
      lines,
      deviceId: () => cloud.deviceId(),
      subscriptions: (line) => subs.table(line),
      follow: (line, seat, listener) => remoteFollows.follow(line, seat, listener),
      record: (event) => store.appendEvent(event),
      log,
    }),
  };
  sync.onReady(async () => remote.notices.ready());
  declaredSeats = new DeclaredSeats({
    names: cloudNames,
    lines,
    // A seat registered here (seat.register, not declared) using the name.
    registeredHere: (line, name) => {
      const seat = store.identities.seat(line, name);
      return seat !== null && seat.registeredBy !== "declared";
    },
    declared: () => {
      const now = config.view().config;
      return now === null ? null : now.seats.map((s) => ({ line: s.line, name: s.name }));
    },
    record: (event) => store.appendEvent(event),
    // Its name gone on the cloud: so are its subscriptions there (5.0), and what was queued.
    unregistered: (line, name) => subs.forgetSeat(line, name),
    log,
  });
  const existing = new ExistingSeats({
    names: cloudNames,
    joined: () => lines.joined(),
    seats: (line) => store.identities.seatsOf(line),
    sources: (line) => store.identities.sourcesOf(line),
    onLineChanged: (listener) => void store.cloudLines.onLineChanged(listener),
    inUse: (line, seat) =>
      store.identities.seat(line, seat)?.instance?.ended === null ||
      store.messaging.unfinishedTo(line, seat).length > 0,
    declared: isDeclared,
    record: (event) => store.appendEvent(event),
    log,
  });
  existingSeats = existing;
  return {
    cloud,
    cloudNames,
    declaredSeats,
    existingSeats: existing,
    cloudSubs: subs,
    statusReporter,
    accountLink,
    cloudSync: sync,
    leaving,
    remote,
    confirmable,
    waitingInvites,
    lanInbox,
    declaredHolds,
    outbox,
    inbox,
  };
}
