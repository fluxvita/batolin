// board.follow (4.13 "可以跟的流", decision record 0034): the one stream the page opens for the
// board, the decision inbox and the seat details, however many lines it shows. batolin ui follows
// each chosen line itself (one local connection per line, a whole-line status.follow on it,
// shared by every board following that line) and merges their events into the board's stream:
//
// - `{type: "status", line, status}`: a name's current value; within BOARD_MERGE_MS only the last
//   value of a name goes out;
// - `{type: "gone", line, seat, reason}`; `{type: "synced", line}`; `{type: "lost", line}` (then
//   every name of the line again and `synced`);
// - `{type: "lines", lines}`: the lines followed changed (an update, or `"all"` and the device's
//   lines changing: told by the run log's `line` events on a log.follow of batolin ui's own, then
//   line.list fetched again; every ALL_LINES_MS instead while that log.follow cannot be had);
// - `{type: "inbox", rev, proposals, joins}`: the decision inbox's part not in the state objects,
//   whole, when local.follow's cloud.inbox_rev changes (empty lists off a LAN hub).
// - `{type: "for_you", unread, questions}`: the seats' messages to the person (0055), when
//   local.follow's for_you changes; the stream's result has them too.
// - `{type: "notices", waiting, rev}`: the hub or cloud notices waiting for the person (#1004),
//   when local.follow's notices changes; the stream's result has them too.
//
// At most BOARD_LINES_MAX lines are followed by the whole process (a guardrail): opening or
// updating past it is limit_reached. A line's follow that ends is opened again; its boards are
// told `lost`, and its names and `synced` come again.

/** The lines the whole process follows at once (initial value, guardrail). */
export const BOARD_LINES_MAX = 64;
/** A name's values within this long go out as its last one (initial value). */
export const BOARD_MERGE_MS = 250;
/**
 * How often the device's lines are looked at for a board following "all" while the run log's
 * `line` events cannot be followed (initial value, at most this often).
 */
export const ALL_LINES_MS = 5_000;
/** How long before a line's follow that ended is opened again. */
export const REOPEN_MS = 1_000;

/** How many messages of the seats to the person are not read, and wait for an answer (0055). */
export interface ForYou {
  unread: number;
  questions: number;
}

/** How many hub or cloud notices wait for the person, and their change revision (#1004). */
export interface NoticesCount {
  waiting: number;
  rev: number;
}

export interface Inbox {
  rev: number | null;
  proposals: unknown[];
  joins: unknown[];
}

/** What the boards need of the local process (CliBackend gives it). */
export interface BoardSource {
  /** A whole-line status.follow on `line`'s connection. */
  follow(
    line: string,
    onEvent: (event: Record<string, unknown>) => void,
  ): Promise<{ ended: Promise<{ reason: string }>; close(): void }>;
  /** The device's lines (line.list). */
  lines(): Promise<string[]>;
  /**
   * The run log's `line` events (4.14), on a log.follow of its own: `onChange` when a line
   * appeared or was removed, or events were lost. Rejects when it cannot be followed. Absent:
   * never (the device's lines are looked at every ALL_LINES_MS).
   */
  lineEvents?(onChange: () => void): Promise<{ ended: Promise<unknown>; close(): void }>;
  /** The decision inbox now. */
  inbox(): Promise<Inbox>;
  /** Told when local.follow's cloud.inbox_rev changes; returns what stops it. */
  onInboxRev(listener: () => void): () => void;
  /** local.status's `for_you` now (0055); null of a local process that has none. */
  forYou(): Promise<ForYou | null>;
  /** Told each new value of it; returns what stops it. */
  onForYou(listener: (now: ForYou) => void): () => void;
  /** local.status's `notices` now (#1004), adjusted via worthTelling; null of an older process. */
  notices?(): Promise<NoticesCount | null>;
  /** Told each new value of it; returns what stops it. */
  onNotices?(listener: (now: NoticesCount) => void): () => void;
}

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

type Event = Record<string, unknown>;

/** One line's shared follow: its names' current values, and the boards on it. */
class Feed {
  readonly line: string;
  readonly boards = new Set<Board>();
  readonly names = new Map<string, Event>();
  synced = false;
  stream: { close(): void } | null = null;
  reopen: unknown = null;
  closed = false;

  constructor(line: string) {
    this.line = line;
  }
}

export class Boards {
  private readonly source: BoardSource;
  private readonly timers: Timers;
  private readonly feeds = new Map<string, Feed>();
  private readonly boards = new Set<Board>();
  private inboxNow: Inbox = { rev: null, proposals: [], joins: [] };
  private stopInbox: (() => void) | null = null;
  private forYouNow: ForYou | null = null;
  private stopForYou: (() => void) | null = null;
  /** The first asking for it, over. */
  private forYouFirst: Promise<void> = Promise.resolve();
  private noticesNow: NoticesCount | null = null;
  private stopNotices: (() => void) | null = null;
  /** The first asking for notices, over. */
  private noticesFirst: Promise<void> = Promise.resolve();
  private allTimer: unknown = null;
  /** The log.follow telling of the device's lines changing, while a board follows "all". */
  private lineWatch: { close(): void } | null = null;
  private watching = false;

  constructor(source: BoardSource, timers: Timers) {
    this.source = source;
    this.timers = timers;
  }

  /** A board.follow: its stream's result, and the board (events through `emit`). */
  async open(
    params: Record<string, unknown>,
    emit: (event: Event) => void,
  ): Promise<{ result: unknown; board: Board }> {
    const wanted = linesParam(params);
    const board = new Board(this, emit, this.timers, wanted === "all");
    this.boards.add(board);
    try {
      if (this.stopInbox === null) {
        this.stopInbox = this.source.onInboxRev(() => void this.refreshInbox());
        await this.refreshInbox(false);
      }
      if (this.stopForYou === null) {
        // Asked once, and waited for by every board that opens meanwhile; a value pushed before the
        // answer is there is the newer.
        let pushed = false;
        this.stopForYou = this.source.onForYou((now) => {
          pushed = true;
          this.forYouNow = now;
          for (const b of this.boards) b.emitForYou(now);
        });
        this.forYouFirst = this.source.forYou().then((now) => {
          if (!pushed) this.forYouNow = now;
        });
      }
      await this.forYouFirst;
      if (this.stopNotices === null && this.source.notices !== undefined) {
        let pushed = false;
        this.stopNotices =
          this.source.onNotices?.((now) => {
            pushed = true;
            this.noticesNow = now;
            for (const b of this.boards) b.emitNotices(now);
          }) ?? (() => {});
        this.noticesFirst = this.source.notices().then((now) => {
          if (!pushed) this.noticesNow = now;
        });
      }
      await this.noticesFirst;
      const lines = wanted === "all" ? await this.source.lines() : wanted;
      await board.follow(lines);
      await this.watchLines();
      this.scheduleAll();
      const for_you = this.forYouNow;
      const notices = this.noticesNow;
      return { result: { lines: board.lines(), inbox: this.inboxNow, for_you, notices }, board };
    } catch (err) {
      board.close();
      throw err;
    }
  }

  /** Stops everything (batolin ui ending). */
  stop(): void {
    for (const b of [...this.boards]) b.close();
    this.stopInbox?.();
    this.stopInbox = null;
    this.stopForYou?.();
    this.stopForYou = null;
    this.stopNotices?.();
    this.stopNotices = null;
    this.timers.clearTimeout(this.allTimer);
    this.lineWatch?.close();
    this.lineWatch = null;
  }

  // ---- for Board ----

  /** Puts `board` on `lines` (already checked against the cap by `room`). */
  async join(board: Board, line: string): Promise<void> {
    let feed = this.feeds.get(line);
    if (feed === undefined) {
      feed = new Feed(line);
      this.feeds.set(line, feed);
      feed.boards.add(board);
      try {
        await this.openFeed(feed);
      } catch (err) {
        feed.boards.delete(board);
        this.dropFeed(feed);
        throw err;
      }
      return;
    }
    feed.boards.add(board);
    // What the line's follow has given so far, as it was: this board's first screen.
    for (const status of feed.names.values()) board.event(line, { event: "state", status });
    if (feed.synced) board.event(line, { event: "synced" });
  }

  leave(board: Board, line: string): void {
    const feed = this.feeds.get(line);
    if (feed === undefined) return;
    feed.boards.delete(board);
    if (feed.boards.size === 0) this.dropFeed(feed);
  }

  /** Throws limit_reached when following `adding` more lines would pass BOARD_LINES_MAX. */
  room(adding: readonly string[]): void {
    const fresh = adding.filter((l) => !this.feeds.has(l));
    if (this.feeds.size + new Set(fresh).size > BOARD_LINES_MAX) {
      throw Object.assign(
        new Error(`batolin ui follows at most ${BOARD_LINES_MAX} lines at once`),
        { code: "limit_reached" },
      );
    }
  }

  closed(board: Board): void {
    this.boards.delete(board);
    if (!this.anyAll()) {
      this.lineWatch?.close();
      this.lineWatch = null;
    }
    if (this.boards.size === 0) {
      this.stopInbox?.();
      this.stopInbox = null;
      this.stopForYou?.();
      this.stopForYou = null;
      this.stopNotices?.();
      this.stopNotices = null;
      this.timers.clearTimeout(this.allTimer);
      this.allTimer = null;
    }
  }

  // ---- the lines' follows ----

  private async openFeed(feed: Feed): Promise<void> {
    const opened = await this.source.follow(feed.line, (e) => this.feedEvent(feed, e));
    if (feed.closed) {
      opened.close();
      return;
    }
    feed.stream = opened;
    void opened.ended.then(() => {
      if (feed.closed || feed.stream !== opened) return;
      // Opened again; its boards hear `lost`, then everything again.
      feed.stream = null;
      feed.synced = false;
      for (const b of feed.boards) b.event(feed.line, { event: "lost" });
      feed.reopen = this.timers.setTimeout(() => {
        feed.reopen = null;
        if (!feed.closed) void this.openFeed(feed).catch(() => this.retry(feed));
      }, REOPEN_MS);
    });
  }

  private retry(feed: Feed): void {
    if (feed.closed) return;
    feed.reopen = this.timers.setTimeout(() => {
      feed.reopen = null;
      if (!feed.closed) void this.openFeed(feed).catch(() => this.retry(feed));
    }, REOPEN_MS);
  }

  private feedEvent(feed: Feed, e: Event): void {
    const kind = e["event"];
    if (kind === "state") {
      const status = e["status"] as Event | undefined;
      const seat = status?.["seat"];
      if (typeof seat === "string" && status !== undefined) feed.names.set(seat, status);
    } else if (kind === "gone") {
      const seat = e["seat"];
      if (typeof seat === "string") feed.names.delete(seat);
    } else if (kind === "synced") {
      feed.synced = true;
    } else if (kind === "lost") {
      feed.synced = false;
    }
    for (const b of feed.boards) b.event(feed.line, e);
  }

  private dropFeed(feed: Feed): void {
    feed.closed = true;
    this.timers.clearTimeout(feed.reopen);
    feed.stream?.close();
    if (this.feeds.get(feed.line) === feed) this.feeds.delete(feed.line);
  }

  // ---- "all" and the inbox ----

  private anyAll(): boolean {
    return [...this.boards].some((b) => b.all);
  }

  /** The poll, only while a board follows "all" and the line events are not followed. */
  private scheduleAll(): void {
    if (this.allTimer !== null || this.lineWatch !== null || !this.anyAll()) return;
    this.allTimer = this.timers.setTimeout(() => {
      this.allTimer = null;
      void this.lookAtLines()
        .then(() => this.watchLines())
        .then(() => this.scheduleAll());
    }, ALL_LINES_MS);
  }

  /**
   * Follows the run log's `line` events while a board follows "all" (4.13): the poll stops while
   * they are followed; when the follow ends, the lines are looked at once (what it told of may be
   * missed) and the poll goes on, trying the follow again each time.
   */
  private async watchLines(): Promise<void> {
    if (this.lineWatch !== null || this.watching || !this.anyAll()) return;
    if (this.source.lineEvents === undefined) return;
    this.watching = true;
    try {
      const w = await this.source.lineEvents(() => void this.lookAtLines());
      if (!this.anyAll() || this.lineWatch !== null) {
        w.close();
        return;
      }
      this.lineWatch = w;
      this.timers.clearTimeout(this.allTimer);
      this.allTimer = null;
      void w.ended.then(() => {
        if (this.lineWatch !== w) return;
        this.lineWatch = null;
        void this.lookAtLines();
        this.scheduleAll();
      });
    } catch {
      // Not to be had now (an older local process, the connection): the poll goes on.
    } finally {
      this.watching = false;
    }
  }

  private async lookAtLines(): Promise<void> {
    try {
      const lines = await this.source.lines();
      for (const b of [...this.boards]) if (b.all) await b.update(lines).catch(() => {});
    } catch {
      // Not now: looked at again.
    }
  }

  private async refreshInbox(push = true): Promise<void> {
    try {
      this.inboxNow = await this.source.inbox();
    } catch {
      return;
    }
    if (!push) return;
    for (const b of this.boards) b.emitInbox(this.inboxNow);
  }
}

/** One board.follow stream: its lines, and its names' values merged per BOARD_MERGE_MS. */
export class Board {
  private readonly boards: Boards;
  private readonly emit: (event: Event) => void;
  private readonly timers: Timers;
  readonly all: boolean;
  private following = new Set<string>();
  /** A name's last value not yet sent, by line and name, with its timer. */
  private readonly pending = new Map<string, { line: string; status: Event; timer: unknown }>();
  private done = false;

  constructor(boards: Boards, emit: (event: Event) => void, timers: Timers, all: boolean) {
    this.boards = boards;
    this.emit = emit;
    this.timers = timers;
    this.all = all;
  }

  lines(): string[] {
    return [...this.following].sort();
  }

  /** Follows `lines` (the first set). */
  async follow(lines: readonly string[]): Promise<void> {
    this.boards.room(lines);
    for (const line of new Set(lines)) {
      this.following.add(line);
      await this.boards.join(this, line);
    }
  }

  /** The page's update, or "all"'s lines changing: the added followed, the dropped stopped. */
  async update(lines: readonly string[]): Promise<void> {
    const next = new Set(lines);
    const added = [...next].filter((l) => !this.following.has(l));
    const dropped = [...this.following].filter((l) => !next.has(l));
    if (added.length === 0 && dropped.length === 0) return;
    this.boards.room(added);
    for (const line of dropped) {
      this.following.delete(line);
      this.flushLine(line, false);
      this.boards.leave(this, line);
    }
    for (const line of added) {
      this.following.add(line);
      await this.boards.join(this, line);
    }
    this.emit({ type: "lines", lines: this.lines() });
  }

  /** An event of a line's follow (state, gone, synced, lost), as this board gives it. */
  event(line: string, e: Event): void {
    if (this.done || !this.following.has(line)) return;
    const kind = e["event"];
    if (kind === "state") {
      const status = e["status"] as Event;
      const key = `${line}\u0000${String(status["seat"])}`;
      const had = this.pending.get(key);
      if (had !== undefined) {
        had.status = status;
        return;
      }
      const entry = {
        line,
        status,
        timer: this.timers.setTimeout(() => {
          this.pending.delete(key);
          if (!this.done) this.emit({ type: "status", line, status: entry.status });
        }, BOARD_MERGE_MS),
      };
      this.pending.set(key, entry);
      return;
    }
    if (kind === "gone") {
      const key = `${line}\u0000${String(e["seat"])}`;
      const had = this.pending.get(key);
      if (had !== undefined) {
        this.timers.clearTimeout(had.timer);
        this.pending.delete(key);
      }
      this.emit({ type: "gone", line, seat: e["seat"], reason: e["reason"] });
      return;
    }
    if (kind === "synced") {
      // Its values first: the page draws the line once it has them all.
      this.flushLine(line, true);
      this.emit({ type: "synced", line });
      return;
    }
    if (kind === "lost") {
      this.flushLine(line, false);
      this.emit({ type: "lost", line });
    }
  }

  emitForYou(now: ForYou): void {
    if (!this.done) this.emit({ type: "for_you", ...now });
  }

  emitNotices(now: NoticesCount): void {
    if (!this.done) this.emit({ type: "notices", ...now });
  }

  emitInbox(inbox: Inbox): void {
    if (!this.done) this.emit({ type: "inbox", ...inbox });
  }

  close(): void {
    if (this.done) return;
    this.done = true;
    for (const p of this.pending.values()) this.timers.clearTimeout(p.timer);
    this.pending.clear();
    for (const line of this.following) this.boards.leave(this, line);
    this.following.clear();
    this.boards.closed(this);
  }

  /** The line's values waiting: sent now (`send`), or dropped. */
  private flushLine(line: string, send: boolean): void {
    for (const [key, p] of [...this.pending]) {
      if (p.line !== line) continue;
      this.timers.clearTimeout(p.timer);
      this.pending.delete(key);
      if (send) this.emit({ type: "status", line, status: p.status });
    }
  }
}

/** board.follow's `lines`: "all", or line names (at most BOARD_LINES_MAX); bad_request else. */
export function linesParam(params: Record<string, unknown>): readonly string[] | "all" {
  const lines = params["lines"];
  if (lines === "all") return "all";
  if (
    !Array.isArray(lines) ||
    lines.length > BOARD_LINES_MAX ||
    !lines.every((l) => typeof l === "string" && /^[a-z0-9_-]{1,64}$/.test(l))
  ) {
    throw Object.assign(new Error(`lines must be "all" or at most ${BOARD_LINES_MAX} line names`), {
      code: "bad_request",
    });
  }
  return lines as string[];
}
