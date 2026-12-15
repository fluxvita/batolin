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
// Not here yet: delivery (the hook and its plugin directory), states, and starting a
// conversation, which is answered adapter.failed.

import { parseSeatName } from "../claude-code/discover.ts";
import type { AdapterEvent, AdapterHello } from "../claude-code/link.ts";
import { type AdapterLink, type Connect, RequestError } from "../claude-code/link.ts";
import type { InstanceRef, LaunchEvent } from "../claude-code/types.ts";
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
}

/** Why a launch fails until starting a conversation is supported (4.8: adapter.failed). */
export const LAUNCH_UNSUPPORTED =
  "this version of batolin does not start Antigravity conversations yet";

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

  constructor(options: AntigravityOptions) {
    this.o = {
      list: listConversations,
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
        for (const ref of event.instances) this.own(ref);
        return Promise.resolve();
      case "assigned":
        this.own(event);
        return Promise.resolve();
      case "launch":
        return this.refuseLaunch(event);
      case "stop":
        // Nothing of batolin's runs between batches, and this version starts none (4.8).
        this.o.log(`stop ${event.seat} on ${event.line}: no batch of it is running`);
        return Promise.resolve();
      case "deliver":
        // Nothing is declared pushable yet (declaration.ts), so none should come.
        this.o.log(`deliver to ${event.seat} on ${event.line}: not supported yet`);
        return Promise.resolve();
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

  private async refuseLaunch(event: LaunchEvent): Promise<void> {
    try {
      await this.link?.request("adapter.failed", {
        launch: event.launch,
        reason: LAUNCH_UNSUPPORTED,
      });
    } catch (error) {
      this.o.log(`adapter.failed: ${(error as Error).message}`);
    }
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
      for (const c of candidates) await this.claim(link, c.line, c.seat, c.session_id);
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
  private async claim(link: AdapterLink, line: string, seat: string, sessionId: string) {
    try {
      const result = (await link.request("adapter.claim", {
        line,
        seat,
        session_id: sessionId,
        pid: null,
        host_env: {},
        capabilities: { push: [], confirms: false },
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

/** The host's run statuses (conversation_summaries.db `status`) that mean it runs the conversation. */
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
