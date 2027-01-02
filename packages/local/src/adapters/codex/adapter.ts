// The Codex adapter's main loop (4.14 "适配器"; research/codex-probes §9): connect to the local
// process, attach, and on every scan report its instances' sessions (adapter.sessions) and their
// state (seat.report). When the connection goes, reconnect with backoff; the one started by the
// local process stops instead. The adapter never starts the local process.
//
// An instance is a Codex session (`per_batch`), reported with no pid: between two batches nothing
// of it runs. Each batch is a `codex exec` (batch.ts): a launch's first one makes the session,
// whose id Codex chooses, and sends start.prompt; a `deliver` (turn only) resumes it with the
// batch's text, as the local process framed it. One batch at a time in a session.
//
// Not here yet: the sessions a person opens (through Codex's app server) and signals beyond
// context usage. Approvals never reach the adapter: exec refuses them itself.

import { homedir } from "node:os";
import { join } from "node:path";
import type { AdapterEvent, AdapterHello } from "../claude-code/link.ts";
import { type AdapterLink, type Connect, RequestError } from "../claude-code/link.ts";
import type { DeliverEvent, InstanceRef, LaunchEvent, LaunchStart } from "../claude-code/types.ts";
import { cwdPart } from "../claude-code/types.ts";
import { hostCommand } from "../host-command.ts";
import { AmbiguousRecord, TranscriptStreams } from "../transcript.ts";
import { type BatchOptions, type BatchResult, runBatch, SESSION_ID } from "./batch.ts";
import {
  DEFAULT_PERMISSION_MODE,
  declaration,
  PUSH,
  SANDBOX_MODES,
  SOCKET_OPTION,
} from "./declaration.ts";
import { optionProblem, sandboxOption } from "./sandbox.ts";
import {
  type CodexRecord,
  codexParser,
  findRecord,
  type RolloutStat,
  readLatestContext,
} from "./transcript.ts";

export interface CodexOptions {
  connect: Connect;
  /** The codex recorded in hosts.json (BATOLIN_HOST_EXE), run for a seat's `codex`; else PATH. */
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
  /** Runs one batch (batch.ts runBatch); replaced in tests. */
  runBatch?: (o: BatchOptions) => Promise<BatchResult>;
  /** The longest one batch may run before it is ended. */
  batchTimeoutMs?: number;
  /** Finds a session's rollout record (transcript.ts findRecord); replaced in tests. */
  findRecord?: (codexHome: string, sessionId: string) => Promise<CodexRecord | null>;
  /** Reads the latest context from a rollout (transcript.ts readLatestContext); replaced in tests. */
  readLatestContext?: typeof readLatestContext;
  /** How often a followed record is looked at for new lines. */
  transcriptPollMs?: number;
}

/** A launch's first prompt when the seat declares no start.prompt: exec refuses a blank one. */
export const DEFAULT_START_PROMPT = "You are a batolin seat. Run batolin guide.";

interface Instance {
  line: string;
  seat: string;
  instance: string;
  session_id: string;
}

/** How the batches of a session run: its launch's start. */
export interface RunInfo {
  exe: string;
  extraArgs: string[];
  cwd: string;
  env: Record<string, string>;
  sandbox: string;
  /** Its own endpoint (4.14), which the sandbox lets through; null: it cannot reach batolin. */
  socket: string | null;
  model: string | null;
}

export class CodexAdapter {
  private readonly o: Required<CodexOptions>;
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
  private readonly launched = new Map<string, RunInfo>();
  /** The batch running in a session, by its id: one at a time. */
  private readonly batches = new Map<string, AbortController>();
  /** Every batch running, one whose session has no id yet included. */
  private readonly running = new Map<AbortController, Promise<BatchResult>>();
  /** Turn batches waiting for their session, by its id, in order. */
  private readonly pending = new Map<string, DeliverEvent[]>();
  /** The state last reported for each instance, and when. */
  private readonly reported = new Map<string, { busy: boolean; at: number }>();
  /** The highest seat.report seq sent per instance (shared by status and context reports). */
  private readonly lastSeq = new Map<string, number>();
  /** Cached rollout path, stat, and last reported context JSON per session id. */
  private readonly contextCache = new Map<
    string,
    { instance: string; record: CodexRecord | null; stat?: RolloutStat; lastKey: string | null }
  >();
  /** Per-session serialization chain so batchDone and scanOnce never overlap context reads. */
  private readonly contextInFlight = new Map<string, Promise<void>>();
  /** True once an older local process refuses adapter context_window reports (reset on reconnect). */
  private contextUnsupported = false;

  /** The records being followed for the local process (4.14 `transcript.open`). */
  private readonly transcripts: TranscriptStreams;

  constructor(options: CodexOptions) {
    this.o = {
      hostExe: null,
      runBatch,
      batchTimeoutMs: 2 * 60 * 60 * 1000,
      builtin: false,
      scanIntervalMs: 5_000,
      fullReportMs: 60_000,
      backoffMinMs: 1_000,
      backoffMaxMs: 30_000,
      now: Date.now,
      findRecord,
      readLatestContext,
      transcriptPollMs: 500,
      ...options,
    };
    this.transcripts = new TranscriptStreams({
      request: async (op, params) => {
        if (this.link === null) throw new Error("not connected");
        return this.link.request(op, params);
      },
      pollMs: this.o.transcriptPollMs,
    });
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
      adapter: declaration(),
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
    await Promise.all(this.running.values());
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
    this.contextUnsupported = false;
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
      // What was followed for this connection's streams ends with it.
      this.transcripts.stopAll();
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
        this.lastSeq.clear();
        this.contextCache.clear();
        this.contextUnsupported = false;
        for (const ref of event.instances) {
          this.own(ref);
          if (ref.launch === undefined) continue;
          const info = runInfo(ref.launch.start, this.o.hostExe, ref.launch.seat_socket);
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
      case "transcript.open":
        return this.openTranscript(event).catch((e) =>
          this.o.log(`transcript.open: ${(e as Error).message}`),
        );
      case "transcript.close":
        this.transcripts.stop(event.tid);
        return Promise.resolve();
      case "end":
        this.link?.close();
        return Promise.resolve();
      default:
        return Promise.resolve();
    }
  }

  private own(ref: InstanceRef): void {
    this.setOwned({
      line: ref.line,
      seat: ref.seat,
      instance: ref.instance,
      session_id: ref.session_id,
    });
  }

  private setOwned(next: Instance): void {
    const prev = this.owned.get(next.session_id);
    this.owned.set(next.session_id, next);
    if (prev === undefined || prev.instance !== next.instance) {
      this.reported.delete(next.session_id);
      this.lastSeq.delete(next.session_id);
      this.contextCache.delete(next.session_id);
    }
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
  private runOne(o: Omit<BatchOptions, "timeoutMs" | "signal">, controller: AbortController) {
    const { batchTimeoutMs: timeoutMs } = this.o;
    const batch = this.o
      .runBatch({ ...o, timeoutMs, signal: controller.signal })
      .finally(() => this.running.delete(controller));
    this.running.set(controller, batch);
    return batch;
  }

  /**
   * A launch (4.8): a new session gets start.prompt; a resume goes on with the session named.
   * Reported started once Codex began the turn, with the id it gave; failed when it never did,
   * with the class of the failure (4.14 `adapter.failed`).
   */
  private async launch(event: LaunchEvent): Promise<void> {
    const failed = (code: string, reason: string) =>
      this.tryRequest("adapter.failed", { launch: event.launch, reason, code });
    if (this.stopped) return;
    const info = runInfo(event.start, this.o.hostExe, event.seat_socket);
    if (typeof info === "string") {
      await failed("bad_start", info);
      return;
    }
    if (event.resume !== null && !SESSION_ID.test(event.resume)) {
      await failed("bad_resume", "not a Codex session id");
      return;
    }
    if (event.resume !== null && this.batches.has(event.resume)) {
      await failed("still_running", "a batch of this session is running");
      return;
    }
    const controller = new AbortController();
    if (event.resume !== null) this.batches.set(event.resume, controller);
    let reported: Promise<unknown> = Promise.resolve();
    let result: BatchResult;
    try {
      result = await this.runOne(
        {
          ...info,
          resume: event.resume,
          prompt: event.start.prompt.trim() === "" ? DEFAULT_START_PROMPT : event.start.prompt,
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
      // beside the next. The link reports it.
      controller.abort();
      for (const [id, c] of this.batches) if (c === controller) this.batches.delete(id);
      throw error;
    }
    await reported;
    if (!result.read) {
      const why = result.error ?? "Codex did not take the first batch";
      const code = result.failure ?? "not_started";
      // It ran and gave up before a session: its options may be what it does not take. How an
      // administrator's refusal looks is not known (4.11), so it is told as a possibility.
      const refused =
        info.socket !== null &&
        result.exit !== null &&
        (code === "not_started" || /^Error: permissions profile /.test(why));
      await failed(
        refused ? "bad_start" : code,
        code === "not_logged_in"
          ? `${why}: run ${loginCommand(info)}`
          : refused
            ? `${why} (if this Codex, or its administrator's settings, does not take a permission profile of batolin's, set start.options.${SOCKET_OPTION} to deny: the seat then receives and cannot answer)`
            : why,
      );
    }
    const id = result.read ? result.sessionId : event.resume;
    if (id !== null) this.batchDone(id, result, controller);
  }

  private async reportStarted(event: LaunchEvent, sessionId: string): Promise<void> {
    const r = (await this.tryRequest("adapter.started", {
      launch: event.launch,
      session_id: sessionId,
      pid: null,
      capabilities: { push: [...PUSH], confirms: false },
    })) as { instance?: string } | undefined;
    if (typeof r?.instance !== "string") return;
    this.setOwned({
      line: event.line,
      seat: event.seat,
      instance: r.instance,
      session_id: sessionId,
    });
    await this.reportState(sessionId);
  }

  private batchDone(id: string, result: BatchResult, controller: AbortController): void {
    if (this.batches.get(id) === controller) this.batches.delete(id);
    const why = result.timedOut
      ? "timed out"
      : (result.failure ??
        (result.turn === "failed"
          ? `turn failed, ${result.turnFailure}`
          : result.turn === null
            ? "the turn did not end"
            : null));
    if (why !== null)
      this.o.log(`batch of ${id}: ${why}${result.error ? ` (${result.error})` : ""}`);
    // How its turn ended (4.14 `turn`); a batch that began none ended none. With no event for the
    // end it was interrupted: an error, which one is not known.
    const error = result.turn === "completed" ? null : (result.turnFailure ?? "unknown");
    void this.reportState(id, result.read ? { error } : undefined).then(() =>
      this.reportContext(id),
    );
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
    info: RunInfo,
    controller: AbortController,
  ): Promise<void> {
    // A person may have this session open in Codex's TUI: exec does not say so (item 2).
    let read = false;
    const onRead = () => {
      read = true;
    };
    const run = async () =>
      this.runOne({ ...info, resume: id, prompt: event.text, onRead }, controller);
    // Nobody else hears of what it throws (#919): the adapter would end, and its other seats' turns
    // with it. Sent again only where the session did not have it yet. That holds because runBatch
    // throws nothing once Codex is started: from then on the message may be in the session, seen or
    // not.
    const batch = run().catch((error: unknown): BatchResult => {
      controller.abort();
      return {
        ...{ sessionId: read ? id : null, read, failure: read ? null : "not_started" },
        ...{ turn: read ? "failed" : null, turnFailure: read ? "unknown" : null },
        ...{
          timedOut: false,
          exit: null,
          signal: null,
          error: error instanceof Error ? error.message : String(error),
        },
      };
    });
    await this.reportState(id);
    const result = await batch;
    if (!result.read) {
      const why = result.failure ?? "not_started";
      // Codex had the session open and its turn was not seen to begin: the text may be in it by
      // now. Not sent again (4.14), unless Codex said why it did not take it.
      const uncertain = why === "not_started" && result.sessionId !== null;
      await this.ack(event, uncertain ? "interrupted" : why, uncertain ? "unconfirmed" : "failed");
    }
    this.batchDone(id, result, controller);
  }

  /** stop (4.8): the running batch ended, what waits dropped, the instance reported exited. */
  private async stopInstance(ref: InstanceRef): Promise<void> {
    this.batches.get(ref.session_id)?.abort();
    this.pending.delete(ref.session_id);
    this.owned.delete(ref.session_id);
    this.launched.delete(ref.session_id);
    this.reported.delete(ref.session_id);
    this.lastSeq.delete(ref.session_id);
    this.contextCache.delete(ref.session_id);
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
   * Reports the instances' sessions, then each one's state. No environment is `listed` in full:
   * where Codex keeps a session that exec made is not measured (§7 item 1), so none is taken for
   * gone; one deleted in Codex shows at its next batch, as `bad_resume`.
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
      for (const id of [...this.owned.keys()]) {
        await this.reportState(id);
        await this.reportContext(id);
      }
    } catch (error) {
      this.o.log(`scan: ${(error as Error).message}`);
    }
  }

  /**
   * 4.14 `transcript.open`: follows the session's rollout, read-only, for an instance this adapter
   * holds; any other, or one with no record yet, ends at once as `gone`.
   */
  private async openTranscript(e: {
    tid: string;
    instance: string;
    session_id: string;
    tail: number;
  }): Promise<void> {
    let record: CodexRecord | null = null;
    const env = this.launched.get(e.session_id)?.env;
    if (env !== undefined && this.owned.get(e.session_id)?.instance === e.instance) {
      const home = env["CODEX_HOME"] || join(env["HOME"] || homedir(), ".codex");
      try {
        record = await this.o.findRecord(home, e.session_id);
      } catch (error) {
        if (!(error instanceof AmbiguousRecord)) throw error;
        await this.transcripts.fail(e.tid, "unreadable");
        return;
      }
    }
    await this.transcripts.start(e, record?.path ?? null, codexParser, record?.framing);
  }

  /** A session's account environment: its launch's CODEX_HOME; {} for the default account. */
  private envOf(id: string): Record<string, string> {
    const home = this.launched.get(id)?.env["CODEX_HOME"];
    return home ? { CODEX_HOME: home } : {};
  }

  private nextSeq(id: string): number {
    const prev = this.lastSeq.get(id) ?? 0;
    const next = Math.max(this.o.now(), prev + 1);
    this.lastSeq.set(id, next);
    return next;
  }

  /**
   * Reads the session's newest `token_count` event from its rollout and reports it as a
   * signal-only `seat.report` (`observed.context_window`, 4.7, 0033). Zero file reads when the
   * rollout's `(mtimeMs, size)` is unchanged; backfills idle sessions immediately after restart.
   * Serialized per session so `batchDone` and `scanOnce` never overlap reads or reports.
   */
  private reportContext(id: string): Promise<void> {
    const prev = this.contextInFlight.get(id) ?? Promise.resolve();
    const tracked = prev
      .catch(() => {})
      .then(() => this.runReportContext(id))
      .finally(() => {
        if (this.contextInFlight.get(id) === tracked) {
          this.contextInFlight.delete(id);
        }
      });
    this.contextInFlight.set(id, tracked);
    return tracked;
  }

  private async runReportContext(id: string): Promise<void> {
    if (this.contextUnsupported) return;
    const i = this.owned.get(id);
    const env = this.launched.get(id)?.env;
    const link = this.link;
    if (i === undefined || env === undefined || link === null) return;
    const home = env["CODEX_HOME"] || join(env["HOME"] || homedir(), ".codex");
    const rawCached = this.contextCache.get(id);
    const cached = rawCached?.instance === i.instance ? rawCached : undefined;
    let record = cached?.record ?? null;
    let stat = cached?.stat;
    if (record === null) {
      try {
        record = await this.o.findRecord(home, id);
      } catch {
        return;
      }
      if (record === null) return;
      stat = undefined;
    }
    let read = await this.o.readLatestContext(record, stat);
    if (read === null) {
      // Rollout may have rotated (e.g. `.jsonl` -> `.jsonl.zst`); resolve once more.
      try {
        record = await this.o.findRecord(home, id);
      } catch {
        if (this.contextCache.get(id)?.instance === i.instance) this.contextCache.delete(id);
        return;
      }
      if (record === null) {
        if (this.contextCache.get(id)?.instance === i.instance) this.contextCache.delete(id);
        return;
      }
      read = await this.o.readLatestContext(record);
      if (read === null) return;
    }
    if (this.owned.get(id)?.instance !== i.instance || this.link !== link) return;
    if (read.unchanged) return;
    if (read.context === null) {
      this.contextCache.set(id, {
        instance: i.instance,
        record,
        stat: read.stat,
        lastKey: cached?.lastKey ?? null,
      });
      return;
    }
    const key = JSON.stringify(read.context);
    this.contextCache.set(id, { instance: i.instance, record, stat: read.stat, lastKey: key });
    if (cached?.lastKey === key) return;
    const seq = this.nextSeq(id);
    try {
      await link.request("seat.report", {
        line: i.line,
        seat: i.seat,
        instance: i.instance,
        seq,
        observed: { context_window: read.context },
      });
    } catch (error) {
      if (error instanceof RequestError && error.code === "not_found") {
        if (this.owned.get(id)?.instance === i.instance) {
          this.owned.delete(id);
          this.reported.delete(id);
          this.lastSeq.delete(id);
          this.contextCache.delete(id);
        }
        return;
      }
      if (error instanceof RequestError && error.code === "not_allowed") {
        if (!this.contextUnsupported) {
          this.o.log(`seat.report context_window: ${error.message}`);
        }
        this.contextUnsupported = true;
        return;
      }
      const cur = this.contextCache.get(id);
      if (cur?.instance === i.instance && cur.lastKey === key) this.contextCache.delete(id);
      this.o.log(`seat.report ${i.seat}: ${(error as Error).message}`);
    }
  }

  /**
   * An instance's state (4.7): working while a batch of ours runs, idle between batches; never
   * blocked, exec waiting on no one. Sent when it changes, and again every fullReportMs.
   */
  private async reportState(id: string, ended?: { error: string | null }): Promise<void> {
    const i = this.owned.get(id);
    if (i === undefined || this.link === null) return;
    const busy = this.batches.has(id);
    const last = this.reported.get(id);
    // Later than the one before, also within a millisecond: a turn that starts right after one
    // that failed is newer than the failure (4.16).
    const now = this.o.now();
    if (ended === undefined && last?.busy === busy && now - last.at < this.o.fullReportMs) return;
    const seq = this.nextSeq(id);
    // Kept before it is answered: the next change may come meanwhile, and is told by this one.
    this.reported.set(id, { busy, at: seq });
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
          ...(ended === undefined ? {} : { turn: "end" }),
          ...(ended === undefined || ended.error === null ? {} : { error: ended.error }),
        },
      });
    } catch (error) {
      if (error instanceof RequestError && error.code === "not_found") {
        this.owned.delete(id);
        this.reported.delete(id);
        this.lastSeq.delete(id);
        this.contextCache.delete(id);
        return;
      }
      // Not taken: reported again at the next scan, whatever it was.
      if (this.reported.get(id)?.at === seq) this.reported.delete(id);
      this.o.log(`seat.report ${i.seat}: ${(error as Error).message}`);
    }
  }
}

/** The command a person logs in to an account with; batolin never does. */
export function loginCommand(info: Pick<RunInfo, "env">): string {
  const home = info.env["CODEX_HOME"];
  return home ? `CODEX_HOME='${home.replaceAll("'", "'\\''")}' codex login` : "codex login";
}

/** A launch's start as its batches' run info, or why it cannot run. */
export function runInfo(
  start: LaunchStart,
  hostExe: string | null = null,
  socket: string | null = null,
): RunInfo | string {
  const argv0 = start.argv[0];
  if (argv0 === undefined || argv0 === "") return "start.argv is empty";
  const extraArgs = start.argv.slice(1);
  // Options only: a word here would be exec's prompt, and `exec` itself is added by the adapter.
  if (extraArgs[0] !== undefined && !extraArgs[0].startsWith("-")) {
    return `start.argv is codex and options of codex exec, not ${JSON.stringify(extraArgs[0])}`;
  }
  // None written: the strictest, never the default of the user's own Codex settings (4.11).
  const mode = start.permission_mode ?? DEFAULT_PERMISSION_MODE;
  if (!(SANDBOX_MODES as readonly string[]).includes(mode)) {
    return `start.permission_mode is not a Codex sandbox mode: ${mode}`;
  }
  const option = sandboxOption(extraArgs);
  if (option !== null) return optionProblem(option);
  // `codex` as such: the one recorded (4.14); a path, as written.
  const { exe, env } = hostCommand(argv0, "codex", hostExe, { ...start.env });
  return {
    exe,
    extraArgs,
    cwd: start.cwd,
    env,
    sandbox: mode,
    socket,
    model: start.options?.["model"] || null,
  };
}
