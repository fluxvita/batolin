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
// host keeps, and `agy -p` makes one per batch.
//
// Starting a seat and turn delivery (4.11 "Antigravity · 送达, 启动") run on Antigravity's CLI,
// one `agy -p` per batch (batch.ts): a launch's first batch gets the seat's start.prompt on
// stdin and reports started as soon as the conversation is named; a `deliver` (turn, CLI
// conversations only) gets its batch's text, as the local process framed it, on stdin of the next
// batch, once the conversation is idle. Writing it counts as handed; a batch that is not started,
// or ends before the host read its input, is acked failed. Nothing from outside goes into argv.
// Passive messages are the hook's, at a turn's start. The app's conversations cannot be woken:
// passive only.

import { statSync } from "node:fs";
import { BASE_VARIABLES } from "../../env.ts";
import { parseSeatName } from "../claude-code/discover.ts";
import type { AdapterEvent, AdapterHello } from "../claude-code/link.ts";
import { type AdapterLink, type Connect, RequestError } from "../claude-code/link.ts";
import type { DeliverEvent, InstanceRef, LaunchEvent } from "../claude-code/types.ts";
import { type BatchOptions, type BatchResult, runBatch } from "./batch.ts";
import { declaration } from "./declaration.ts";
import {
  CLI_DIR,
  type ConversationInstance,
  type Listing,
  listConversations,
  reconcileConversations,
} from "./discover.ts";
import type { Conversation } from "./summaries.ts";

export interface AntigravityOptions {
  connect: Connect;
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
  /** The scan running now, which a scan asked for meanwhile joins. */
  private scanning: Promise<void> | null = null;
  /** The last reason the indexes could not be read, logged once until it changes. */
  private unread: string | null = null;
  /** The instances the adapter is responsible for, by session id. */
  private readonly owned = new Map<string, ConversationInstance>();
  /** What was last logged about a refused claim, by session id: logged again only on change. */
  private readonly refusals = new Map<string, string>();
  /** The state last reported for each instance, and when: reported again on change or due. */
  private readonly reported = new Map<string, { state: string; at: number }>();
  /** Every live conversation of the last full listing, by id (which program, its status). */
  private rows = new Map<string, Conversation>();
  /** The batch running for a conversation, by its id: one at a time. */
  private readonly batches = new Map<string, AbortController>();
  /** Turn batches waiting for their conversation to be idle, by its id, in order. */
  private readonly pending = new Map<string, DeliverEvent[]>();
  /** How batolin's own instances run their batches (from their launch), by conversation id. */
  private readonly launched = new Map<string, RunInfo>();

  constructor(options: AntigravityOptions) {
    this.o = {
      list: listConversations,
      runBatch,
      env: process.env,
      batchTimeoutMs: 2 * 60 * 60 * 1000,
      builtin: false,
      scanIntervalMs: 5_000,
      fullReportMs: 60_000,
      backoffMinMs: 1_000,
      backoffMaxMs: 30_000,
      now: Date.now,
      ...options,
    };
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
        this.owned.clear();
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
  private async launch(event: LaunchEvent): Promise<void> {
    const exe = event.start.argv[0];
    if (exe === undefined || exe === "") {
      await this.tryRequest("adapter.failed", {
        launch: event.launch,
        reason: "start.argv is empty",
      });
      return;
    }
    const info: RunInfo = {
      exe,
      extraArgs: event.start.argv.slice(1),
      cwd: event.start.cwd,
      env: { ...event.start.env },
    };
    const controller = new AbortController();
    let named: string | null = null;
    let reported: Promise<unknown> = Promise.resolve();
    const result = await this.o.runBatch({
      ...info,
      conversation: event.resume,
      prompt: event.start.prompt === "" ? DEFAULT_START_PROMPT : event.start.prompt,
      timeoutMs: this.o.batchTimeoutMs,
      signal: controller.signal,
      onInit: (id) => {
        named = id;
        this.batches.set(id, controller);
        this.launched.set(id, info);
        reported = this.reportStarted(event, id);
      },
    });
    await reported;
    if (named === null) {
      const why =
        result.error ??
        `agy ended (${result.signal ?? `exit ${result.exit}`}) before naming a conversation`;
      await this.tryRequest("adapter.failed", { launch: event.launch, reason: why });
      return;
    }
    this.batchDone(named, result);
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
      this.owned.set(id, {
        line: event.line,
        seat: event.seat,
        instance: r.instance,
        session_id: id,
      });
    }
  }

  /** A batch ended: its conversation is free for the next one. */
  private batchDone(id: string, result: BatchResult): void {
    this.batches.delete(id);
    if (result.status !== "SUCCESS" && !result.timedOut) {
      this.o.log(`batch of ${id}: ${result.error ?? result.signal ?? `exit ${result.exit}`}`);
    }
    this.pump(id);
  }

  /**
   * A turn batch for an instance (4.11 "送达"): queued for its conversation, sent in a batch of
   * its own once the conversation is idle. Only CLI conversations can be woken; anything else is
   * acked failed at once (the app's take passive only, and nothing else is declared).
   */
  private async deliver(event: DeliverEvent): Promise<void> {
    const row = this.rows.get(event.session_id);
    if (event.mode !== "turn") {
      await this.ack(event, "mode_not_supported");
      return;
    }
    if (!this.launched.has(event.session_id)) {
      if (row?.appDataDir !== CLI_DIR) {
        await this.ack(event, "not_a_cli_conversation");
        return;
      }
      // A claimed conversation runs in its own workspace, never elsewhere (4.11).
      if (!isDirectory(row.workspace)) {
        await this.ack(event, "no_workspace");
        return;
      }
    }
    const queue = this.pending.get(event.session_id) ?? [];
    queue.push(event);
    this.pending.set(event.session_id, queue);
    this.pump(event.session_id);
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
    if (this.batches.has(id)) return;
    const status = this.rows.get(id)?.status ?? "";
    if (BUSY.has(status)) return;
    const queue = this.pending.get(id);
    const event = queue?.shift();
    if (event === undefined) return;
    if (queue?.length === 0) this.pending.delete(id);
    const controller = new AbortController();
    this.batches.set(id, controller);
    void this.sendBatch(id, event, controller);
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
      this.batchDone(id, {
        conversationId: null,
        status: null,
        exit: null,
        signal: null,
        timedOut: false,
        error: null,
      });
      return;
    }
    let read = false;
    const result = await this.o.runBatch({
      ...info,
      conversation: id,
      prompt: event.text,
      timeoutMs: this.o.batchTimeoutMs,
      signal: controller.signal,
      onInit: () => {
        read = true;
      },
    });
    // Not started, or ended before the host took its input: not handed (4.14).
    if (!read) {
      await this.ack(event, result.error !== null ? "not_started" : "ended_before_reading");
    }
    this.batchDone(id, result);
  }

  /**
   * stop (4.8): the batch running for the instance is ended, what waits for it dropped (the
   * local process makes it unconfirmed), and the instance reported exited: nothing of it runs
   * between batches.
   */
  private async stopInstance(ref: InstanceRef): Promise<void> {
    this.batches.get(ref.session_id)?.abort();
    this.pending.delete(ref.session_id);
    this.owned.delete(ref.session_id);
    this.launched.delete(ref.session_id);
    await this.tryRequest("adapter.exited", {
      line: ref.line,
      seat: ref.seat,
      instance: ref.instance,
    });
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
          .filter((c) => this.owned.has(c.id) || parseSeatName(c.title) !== null)
          .map((c) => ({
            session_id: c.id,
            pid: null,
            name: c.title === "" ? null : c.title,
            status: c.status === "" ? null : c.status,
            state: null,
            host_env: {},
            // 4.11: only a CLI conversation can be attached to (agy --conversation <id>).
            ...(c.appDataDir === CLI_DIR ? { host_id: c.id } : {}),
          })),
        listed: listing.listed ? [{}] : [],
      });
      if (!listing.listed) return;
      const { alive, exited, candidates } = reconcileConversations(this.instances(), conversations);
      // The local process ends these itself once two lists miss them; forgotten here.
      for (const i of exited) {
        this.owned.delete(i.session_id);
        this.reported.delete(i.session_id);
      }
      const byId = new Map(conversations.map((c) => [c.id, c]));
      for (const i of alive) {
        const c = byId.get(i.session_id);
        if (c !== undefined) await this.reportState(link, i, c, seq);
      }
      // Which program each conversation is, and whether a turn of it runs: for the batches
      // waiting to go (only from a full listing).
      this.rows = new Map(conversations.filter((c) => !c.killed).map((c) => [c.id, c]));
      for (const id of [...this.pending.keys()]) this.pump(id);
      for (const c of candidates) {
        await this.claim(link, c.line, c.seat, c.session_id, this.rows.get(c.session_id));
      }
    } catch (error) {
      this.o.log(`scan: ${(error as Error).message}`);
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
    const observed = observedOf(c);
    if (observed === null) return;
    const state = JSON.stringify(observed);
    const last = this.reported.get(i.session_id);
    if (last !== undefined && last.state === state && seq - last.at < this.o.fullReportMs) return;
    try {
      await link.request("seat.report", {
        line: i.line,
        seat: i.seat,
        instance: i.instance,
        seq,
        observed,
      });
      this.reported.set(i.session_id, { state, at: seq });
    } catch (error) {
      // Ended meanwhile (another instance took the seat): forgotten; else tried next scan.
      if (error instanceof RequestError && error.code === "not_found") {
        this.owned.delete(i.session_id);
        this.reported.delete(i.session_id);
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
      this.owned.set(sessionId, { line, seat, instance: result.instance, session_id: sessionId });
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
    ? { host_status: "busy", host_state: "working" }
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
