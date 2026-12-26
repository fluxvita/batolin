// The main loop of an adapter whose host runs one process for each batch (4.14 `per_batch`): connect
// to the local process, attach, and on every scan report its instances' sessions
// (adapter.sessions) and their state (seat.report). When the connection goes, reconnect with
// backoff; one started by the local process stops instead. It never starts the local process.
//
// An instance is a session of the host's, reported with no pid: between two batches nothing of it
// runs. A launch's first batch makes the session and sends start.prompt; a `deliver` goes on with
// it, with the text as the local process framed it. One batch at a time in a session. What a batch
// is run with, and how, is the host's: PerBatchAdapter's abstract members.

import type { AdapterEvent, AdapterHello } from "./claude-code/link.ts";
import { type AdapterLink, type Connect, RequestError } from "./claude-code/link.ts";
import type {
  AdapterDeclaration,
  DeliverEvent,
  InstanceRef,
  LaunchEvent,
  LaunchStart,
} from "./claude-code/types.ts";
import { cwdPart } from "./claude-code/types.ts";

export interface PerBatchOptions {
  connect: Connect;
  /** The host's program as recorded in hosts.json (BATOLIN_HOST_EXE); else by PATH. */
  hostExe?: string | null;
  version: string;
  pid: number;
  /** Started by the local process: stops when its connection goes, or when refused `taken`. */
  builtin?: boolean;
  log: (line: string) => void;
  scanIntervalMs?: number;
  /** How often an unchanged state is reported again. */
  fullReportMs?: number;
  backoffMinMs?: number;
  backoffMaxMs?: number;
  now?: () => number;
  /** The longest one batch may run before it is ended. */
  batchTimeoutMs?: number;
}

/** What became of a batch, in the local process's terms. */
export interface BatchOutcome {
  /** The session it ran in; null when there is none yet. */
  sessionId: string | null;
  /** Whether it got into the session: `unknown` is not sent again (4.14 `unconfirmed`). */
  entered: "yes" | "no" | "unknown";
  /** Why it did not (4.14 `adapter.failed`'s code), and in words. */
  failure: string | null;
  error: string | null;
  /** The class of the error its turn ended with (4.16); null when it ended by itself. */
  turnError: string | null;
}

/** One batch to run. */
export interface Batch<Info> {
  info: Info;
  /** The session to go on with; null: a new one. */
  resume: string | null;
  prompt: string;
  /** Called once with the session's id when the batch is seen to be in it. */
  onRead: (sessionId: string) => void;
  /** What there is to note of it now (4.14 `host_note`), or null. */
  onNote: (note: string | null) => void;
  signal: AbortSignal;
  timeoutMs: number;
}

interface Instance {
  line: string;
  seat: string;
  instance: string;
  session_id: string;
}

/** How a seat's session reaches batolin (4.14 `launch`): its own endpoint, or why it has none. */
export interface Reach {
  socket: string | null;
  blocked: string | null;
}

/** The note (4.14 `host_note`) that holds between batches: what the next may do is not known yet. */
const LASTING = "read_only_for_now";

export abstract class PerBatchAdapter<Info extends { cwd: string }> {
  protected readonly o: Required<PerBatchOptions>;
  private link: AdapterLink | null = null;
  private stopped = false;
  private readonly stopSignal: Promise<null>;
  private signalStop: () => void = () => {};
  private wake: (() => void) | null = null;
  private scanTimer: ReturnType<typeof setInterval> | null = null;
  private scanning: Promise<void> | null = null;
  /** The instances the adapter is responsible for, by session id. */
  private readonly owned = new Map<string, Instance>();
  /** How each session's batches run, by session id. */
  private readonly launched = new Map<string, Info>();
  /** The batch running in a session, by its id: one at a time. */
  private readonly batches = new Map<string, AbortController>();
  /** Every batch running, one whose session has no id yet included. */
  private readonly running = new Map<AbortController, Promise<BatchOutcome>>();
  /** Turn batches waiting for their session, by its id, in order. */
  private readonly pending = new Map<string, DeliverEvent[]>();
  /** The state last reported for each instance, and when. */
  private readonly reported = new Map<string, { busy: boolean; note: string | null; at: number }>();
  /** What is noted of each batch, and of a session's last one where it holds until the next. */
  private readonly notes = new WeakMap<AbortController, string | null>();
  private readonly lastNote = new Map<string, string>();

  /** The host's declaration (4.14). */
  protected abstract declaration(): AdapterDeclaration;
  /** How a launch's batches run, or why they cannot (`bad_start`). */
  protected abstract runInfo(start: LaunchStart, reach: Reach): Info | string;
  /** Whether a session of the host may be named so. */
  protected abstract isSession(id: string): boolean;
  /** A new session's first prompt when the seat declares none. */
  protected abstract readonly firstPrompt: string;
  /** Runs a batch to its process's end; never rejects. */
  protected abstract runBatch(batch: Batch<Info>): Promise<BatchOutcome>;
  /** The account a session is of, by the host's own variables; {} for the default one. */
  protected abstract accountOf(info: Info): Record<string, string>;

  constructor(options: PerBatchOptions) {
    this.o = {
      hostExe: null,
      batchTimeoutMs: 2 * 60 * 60 * 1000,
      builtin: false,
      scanIntervalMs: 5_000,
      fullReportMs: 60_000,
      backoffMinMs: 1_000,
      backoffMaxMs: 30_000,
      now: Date.now,
      ...options,
    };
    this.stopSignal = new Promise<null>((resolve) => {
      this.signalStop = () => resolve(null);
    });
  }

  /** The instances the adapter is responsible for right now. */
  instances(): Instance[] {
    return [...this.owned.values()];
  }

  hello(): AdapterHello {
    return {
      op: "hello",
      v: 1,
      client: { kind: "adapter", version: this.o.version },
      pid: this.o.pid,
      adapter: this.declaration(),
    };
  }

  /** Runs until stop(): connects, attaches, and reconnects with backoff. */
  async run(): Promise<void> {
    let backoff = this.o.backoffMinMs;
    while (!this.stopped) {
      const startedAt = this.o.now();
      try {
        await this.session();
      } catch (error) {
        this.o.log(`connection: ${(error as Error).message}`);
        if (this.o.builtin && error instanceof RequestError && error.code === "taken") {
          this.o.log("refused taken: the adapter started by the local process stops");
          this.stop();
          break;
        }
      }
      if (this.o.builtin && !this.stopped) {
        this.o.log("the connection inherited from the local process is gone; stopping");
        this.stop();
        break;
      }
      if (this.stopped) break;
      if (this.o.now() - startedAt > this.o.backoffMaxMs) backoff = this.o.backoffMinMs;
      await this.pause(backoff);
      backoff = Math.min(backoff * 2, this.o.backoffMaxMs);
    }
    // The batches stop() ended are gone, or killed, before the adapter is.
    // Whatever one of them throws is told where it was run.
    await Promise.allSettled(this.running.values());
  }

  stop(): void {
    this.stopped = true;
    // Nothing of batolin's runs on after its adapter: every batch is ended.
    for (const c of this.running.keys()) c.abort();
    this.signalStop();
    this.link?.close();
    this.wake?.();
  }

  private pause(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.wake = done;
    }).finally(() => {
      this.wake = null;
    });
  }

  private async session(): Promise<void> {
    const connecting = this.o.connect(this.hello());
    const link = await Promise.race([connecting, this.stopSignal]);
    if (link === null || this.stopped) {
      link?.close();
      connecting.then(
        (late) => late.close(),
        () => {},
      );
      return;
    }
    this.link = link;
    try {
      await link.attach((event) => this.onEvent(event));
      if (this.stopped) return;
      this.scanTimer = setInterval(() => void this.scanOnce(), this.o.scanIntervalMs);
      void this.scanOnce();
      await link.closed;
    } finally {
      if (this.scanTimer !== null) clearInterval(this.scanTimer);
      this.scanTimer = null;
      this.link = null;
      link.close();
    }
  }

  /** Handles one stream event. Returns when the work it started is done (tests await it). */
  onEvent(event: AdapterEvent): Promise<void> {
    switch (event.event) {
      case "instances":
        // Reported anew after a reconnect (4.14); a session goes on as it was launched.
        this.owned.clear();
        this.reported.clear();
        for (const ref of event.instances) {
          this.own(ref);
          if (ref.launch === undefined) continue;
          const info = this.runInfo(ref.launch.start, reachOf(ref.launch));
          if (typeof info !== "string") this.launched.set(ref.session_id, info);
        }
        return Promise.resolve();
      case "assigned":
        this.own(event);
        return Promise.resolve();
      case "launch":
        return this.launch(event);
      case "stop":
        return this.stopInstance(event);
      case "deliver":
        return this.deliver(event);
      case "end":
        this.link?.close();
        return Promise.resolve();
      default:
        return Promise.resolve();
    }
  }

  private own(ref: InstanceRef): void {
    this.owned.set(ref.session_id, {
      line: ref.line,
      seat: ref.seat,
      instance: ref.instance,
      session_id: ref.session_id,
    });
  }

  private async tryRequest(op: string, params: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.link?.request(op, params);
    } catch (error) {
      this.o.log(`${op}: ${(error as Error).message}`);
      return undefined;
    }
  }

  /** Runs a batch, kept in `running` until it is over. */
  private runOne(
    b: Omit<Batch<Info>, "timeoutMs" | "signal" | "onNote">,
    controller: AbortController,
  ) {
    const { batchTimeoutMs: timeoutMs } = this.o;
    const onNote = (note: string | null) => {
      this.notes.set(controller, note);
      for (const [id, c] of this.batches) if (c === controller) void this.reportState(id);
    };
    const batch = this.runBatch({
      ...b,
      ...{ timeoutMs, onNote, signal: controller.signal },
    }).finally(() => this.running.delete(controller));
    this.running.set(controller, batch);
    return batch;
  }

  /**
   * A launch (4.8): a new session gets start.prompt; a resume goes on with the session named.
   * Reported started once the batch is in the session, with its id; failed when it never did,
   * with the class of the failure (4.14 `adapter.failed`).
   */
  private async launch(event: LaunchEvent): Promise<void> {
    const failed = (code: string, reason: string) =>
      this.tryRequest("adapter.failed", { launch: event.launch, reason, code });
    if (this.stopped) return;
    const info = this.runInfo(event.start, reachOf(event));
    if (typeof info === "string") {
      await failed("bad_start", info);
      return;
    }
    if (event.resume !== null && !this.isSession(event.resume)) {
      await failed("bad_resume", "not a session id of this host");
      return;
    }
    if (event.resume !== null && this.batches.has(event.resume)) {
      await failed("still_running", "a batch of this session is running");
      return;
    }
    const controller = new AbortController();
    if (event.resume !== null) this.batches.set(event.resume, controller);
    let reported: Promise<unknown> = Promise.resolve();
    let result: BatchOutcome;
    try {
      result = await this.runOne(
        {
          info,
          resume: event.resume,
          prompt: event.start.prompt.trim() === "" ? this.firstPrompt : event.start.prompt,
          onRead: (id) => {
            this.batches.set(id, controller);
            this.launched.set(id, info);
            reported = this.reportStarted(event, id);
          },
        },
        controller,
      );
    } catch (error) {
      // Not left as running, or the session could never be gone on with; and nothing of it runs on
      // beside the next. The link reports it (wire.ts).
      controller.abort();
      for (const [id, c] of this.batches) if (c === controller) this.batches.delete(id);
      throw error;
    }
    await reported;
    const read = result.entered === "yes";
    if (!read)
      await failed(
        result.failure ?? "not_started",
        result.error ?? "the first batch was not taken",
      );
    const id = read ? result.sessionId : event.resume;
    if (id !== null) this.batchDone(id, result, controller);
  }

  private async reportStarted(event: LaunchEvent, sessionId: string): Promise<void> {
    const r = (await this.tryRequest("adapter.started", {
      launch: event.launch,
      session_id: sessionId,
      pid: null,
      capabilities: { push: [...this.declaration().default_capabilities.push], confirms: false },
    })) as { instance?: string } | undefined;
    if (typeof r?.instance !== "string") return;
    this.owned.set(sessionId, {
      line: event.line,
      seat: event.seat,
      instance: r.instance,
      session_id: sessionId,
    });
    await this.reportState(sessionId);
  }

  private batchDone(id: string, result: BatchOutcome, controller: AbortController): void {
    if (this.batches.get(id) === controller) this.batches.delete(id);
    // That it only read holds until the next is looked at; what its host was at is over with it.
    if (this.notes.get(controller) === LASTING) this.lastNote.set(id, LASTING);
    else this.lastNote.delete(id);
    const why = result.failure ?? (result.turnError && `the turn failed, ${result.turnError}`);
    if (why) this.o.log(`batch of ${id}: ${why}${result.error ? ` (${result.error})` : ""}`);
    // How its turn ended (4.14 `turn`); a batch that began none ended none.
    void this.reportState(id, result.entered === "no" ? undefined : { error: result.turnError });
    this.pump(id);
  }

  /** A turn batch: queued for its session, sent once no batch of ours runs in it. */
  private async deliver(event: DeliverEvent): Promise<void> {
    if (event.mode !== "turn") {
      await this.ack(event, "mode_not_supported");
      return;
    }
    if (!this.launched.has(event.session_id)) {
      await this.ack(event, "not_started_by_batolin");
      return;
    }
    const queue = this.pending.get(event.session_id) ?? [];
    queue.push(event);
    this.pending.set(event.session_id, queue);
    this.pump(event.session_id);
  }

  private async ack(
    event: DeliverEvent,
    reason: string,
    stage: "failed" | "unconfirmed" = "failed",
  ): Promise<void> {
    this.o.log(`deliver ${event.line}:${event.seat} ${event.instance}: ${stage} (${reason})`);
    await this.tryRequest("inbox.ack", {
      line: event.line,
      seat: event.seat,
      instance: event.instance,
      ids: event.ids,
      stage,
      reason,
    });
  }

  /** Sends a session's next waiting batch when no batch of ours runs in it. */
  private pump(id: string): void {
    if (this.batches.has(id) || this.stopped) return;
    const info = this.launched.get(id);
    const event = this.pending.get(id)?.shift();
    if (info === undefined || event === undefined) {
      this.pending.delete(id);
      return;
    }
    const controller = new AbortController();
    this.batches.set(id, controller);
    void this.sendBatch(id, event, info, controller);
  }

  private async sendBatch(
    id: string,
    event: DeliverEvent,
    info: Info,
    controller: AbortController,
  ): Promise<void> {
    let read = false;
    const onRead = () => {
      read = true;
    };
    const run = async () =>
      this.runOne({ info, resume: id, prompt: event.text, onRead }, controller);
    // Nobody else hears of what it throws, and the process would end with every other seat's batch.
    // Sent again only where it had not got into the session: else it would be done twice.
    const batch = run().catch((error: unknown): BatchOutcome => {
      controller.abort();
      return {
        sessionId: id,
        entered: read ? "yes" : "no",
        failure: read ? null : "not_started",
        error: error instanceof Error ? error.message : String(error),
        turnError: read ? "unknown" : null,
      };
    });
    await this.reportState(id);
    const result = await batch;
    if (result.entered === "no") await this.ack(event, result.failure ?? "not_started");
    else if (result.entered === "unknown") await this.ack(event, "interrupted", "unconfirmed");
    this.batchDone(id, result, controller);
  }

  /** stop (4.8): the running batch ended, what waits dropped, the instance reported exited. */
  private async stopInstance(ref: InstanceRef): Promise<void> {
    this.batches.get(ref.session_id)?.abort();
    this.pending.delete(ref.session_id);
    this.owned.delete(ref.session_id);
    this.launched.delete(ref.session_id);
    this.reported.delete(ref.session_id);
    await this.tryRequest("adapter.exited", {
      line: ref.line,
      seat: ref.seat,
      instance: ref.instance,
    });
  }

  /** One scan; scans do not overlap. */
  scanOnce(): Promise<void> {
    if (this.scanning !== null) return this.scanning;
    if (this.link === null) return Promise.resolve();
    const link = this.link;
    this.scanning = this.scan(link).finally(() => {
      this.scanning = null;
    });
    return this.scanning;
  }

  /**
   * Reports the instances' sessions, then each one's state. No environment is `listed` in full: none
   * is taken for gone; one deleted in the host shows at its next batch, as `bad_resume`.
   */
  private async scan(link: AdapterLink): Promise<void> {
    try {
      await link.request("adapter.sessions", {
        sessions: [...this.owned.values()]
          .filter((i) => this.launched.has(i.session_id))
          .map((i) => ({
            session_id: i.session_id,
            pid: null,
            name: null,
            status: null,
            state: null,
            host_env: this.envOf(i.session_id),
            // Each batch runs there.
            ...cwdPart(this.launched.get(i.session_id)?.cwd),
          })),
        listed: [],
      });
      for (const id of [...this.owned.keys()]) await this.reportState(id);
    } catch (error) {
      this.o.log(`scan: ${(error as Error).message}`);
    }
  }

  private envOf(id: string): Record<string, string> {
    const info = this.launched.get(id);
    return info === undefined ? {} : this.accountOf(info);
  }

  /**
   * An instance's state (4.7): working while a batch of ours runs, idle between batches; never
   * blocked, for nobody is waited for. Sent when it changes, and again every fullReportMs.
   */
  private async reportState(id: string, ended?: { error: string | null }): Promise<void> {
    const i = this.owned.get(id);
    if (i === undefined || this.link === null) return;
    const busy = this.batches.has(id);
    const running = this.batches.get(id);
    // Until this one has said whether there is something, the last one's holds.
    const said = running === undefined ? undefined : this.notes.get(running);
    const note = said === undefined ? (this.lastNote.get(id) ?? null) : said;
    const last = this.reported.get(id);
    // Later than the one before, also within a millisecond: a turn that starts right after one
    // that failed is newer than the failure (4.16).
    const seq = Math.max(this.o.now(), (last?.at ?? 0) + 1);
    const same = last?.busy === busy && last.note === note;
    if (ended === undefined && same && seq - last.at < this.o.fullReportMs) return;
    // Kept before it is answered: the next change may come meanwhile, and is told by this one.
    this.reported.set(id, { busy, note, at: seq });
    try {
      await this.link.request("seat.report", {
        line: i.line,
        seat: i.seat,
        instance: i.instance,
        seq,
        observed: {
          ...(busy
            ? { host_status: "busy", host_state: "working" }
            : { host_status: "idle", host_state: "idle" }),
          ...(note === null ? {} : { host_note: note }),
          ...(ended === undefined ? {} : { turn: "end" }),
          ...(ended === undefined || ended.error === null ? {} : { error: ended.error }),
        },
      });
    } catch (error) {
      if (error instanceof RequestError && error.code === "not_found") {
        this.owned.delete(id);
        this.reported.delete(id);
        return;
      }
      // Not taken: reported again at the next scan, whatever it was.
      if (this.reported.get(id)?.at === seq) this.reported.delete(id);
      this.o.log(`seat.report ${i.seat}: ${(error as Error).message}`);
    }
  }
}

const reachOf = (launch: LaunchEvent): Reach => ({
  socket: launch.seat_socket ?? null,
  blocked: launch.reply_blocked ?? null,
});
