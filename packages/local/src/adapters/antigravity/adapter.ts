// The Antigravity adapter's main loop (specification 4.11 "Antigravity", 4.14 "适配器"): connect
// to the local process, attach, and on every scan read both programs' conversation indexes,
// report them (adapter.sessions) and claim the conversations titled `<line>:<seat>`
// (adapter.claim). When the connection goes, reconnect with backoff; the one started by the local
// process stops instead. The adapter never starts the local process.
//
// An instance is a conversation (`per_batch`): reported with no pid, known by its id. A
// conversation the host marks killed is left out of the report, so the local process ends its
// instance as it ends any instance missing from two full lists in a row; a listing with an index
// that could not be read lists no environment, and ends nothing.
//
// Only two kinds of conversation are reported: those titled `<line>:<seat>`, and those that are
// the adapter's instances (a claimed conversation renamed is still reported, so the local process
// sees the rename, 4.2). Every other conversation, and its title (a summary the model writes of
// its content), stays in this process: the report stays bounded however many conversations the
// host keeps, and `agy --print=` makes one per batch.
//
// Starting a seat and turn delivery (4.11 "Antigravity · 送达, 启动") run on Antigravity's CLI,
// one `agy --print=` per batch (batch.ts): a launch's first batch gets the seat's start.prompt on
// stdin and reports started as soon as the conversation is named; a `deliver` (turn, CLI
// conversations only) gets its batch's text, as the local process framed it, on stdin of the next
// batch, once the conversation is idle. Writing it counts as handed; a batch that is not started,
// or ends before the host read its input, is acked failed. Nothing from outside goes into argv.
// Passive messages are the hook's, at a turn's start. The app's conversations cannot be woken:
// passive only.

import { statSync } from "node:fs";
import { BASE_VARIABLES } from "../../env.ts";
import { sameStart } from "../../local/process-start.ts";
import { ProcessSnapshots } from "../../local/proctree.ts";
import { parseSeatName } from "../claude-code/discover.ts";
import type { AdapterEvent, AdapterHello, LookForEvent } from "../claude-code/link.ts";
import { type AdapterLink, type Connect, RequestError } from "../claude-code/link.ts";
import type { DeliverEvent, InstanceRef, LaunchEvent } from "../claude-code/types.ts";
import { cwdPart } from "../claude-code/types.ts";
import { hostCommand } from "../host-command.ts";
import { TranscriptStreams } from "../transcript.ts";
import { type BatchOptions, type BatchResult, runBatch } from "./batch.ts";
import { declaration, runsSeveral, startedWith } from "./declaration.ts";
import {
  CLI_DIR,
  type ConversationInstance,
  type Listing,
  listConversations,
  reconcileConversations,
} from "./discover.ts";
import { CONVERSATION_ID, type Conversation } from "./summaries.ts";
import {
  antigravityParser,
  findRecord,
  readLatestContext,
  type TranscriptStat,
} from "./transcript.ts";
import { parseUsage, runUsage } from "./usage.ts";

export interface AntigravityOptions {
  connect: Connect;
  /** The agy batolin start found (BATOLIN_HOST_EXE), run for a bare `agy`; null: on PATH. */
  hostExe?: string | null;
  /** `~/.gemini`: where both programs keep their data directories. */
  geminiDir: string;
  /** Reads both indexes (discover.ts listConversations); replaced in tests. */
  list?: (geminiDir: string) => Listing;
  version: string;
  pid: number;
  /** Started by the local process: stops when its connection goes, or when refused `taken`. */
  builtin?: boolean;
  log: (line: string) => void;
  scanIntervalMs?: number;
  /** How often an unchanged state is reported again (a full report, as the Claude Code adapter). */
  fullReportMs?: number;
  backoffMinMs?: number;
  backoffMaxMs?: number;
  now?: () => number;
  /** The adapter's own environment: a claimed conversation's batches get its base variables. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Runs one batch (batch.ts runBatch); replaced in tests. */
  runBatch?: (o: BatchOptions) => Promise<BatchResult>;
  /** The longest one batch may run before it is ended. */
  batchTimeoutMs?: number;
  /** The process table, for the process a joining conversation says it is in (4.14 `look_for`). */
  snapshots?: Pick<ProcessSnapshots, "fresh" | "commandsOf">;
  /** Runs `agy usage` (usage.ts runUsage); replaced in tests. */
  runUsage?: (exe: string, env: Readonly<Record<string, string>>) => Promise<string | null>;
  /** How often the quota is read while the account is in use (4.11: 10 min, initial value). */
  usageIntervalMs?: number;
  /** The least time between two readings: a batch ending right after one does not run another. */
  usageGapMs?: number;
  /** Finds a conversation's record (transcript.ts findRecord); replaced in tests. */
  findRecord?: (
    geminiDir: string,
    conversationId: string,
    appDataDir: string | null,
  ) => Promise<string | null>;
  /** How often a followed record is looked at for new lines. */
  transcriptPollMs?: number;
}

/** A launch's first stdin line when the seat declares no start.prompt: a turn needs one. */
export const DEFAULT_START_PROMPT = "You are a batolin seat. Run batolin guide.";

/** How a batch of an instance is run: what its launch said, or a claimed one's defaults. */
interface RunInfo {
  exe: string;
  extraArgs: string[];
  cwd: string;
  env: Record<string, string>;
}

/** The host's run statuses (the index's `status`) that mean a turn of it is running now. */
const BUSY = new Set([
  "CASCADE_RUN_STATUS_RUNNING",
  "CASCADE_RUN_STATUS_BUSY",
  "CASCADE_RUN_STATUS_CANCELING",
]);

export class AntigravityAdapter {
  private readonly o: Required<Omit<AntigravityOptions, "builtin">> & { builtin: boolean };
  private link: AdapterLink | null = null;
  private stopped = false;
  private wake: (() => void) | null = null;
  private signalStop: () => void = () => {};
  private readonly stopSignal = new Promise<null>((resolve) => {
    this.signalStop = () => resolve(null);
  });
  private scanTimer: ReturnType<typeof setInterval> | null = null;
  /** The quota's reading while the account is in use (4.11). */
  private usageTimer: ReturnType<typeof setInterval> | null = null;
  /** The scan running now, which a scan asked for meanwhile joins. */
  private scanning: Promise<void> | null = null;
  /** Conversations of ordinary titles listed because they joined a seat (4.14 `look_for`). */
  private readonly asked = new Set<string>();
  /** The last reason the indexes could not be read, logged once until it changes. */
  private unread: string | null = null;
  /** The instances the adapter is responsible for, by session id. */
  private readonly owned = new Map<string, ConversationInstance>();
  /** What was last logged about a refused claim, by session id: logged again only on change. */
  private readonly refusals = new Map<string, string>();
  /** The state last reported for each instance, and when: reported again on change or due. */
  private readonly reported = new Map<string, { state: string; at: number }>();
  /** The highest seat.report seq sent per instance (shared by status and context reports). */
  private readonly lastSeq = new Map<string, number>();
  /** Cached transcript stat and last reported prompt-token count per conversation id. */
  private readonly contextCache = new Map<
    string,
    { instance: string; stat: TranscriptStat; usedTokens: number | null }
  >();
  /** Per-conversation serialization chain so batchDone and scanOnce never overlap context reads. */
  private readonly contextInFlight = new Map<string, Promise<void>>();
  /** True once an older local process refuses adapter context_window reports (reset on reconnect). */
  private contextUnsupported = false;
  /** Every live conversation of the last full listing, by id (which program, its status). */
  private rows = new Map<string, Conversation>();
  /** Whether a full listing has been read: until then no batch can be judged, so all wait. */
  private rowsKnown = false;
  /** The batch running for a conversation, by its id: one at a time. */
  private readonly batches = new Map<string, AbortController>();
  /** First batches running that have not named their conversation yet. */
  private readonly starting = new Set<AbortController>();
  /** Turn batches waiting for their conversation to be idle, by its id, in order. */
  private readonly pending = new Map<string, DeliverEvent[]>();
  /** A launch resuming a conversation, waiting for it to be idle (it goes before turn batches). */
  private readonly pendingLaunch = new Map<string, () => void>();
  /** The records being followed for the local process (4.14 `transcript.open`). */
  private readonly transcripts: TranscriptStreams;
  /** How batolin's own instances run their batches (from their launch), by conversation id. */
  private readonly launched = new Map<string, RunInfo>();

  constructor(options: AntigravityOptions) {
    this.o = {
      hostExe: null,
      list: listConversations,
      runBatch,
      env: process.env,
      batchTimeoutMs: 2 * 60 * 60 * 1000,
      runUsage,
      snapshots: new ProcessSnapshots(),
      usageIntervalMs: 10 * 60 * 1000,
      usageGapMs: 60_000,
      findRecord,
      transcriptPollMs: 500,
      builtin: false,
      scanIntervalMs: 5_000,
      fullReportMs: 60_000,
      backoffMinMs: 1_000,
      backoffMaxMs: 30_000,
      now: Date.now,
      ...options,
    };
    this.transcripts = new TranscriptStreams({
      request: async (op, params) => {
        const link = this.link;
        if (!link) throw new Error("not connected");
        return link.request(op, params);
      },
      pollMs: this.o.transcriptPollMs,
    });
  }

  /** The instances the adapter is responsible for right now. */
  instances(): ConversationInstance[] {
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
  }

  stop(): void {
    this.stopped = true;
    // Nothing of batolin's runs on after its adapter: every batch is ended.
    for (const c of this.batches.values()) c.abort();
    for (const c of this.starting) c.abort();
    this.signalStop();
    this.link?.close();
    this.wake?.();
  }

  /** A backoff wait that stop() cuts short. */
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

  /** One connection: hello, attach, scan until it closes. The link is closed on the way out. */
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
      this.usageTimer = setInterval(() => {
        if (this.inUse()) void this.readQuota();
      }, this.o.usageIntervalMs);
      void this.scanOnce();
      await link.closed;
    } finally {
      if (this.scanTimer !== null) clearInterval(this.scanTimer);
      if (this.usageTimer !== null) clearInterval(this.usageTimer);
      this.usageTimer = null;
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
        this.owned.clear();
        this.reported.clear();
        this.lastSeq.clear();
        this.contextCache.clear();
        this.contextUnsupported = false;
        for (const ref of event.instances) {
          this.own(ref);
          // An instance batolin started: its batches go on as it was launched (4.14), also
          // after this adapter restarted. Its credential is not given again: the hook is known
          // by its conversation's marker (4.2).
          const start = ref.launch?.start;
          const exe = start?.argv[0];
          if (start !== undefined && exe !== undefined && exe !== "") {
            this.launched.set(ref.session_id, {
              exe,
              extraArgs: start.argv.slice(1),
              cwd: start.cwd,
              env: { ...start.env },
            });
          }
        }
        return Promise.resolve();
      case "assigned":
        this.own(event);
        return Promise.resolve();
      case "look_for":
        return this.lookFor(event);
      case "launch":
        return this.launch(event);
      case "stop":
        return this.stopInstance(event);
      case "deliver":
        return this.deliver(event);
      case "transcript.open": {
        const held = this.owned.get(event.session_id);
        const path =
          held?.instance === event.instance
            ? this.o.findRecord(
                this.o.geminiDir,
                event.session_id,
                this.rows.get(event.session_id)?.appDataDir ?? null,
              )
            : Promise.resolve(null);
        return path
          .then((p) => this.transcripts.start(event, p, antigravityParser))
          .catch((e) => this.o.log(`transcript.open: ${(e as Error).message}`));
      }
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

  private setOwned(next: ConversationInstance): void {
    const prev = this.owned.get(next.session_id);
    this.owned.set(next.session_id, next);
    if (prev === undefined || prev.instance !== next.instance) {
      this.reported.delete(next.session_id);
      this.lastSeq.delete(next.session_id);
      this.contextCache.delete(next.session_id);
    }
  }

  /** A request whose failure is logged and does not stop what the caller is doing. */
  private async tryRequest(op: string, params: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.link?.request(op, params);
    } catch (error) {
      this.o.log(`${op}: ${(error as Error).message}`);
      return undefined;
    }
  }

  /** The base variables of the adapter's own environment (4.11), for a claimed conversation. */
  private baseEnv(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.o.env)) {
      if (v === undefined) continue;
      if (BASE_VARIABLES.includes(k) || k.startsWith("LC_")) out[k] = v;
    }
    return out;
  }

  /**
   * A launch (4.8, 4.11 "启动"): the first batch, start.prompt on stdin, the conversation given
   * when resuming. Reported started as soon as the host names the conversation (`init`), not
   * when the batch ends; failed when it never does.
   */
  /** A batch's `agy` as such: the agy batolin start found (4.14); a path, as written. */
  private withHost<T extends { exe: string; env: Record<string, string> }>(info: T): T {
    const r = hostCommand(info.exe, "agy", this.o.hostExe, info.env);
    return { ...info, exe: r.exe, env: r.env };
  }

  private async launch(event: LaunchEvent): Promise<void> {
    const exe = event.start.argv[0];
    if (exe === undefined || exe === "") {
      await this.tryRequest("adapter.failed", {
        launch: event.launch,
        reason: "start.argv is empty",
        code: "bad_start",
      });
      return;
    }
    // A second guard: batchArgs refuses such an id too, and the launch fails the same way.
    if (event.resume !== null && !CONVERSATION_ID.test(event.resume)) {
      await this.tryRequest("adapter.failed", {
        launch: event.launch,
        reason: "not a conversation id",
        code: "bad_resume",
      });
      return;
    }
    // Going on with a conversation: one batch at a time in it, as for turn batches. A batch
    // still ending (a stop's grace) or a turn the host runs is waited for.
    if (event.resume !== null && !this.idle(event.resume)) {
      const id = event.resume;
      // What it throws once its turn comes is this event's too.
      await new Promise<void>((done, failed) => {
        this.pendingLaunch.set(id, () => void this.launch(event).then(done, failed));
      });
      return;
    }
    await this.runLaunch(event, exe);
  }

  private async runLaunch(event: LaunchEvent, exe: string): Promise<void> {
    const info: RunInfo = {
      exe,
      extraArgs: event.start.argv.slice(1),
      cwd: event.start.cwd,
      env: { ...event.start.env },
    };
    // Known from the start, so a stop (of the adapter) ends it even before it names one.
    const controller = new AbortController();
    if (event.resume !== null) this.batches.set(event.resume, controller);
    else this.starting.add(controller);
    let named: string | null = null;
    let reported: Promise<unknown> = Promise.resolve();
    let result: BatchResult;
    try {
      result = await this.o.runBatch({
        ...this.withHost(info),
        conversation: event.resume,
        prompt: event.start.prompt === "" ? DEFAULT_START_PROMPT : event.start.prompt,
        timeoutMs: this.o.batchTimeoutMs,
        signal: controller.signal,
        onInit: (id) => {
          named = id;
          this.starting.delete(controller);
          this.batches.set(id, controller);
          this.launched.set(id, info);
          reported = this.reportStarted(event, id);
        },
      });
    } catch (error) {
      // Not left as running, or the conversation could never be gone on with.
      controller.abort();
      this.starting.delete(controller);
      for (const [id, c] of this.batches) if (c === controller) this.batches.delete(id);
      throw error;
    }
    this.starting.delete(controller);
    await reported;
    if (named === null) {
      // 4.14: agy not started, or ended before it named a conversation (its cwd missing
      // included): not_started; named by an id not shaped as the host's: no_session.
      const why = result.invalidId
        ? "agy named a conversation by an id not shaped as its own"
        : (result.error ??
          `agy ended (${result.signal ?? `exit ${result.exit}`}) before naming a conversation`);
      await this.tryRequest("adapter.failed", {
        launch: event.launch,
        reason:
          event.start.cwd !== "" && result.error !== null ? `${why} (cwd ${event.start.cwd})` : why,
        code: result.invalidId ? "no_session" : "not_started",
      });
      if (event.resume !== null) this.batchDone(event.resume, result, controller);
      return;
    }
    this.batchDone(named, result, controller);
  }

  private async reportStarted(event: LaunchEvent, id: string): Promise<void> {
    const r = (await this.tryRequest("adapter.started", {
      launch: event.launch,
      session_id: id,
      pid: null,
      capabilities: { push: ["turn"], confirms: false },
      host_id: id,
    })) as { instance?: string } | undefined;
    if (typeof r?.instance === "string") {
      this.setOwned({
        line: event.line,
        seat: event.seat,
        instance: r.instance,
        session_id: id,
      });
    }
  }

  /** A batch ended: its conversation is free for the next one (only if it was this batch). */
  private batchDone(id: string, result: BatchResult, controller: AbortController): void {
    // A second guard: resumes wait for the conversation to be idle (pump), so another batch holds
    // it here only if the host named an existing conversation for a new one.
    if (this.batches.get(id) === controller) this.batches.delete(id);
    if (result.status !== "SUCCESS" && !result.timedOut) {
      this.o.log(`batch of ${id}: ${result.error ?? result.signal ?? `exit ${result.exit}`}`);
    }
    this.pump(id);
    // The quota after each batch (4.11): what it used is in it now.
    void this.readQuota();
    const inst = this.owned.get(id);
    if (inst !== undefined && this.link !== null) {
      void this.reportContext(this.link, inst, this.rows.get(id)?.appDataDir ?? null);
    }
  }

  /** Whether the account is in use: a batch of ours runs, or a claimed conversation's turn. */
  private inUse(): boolean {
    if (this.batches.size > 0 || this.starting.size > 0) return true;
    for (const id of this.owned.keys()) {
      if (BUSY.has(this.rows.get(id)?.status ?? "")) return true;
    }
    return false;
  }

  private usageRunning = false;
  private lastUsageAt: number | null = null;
  private quotaUnsupported = false;

  /**
   * Reads the quota with `agy usage` and reports it (4.14 `adapter.quota`; 4.11: read seldom, it
   * starts a large program and may use quota itself): never two at once, nor within usageGapMs
   * of the last. Run with the adapter's base variables, nothing of an instance's.
   */
  async readQuota(): Promise<void> {
    const now = this.o.now();
    if (this.usageRunning || this.link === null) return;
    if (this.lastUsageAt !== null && now - this.lastUsageAt < this.o.usageGapMs) return;
    this.usageRunning = true;
    this.lastUsageAt = now;
    try {
      const usage = hostCommand("agy", "agy", this.o.hostExe, this.baseEnv());
      const out = await this.o.runUsage(usage.exe, usage.env);
      const quota =
        out === null
          ? ({ state: "unknown", reason: "agy usage did not run, or failed" } as const)
          : parseUsage(out, new Date(this.o.now()));
      try {
        await this.link?.request("adapter.quota", { host_env: {}, quota });
      } catch (error) {
        // A local process older than adapter.quota: said once.
        if (!this.quotaUnsupported) this.o.log(`adapter.quota: ${(error as Error).message}`);
        this.quotaUnsupported = true;
      }
    } finally {
      this.usageRunning = false;
    }
  }

  /**
   * A turn batch for an instance (4.11 "送达"): queued for its conversation, sent in a batch of
   * its own once the conversation is idle. Only CLI conversations can be woken; anything else is
   * acked failed at once (the app's take passive only, and nothing else is declared).
   */
  private async deliver(event: DeliverEvent): Promise<void> {
    if (event.mode !== "turn") {
      await this.ack(event, "mode_not_supported");
      return;
    }
    // Before the first full listing (just restarted) it waits: it is judged then.
    const refused = this.rowsKnown ? this.refusal(event.session_id) : null;
    if (refused !== null) {
      await this.ack(event, refused);
      return;
    }
    const queue = this.pending.get(event.session_id) ?? [];
    queue.push(event);
    this.pending.set(event.session_id, queue);
    this.pump(event.session_id);
  }

  /**
   * Why a turn batch cannot go to a conversation now, or null. batolin's own instances run as
   * launched; a claimed one only on the CLI, in its own workspace, never elsewhere (4.11).
   */
  private refusal(id: string): string | null {
    if (this.launched.has(id)) return null;
    const row = this.rows.get(id);
    if (row?.appDataDir !== CLI_DIR) return "not_a_cli_conversation";
    if (!isDirectory(row.workspace)) return "no_workspace";
    return null;
  }

  /** No batch of ours runs in it, and the host does not say it runs a turn of it. */
  private idle(id: string): boolean {
    return this.rowsKnown && !this.batches.has(id) && !BUSY.has(this.rows.get(id)?.status ?? "");
  }

  private async ack(event: DeliverEvent, reason: string): Promise<void> {
    this.o.log(`deliver ${event.line}:${event.seat} ${event.instance}: failed (${reason})`);
    await this.tryRequest("inbox.ack", {
      line: event.line,
      seat: event.seat,
      instance: event.instance,
      ids: event.ids,
      stage: "failed",
      reason,
    });
  }

  /**
   * Sends a conversation's next waiting batch when it is idle: no batch of ours running, and the
   * host not running a turn of it (a person in a terminal, say). Tried again when a batch ends
   * and at every scan.
   */
  private pump(id: string): void {
    if (!this.idle(id)) return;
    const launch = this.pendingLaunch.get(id);
    if (launch !== undefined) {
      this.pendingLaunch.delete(id);
      launch();
      return;
    }
    const queue = this.pending.get(id);
    for (let event = queue?.shift(); event !== undefined; event = queue?.shift()) {
      if (queue?.length === 0) this.pending.delete(id);
      // Judged again when it goes: the conversation, or its workspace, may be gone since. A
      // second guard: sendBatch also acks no_workspace when the workspace is gone.
      const refused = this.refusal(id);
      if (refused !== null) {
        void this.ack(event, refused);
        continue;
      }
      const controller = new AbortController();
      this.batches.set(id, controller);
      void this.sendBatch(id, event, controller);
      return;
    }
  }

  private async sendBatch(id: string, event: DeliverEvent, controller: AbortController) {
    const workspace = this.rows.get(id)?.workspace ?? null;
    const info =
      this.launched.get(id) ??
      (isDirectory(workspace)
        ? { exe: "agy", extraArgs: [], cwd: workspace as string, env: this.baseEnv() }
        : null);
    if (info === null) {
      // Its workspace gone since it was queued: not run anywhere else.
      await this.ack(event, "no_workspace");
      this.batchDone(
        id,
        {
          conversationId: null,
          status: null,
          exit: null,
          signal: null,
          timedOut: false,
          error: null,
        },
        controller,
      );
      return;
    }
    // Working from now, not from the next scan: the launcher counts a per_batch instance only
    // while a batch runs (max_instances).
    await this.reportWorking(id);
    let read = false;
    const run = async () =>
      this.o.runBatch({
        ...this.withHost(info),
        conversation: id,
        prompt: event.text,
        timeoutMs: this.o.batchTimeoutMs,
        signal: controller.signal,
        onInit: () => {
          read = true;
        },
      });
    // Nobody else hears of what it throws (#919): the adapter would end, and its other seats' turns
    // with it. Sent again only where the session did not have it yet.
    const result = await run().catch((error: unknown): BatchResult => {
      controller.abort();
      return {
        ...{ conversationId: null, status: null, exit: null, signal: null },
        ...{ timedOut: false, error: error instanceof Error ? error.message : String(error) },
      };
    });
    // Not started, or ended before the host took its input: not handed (4.14).
    if (!read) {
      await this.ack(event, result.error !== null ? "not_started" : "ended_before_reading");
    }
    this.batchDone(id, result, controller);
  }

  /** seat.report working for the instance of a conversation, as its next scan would. */
  private async reportWorking(id: string): Promise<void> {
    const i = this.owned.get(id);
    if (i === undefined) return;
    const observed = { host_status: "busy", host_state: "working" };
    const seq = this.nextSeq(id, this.o.now());
    const sent = { state: JSON.stringify(observed), at: seq };
    this.reported.set(id, sent);
    try {
      await this.link?.request("seat.report", {
        line: i.line,
        seat: i.seat,
        instance: i.instance,
        seq,
        observed,
      });
    } catch (error) {
      if (this.reported.get(id) === sent) this.reported.delete(id);
      this.o.log(`seat.report ${i.seat}: ${(error as Error).message}`);
    }
  }

  /**
   * stop (4.8): the batch running for the instance is ended, what waits for it dropped (the
   * local process makes it unconfirmed), and the instance reported exited: nothing of it runs
   * between batches.
   */
  private async stopInstance(ref: InstanceRef): Promise<void> {
    this.batches.get(ref.session_id)?.abort();
    this.pending.delete(ref.session_id);
    this.pendingLaunch.delete(ref.session_id);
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

  /**
   * 4.14 `look_for`: a conversation that joins a seat, listed from now on when it is here and the
   * caller's process runs it: by batolin's hook (`by`), else by the command line that started it;
   * or one that joined before, when it is still here.
   * Never one of a process that runs several. Refused by not listing it.
   */
  private async lookFor(e: LookForEvent): Promise<void> {
    const id = e.session_id;
    const listing = this.o.list(this.o.geminiDir);
    if (listing.listed && !listing.conversations.some((c) => c.id === id && !c.killed)) {
      this.o.log(`asked for conversation ${id}: not in Antigravity's lists`);
      return;
    }
    // One that joined before: its process was checked then (4.14).
    if (e.by !== "joined" && !(await this.runsIt(e))) return;
    this.asked.add(id);
    // A scan that runs may have read the indexes already: one after it.
    if (this.scanning !== null) await this.scanning;
    void this.scanOnce();
  }

  /** Whether the caller's process runs the conversation it says it is in (4.14 `look_for`). */
  private async runsIt(e: Exclude<LookForEvent, { by: "joined" }>): Promise<boolean> {
    const { session_id: id, pid, started_at, by } = e;
    const table = await this.o.snapshots.fresh();
    const is =
      table === null ? undefined : (await this.o.snapshots.commandsOf(table, [pid])).get(pid);
    if (is === undefined || !sameStart(is.start, started_at)) {
      this.o.log(`asked for conversation ${id}: process ${pid} is not there, or cannot be read`);
      return false;
    }
    if (runsSeveral(is.exe, is.args) || (by !== "hook" && !startedWith(is.args, id))) {
      this.o.log(`asked for conversation ${id}: process ${pid} does not say that it runs it`);
      return false;
    }
    return true;
  }

  /**
   * One scan: read both indexes, report them, claim what is titled `<line>:<seat>`. Scans do not
   * overlap: one asked for while another runs gets that one's promise.
   */
  scanOnce(): Promise<void> {
    if (this.scanning !== null) return this.scanning;
    if (this.link === null) return Promise.resolve();
    const link = this.link;
    this.scanning = this.scan(link).finally(() => {
      this.scanning = null;
    });
    return this.scanning;
  }

  private async scan(link: AdapterLink): Promise<void> {
    // The reports' seq is when the host was observed (4.14): before the indexes are read.
    const seq = this.o.now();
    try {
      const listing = this.o.list(this.o.geminiDir);
      if (!listing.listed && listing.error !== this.unread) {
        this.o.log(`conversations not listed: ${listing.error}`);
      }
      this.unread = listing.listed ? null : listing.error;
      const conversations = listing.listed ? listing.conversations : [];
      await link.request("adapter.sessions", {
        sessions: conversations
          .filter((c) => !c.killed)
          .filter(
            (c) => this.owned.has(c.id) || this.asked.has(c.id) || parseSeatName(c.title) !== null,
          )
          .map((c) => ({
            session_id: c.id,
            pid: null,
            // One only asked for may have any title: its text stays here.
            name:
              c.title === "" || (this.asked.has(c.id) && parseSeatName(c.title) === null)
                ? null
                : c.title,
            status: c.status === "" ? null : c.status,
            state: null,
            host_env: {},
            // 4.11: only a CLI conversation can be attached to (agy --conversation <id>).
            ...(c.appDataDir === CLI_DIR ? { host_id: c.id } : {}),
            // Its workspace as its index has it; else where batolin runs its batches.
            ...cwdPart(c.workspace || this.launched.get(c.id)?.cwd),
          })),
        listed: listing.listed ? [{}] : [],
      });
      if (!listing.listed) return;
      const { alive, exited, candidates } = reconcileConversations(this.instances(), conversations);
      for (const id of this.asked) {
        if (!conversations.some((c) => c.id === id && !c.killed)) this.asked.delete(id);
      }
      // The local process ends these itself once two lists miss them; forgotten here.
      for (const i of exited) {
        this.owned.delete(i.session_id);
        this.reported.delete(i.session_id);
        this.lastSeq.delete(i.session_id);
        this.contextCache.delete(i.session_id);
      }
      // Which program each conversation is, and whether a turn of it runs: for the batches
      // waiting to go (only from a full listing). Before the reports: a report can bring a
      // batch at once, judged by these.
      this.rows = new Map(conversations.filter((c) => !c.killed).map((c) => [c.id, c]));
      this.rowsKnown = true;
      const byId = new Map(conversations.map((c) => [c.id, c]));
      for (const i of alive) {
        const c = byId.get(i.session_id);
        if (c !== undefined) await this.reportState(link, i, c, seq);
        await this.reportContext(link, i, c?.appDataDir ?? null);
      }
      for (const id of new Set([...this.pendingLaunch.keys(), ...this.pending.keys()])) {
        this.pump(id);
      }
      for (const c of candidates) {
        await this.claim(link, c.line, c.seat, c.session_id, this.rows.get(c.session_id));
      }
    } catch (error) {
      this.o.log(`scan: ${(error as Error).message}`);
    }
  }

  private nextSeq(id: string, at: number): number {
    const prev = this.lastSeq.get(id) ?? 0;
    const next = Math.max(at, prev);
    this.lastSeq.set(id, next);
    return next;
  }

  /**
   * Reads the conversation's newest `PLANNER_RESPONSE` token count from disk and reports it as a
   * signal-only `seat.report` (`observed.context_window`, 4.7, 0033). Zero disk reads when the
   * file's `(mtimeMs, size)` has not moved; backfills idle sessions immediately on restart/claim.
   * Serialized per conversation so `batchDone` and `scanOnce` never overlap reads or reports.
   */
  private reportContext(
    link: AdapterLink,
    i: ConversationInstance,
    appDataDir: string | null,
  ): Promise<void> {
    const prev = this.contextInFlight.get(i.session_id) ?? Promise.resolve();
    const tracked = prev
      .catch(() => {})
      .then(() => this.runReportContext(link, i, appDataDir))
      .finally(() => {
        if (this.contextInFlight.get(i.session_id) === tracked) {
          this.contextInFlight.delete(i.session_id);
        }
      });
    this.contextInFlight.set(i.session_id, tracked);
    return tracked;
  }

  private async runReportContext(
    link: AdapterLink,
    i: ConversationInstance,
    appDataDir: string | null,
  ): Promise<void> {
    if (this.contextUnsupported || this.link !== link) return;
    if (this.owned.get(i.session_id)?.instance !== i.instance) return;
    let path: string | null;
    try {
      path = await findRecord(this.o.geminiDir, i.session_id, appDataDir);
    } catch {
      return;
    }
    if (path === null) return;
    const rawPrev = this.contextCache.get(i.session_id);
    const prev = rawPrev?.instance === i.instance ? rawPrev : undefined;
    const read = await readLatestContext(path, prev?.stat);
    if (read === null || read.unchanged) return;
    if (this.owned.get(i.session_id)?.instance !== i.instance || this.link !== link) return;
    if (read.context === null) {
      this.contextCache.set(i.session_id, {
        instance: i.instance,
        stat: read.stat,
        usedTokens: prev?.usedTokens ?? null,
      });
      return;
    }
    const tokens = read.context.used_tokens;
    this.contextCache.set(i.session_id, {
      instance: i.instance,
      stat: read.stat,
      usedTokens: tokens,
    });
    if (prev !== undefined && prev.usedTokens === tokens) return;
    const seq = this.nextSeq(i.session_id, this.o.now());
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
        if (this.owned.get(i.session_id)?.instance === i.instance) {
          this.owned.delete(i.session_id);
          this.reported.delete(i.session_id);
          this.lastSeq.delete(i.session_id);
          this.contextCache.delete(i.session_id);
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
      const cur = this.contextCache.get(i.session_id);
      if (cur?.instance === i.instance && cur.usedTokens === tokens) {
        this.contextCache.delete(i.session_id);
      }
      this.o.log(`seat.report ${i.seat}: ${(error as Error).message}`);
    }
  }

  /**
   * An instance's state from its conversation's row (4.11 "Antigravity"), as `seat.report`'s
   * observed host status the local process synthesizes (4.7, 4.11): working while the host runs
   * the conversation or work remains in the background (`not_fully_idle`), idle once neither
   * does; a status it does not know is not reported. Reported when it changes, and again every
   * fullReportMs. The host has no waiting on a person: never blocked.
   */
  private async reportState(
    link: AdapterLink,
    i: ConversationInstance,
    c: Conversation,
    seq: number,
  ): Promise<void> {
    // A batch of ours runs in it: working, whatever the index says yet. The index lags the
    // batch: an idle read from it would end a turn that has only begun, and, with no turn start
    // from the hook between, take its take away (4.14 take expiry).
    const observed = this.batches.has(i.session_id)
      ? { host_status: "busy" as const, host_state: "working" as const }
      : observedOf(c);
    if (observed === null) return;
    const state = JSON.stringify(observed);
    const last = this.reported.get(i.session_id);
    if (last !== undefined && last.state === state && seq - last.at < this.o.fullReportMs) return;
    const sendSeq = this.nextSeq(i.session_id, seq);
    // Kept as it is sent, not once answered: a state that changes before the answer is to be
    // compared with this one, or it would pass for no change and not be sent.
    const sent = { state, at: sendSeq };
    this.reported.set(i.session_id, sent);
    try {
      await link.request("seat.report", {
        line: i.line,
        seat: i.seat,
        instance: i.instance,
        seq: sendSeq,
        observed,
      });
    } catch (error) {
      if (this.reported.get(i.session_id) === sent) this.reported.delete(i.session_id);
      // Ended meanwhile (another instance took the seat): forgotten; else tried next scan.
      if (error instanceof RequestError && error.code === "not_found") {
        this.owned.delete(i.session_id);
        this.reported.delete(i.session_id);
        this.lastSeq.delete(i.session_id);
        this.contextCache.delete(i.session_id);
        return;
      }
      this.o.log(`seat.report ${i.seat}: ${(error as Error).message}`);
    }
  }

  /** adapter.claim (4.2); a refusal is tried again at the next scan, and logged once. */
  private async claim(
    link: AdapterLink,
    line: string,
    seat: string,
    sessionId: string,
    row: Conversation | undefined,
  ) {
    try {
      const result = (await link.request("adapter.claim", {
        line,
        seat,
        session_id: sessionId,
        pid: null,
        host_env: {},
        // A CLI conversation with a workspace can be woken for a turn, run there (4.11); the
        // app's, or one without its workspace, cannot: passive only.
        capabilities: {
          push: row?.appDataDir === CLI_DIR && isDirectory(row.workspace) ? ["turn"] : [],
          confirms: false,
        },
      })) as { instance: string };
      this.refusals.delete(sessionId);
      const inst: ConversationInstance = {
        line,
        seat,
        instance: result.instance,
        session_id: sessionId,
      };
      this.setOwned(inst);
      await this.reportContext(link, inst, row?.appDataDir ?? null);
    } catch (error) {
      const code = error instanceof RequestError ? error.code : (error as Error).message;
      const said = `${line}:${seat} ${code}`;
      if (this.refusals.get(sessionId) !== said) {
        this.refusals.set(sessionId, said);
        this.o.log(`claim ${sessionId} as ${seat} on ${line}: ${code}`);
      }
    }
  }
}

/** The host's run statuses (the index's `status`) that mean it runs the conversation. */
const RUNNING = new Set([
  "CASCADE_RUN_STATUS_RUNNING",
  "CASCADE_RUN_STATUS_BUSY",
  "CASCADE_RUN_STATUS_CANCELING",
]);

/**
 * A conversation's row as `seat.report`'s observed (4.11 "Antigravity"): busy while running or
 * not fully idle, idle (and its state idle, so it is taken at once: the host's own index says
 * no work remains) when neither; null for a status batolin does not know.
 */
export function observedOf(
  c: Pick<Conversation, "status" | "notFullyIdle">,
): { host_status: "busy" | "idle"; host_state: "working" | "idle" } | null {
  if (RUNNING.has(c.status)) return { host_status: "busy", host_state: "working" };
  if (c.status !== "CASCADE_RUN_STATUS_IDLE") return null;
  return c.notFullyIdle
    ? // Only something in the background is left: told apart from a turn that runs, for a
      // conversation that waits for its messages by a command of its own (4.11).
      { host_status: "busy", host_state: "idle" }
    : { host_status: "idle", host_state: "idle" };
}

/** Whether `path` is a directory there now. */
function isDirectory(path: string | null | undefined): boolean {
  if (path === null || path === undefined) return false;
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
