// The dsh adapter's main loop (4.11 "dsh", 4.14 "适配器"; decision 0038): connect to the local
// process, attach, and on every scan report its instances' sessions (adapter.sessions) and their
// state (seat.report). When the connection goes, reconnect with backoff; the one started by the
// local process stops instead. The adapter never starts the local process.
//
// An instance is a dsh session (`per_batch`), known by its id, reported with no pid: between two
// batches nothing of it runs. Each batch is a process of the seat's profile (batch.ts): a
// launch's first batch makes the session (its id chosen here) and sends start.prompt; a `deliver`
// (turn only) resumes it and sends the batch's text, as the local process framed it. One batch at
// a time in a session. A session a person has open in dsh's web cannot be resumed: a launch then
// fails `still_running`, a turn batch waits and is tried again at the next scan.
//
// Sessions a person opened are not this loop's: they are reached through batolin's dsh plugin.

import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { OWN_PERSON } from "@fluxvita/batolin-protocol/subjects.ts";
import { lineGoneOf } from "../../line-gone.ts";
import type { ProcessSnapshots } from "../../local/proctree.ts";
import { type Sent, sentNotes } from "../../near-limit.ts";
import { parseSeatName } from "../claude-code/discover.ts";
import type { AdapterEvent, AdapterHello } from "../claude-code/link.ts";
import { type AdapterLink, type Connect, RequestError } from "../claude-code/link.ts";
import type { DeliverEvent, InstanceRef, LaunchEvent, LaunchStart } from "../claude-code/types.ts";
import { cwdPart } from "../claude-code/types.ts";
import { hostCommand } from "../host-command.ts";
import { AmbiguousRecord, TranscriptStreams } from "../transcript.ts";
import {
  type BatchOptions,
  type BatchResult,
  LAUNCHED_SESSION_ID,
  PERMISSION_PRESETS,
  runBatch,
  SESSION_ID,
} from "./batch.ts";
import { declaration } from "./declaration.ts";
import { errorClass, signInReason } from "./failures.ts";
import {
  DELIVER_TIMEOUT_MS,
  PluginChannel,
  type PluginEvent,
  type PluginPublish,
  type PluginSession,
  type PublishAnswer,
  sessionKey,
} from "./plugin-channel.ts";
import { dshParser, findRecord } from "./transcript.ts";

export interface DshOptions {
  connect: Connect;
  /** The dsh batolin start found (BATOLIN_HOST_EXE), run for a seat's `dsh`; null: on PATH. */
  hostExe?: string | null;
  version: string;
  pid: number;
  /** Started by the local process: stops when its connection goes, or when refused `taken`. */
  builtin?: boolean;
  log: (line: string) => void;
  /** The adapter's own environment: `DSH_HOME` and `HOME` find the default account. */
  env?: Readonly<Record<string, string | undefined>>;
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
  /**
   * How long a launch waits for the model to answer, or its turn to end, before it is reported
   * started all the same: well within the launcher's own limit (launch_timeout_seconds, 60).
   */
  answerWaitMs?: number;
  /** A new session's id (`session-<uuid>`); replaced in tests. */
  newSessionId?: () => string;
  /** Finds a session's record (transcript.ts findRecord); replaced in tests. */
  findRecord?: (dshHome: string, sessionId: string) => Promise<string | null>;
  /** How often a followed record is looked at for new frames. */
  transcriptPollMs?: number;
  /**
   * Where batolin's dsh plugin connects (`<data dir>/dsh-plugin.sock`, 4.11 "dsh"), or null for
   * no plugin channel (tests).
   */
  pluginSocket?: string | null;
  /** The process table (tests). */
  snapshots?: ProcessSnapshots | null;
  /** How long a plugin has to answer a batch (tests). */
  pluginAnswerMs?: number;
}

/** A launch's first prompt when the seat declares no start.prompt: a turn needs one. */
export const DEFAULT_START_PROMPT = "You are a batolin seat. Run batolin guide.";

interface Instance {
  line: string;
  seat: string;
  instance: string;
  session_id: string;
}

/** A session reached through the plugin (a person's), as held: by its DSH_HOME too. */
interface Held {
  dshHome: string;
  /** The tool of the approval it waits on, from the plugin's events. */
  approval: string | null;
}

/**
 * What a session's plugin takes: it steers a running one (now) and wakes an idle one (turn), with
 * the passive ones that go along (4.14: dsh has no hook that takes them at a turn's start).
 */
const PLUGIN_PUSH = ["now", "turn", "passive"] as const;
/** What a session batolin runs a batch at a time takes: a turn, and what goes along with it. */
const BATCH_PUSH = ["turn", "passive"] as const;

/** How the batches of a batolin-started session run: its launch's start. */
interface RunInfo {
  exe: string;
  extraArgs: string[];
  cwd: string;
  env: Record<string, string>;
  provider: string;
  model: string;
  /** `start.options.approvals` is `ask`: approvals wait this long, then are rejected (0038). */
  approvalTimeoutMs: number | null;
  /** What names the credential in `env`, when that was issued again (4.11): said back. */
  credentialRef: string | null;
}

/** What a session's commands are known by (4.2): dsh sets no variable of its own in them. */
const CREDENTIAL = "BATOLIN_CREDENTIAL";

/** Up to how many sessions of one process are told (4.14 `session_processes`, initial value). */
const PROCESS_SESSIONS_MAX = 64;

/** How long an approval waits for an answer before it is rejected (0038, initial value). */
export const APPROVAL_TIMEOUT_SECONDS = 600;

/** A session that joined a seat and is not it (adapter.sessions' reply). */
interface NotSeat {
  session_id: string;
  line: string;
  seat: string;
  reason: string;
}

/** The most of a title that is sent, in characters: more than is shown of it. */
const TITLE_SENT_MAX = 200;

export class DshAdapter {
  private readonly o: Required<Omit<DshOptions, "builtin">> & { builtin: boolean };
  private link: AdapterLink | null = null;
  private stopped = false;
  private readonly stopSignal: Promise<null>;
  private signalStop: () => void = () => {};
  private wake: (() => void) | null = null;
  private scanTimer: ReturnType<typeof setInterval> | null = null;
  private scanning: Promise<void> | null = null;
  /**
   * Whether this connection's first `instances` came. Before it, neither the accounts to read nor
   * the instances are known: a list then would say no account could be listed (4.14 `listed`).
   */
  private told = false;
  /** The instances the adapter is responsible for, by session id. */
  private readonly owned = new Map<string, Instance>();
  /** How each batolin-started session runs, by session id. */
  private readonly launched = new Map<string, RunInfo>();
  /** The batch running in a session, by its id: one at a time. */
  private readonly batches = new Map<string, AbortController>();
  /** Turn batches waiting for their session, by its id, in order. */
  private readonly pending = new Map<string, DeliverEvent[]>();
  /** The approval each session's batch waits on, by session id (its tool). */
  private readonly approvals = new Map<string, string>();
  /** The records being followed for the local process (4.14 `transcript.open`). */
  private readonly transcripts: TranscriptStreams;
  /** The plugin channel, once listening. */
  private channel: PluginChannel | null = null;
  /** Whether it listens, or has tried to: once. */
  private listening = false;
  /**
   * The sessions a person opened that can be sent to now: their plugin had them at the last scan,
   * and has not been found gone since. Another's instance is reported to take no push (4.14):
   * its messages wait in the local process's queue, over restarts too, until it is here again.
   */
  private reachable: Set<string> = new Set();
  /** Sessions held through the plugin, by session id. */
  private readonly held = new Map<string, Held>();
  /** The account environments to scan (4.14 `scan`): which DSH_HOMEs are taken in. */
  private scanEnvs: Record<string, string>[] = [];
  /** The `DSH_HOME` the local process gave with an instance, by session; absent: the default. */
  private readonly instanceHomes = new Map<string, string>();
  /** The instances' sessions seen on disk since this adapter started. */
  private readonly onDisk = new Set<string>();
  /** The last refusal logged for a claim, by session id. */
  private readonly claimRefusals = new Map<string, string>();
  /** The state last reported for each instance, and when. */
  private readonly reported = new Map<string, { state: string; at: number }>();

  constructor(options: DshOptions) {
    this.o = {
      env: process.env,
      hostExe: null,
      runBatch,
      batchTimeoutMs: 2 * 60 * 60 * 1000,
      answerWaitMs: 10_000,
      builtin: false,
      scanIntervalMs: 5_000,
      fullReportMs: 60_000,
      backoffMinMs: 1_000,
      backoffMaxMs: 30_000,
      now: Date.now,
      newSessionId: () => `session-${randomUUID()}`,
      findRecord,
      transcriptPollMs: 500,
      pluginSocket: null,
      snapshots: null,
      pluginAnswerMs: DELIVER_TIMEOUT_MS,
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
  }

  stop(): void {
    this.stopped = true;
    this.channel?.close();
    this.channel = null;
    // Nothing of batolin's runs on after its adapter: every batch is ended.
    for (const c of this.batches.values()) c.abort();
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
    this.told = false;
    try {
      await link.attach((event) => this.onEvent(event));
      if (this.stopped) return;
      this.scanTimer = setInterval(() => void this.scanOnce(), this.o.scanIntervalMs);
      // The first list is not made at once: a dsh open all along connects again within a second or
      // so (its plugin's connection says so, and lists), and a full list before that would have its
      // sessions closed. Those that wait for a seat would lose their place (4.2).
      await link.closed;
    } finally {
      if (this.scanTimer !== null) clearInterval(this.scanTimer);
      this.scanTimer = null;
      this.link = null;
      // A new connection may be to a local process that takes the signals.
      this.signalsRefused = false;
      // What was followed for this connection's streams ends with it.
      this.transcripts.stopAll();
      link.close();
    }
  }

  /** Handles one stream event. Returns when the work it started is done (tests await it). */
  onEvent(event: AdapterEvent): Promise<void> {
    switch (event.event) {
      case "scan":
        this.scanEnvs = event.scan.map((e) => ({ ...e }));
        // An account taken out: its plugins are no longer heard.
        this.channel?.recheck();
        return this.listenForPlugins();
      case "instances": {
        if (event.scan) this.scanEnvs = event.scan.map((e) => ({ ...e }));
        // Reported anew after a reconnect (4.14); a batolin-started one runs on as launched.
        const before = new Map(this.owned);
        this.owned.clear();
        this.reported.clear();
        for (const ref of event.instances) {
          this.own(ref);
          const start = ref.launch?.start;
          if (start !== undefined) {
            const info = runInfo(start, this.o.hostExe ?? null, ref.launch?.credential_ref);
            if (typeof info === "string") continue;
            // Told again meanwhile (a seat renamed, say), without one: what it had stays.
            const same = before.get(ref.session_id)?.instance === ref.instance;
            const had = same ? this.launched.get(ref.session_id) : undefined;
            const credential = had?.env[CREDENTIAL];
            if (info.env[CREDENTIAL] === undefined && had && credential !== undefined) {
              info.env[CREDENTIAL] = credential;
              info.credentialRef = had.credentialRef;
            }
            this.launched.set(ref.session_id, info);
          }
        }
        this.dropEnded();
        this.told = true;
        this.channel?.recheck();
        return this.listenForPlugins();
      }
      case "assigned":
        this.own(event);
        return Promise.resolve();
      case "launch":
        return this.launch(event);
      case "stop":
        return this.stopInstance(event);
      case "deliver":
        return this.deliver(event);
      case "session_titles":
        return this.giveTitles(event.request_id);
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

  /**
   * What waited for instances that are no longer there (ended while this adapter was away): not
   * sent. The local process marked it unconfirmed, and its sender was told so.
   */
  private dropEnded(): void {
    for (const [id, queue] of [...this.pending]) {
      const kept = queue.filter((e) => this.owned.get(id)?.instance === e.instance);
      if (kept.length > 0) this.pending.set(id, kept);
      else this.pending.delete(id);
    }
  }

  private own(ref: InstanceRef): void {
    const home = ref.host_env?.["DSH_HOME"];
    if (home) this.instanceHomes.set(ref.session_id, home);
    else this.instanceHomes.delete(ref.session_id);
    this.hold({
      line: ref.line,
      seat: ref.seat,
      instance: ref.instance,
      session_id: ref.session_id,
    });
  }

  /**
   * A session is this seat now, so no other is: the one that was is let go of here, not at its next
   * report, for until then the tool would tell it that it is the seat (#981). An answer that comes
   * after the seat went on to another (`assigned`) is of an earlier instance: not taken on.
   */
  private hold(i: Instance): void {
    // The local process's own number, after the dot, only grows (4.14 `from`).
    const number = (x: Instance) => Number(x.instance.split(".")[1]);
    const others = [...this.owned.values()].filter(
      (o) => o.session_id !== i.session_id && o.line === i.line && o.seat === i.seat,
    );
    if (others.some((o) => number(o) > number(i))) return;
    for (const o of others) this.owned.delete(o.session_id);
    this.owned.set(i.session_id, i);
  }

  private async tryRequest(op: string, params: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.link?.request(op, params);
    } catch (error) {
      this.o.log(`${op}: ${(error as Error).message}`);
      return undefined;
    }
  }

  /**
   * A launch (4.8, 4.11 "dsh"): a new session (its id chosen here) gets start.prompt; a resume
   * goes on with the session named. Reported started once the model answers, or a while after dsh
   * took the first batch; failed when dsh did not take it, or when its turn ended for want of a
   * sign-in (4.14 `adapter.failed` `not_logged_in`): what waits for the seat is then still in its
   * queue, and has not gone into a session that no model reads.
   */
  private async launch(event: LaunchEvent): Promise<void> {
    const info = runInfo(event.start, this.o.hostExe ?? null);
    if (typeof info === "string") {
      await this.tryRequest("adapter.failed", {
        launch: event.launch,
        reason: info,
        code: "bad_start",
      });
      return;
    }
    if (event.resume !== null && !LAUNCHED_SESSION_ID.test(event.resume)) {
      await this.tryRequest("adapter.failed", {
        launch: event.launch,
        reason: "not a dsh session id",
        code: "bad_resume",
      });
      return;
    }
    // The session a launch of this seat left behind for want of a sign-in is gone on with: one
    // such at most in a person's dsh, not one for each try.
    const seatKey = `${event.line}:${event.seat}`;
    const like = leftLike(info, event.start.permission_mode);
    const left = event.resume === null ? this.leftBehind.get(seatKey) : undefined;
    const goOn = left?.like === like ? left.sessionId : null;
    this.leftBehind.delete(seatKey);
    const sessionId = event.resume ?? goOn ?? this.o.newSessionId();
    if (this.batches.has(sessionId)) {
      await this.tryRequest("adapter.failed", {
        launch: event.launch,
        reason: "a batch of this session is running",
        code: "still_running",
      });
      return;
    }
    const controller = new AbortController();
    this.batches.set(sessionId, controller);
    let reported: Promise<unknown> | null = null;
    const started = () => {
      reported ??= this.reportStarted(event, sessionId);
      return reported;
    };
    // What a running batch says is an instance's to report: once there is one, in order.
    const once = (tell: () => void) => {
      if (reported === null) tell();
      else void reported.then(tell);
    };
    let waited: ReturnType<typeof setTimeout> | null = null;
    const hooks = this.approvalHooks(sessionId, info);
    let result: BatchResult;
    try {
      result = await this.o.runBatch({
        ...batchBase(info),
        ...hooks,
        onEvent: (type, data) => {
          // An answer; `assistant/attempt` comes of a request that failed too.
          if (type === "assistant/message") void started();
          once(() => hooks.onEvent?.(type, data));
        },
        onApproval: (pending) => {
          void started();
          once(() => hooks.onApproval?.(pending));
        },
        sessionId,
        first: event.resume === null && goOn === null,
        permissionMode: presetOf(event.start.permission_mode),
        prompt: event.start.prompt === "" ? DEFAULT_START_PROMPT : event.start.prompt,
        timeoutMs: this.o.batchTimeoutMs,
        signal: controller.signal,
        onRead: () => {
          this.launched.set(sessionId, info);
          waited = setTimeout(() => void started(), this.o.answerWaitMs);
          waited.unref();
        },
      });
    } catch (error) {
      // Not left as running, or the session could never be gone on with.
      controller.abort();
      if (this.batches.get(sessionId) === controller) this.batches.delete(sessionId);
      throw error;
    } finally {
      if (waited !== null) clearTimeout(waited);
    }
    const signIn = signInReason(result.turnError);
    if (result.read && reported === null && signIn !== null) {
      if (this.batches.get(sessionId) === controller) this.batches.delete(sessionId);
      this.launched.delete(sessionId);
      if (event.resume === null) this.leftBehind.set(seatKey, { sessionId, like });
      this.o.log(`launch of ${event.line}:${event.seat}: ${whyOf(result)}`);
      await this.tryRequest("adapter.failed", {
        launch: event.launch,
        reason: signIn,
        code: "not_logged_in",
      });
      return;
    }
    if (result.read) await started();
    if (!result.read) {
      await this.tryRequest("adapter.failed", {
        launch: event.launch,
        reason: result.error ?? "dsh did not take the first batch",
        code: result.failure ?? "not_started",
      });
    }
    this.batchDone(sessionId, result, controller);
  }

  /** By seat: the session its last launch made and left, no one being signed in (4.14). */
  private readonly leftBehind = new Map<string, { sessionId: string; like: string }>();

  private async reportStarted(event: LaunchEvent, sessionId: string): Promise<void> {
    const r = (await this.tryRequest("adapter.started", {
      launch: event.launch,
      session_id: sessionId,
      pid: null,
      capabilities: { push: BATCH_PUSH, confirms: false },
    })) as { instance?: string } | undefined;
    if (typeof r?.instance === "string") {
      this.hold({
        line: event.line,
        seat: event.seat,
        instance: r.instance,
        session_id: sessionId,
      });
      // What happened while it was being started (an approval already waiting) is said now.
      await this.reportState(sessionId, this.batches.has(sessionId));
    }
  }

  private batchDone(
    id: string,
    result: BatchResult,
    controller: AbortController,
    credentialRef: string | null = null,
  ): void {
    if (this.batches.get(id) === controller) this.batches.delete(id);
    if (result.failure !== null || result.turnEnd === "error" || result.timedOut) {
      this.o.log(`batch of ${id}: ${whyOf(result)}`);
    }
    // How its turn ended (4.14 `turn`): one that a host error ended leaves the seat blocked, what
    // it was given not done (4.16). With no end seen, nothing is said of it.
    const ended =
      result.turnEnd === null
        ? undefined
        : { error: result.turnEnd === "error" ? errorClass(result.turnError) : null };
    void this.reportState(id, false, ended, ended === undefined ? null : credentialRef);
    this.pump(id);
  }

  /**
   * A turn batch (4.11 "dsh"): queued for its session, sent in a batch of its own once no batch
   * of ours runs in it. One for a session a person opened goes through its plugin. A session of
   * no instance here is acked failed at once.
   */
  private async deliver(event: DeliverEvent): Promise<void> {
    const id = event.session_id;
    if (!this.launched.has(id) && this.owned.has(id)) {
      await this.deliverThroughPlugin(event);
      return;
    }
    if (event.mode !== "turn") {
      await this.ack(event, "mode_not_supported");
      return;
    }
    if (!this.launched.has(id)) {
      await this.ack(event, "not_started_by_batolin");
      return;
    }
    const queue = this.pending.get(id) ?? [];
    queue.push(event);
    this.pending.set(id, queue);
    this.pump(id);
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
      // No plugin to give it to now; there may be one later (4.14).
      ...(stage === "failed" && reason === "no_plugin" ? { can_retry: true } : {}),
    });
  }

  /** Sends a session's next waiting batch when no batch of ours runs in it. */
  private pump(id: string): void {
    if (this.batches.has(id) || this.stopped) return;
    const queue = this.pending.get(id);
    const event = queue?.shift();
    if (event === undefined) return;
    if (queue?.length === 0) this.pending.delete(id);
    const info = this.launched.get(id);
    if (info === undefined) {
      void this.ack(event, "not_started_by_batolin");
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
    await this.reportState(id, true);
    let read = false;
    const run = async () =>
      this.o.runBatch({
        ...batchBase(info),
        ...this.approvalHooks(id, info),
        sessionId: id,
        first: false,
        permissionMode: null,
        prompt: event.text,
        timeoutMs: this.o.batchTimeoutMs,
        signal: controller.signal,
        onRead: () => {
          read = true;
          // Used from here on: not by a batch that finds the session taken by the one before. Not
          // said again should the connection be gone just now, which only an adapter that outlives
          // it can meet: this batch may then find its credential gone.
          if (info.credentialRef !== null)
            void this.reportState(id, true, undefined, info.credentialRef);
        },
      });
    // Nobody else hears of what it throws (#919): the adapter would end, and its other seats' turns
    // with it. Sent again only where the session did not have it yet.
    const result = await run().catch((error: unknown): BatchResult => {
      controller.abort();
      return {
        ...{ read, failure: read ? null : "not_started", turnError: null },
        ...{ turnEnd: read ? "error" : null, timedOut: false },
        ...{
          exit: null,
          signal: null,
          error: error instanceof Error ? error.message : String(error),
        },
      };
    });
    if (!result.read) {
      if (result.failure === "still_running") {
        // A person has the session open in dsh's web: kept first in line, tried at the next scan.
        const queue = this.pending.get(id) ?? [];
        queue.unshift(event);
        this.pending.set(id, queue);
        if (this.batches.get(id) === controller) this.batches.delete(id);
        void this.reportIdle(id);
        return;
      }
      await this.ack(event, result.failure ?? "not_started");
    }
    const ended = result.read && result.turnEnd === "completed";
    this.batchDone(id, result, controller, ended ? info.credentialRef : null);
  }

  /** stop (4.8): the running batch ended, what waits dropped, the instance reported exited. */
  private async stopInstance(ref: InstanceRef): Promise<void> {
    this.batches.get(ref.session_id)?.abort();
    this.pending.delete(ref.session_id);
    this.owned.delete(ref.session_id);
    this.launched.delete(ref.session_id);
    this.held.delete(ref.session_id);
    this.instanceHomes.delete(ref.session_id);
    this.onDisk.delete(ref.session_id);
    this.reported.delete(ref.session_id);
    await this.tryRequest("adapter.exited", {
      line: ref.line,
      seat: ref.seat,
      instance: ref.instance,
    });
  }

  /** Sessions here that joined a seat and are not it, as the local process said at the last scan. */
  private notSeats: NotSeat[] = [];

  /**
   * 4.14 `session_titles`: the titles of the sessions a person has open, for that person's own list
   * of them. Asked for each time, and in no log here.
   */
  private async giveTitles(requestId: string): Promise<void> {
    const titles = this.fromPlugin().flatMap(({ sessionId, title }) =>
      title === null ? [] : [{ session_id: sessionId, title: title.slice(0, TITLE_SENT_MAX) }],
    );
    await this.tryRequest("adapter.titles", { request_id: requestId, titles });
  }

  /** The sessions people opened, as the plugins report them, in the accounts taken in. */
  private fromPlugin(): PluginSession[] {
    return [...(this.channel?.sessions().values() ?? [])]
      .filter((s) => this.isAccount(s.dshHome))
      .filter((s) => !this.launched.has(s.sessionId));
  }

  /** One scan; scans do not overlap. */
  scanOnce(): Promise<void> {
    if (this.scanning !== null) return this.scanning;
    if (this.link === null || !this.told) return Promise.resolve();
    const link = this.link;
    this.scanning = this.scan(link).finally(() => {
      this.scanning = null;
    });
    return this.scanning;
  }

  /**
   * Reports the instances' sessions that are still on disk (a session deleted in dsh is missing
   * from the list, and the local process ends its instance after two lists), then each one's
   * state, and sends what waits. A session a person opened stays listed while dsh is closed or
   * its plugin is reconnecting: its instance ends only once the session is gone (4.7, per_batch).
   */
  private async scan(link: AdapterLink): Promise<void> {
    try {
      await this.channel?.lookUnheard();
      // Every account taken in is read, whether or not a seat has a session there: one left out
      // is one this adapter could not list. No other data directory is (4.11 "dsh"), not even
      // that of an instance of batolin's whose account was just taken out: it is not listed, and
      // only finishes its batch (4.8).
      const homes = new Map<string, Set<string> | null>();
      const read = (home: string) => {
        if (homes.has(home)) return;
        const ids = [...this.owned.keys()].filter((id) => this.homeOf(id) === home);
        const present = sessionsOnDisk(home, ids.length > 0);
        homes.set(home, present);
        for (const id of ids) if (present?.has(id)) this.onDisk.add(id);
      };
      for (const e of this.scanEnvs) read(e["DSH_HOME"] || this.dshHome());
      // Sessions a person opened, as the plugin reports them: all of them, as any may have joined a
      // seat (4.2 "加入记录"); the titles only of the held ones and of those titled <line>:<seat>,
      // every other stays in this process, but for a person who asks (giveTitles).
      const fromPlugin = this.fromPlugin();
      const told = (s: PluginSession) =>
        this.owned.has(s.sessionId) || parseSeatName(s.title) !== null;
      const pluginIds = new Set(fromPlugin.map((s) => s.sessionId));
      // The processes a person's sessions run in, whatever they are named (4.2: a command under
      // one is a session's, never the operator's). A local process without the field ignores it.
      const processes = this.channel?.processes() ?? [];
      // Which version each dsh that runs has loaded: doctor says which are old (4.13).
      const plugins = this.channel?.plugins() ?? [];
      const answer = await link.request("adapter.sessions", {
        ...(plugins.length === 0 ? {} : { host_plugins: plugins }),
        ...(processes.length === 0
          ? {}
          : {
              session_processes: processes.map((p) => {
                const ids = this.channel?.sessionsIn(p.pid) ?? [];
                return {
                  pid: p.pid,
                  ...(p.started_at === null ? {} : { started_at: p.started_at }),
                  // All or none: seats missing from a list cut short would pick a wrong line.
                  ...(ids.length === 0 || ids.length > PROCESS_SESSIONS_MAX
                    ? {}
                    : { sessions: ids }),
                };
              }),
            }),
        sessions: [
          ...[...this.owned.values()]
            .filter((i) => !pluginIds.has(i.session_id))
            .filter((i) => {
              // Not read (a person's session of an account taken out): not listed.
              const present = homes.get(this.homeOf(i.session_id));
              if (present === undefined) return false;
              if (present === null || present.has(i.session_id)) return true;
              // A person's, opened and perhaps not written yet: gone only after it was seen.
              return !this.launched.has(i.session_id) && !this.onDisk.has(i.session_id);
            })
            .map((i) => ({
              session_id: i.session_id,
              pid: null,
              name: null,
              status: null,
              state: null,
              host_env: this.envOf(this.homeOf(i.session_id)),
              ...cwdPart(this.launched.get(i.session_id)?.cwd),
              ...(this.channel?.mayBeOpen(this.homeOf(i.session_id)) === true
                ? { may_be_open: true }
                : {}),
            })),
          ...fromPlugin.map((s) => ({
            session_id: s.sessionId,
            pid: null,
            name: told(s) ? s.title : null,
            // Its plugin has it: open, whatever it says of it.
            status: s.status ?? "idle",
            state: null,
            host_env: this.envOf(s.dshHome),
            ...cwdPart(s.cwd),
            // It would receive and not answer (4.11 "dsh").
            ...(s.tool === false ? { reply_blocked: "no_tool" } : {}),
          })),
        ],
        // Each account whose sessions were read in full; one that could not be read lists no
        // environment, and ends nothing.
        listed: [...homes]
          .filter(([, present]) => present !== null)
          .map(([home]) => this.envOf(home)),
      });
      this.channel?.reported(processes);
      // Reached through their plugin from here on: the local process has judged their titles.
      // One without batolin's tool is sent nothing: it could not answer.
      this.reachable = new Set(fromPlugin.filter((s) => s.tool !== false).map((s) => s.sessionId));
      const { not_seats: not } = (answer ?? {}) as { not_seats?: unknown };
      this.notSeats = Array.isArray(not) ? (not as NotSeat[]) : [];
      for (const s of fromPlugin) {
        if (!this.owned.has(s.sessionId)) {
          if (s.tool !== false) await this.claim(link, s);
        }
        // Held already (an adapter restarted: the instance came back with the list): reached
        // through the plugin again.
        else if (!this.held.has(s.sessionId)) {
          this.held.set(s.sessionId, { dshHome: s.dshHome, approval: null });
        }
      }
      for (const i of this.owned.values()) await this.reportState(i.session_id, false);
      for (const id of [...this.pending.keys()]) this.pump(id);
    } catch (error) {
      this.o.log(`scan: ${(error as Error).message}`);
    }
  }

  private reportIdle(id: string): Promise<void> {
    return this.reportState(id, false);
  }

  /**
   * An instance's state (4.7): working while a batch of ours runs, idle between batches. Sent when
   * it changes, and again every fullReportMs; how a turn ended (`ended`), and that a batch
   * went in with a credential issued again, always.
   */
  private async reportState(
    id: string,
    force: boolean,
    ended?: { error: string | null },
    credentialRef: string | null = null,
  ): Promise<void> {
    const i = this.owned.get(id);
    if (i === undefined || this.link === null) return;
    const held = this.held.get(id);
    const viaPlugin =
      held !== undefined && !this.launched.has(id)
        ? this.channel?.sessions().get(sessionKey(held.dshHome, id))
        : undefined;
    const busy =
      viaPlugin !== undefined ? viaPlugin.status === "running" : this.batches.has(id) || force;
    const waiting = busy ? (held?.approval ?? this.approvals.get(id)) : undefined;
    // An approval that waits: blocked on it (4.7), until it is answered or rejected. host_state
    // takes only working and idle (4.14): the waiting is host_status's to say.
    const observed =
      waiting !== undefined
        ? { host_status: "waiting" as const }
        : busy
          ? { host_status: "busy" as const, host_state: "working" as const }
          : { host_status: "idle" as const, host_state: "idle" as const };
    const waitingFor = waiting === undefined ? null : `approval of ${waiting}`;
    // What can be sent to it now: a person's session by its plugin; one batolin starts always the
    // same, told as well, as an older batolin may have started it and said less. A new instance (a
    // rename) is told anew.
    const push = this.launched.has(id)
      ? { push: BATCH_PUSH, confirms: false }
      : { push: this.reachable.has(id) ? PLUGIN_PUSH : [], confirms: true };
    const state = JSON.stringify([observed, waitingFor, push, i.instance]);
    const last = this.reported.get(id);
    // Later than the one before, also within a millisecond: a turn that starts right after one
    // that failed is newer than the failure (4.16).
    const seq = Math.max(this.o.now(), (last?.at ?? 0) + 1);
    const same = last?.state === state && seq - last.at < this.o.fullReportMs;
    if (ended === undefined && credentialRef === null && same) return;
    // Kept as it is sent, not once answered: a batch may begin or end before the answer, and its
    // state is to be compared with this one, or it would pass for no change and not be sent.
    const sent = { state, at: seq };
    this.reported.set(id, sent);
    try {
      await this.link.request("seat.report", {
        line: i.line,
        seat: i.seat,
        instance: i.instance,
        seq,
        observed: {
          ...observed,
          ...(ended === undefined ? {} : { turn: "end" }),
          ...(ended === undefined || ended.error === null ? {} : { error: ended.error }),
        },
        ...(waitingFor === null ? {} : { waiting_for: waitingFor }),
        capabilities: push,
        ...(credentialRef === null ? {} : { credential_ref: credentialRef }),
      });
    } catch (error) {
      // Not taken: sent again the next time.
      if (this.reported.get(id) === sent) this.reported.delete(id);
      if (error instanceof RequestError && error.code === "not_found") {
        this.owned.delete(id);
        return;
      }
      this.o.log(`seat.report ${i.seat}: ${(error as Error).message}`);
    }
  }

  /**
   * What a batch of a session reports as it runs: its approvals, as its state and the question
   * signal; and its context, from the request's window and the model's usage (4.11 "dsh").
   */
  private approvalHooks(id: string, info: RunInfo) {
    const window = { size: null as number | null };
    const onEvent = (type: string, data: unknown) => {
      const d = (data ?? {}) as { contextWindow?: unknown; usage?: unknown };
      if (type === "request/context" && typeof d.contextWindow === "number") {
        window.size = d.contextWindow;
      } else if (type === "assistant/message" && window.size !== null) {
        const context = contextOf(d.usage, window.size);
        if (context !== null) void this.reportSignal(id, { context_window: context });
      }
    };
    if (info.approvalTimeoutMs === null) return { onEvent };
    return {
      onEvent,
      approvals: { timeoutMs: info.approvalTimeoutMs },
      onApproval: (pending: { tool: string; toolUseId: string | null } | null) => {
        if (pending === null) this.approvals.delete(id);
        else this.approvals.set(id, pending.tool);
        void this.reportState(id, true);
        void this.reportSignal(id, { question: questionOf(pending) });
      },
    };
  }

  /** Whether the local process refused an adapter's signal fields (older than 4.14 allows). */
  private signalsRefused = false;

  /**
   * A signal of an instance (4.14 `observed.question`, `context_window`), in a report of its
   * own: a local process that does not take them refuses the report, never the state's. Once
   * refused, not sent again on this connection.
   */
  private async reportSignal(id: string, observed: Record<string, unknown>): Promise<void> {
    const i = this.owned.get(id);
    if (i === undefined || this.link === null || this.signalsRefused) return;
    try {
      await this.link.request("seat.report", {
        line: i.line,
        seat: i.seat,
        instance: i.instance,
        seq: this.o.now(),
        observed,
      });
    } catch (error) {
      if (error instanceof RequestError && error.code === "not_allowed") {
        this.signalsRefused = true;
        this.o.log("the local process takes no signals from this adapter yet; not sent again");
      } else this.o.log(`seat.report ${i.seat}: ${(error as Error).message}`);
    }
  }

  /**
   * 4.14 `transcript.open`: follows the session's record (zstd frames), read-only, for an instance
   * this adapter holds; any other ends at once as `gone`, one in two workspaces as `unreadable`.
   */
  private async openTranscript(e: {
    tid: string;
    instance: string;
    session_id: string;
    tail: number;
  }): Promise<void> {
    const held = this.owned.get(e.session_id);
    let path: string | null = null;
    if (held?.instance === e.instance) {
      try {
        path = await this.o.findRecord(this.homeOf(e.session_id), e.session_id);
      } catch (error) {
        if (!(error instanceof AmbiguousRecord)) throw error;
        await this.transcripts.fail(e.tid, "unreadable");
        return;
      }
    }
    await this.transcripts.start(e, path, dshParser, "zstd");
  }

  /**
   * A session's data directory: its launch's `DSH_HOME`; for one a person opened, the plugin's,
   * or the instance's as the local process has it; else the default account's.
   */
  private homeOf(id: string): string {
    const launched = this.launched.get(id);
    if (launched !== undefined) return launched.env["DSH_HOME"] || this.dshHome();
    return this.held.get(id)?.dshHome || this.instanceHomes.get(id) || this.dshHome();
  }

  /**
   * Listens for batolin's dsh plugin (4.11 "dsh"), once the accounts are known: which plugins are
   * heard goes by them. A failure is logged, the adapter goes on.
   */
  private async listenForPlugins(): Promise<void> {
    if (this.o.pluginSocket === null || this.channel !== null || this.listening) return;
    this.listening = true;
    const channel = new PluginChannel({
      ...(this.o.snapshots === null ? {} : { snapshots: this.o.snapshots }),
      path: this.o.pluginSocket,
      answerTimeoutMs: this.o.pluginAnswerMs,
      version: this.o.version,
      log: this.o.log,
      isAccount: (home) => this.isAccount(home),
      onSessions: () => void this.scanOnce(),
      onEvent: (e) => this.onPluginEvent(e),
      onPublish: (p) => this.publishFor(p),
    });
    try {
      await channel.listen();
      if (this.stopped) channel.close();
      else this.channel = channel;
    } catch (error) {
      this.o.log(`dsh plugin channel not listening: ${(error as Error).message}`);
    }
  }

  /** Whether `home` is a dsh account taken in: the default one, or one of the scanned. */
  private isAccount(home: string): boolean {
    return this.scanEnvs.some((e) => (e["DSH_HOME"] || this.dshHome()) === home);
  }

  /**
   * A session's account environment as the local process configured it: the scan list's entry
   * for this DSH_HOME as it is ({} for the adapter's own default), else the DSH_HOME itself.
   */
  private envOf(home: string): Record<string, string> {
    const configured = this.scanEnvs.find((e) => (e["DSH_HOME"] || this.dshHome()) === home);
    return configured === undefined ? { DSH_HOME: home } : { ...configured };
  }

  /**
   * The tool `batolin` in a session a person opened (decision 0039): sent as the seat the session
   * is claimed as when the publish arrives, through adapter.publish; `status` answered from what
   * this adapter holds. A session not claimed (or batolin's own) is `not_seat`.
   */
  private async publishFor(p: PluginPublish): Promise<PublishAnswer> {
    const held = this.held.get(p.sessionId);
    const i = this.owned.get(p.sessionId);
    if (p.action === "join" || p.action === "leave") return this.joinOrLeave(p);
    if (
      held === undefined ||
      held.dshHome !== p.dshHome ||
      i === undefined ||
      this.launched.has(p.sessionId)
    ) {
      return {
        ok: false,
        code: "not_seat",
        message: `${await this.lineGone(p)}${this.whyNoSeat(p.sessionId)}`,
      };
    }
    // 4.11: which seat on which line, and whether batolin's local process is reached.
    if (p.action === "status") {
      return {
        ok: true,
        id: null,
        status: { line: i.line, seat: i.seat, connected: this.link !== null },
      };
    }
    const bad = (message: string): PublishAnswer => ({ ok: false, code: "bad_request", message });
    if (p.text === null || p.text === "") return bad(`${p.action} needs text`);
    let target: Record<string, string>;
    if (p.action === "send") {
      if (p.to === null || p.to === "") return bad("send needs to: a seat or a subject");
      // `me` is the session's user (0055), as in batolin send.
      target = {
        subject: p.to === "me" ? OWN_PERSON : p.to.includes(".") ? p.to : `seat.${p.to}`,
      };
    } else {
      if (p.id === null || p.id === "") return bad("reply needs id: the message answered");
      target = { reply_to: p.id };
    }
    const link = this.link;
    if (link === null) {
      return { ok: false, code: "offline", message: "batolin's local process is not reachable" };
    }
    try {
      const r = (await link.request("adapter.publish", {
        line: i.line,
        seat: i.seat,
        instance: i.instance,
        ...target,
        body: p.text,
        ...(p.urgent ? { urgent: true } : {}),
        ...(p.mark === null ? {} : { mark: p.mark }),
        ...(p.action === "send" && p.notify ? { notify: true } : {}),
      })) as { id?: unknown; notify?: unknown; mark?: unknown } & Sent;
      // Whom a reply went to: its arguments name only the message, the tool's card the seat.
      const [d, more] = Array.isArray(r.deliveries) ? r.deliveries : [];
      const to = more === undefined && typeof d?.seat === "string" ? d.seat : null;
      const note = sentNotes(r, i.line).join(". ");
      return {
        ...{ ok: true, id: typeof r.id === "string" ? r.id : null, to, status: null },
        ...(p.urgent ? { urgent: true as const } : {}),
        ...(typeof r.mark === "string" ? { mark: r.mark } : {}),
        ...(r.notify === true ? { notify: true as const } : {}),
        ...(note === "" ? {} : { note: `${note[0]?.toUpperCase()}${note.slice(1)}.` }),
      };
    } catch (error) {
      if (error instanceof RequestError) {
        return { ok: false, code: error.code, message: error.message };
      }
      return { ok: false, code: "internal", message: (error as Error).message };
    }
  }

  /** Whether the seat's session may be open in a dsh whose plugin is refused (4.14 `may_be_open`). */
  private holderOutOfReach(line: string, seat: string): boolean {
    const its = [...this.owned.values()].find((i) => i.line === line && i.seat === seat);
    if (its === undefined || this.reachable.has(its.session_id)) return false;
    return this.channel?.mayBeOpen(this.homeOf(its.session_id)) === true;
  }

  /**
   * The line removed under this session (4.13), said once, before why it is no seat; "" when there
   * is nothing, or a local process from before it does not know the request.
   */
  private async lineGone(p: PluginPublish): Promise<string> {
    try {
      const who = { session_id: p.sessionId, host_env: this.envOf(p.dshHome) };
      const gone = lineGoneOf(await this.link?.request("adapter.line_gone", who));
      return gone === null ? "" : `${gone}. `;
    } catch {
      return "";
    }
  }

  private whyNoSeat(id: string): string {
    const its = this.notSeats.find((s) => s.session_id === id);
    const at = its === undefined ? "" : `${its.line}:${its.seat}`;
    if (its?.reason === "waiting") {
      const why = this.holderOutOfReach(its.line, its.seat)
        ? `. ${at}'s session may still be open: its dsh runs another version of the plugin; restart that dsh`
        : "";
      return `this session waits for ${at}, and becomes that seat by itself once the session that has it closes${why}`;
    }
    if (its?.reason === "superseded") {
      return `this session is ${at} no more: another session took the seat while it was closed; to have it back, join it again`;
    }
    return "this session is not a batolin seat: to make it one, use this tool's join (when the user asks for it), or title it <line>:<seat>";
  }

  /**
   * The tool's join and leave (decision 0045, 4.11): asked of the local process for the session
   * that called, once it has been told of that session.
   */
  private async joinOrLeave(p: PluginPublish): Promise<PublishAnswer> {
    const link = this.link;
    if (link === null) {
      return { ok: false, code: "offline", message: "batolin's local process is not reachable" };
    }
    // Without a line, the local process takes it (4.13 "加入").
    const target = /^(?:([^:]*):)?([^:]+)$/.exec(p.seat ?? "");
    if (p.action === "join" && target === null) {
      return {
        ok: false,
        code: "bad_request",
        message: "join needs seat: a name, or <line>:<name>",
      };
    }
    // Just opened, it may not have been reported yet; one running may have begun before it was.
    await this.scanOnce();
    if (!this.reachable.has(p.sessionId)) await this.scanOnce();
    const who = { session_id: p.sessionId, host_env: this.envOf(p.dshHome) };
    try {
      const r = (await (p.action === "leave"
        ? link.request("adapter.leave", who)
        : link.request("adapter.join", {
            ...{ ...who, name: target?.[2] },
            ...(target?.[1] === undefined ? {} : { line: target[1] }),
            ...(p.newLine ? { new_line: true } : {}),
          }))) as Record<string, unknown>;
      if (p.action === "leave") {
        this.owned.delete(p.sessionId);
        this.held.delete(p.sessionId);
        this.reported.delete(p.sessionId);
      } else if (r["joined"] === true) {
        const { line, seat, instance } = r as { line: string; seat: string; instance: string };
        this.hold({ line, seat, instance, session_id: p.sessionId });
        this.instanceHomes.set(p.sessionId, p.dshHome);
        this.held.set(p.sessionId, { dshHome: p.dshHome, approval: null });
      }
      // What can be sent to it, at once: its messages may wait already.
      void this.scanOnce();
      const held = p.action === "join" && r["joined"] !== true;
      const unsure =
        held &&
        this.holderOutOfReach(
          String(r["line"] ?? target?.[1] ?? ""),
          String(r["seat"] ?? target?.[2] ?? ""),
        );
      return { ok: true, id: null, status: null, more: unsure ? { ...r, may_be_open: true } : r };
    } catch (error) {
      if (error instanceof RequestError) {
        const { lines } = error.details;
        const more = lines === undefined ? {} : { lines };
        return { ok: false, code: error.code, message: error.message, ...more };
      }
      return { ok: false, code: "internal", message: (error as Error).message };
    }
  }

  private onPluginEvent(e: PluginEvent): void {
    const held = this.held.get(e.sessionId);
    if (held === undefined || held.dshHome !== e.dshHome) return;
    if (e.type === "approval/asked") held.approval = e.tool ?? "a tool";
    else held.approval = null;
    void this.reportState(e.sessionId, false);
    void this.reportSignal(e.sessionId, {
      question:
        e.type === "approval/asked"
          ? questionOf({ tool: e.tool ?? "a tool", toolUseId: e.callId })
          : null,
    });
  }

  /** adapter.claim (4.2) for a session titled <line>:<seat>; a refusal is logged once. */
  private async claim(link: AdapterLink, s: PluginSession): Promise<void> {
    const name = parseSeatName(s.title);
    if (name === null) return;
    try {
      const result = (await link.request("adapter.claim", {
        line: name.line,
        seat: name.seat,
        session_id: s.sessionId,
        pid: null,
        host_env: this.envOf(s.dshHome),
        // The plugin steers a running session (now) and wakes an idle one (turn), and flushes:
        // a confirmed delivery (4.11 "dsh").
        capabilities: { push: PLUGIN_PUSH, confirms: true },
      })) as { instance: string };
      this.claimRefusals.delete(s.sessionId);
      this.hold({
        line: name.line,
        seat: name.seat,
        instance: result.instance,
        session_id: s.sessionId,
      });
      this.held.set(s.sessionId, { dshHome: s.dshHome, approval: null });
    } catch (error) {
      const code = error instanceof RequestError ? error.code : (error as Error).message;
      const said = `${s.title} ${code}`;
      if (this.claimRefusals.get(s.sessionId) !== said) {
        this.claimRefusals.set(s.sessionId, said);
        this.o.log(`claim ${s.sessionId} as ${s.title}: ${code}`);
      }
    }
  }

  /** A batch for a session a person opened: through the plugin, confirmed once flushed. */
  private async deliverThroughPlugin(event: DeliverEvent): Promise<void> {
    if (event.mode !== "now" && event.mode !== "turn") {
      await this.ack(event, "mode_not_supported");
      return;
    }
    const id = event.session_id;
    const r = this.reachable.has(id)
      ? await this.channel?.deliver(this.homeOf(id), id, event.mode, event.text, event.shown)
      : undefined;
    if (r?.ok !== true) {
      const reason = r?.error ?? "no_plugin";
      if (reason === "no_plugin" || reason === "plugin_gone") {
        // Told first that nothing can be sent: what goes back to the queue stays there.
        this.reachable.delete(id);
        await this.reportState(id, false);
      }
      // Written to the plugin, and no answer: it may be in the session. Not failed, which is for
      // what certainly is not (4.14), and would be sent again.
      const uncertain = reason === "plugin_gone" || reason === "no_answer";
      await this.ack(event, reason, uncertain ? "unconfirmed" : "failed");
      return;
    }
    await this.tryRequest("inbox.ack", {
      line: event.line,
      seat: event.seat,
      instance: event.instance,
      ids: event.ids,
      stage: "confirmed",
    });
  }

  /** The default account's data directory: `DSH_HOME`, else `~/.dsh`. */
  private dshHome(): string {
    const set = this.o.env["DSH_HOME"];
    if (set) return set;
    return join(this.o.env["HOME"] || homedir(), ".dsh");
  }
}

/** A launch's start as a batch's run info, or why it cannot run (4.11 "dsh"). */
export function runInfo(
  start: LaunchStart,
  hostExe: string | null = null,
  credentialRef: string | null = null,
): RunInfo | string {
  const argv0 = start.argv[0];
  if (argv0 === undefined || argv0 === "") return "start.argv is empty";
  // `dsh` as such: the dsh batolin start found (4.14 "什么时候拉"); a path, as written.
  const { exe, env } = hostCommand(argv0, "dsh", hostExe, { ...start.env });
  const provider = start.options?.["provider"];
  const model = start.options?.["model"];
  if (!provider || !model) return "start.options needs provider and model";
  if (start.permission_mode !== null && presetOf(start.permission_mode) === null) {
    return `start.permission_mode is not a dsh preset: ${start.permission_mode}`;
  }
  const approvals = start.options?.["approvals"];
  if (approvals !== undefined && approvals !== "ask") {
    return `start.options.approvals is ask or absent, not ${JSON.stringify(approvals)}`;
  }
  const timeout = start.options?.["approval_timeout_seconds"];
  const seconds = timeout === undefined ? APPROVAL_TIMEOUT_SECONDS : Number(timeout);
  if (!/^[1-9][0-9]{0,5}$/.test(timeout ?? "600")) {
    return `start.options.approval_timeout_seconds is a whole number of seconds, not ${JSON.stringify(timeout)}`;
  }
  return {
    exe,
    extraArgs: start.argv.slice(1),
    cwd: start.cwd,
    env,
    provider,
    model,
    approvalTimeoutMs: approvals === "ask" ? seconds * 1000 : null,
    credentialRef,
  };
}

function batchBase(info: RunInfo) {
  return {
    exe: info.exe,
    extraArgs: info.extraArgs,
    cwd: info.cwd,
    env: info.env,
    provider: info.provider,
    model: info.model,
  };
}

function presetOf(mode: string | null): string | null {
  return mode !== null && (PERMISSION_PRESETS as readonly string[]).includes(mode) ? mode : null;
}

/**
 * The session ids under a data directory's `sessions/<workspace>/`, or null when it, or any of
 * its workspaces, cannot be read: read in part, a session not seen is not known to be gone. No
 * `sessions` directory is no sessions, unless some are `expected` there (an instance's): then the
 * disk it is on is away, or it was moved. So is a workspace linked to a place not there now.
 */
export function sessionsOnDisk(home: string, expected = false): Set<string> | null {
  const root = join(home, "sessions");
  let workspaces: string[];
  try {
    workspaces = readdirSync(root);
  } catch (error) {
    return isMissing(error) && !expected ? new Set() : null;
  }
  const out = new Set<string>();
  for (const w of workspaces) {
    const path = join(root, w);
    let names: string[];
    try {
      if (!statSync(path).isDirectory()) continue;
      names = readdirSync(path);
    } catch (error) {
      // Removed since it was listed: nothing in it. Still listed: a link to what is not there.
      if (isMissing(error) && lstatSync(path, { throwIfNoEntry: false }) === undefined) continue;
      return null;
    }
    for (const n of names) if (SESSION_ID.test(n)) out.add(n);
  }
  return out;
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** An approval as the question signal (4.11 "dsh"): its tool and call id; null when none waits. */
function questionOf(pending: { tool: string; toolUseId: string | null } | null) {
  if (pending === null) return null;
  return {
    kind: "permission",
    tool: pending.tool,
    tool_use_id: pending.toolUseId,
    text: null,
    options: null,
  };
}

/**
 * The context signal from a model call's usage and the request's window (4.11 "dsh"), in the
 * status line's shape the local process takes (4.14 `context_window`): what was sent, its input
 * and the cached part read or written, over the window. Null when the usage has no input count.
 */
export function contextOf(
  usage: unknown,
  windowTokens: number,
): { used_percentage: number; context_window_size: number } | null {
  if (
    typeof usage !== "object" ||
    usage === null ||
    !Number.isInteger(windowTokens) ||
    windowTokens <= 0
  ) {
    return null;
  }
  const u = usage as Record<string, unknown>;
  const n = (k: string) =>
    typeof u[k] === "number" && Number.isFinite(u[k]) ? (u[k] as number) : 0;
  if (typeof u["inputTokens"] !== "number") return null;
  const used = n("inputTokens") + n("cacheReadTokens") + n("cacheWriteTokens");
  return {
    used_percentage: Math.min(100, Math.round((used / windowTokens) * 1000) / 10),
    context_window_size: windowTokens,
  };
}

/** What a session made by a launch keeps: another launch goes on with it only when all is alike. */
function leftLike(info: RunInfo, permissionMode: string | null | undefined): string {
  return JSON.stringify([
    info.env["DSH_HOME"] ?? null,
    info.cwd,
    info.extraArgs,
    permissionMode ?? null,
  ]);
}

/** Why a batch failed, for the log. */
function whyOf(result: BatchResult): string {
  const code = result.turnError === null ? "" : `, ${result.turnError.code || "no code"}`;
  const why = result.timedOut ? "timed out" : (result.failure ?? `turn ${result.turnEnd}${code}`);
  return `${why}${result.error ? ` (${result.error})` : ""}`;
}
