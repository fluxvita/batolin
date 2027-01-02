// Keeping the cache of the cloud's lines (5.0, 5.5, 5.10 sync.pull, sync.changed,
// lines.changed): which lines this device takes part in, and a whole snapshot of each, replaced
// whole every time (5.5: pulling everything is the only way).
//
// - On hello: the lines taken part in are hello's `lines`; every one of them is pulled.
// - lines.changed: the list is replaced; lines new to it are pulled, the others forgotten.
// - sync.changed: the line is pulled unless its cached version is the one named (versions are
//   compared only for equality). The last version named while a pull was going is compared
//   with the snapshot's once it is done, and a different one pulls again (5.10).
// - ensureVersion(line, version): before a message with that line_version is checked (5.10
//   "中继队列"), the line is pulled if its version differs, at most once per version.
// - A pull goes page by page (`next`), the line's parts put together in order (retention_days
//   and rules only in its first); snapshot_changed starts it again from the first page, a few
//   times at most; not_joined forgets the line (unless it was joined again meanwhile). The
//   snapshot is checked at this boundary (its version, retention, names, subscriptions, sizes)
//   and written in one statement once whole.
// - Rules that cannot be read (a version this implementation does not read, 4.15) are kept as
//   sent but not adopted: the last ones that could be read stay in effect, and the reason is
//   logged.
// - `default` is never a line on the cloud (5.0: it is each device's own, only ever local):
//   named by the cloud, it is ignored and logged. A `lines` that is not a list is a bad reply:
//   logged, the cache left as it is.
// - A line the cloud refuses to give (limit_reached, internal, a bad reply) is tried again,
//   backing off, while the connection lasts; a lost connection stops everything until the next
//   hello, which pulls everything again.
//
// One pull per line at a time (asked again meanwhile, it pulls once more after), and at most
// MAX_PULLING lines at a time.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { isStableUser, validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import type {
  CachedCollaborator,
  CachedHold,
  CachedName,
  CachedSubscription,
  CloudLines,
  LineView,
} from "../local/store/cloud-lines.ts";
import { ConnectionLost, DEVICE_RULES_VERSIONS } from "./connection.ts";
import type { HubOp } from "./line-names.ts";
import { hubWords } from "./line-words.ts";

/** What the sync needs of the connection (CloudConnection.request). */
export interface SyncPort {
  request(op: HubOp, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
}

/** A sync.changed naming versions that never match the snapshot stops pulling after this. */
export const MAX_PULLS_FOR_CHANGES = 3;
/** snapshot_changed starts a pull again at most this many times. */
export const MAX_RESTARTS = 5;
/** The most pages one line's snapshot may take. */
export const MAX_PAGES = 1000;
/** The most names, and the most subscriptions, one line's snapshot may hold. */
export const MAX_ITEMS = 100_000;
/** The largest rules document taken (bytes of JSON). */
export const MAX_RULES_BYTES = 1024 * 1024;
/** The most lines pulled at the same time; the others wait their turn. */
export const MAX_PULLING = 4;
/** A ready hook (onReady) not done in this long is left running, and the next one called. */
export const READY_HOOK_TIMEOUT_MS = 60_000;
/** A refused line is tried again from this, doubling, up to the most. */
export const RETRY_FIRST_MS = 1_000;
export const RETRY_MAX_MS = 60_000;

export interface SyncTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const REAL_TIMERS: SyncTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

export interface SyncOptions {
  /** A line on the hub's list, here already and not asked for by its person: not taken part in. */
  notAsked?(line: string): void;
  lines: CloudLines;
  /**
   * The lines this device is leaving (decision record 0035, LeavingLines): never taken part in
   * again whatever the hub says until it has the leave, sent at each hello before anything else.
   */
  leaving?: { lines(): string[]; problem(): string | null; send(port: SyncPort): Promise<void> };
  log(line: string): void;
  /** After the pulls at each hello (5.10 steps 3 and 4; MR4 adds what comes after). */
  afterPull?: () => Promise<void>;
  /** Lines newly taken part in (hello's or lines.changed), before they are pulled. */
  joined?: (lines: string[]) => void;
  /**
   * Lines joined while connected (lines.changed), once pulled: what hello's steps 3 and 4 do
   * for them (their declared seats, the subscriptions queued for them), done now (5.0: while
   * connected, at once).
   */
  afterJoin?: () => Promise<void>;
  /**
   * Step 5 (5.10 sync.ready), after afterPull: true when the cloud answered it. Without it
   * (until the relay's messages are taken, MR4), the ready hooks are not called.
   */
  ready?: (port: SyncPort) => Promise<boolean>;
  timers?: SyncTimers;
  /**
   * The text of this device's rules file for `line` (lines/<line>/rules.json), or null: the
   * draft's base is recorded when it is the same as the rules pulled (5.0, rules-draft.ts).
   */
  draftText?: (line: string) => string | null;
  /** A pull of `line` is over, whatever came of it. */
  pulled?(line: string): void;
}

/**
 * A line the cloud would not give, or gave in a form not taken: a code of the cloud's, or
 * bad_reply.
 */
export class PullRefused extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Something from the cloud, short enough for a log line. */
function show(value: unknown): string {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

export class CloudSync {
  private readonly o: SyncOptions;
  private readonly timers: SyncTimers;
  private port: SyncPort | null = null;
  /** Moves on with every connection and disconnection: work of an older one stops. */
  private epoch = 0;
  private readonly pulling = new Map<string, Promise<void>>();
  private readonly again = new Set<string>();
  /** The last version a sync.changed named during the line's current pull. */
  private readonly changed = new Map<string, string>();
  /** The lines pulled on this connection, the hub having told of no other version since. */
  private readonly current = new Set<string>();
  /** The lines the hub had this device on by its last word on this connection; null: none yet. */
  private listed: ReadonlySet<string> | null = null;
  /** The version ensureVersion last pulled for, by line. */
  private readonly ensured = new Map<string, string>();
  /** Moves on each time a line is joined: a pull from before does not forget it. */
  private readonly joinings = new Map<string, number>();
  private slots = MAX_PULLING;
  private readonly waiting: (() => void)[] = [];
  private readonly retries = new Map<string, { timer: unknown; delay: number }>();
  private readonly readyHooks: ((port: SyncPort) => Promise<void>)[] = [];
  /** A hello's pulls and afterPull are not done yet: they do a line joined meanwhile too. */
  private helloSteps = false;

  constructor(o: SyncOptions) {
    this.o = o;
    this.timers = o.timers ?? REAL_TIMERS;
  }

  /** A connection past hello: the lines it names are the ones taken part in; all are pulled. */
  async connected(port: SyncPort, hello: Record<string, unknown>): Promise<void> {
    this.newEpoch();
    const epoch = this.epoch;
    this.port = port;
    // This device's user (5.10 hello's reply): whose names are its own on a shared line (6.2).
    // None, or not one: forgotten, so a user from an earlier hello never judges a snapshot.
    const user = hello["user"];
    this.o.lines.setSelfUser(isStableUser(user) ? user : null);
    if (user !== undefined && !isStableUser(user)) {
      this.o.log(`cloud: hello gives a user that is not one: ${show(user)}`);
    }
    const named = this.lineNames(hello["lines"], "hello");
    if (named === null) return;
    this.listed = new Set(named);
    // The leaves this device made while the hub was away, told first (0035). Hello's lines were
    // written before the hub had them: a line being left now is not taken from them even once
    // its record goes (the hub's lines.changed came while it was there, and changed nothing).
    const left = new Set(this.o.leaving?.lines() ?? []);
    const lines = named.filter((l) => !left.has(l));
    try {
      await this.o.leaving?.send(port);
    } catch (err) {
      this.o.log(`cloud: sending the leaves: ${(err as Error).message}`);
    }
    if (this.epoch !== epoch) return;
    this.helloSteps = true;
    try {
      await this.helloPulls(epoch, lines);
    } finally {
      if (this.epoch === epoch) this.helloSteps = false;
    }
    if (this.epoch !== epoch || this.o.ready === undefined) return;
    let readied = false;
    try {
      readied = await this.o.ready(port);
    } catch (err) {
      this.o.log(`cloud: sync.ready: ${(err as Error).message}`);
    }
    if (readied) await this.runReadyHooks(port, epoch);
  }

  /** Hello's lines pulled, then afterPull (steps 3 and 4). */
  private async helloPulls(epoch: number, lines: string[]): Promise<void> {
    this.join(lines, true, true);
    for (const line of this.o.lines.joined()) {
      if (this.epoch !== epoch) return;
      try {
        await this.pull(line);
      } catch (err) {
        if (this.failed(line, err, epoch)) return;
      }
    }
    if (this.epoch !== epoch) return;
    try {
      await this.o.afterPull?.();
    } catch (err) {
      this.o.log(`cloud: after the pulls: ${(err as Error).message}`);
    }
  }

  /**
   * Hangs `hook` on step 5 (5.10 "重连之后的顺序"): after each hello, once sync.ready is
   * answered, the hooks are called in the order hung, each after the one before is done (step
   * 6: the queued messages sent, the seats' states reported). A connection lost stops the rest:
   * the next hello calls them all again from the first. What a hook throws is logged and the
   * next called. A hook not done in READY_HOOK_TIMEOUT_MS is left running and the next called,
   * so one that never returns holds up neither the others nor the next hello. A hook still
   * running when its connection goes finds its requests on `port` failing (offline): it is the
   * hook's to stop then; one of the next connection may be running alongside it.
   */
  onReady(hook: (port: SyncPort) => Promise<void>): void {
    this.readyHooks.push(hook);
  }

  private async runReadyHooks(port: SyncPort, epoch: number): Promise<void> {
    for (const hook of this.readyHooks) {
      if (this.epoch !== epoch) return;
      let timer: unknown = null;
      const late = new Promise<"late">((r) => {
        timer = this.timers.setTimeout(() => r("late"), READY_HOOK_TIMEOUT_MS);
      });
      // Never rejects: what the hook throws is logged, also after it was left running.
      const run = Promise.resolve()
        .then(() => hook(port))
        .then(
          () => "done" as const,
          (err: unknown) => {
            this.o.log(`cloud: a ready hook failed: ${String(err)}`);
            return "failed" as const;
          },
        );
      const done = await Promise.race([run, late]);
      this.timers.clearTimeout(timer);
      if (done === "late") {
        this.o.log(`cloud: a ready hook took over ${READY_HOOK_TIMEOUT_MS} ms; went on`);
      }
    }
  }

  /** As a CloudHandler: hello is connected(). */
  hello(reply: Record<string, unknown>, port: SyncPort): Promise<void> {
    return this.connected(port, reply);
  }

  /** As a CloudHandler: any state but connected is a connection gone. */
  state(state: string): void {
    if (state !== "connected") this.disconnected();
  }

  /** The connection is gone: nothing is pulled until the next hello. */
  disconnected(): void {
    this.newEpoch();
    this.port = null;
  }

  /** Forgets every line and their snapshots (cloud.json gone). */
  clear(): void {
    this.newEpoch();
    this.o.lines.clear();
    this.joinings.clear();
  }

  /**
   * The cache is for this cloud and device from now on: what it held for another (cloud.json
   * naming another cloud or device, also across restarts) is forgotten. A LAN hub at another
   * address is the same one: what waits for it is sent there (CloudLines.claim).
   */
  claim(cloud: string, deviceId: string, origin?: string): void {
    if (this.o.lines.claim(cloud, deviceId, origin)) {
      this.newEpoch();
      this.joinings.clear();
    }
  }

  /** An event of the connection: true if it was the sync's (lines.changed, sync.changed). */
  event(f: Record<string, unknown>): boolean {
    if (f["event"] === "lines.changed") {
      const lines = this.lineNames(f["lines"], "lines.changed");
      if (lines === null) return true;
      this.listed = new Set(lines);
      const added = this.join(lines, true);
      if (added.length > 0) void this.pullJoined(added);
      return true;
    }
    if (f["event"] === "sync.changed") {
      const line = f["line"];
      if (typeof line !== "string" || !this.o.lines.isJoined(line)) return true;
      const version = JSON.stringify(f["version"]);
      // A pull going compares its snapshot with this version once done (and pulls again).
      if (this.pulling.has(line)) {
        this.changed.set(line, version);
        return true;
      }
      const cached = this.o.lines.get(line);
      if (cached?.version !== null && JSON.stringify(cached?.version) === version) return true;
      this.current.delete(line);
      this.background(line);
      return true;
    }
    return false;
  }

  /**
   * Makes sure `line`'s cache is at `version` before a message checked by it (5.10: at most one
   * pull per version, the message then judged by the new rules). True when the cache got there
   * (or a pull for that version was made, the cloud having moved on since); false when the pull
   * could not be made: the message waits.
   */
  async ensureVersion(line: string, version: unknown): Promise<boolean> {
    const v = JSON.stringify(version);
    const cached = this.o.lines.get(line);
    if (cached === null) return false;
    if (cached.version !== null && JSON.stringify(cached.version) === v) return true;
    // Pulled for this version already (it moved on since, or the cloud names another): the
    // cache is as new as the cloud gives.
    if (this.ensured.get(line) === v) return true;
    try {
      await this.pull(line);
    } catch (err) {
      this.o.log(
        `cloud: pulling ${line} for version ${show(version)} failed: ${(err as Error).message}`,
      );
      return false;
    }
    if (this.o.lines.get(line) === null) return false;
    this.ensured.set(line, v);
    return true;
  }

  /**
   * Whether the cache of `line` is as the hub has it now, as far as it told: pulled since this
   * connection began, and no change told of that is not pulled yet. Not so for one known from
   * before only, however lately: while this device was away, anything may have changed.
   */
  isCurrent(line: string): boolean {
    return this.current.has(line) && !this.pulling.has(line);
  }

  /** Whether the hub has said on this connection which lines this device is on, without `line`. */
  isOff(line: string): boolean {
    return this.listed?.has(line) === false;
  }

  /** Pulls `line`; if a pull of it is going, once more after that one. */
  pull(line: string): Promise<void> {
    const running = this.pulling.get(line);
    if (running !== undefined) {
      this.again.add(line);
      return running;
    }
    // Marked as pulling before anything is sent: an event the request leads to (synchronously,
    // or before its answer) finds the pull going and does not start another.
    let started!: () => void;
    const gate = new Promise<void>((r) => {
      started = r;
    });
    const done = (async () => {
      await gate;
      try {
        do {
          this.again.delete(line);
          await this.pullFollowingChanges(line);
        } while (this.again.has(line));
      } finally {
        // At once, not a microtask later: an event right after finds no pull going.
        this.pulling.delete(line);
        this.o.pulled?.(line);
      }
    })();
    this.pulling.set(line, done);
    started();
    return done;
  }

  private newEpoch(): void {
    this.epoch++;
    this.helloSteps = false;
    this.changed.clear();
    this.current.clear();
    this.listed = null;
    this.ensured.clear();
    for (const r of this.retries.values()) this.timers.clearTimeout(r.timer);
    this.retries.clear();
  }

  /**
   * The person of this computer has its own `line`, on the hub's list already, take part in it
   * (5.0): nothing is asked of the hub. False: not connected to it, or not on its list; nothing done.
   */
  agree(line: string): boolean {
    const { lines } = this.o;
    const link = lines.link();
    if (link === null || this.port === null) return false;
    const listed = lines.asked.refused(link);
    if (!listed.includes(line)) return false;
    lines.asked.ask(link, [line]);
    void this.pullJoined(this.join([...lines.joined(), ...listed], true));
    return true;
  }

  /**
   * `line` is left here at once (4.13 `device lines remove`, 0035; it is recorded as being left
   * already): its cache and what hangs on it go, as when the hub takes the device off it, and the
   * hub is told now if it is there. Whether the hub has it.
   */
  async leave(line: string): Promise<boolean> {
    this.join(this.o.lines.joined());
    const port = this.port;
    if (port === null || this.o.leaving === undefined) return false;
    await this.o.leaving.send(port);
    return !this.o.leaving.lines().includes(line);
  }

  /**
   * `line` is on the hub no more (5.10 line.remove, confirmed): not taken part in here from now on,
   * without waiting for the hub's lines.changed.
   */
  gone(line: string): void {
    this.join(this.o.lines.joined().filter((l) => l !== line));
  }

  /**
   * Sets the lines taken part in, but for those being left (0035); the ones new to it (joined
   * now) are returned. `heard`: they are the hub's word, not what is known here less some.
   */
  private join(given: string[], heard = false, hello = false): string[] {
    const leaving = new Set(this.o.leaving?.lines() ?? []);
    let lines = given.filter((l) => !leaving.has(l));
    // leaving.json cannot be read: which lines are being left is not known, so none is newly
    // taken part in (a leave not told yet is never undone by it).
    const problem = this.o.leaving?.problem() ?? null;
    let held: string[] = [];
    if (problem !== null) {
      const now = new Set(this.o.lines.joined());
      held = lines.filter((l) => !now.has(l));
      if (held.length > 0) {
        this.o.log(`cloud: not taking part in ${held.join(", ")}: leaving.json: ${problem}`);
      }
      lines = lines.filter((l) => now.has(l));
    }
    if (heard) {
      const { taken, refused } = this.o.lines.ofList(lines);
      lines = taken;
      for (const line of refused) this.o.notAsked?.(line);
    }
    const { added, removed } = this.o.lines.setJoined(lines, hello);
    if (heard) this.o.lines.listHeard(held);
    for (const line of removed) {
      this.changed.delete(line);
      this.ensured.delete(line);
      const r = this.retries.get(line);
      if (r !== undefined) this.timers.clearTimeout(r.timer);
      this.retries.delete(line);
    }
    for (const line of added) this.joinings.set(line, (this.joinings.get(line) ?? 0) + 1);
    if (added.length > 0) {
      try {
        this.o.joined?.(added);
      } catch (err) {
        this.o.log(`cloud: after joining ${added.join(", ")}: ${(err as Error).message}`);
      }
    }
    return added;
  }

  /** Lines joined while connected: pulled, then afterJoin (unless the connection went). */
  private async pullJoined(lines: string[]): Promise<void> {
    const epoch = this.epoch;
    await Promise.all(
      lines.map((line) =>
        this.pull(line).then(
          () => {
            this.retries.delete(line);
          },
          (err: unknown) => {
            this.failed(line, err, epoch);
          },
        ),
      ),
    );
    // The connection gone: the next hello does it. A hello's steps still to come: they do.
    if (this.epoch !== epoch || this.port === null || this.helloSteps) return;
    try {
      await this.o.afterJoin?.();
    } catch (err) {
      this.o.log(`cloud: after joining: ${(err as Error).message}`);
    }
  }

  private background(line: string): void {
    const epoch = this.epoch;
    this.pull(line).then(
      () => this.retries.delete(line),
      (err: unknown) => {
        this.failed(line, err, epoch);
      },
    );
  }

  /**
   * A pull of `line` failed: logged; a line the cloud refused is tried again later (backing
   * off) on this connection. True when the connection is gone (stop pulling the rest).
   */
  private failed(line: string, err: unknown, epoch: number): boolean {
    this.o.log(`cloud: pulling ${line} failed: ${(err as Error).message}`);
    // Only a connection gone stops the rest; a refusal, a bad reply or a store error is this
    // line's alone, tried again later.
    if (err instanceof ConnectionLost || this.epoch !== epoch) return true;
    const before = this.retries.get(line);
    const delay = before === undefined ? RETRY_FIRST_MS : Math.min(before.delay * 2, RETRY_MAX_MS);
    if (before !== undefined) this.timers.clearTimeout(before.timer);
    const timer = this.timers.setTimeout(() => {
      if (this.epoch === epoch && this.o.lines.isJoined(line)) this.background(line);
    }, delay);
    this.retries.set(line, { timer, delay });
    return false;
  }

  /** One pull, again while a sync.changed seen during it names another version (bounded). */
  private async pullFollowingChanges(line: string): Promise<void> {
    for (let i = 0; i < MAX_PULLS_FOR_CHANGES; i++) {
      // 5.10: only what is said while this pull goes counts.
      this.changed.delete(line);
      this.current.delete(line);
      const epoch = this.epoch;
      const version = await this.pullOnce(line);
      if (version === null) return;
      const seen = this.changed.get(line);
      if (seen === undefined || seen === version) {
        if (this.epoch === epoch) this.current.add(line);
        return;
      }
    }
    this.o.log(`cloud: ${line} keeps changing; pulled ${MAX_PULLS_FOR_CHANGES} times`);
  }

  /** A turn among the lines pulled at the same time. */
  private async slot(): Promise<() => void> {
    if (this.slots > 0) this.slots--;
    else await new Promise<void>((r) => this.waiting.push(r));
    return () => {
      const next = this.waiting.shift();
      if (next !== undefined) next();
      else this.slots++;
    };
  }

  /** Pulls `line` whole and caches it; its version (JSON), or null if it was forgotten. */
  private async pullOnce(line: string): Promise<string | null> {
    const release = await this.slot();
    try {
      const epoch = this.epoch;
      const joining = this.joinings.get(line);
      for (let restarts = 0; ; restarts++) {
        const port = this.port;
        if (port === null || this.epoch !== epoch) throw new ConnectionLost("not connected");
        // Numbered as it begins: what the cloud answered before is in this snapshot (5.10, the
        // overlays of names and subscriptions answered but not yet pulled).
        const began = this.o.lines.beginPull();
        const parts = await this.pages(port, line);
        if (parts === "restart") {
          if (restarts >= MAX_RESTARTS) {
            throw new PullRefused("snapshot_changed", `${line} kept changing while paged`);
          }
          continue;
        }
        if (parts === "not_joined") {
          // Joined again since this pull began: that joining's pull decides, not this one.
          if (this.joinings.get(line) !== joining) {
            this.again.add(line);
            return null;
          }
          this.o.lines.remove(line);
          this.o.log(`cloud: ${line} is not taken part in any more`);
          return null;
        }
        if (this.joinings.get(line) !== joining) {
          this.again.add(line);
          return null;
        }
        return this.store(line, parts, began);
      }
    } finally {
      release();
    }
  }

  /** The parts of `line`'s snapshot, page by page. */
  private async pages(
    port: SyncPort,
    line: string,
  ): Promise<Record<string, unknown>[] | "restart" | "not_joined"> {
    const parts: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    let next: string | undefined;
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES)
        throw new PullRefused("bad_reply", `${line} takes over ${MAX_PAGES} pages`);
      const reply = await port.request("sync.pull", {
        lines: [line],
        ...(next === undefined ? {} : { next }),
      });
      if (reply["ok"] !== true) {
        const error = (reply["error"] ?? {}) as Record<string, unknown>;
        const code = typeof error["code"] === "string" ? error["code"] : "unknown";
        if (code === "snapshot_changed") return "restart";
        if (code === "not_joined") return "not_joined";
        throw new PullRefused(code, `sync.pull of ${line}: ${show(code)}`);
      }
      const result = (reply["result"] ?? {}) as Record<string, unknown>;
      const snapshots = Array.isArray(result["snapshots"]) ? result["snapshots"] : [];
      for (const s of snapshots) {
        if (
          s !== null &&
          typeof s === "object" &&
          (s as Record<string, unknown>)["line"] === line
        ) {
          parts.push(s as Record<string, unknown>);
        }
      }
      if (typeof result["next"] !== "string") return parts;
      next = result["next"];
      if (seen.has(next)) throw new PullRefused("bad_reply", `${line}: a page named twice`);
      seen.add(next);
    }
  }

  /** Checks a line's parts, puts them together and caches them; the version (JSON). */
  private store(line: string, parts: Record<string, unknown>[], began: number): string {
    const bad = (why: string) => new PullRefused("bad_reply", `sync.pull of ${line}: ${why}`);
    const first = parts[0];
    if (first === undefined || !("rules" in first)) throw bad("no snapshot with its rules");
    const v = first["version"];
    if (!((typeof v === "number" && Number.isFinite(v)) || typeof v === "string")) {
      throw bad("no version, or not a number or string");
    }
    const version = JSON.stringify(v);
    const rulesVersion = first["rules_version"];
    if (rulesVersion !== undefined && typeof rulesVersion !== "string") {
      throw bad(`rules_version ${show(rulesVersion)} is not a string`);
    }
    const retention = first["retention_days"];
    if (typeof retention !== "number" || !Number.isSafeInteger(retention) || retention < 0) {
      throw bad(`retention_days ${show(retention)} is not a whole number of days`);
    }
    const names: CachedName[] = [];
    const subscriptions: CachedSubscription[] = [];
    // The prefixes held (5.10 holds), paged as names are; absent from a cloud before them.
    const holds: CachedHold[] = [];
    for (const p of parts) {
      if (JSON.stringify(p["version"]) !== version) throw bad("parts of two versions");
      for (const n of Array.isArray(p["names"]) ? p["names"] : []) names.push(checkName(n, bad));
      holds.push(...checkHolds(p["holds"], bad));
      if (holds.length > MAX_ITEMS) throw bad(`over ${MAX_ITEMS} holds`);
      for (const s of Array.isArray(p["subscriptions"]) ? p["subscriptions"] : []) {
        subscriptions.push(checkSubscription(s, bad));
      }
      if (names.length > MAX_ITEMS || subscriptions.length > MAX_ITEMS) {
        throw bad(`over ${MAX_ITEMS} names or subscriptions`);
      }
    }
    const parties = checkParties(first, names, this.o.lines.selfUser(), bad);
    const rulesText = JSON.stringify(first["rules"]) ?? "null";
    if (Buffer.byteLength(rulesText) > MAX_RULES_BYTES) throw bad("rules too large");
    const checked = validateRules(rulesText, line, `cloud:${line}`);
    const error = checked.problems.find((p) => p.severity === "error");
    // A version this device does not act on (hello's rules_versions) is not supported, whatever
    // the rules code could parse (4.15): read by older meanings it would give more.
    const given = (first["rules"] as { version?: unknown } | null)?.version;
    const rulesProblem =
      typeof given === "number" && !DEVICE_RULES_VERSIONS.includes(given)
        ? `version ${given} is not supported (this device acts on ${DEVICE_RULES_VERSIONS.join(", ")})`
        : checked.rules === null
          ? `${error?.path || "/"}: ${error?.message ?? "not valid"}`
          : null;
    if (rulesProblem !== null) {
      this.o.log(
        `cloud: the rules of ${line} cannot be read, the last good ones stay: ${show(rulesProblem)}`,
      );
    }
    // Rules that cannot be read leave the last good ones in effect alongside this version's
    // names and subscriptions: on purpose, they are the cloud's current ones whatever the rules.
    this.o.lines.put(
      {
        line,
        version: v,
        retention_days: retention,
        rulesText,
        rulesProblem,
        rulesVersion: rulesVersion ?? null,
        names,
        subscriptions,
        ...parties,
        holds,
        described: hubWords(first, (first["described"] ?? {}) as Record<string, unknown>),
        ...(this.o.draftText === undefined
          ? {}
          : { draftText: () => this.o.draftText?.(line) ?? null }),
      },
      began,
    );
    return version;
  }

  /** The line names in `value`, `default` and non-names left out (logged); null if not a list. */
  private lineNames(value: unknown, where: string): string[] | null {
    if (!Array.isArray(value)) {
      this.o.log(`cloud: ${where} gives lines that are not a list (${show(value)}); ignored`);
      return null;
    }
    const out: string[] = [];
    for (const l of value) {
      if (l === "default") {
        this.o.log(`cloud: ${where} names line default, which is only ever local; ignored`);
      } else if (!isName(l)) {
        this.o.log(`cloud: ${where} names ${show(l)}, not a line name; ignored`);
      } else {
        out.push(l);
      }
    }
    return out;
  }
}

/**
 * A name from the cloud (5.10 sync.pull `names`): {kind, name, device, holder, user}, `device`
 * null for another user's name (6.2), `user` its user's stable identifier (absent from a cloud
 * before collaborators).
 */
/**
 * The prefixes held on the line (5.10 sync.pull `holds`, the first page's): absent from a cloud
 * before them (none). Each `{prefix, kind: "seat", device, user}`, else the snapshot is refused.
 */
function checkHolds(value: unknown, bad: (why: string) => Error): CachedHold[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ITEMS)
    throw bad(`holds ${show(value)} is not a list`);
  return value.map((h) => {
    const o = h as Record<string, unknown> | null;
    const device = o?.["device"];
    const user = o?.["user"];
    if (
      o === null ||
      typeof o !== "object" ||
      o["kind"] !== "seat" ||
      !isName(o["prefix"]) ||
      !(device === null || (typeof device === "string" && device !== "" && device.length <= 256)) ||
      !(user === undefined || (typeof user === "string" && user !== "" && user.length <= 512))
    ) {
      throw bad(`a hold that is not {prefix, kind: "seat", device, user}: ${show(h)}`);
    }
    return {
      prefix: o["prefix"],
      device: device as string | null,
      ...(user === undefined ? {} : { user: user as string }),
    };
  });
}

function checkName(value: unknown, bad: (why: string) => Error): CachedName {
  const o = value as Record<string, unknown> | null;
  const device = o?.["device"];
  const user = o?.["user"];
  if (
    o === null ||
    typeof o !== "object" ||
    (o["kind"] !== "seat" && o["kind"] !== "source") ||
    !isName(o["name"]) ||
    !(device === null || (typeof device === "string" && device !== "" && device.length <= 256)) ||
    !(user === undefined || (typeof user === "string" && user !== "" && user.length <= 512)) ||
    typeof o["holder"] !== "number" ||
    !Number.isSafeInteger(o["holder"]) ||
    o["holder"] < 1
  ) {
    throw bad(`a name that is not {kind, name, device, holder, user}: ${show(value)}`);
  }
  return {
    kind: o["kind"],
    name: o["name"],
    device: device as string | null,
    holder: o["holder"],
    ...(user === undefined ? {} : { user: user as string }),
  };
}

/**
 * Whose the line is (5.10 sync.pull's first page: `view`, `owner`, `collaborators`), checked
 * against each other, this device's user (`self`, hello's) and the names' users. A cloud before
 * collaborators gives none of them: none, and every name is the owner's (the old path). The
 * cloud trims them (a boundary, 6.2); these checks only refuse a snapshot that contradicts
 * itself, so the last good one stays.
 */
function checkParties(
  first: Record<string, unknown>,
  names: readonly CachedName[],
  self: string | null,
  bad: (why: string) => Error,
): { view: LineView | null; owner: string | null; collaborators: CachedCollaborator[] } {
  const view = first["view"];
  const owner = first["owner"];
  const list = first["collaborators"];
  if (view === undefined && owner === undefined && list === undefined) {
    if (names.some((n) => n.user !== undefined)) throw bad("names have users, the line no owner");
    return { view: null, owner: null, collaborators: [] };
  }
  if (view !== "owner" && view !== "collaborator") throw bad(`view ${show(view)}`);
  if (!isStableUser(owner)) throw bad(`owner ${show(owner)} is not a user`);
  if (self !== null && (view === "owner") !== (owner === self)) {
    throw bad(`view ${view} with owner ${owner}, this device's user being ${self}`);
  }
  if (!Array.isArray(list)) throw bad(`collaborators ${show(list)} is not a list`);
  const collaborators: CachedCollaborator[] = [];
  for (const c of list) {
    const o = c as Record<string, unknown> | null;
    if (
      o === null ||
      typeof o !== "object" ||
      !isStableUser(o["user"]) ||
      typeof o["name"] !== "string" ||
      !isName(o["prefix"]) ||
      o["user"] === owner
    ) {
      throw bad(`a collaborator that is not {user, name, prefix}: ${show(c)}`);
    }
    if (collaborators.some((x) => x.user === o["user"])) throw bad(`${o["user"]} listed twice`);
    collaborators.push({ user: o["user"], name: o["name"], prefix: o["prefix"] as string });
  }
  // A collaborator's device is given its own entry only (5.10).
  if (
    view === "collaborator" &&
    (collaborators.length > 1 || (self !== null && collaborators.some((c) => c.user !== self)))
  ) {
    throw bad("a collaborator's view lists another collaborator");
  }
  // names[].user is the owner, a collaborator listed, or a user of the rules' open (5.10).
  const users = new Set<string>([owner, ...collaborators.map((c) => c.user)]);
  for (const o of openOf(first["rules"])) {
    for (const side of [o?.from, o?.to]) {
      if (typeof side?.user === "string") users.add(side.user);
    }
  }
  const stray = names.find((n) => n.user !== undefined && !users.has(n.user));
  if (stray !== undefined)
    throw bad(`${stray.name}'s user ${show(stray.user)} is no party to the line`);
  return { view, owner, collaborators };
}

/** The rules' `open` entries as sent (unchecked: only their users are read). */
function openOf(rules: unknown): { from?: { user?: unknown }; to?: { user?: unknown } }[] {
  const open = (rules as { open?: unknown } | null)?.open;
  return Array.isArray(open)
    ? (open as { from?: { user?: unknown }; to?: { user?: unknown } }[])
    : [];
}

/** A subscription from the cloud (5.10 sync.pull `subscriptions`, as of !223). */
function checkSubscription(value: unknown, bad: (why: string) => Error): CachedSubscription {
  const o = value as Record<string, unknown> | null;
  if (
    o === null ||
    typeof o !== "object" ||
    !isName(o["seat"]) ||
    typeof o["subject"] !== "string" ||
    o["subject"] === "" ||
    Buffer.byteLength(o["subject"]) > 1024 ||
    typeof o["fallback"] !== "boolean" ||
    typeof o["static"] !== "boolean"
  ) {
    throw bad(`a subscription that is not {seat, subject, fallback, static}: ${show(value)}`);
  }
  return {
    seat: o["seat"],
    subject: o["subject"],
    fallback: o["fallback"],
    static: o["static"],
  };
}
