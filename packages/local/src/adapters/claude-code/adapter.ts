// The Claude Code adapter's main loop (specification 4.8, 4.11, 4.14 "适配器").
//
// Lifecycle: connect with hello (the declaration) → adapter.attach → handle the stream's events;
// when the connection goes, reconnect with backoff. The adapter never starts the local process; the
// local process starts it (4.14).
//
// While attached, it scans the host's session list periodically: reports the full list
// (adapter.sessions), reports instances that are gone (adapter.exited), claims sessions named
// `<line>:<seat>` (adapter.claim, retried on every scan while answered `taken`), and reports each
// instance's raw host status (seat.report observed) when it changes, plus a periodic full report.
//
// Events: `instances` replaces the set of instances the adapter is responsible for, `assigned`
// adds one, `deliver` writes a batch to the instance's inbox socket (one at a time per instance),
// `launch` starts or resumes a session, `stop` stops one.
//
// Account environments (4.11, 4.14 "账号环境").
// The host keeps a session list per configuration directory (4.11). The local process passes each
// instance's `host_env` (the `account_env` variables) in `instances`, `assigned`, `deliver` and
// `stop`, and the set of environments to scan in `instances` and `scan`. The adapter lists once
// under each, reports where each session was listed, and runs an instance's host commands with its
// `host_env` on top of the adapter's own environment. Safety net, for a local process that sends
// no `host_env`: an instance is concluded exited, or stopped, only when its environment is known
// and was listed successfully; until it is known (it is learned once the session shows up in a
// list) the instance is neither reported exited nor stopped, and a log line says so.

import { homedir } from "node:os";
import { join } from "node:path";
import { BASE_VARIABLES } from "../../env.ts";
import { launchSettingsPath } from "../../launch-settings.ts";
import { startError } from "../start-error.ts";
import { AmbiguousRecord, TranscriptStreams } from "../transcript.ts";
import { ACCOUNT_ENV, declaration, SESSION_ONLY_ENV } from "./declaration.ts";
import { reconcile } from "./discover.ts";
import { hookCommand } from "./hook/command.ts";
import { CAN_RETRY } from "./inbox.ts";
import {
  buildLaunchCommand,
  commandEnv,
  findByShortId,
  findStarted,
  HOOK_TIMEOUT_SECONDS,
  parseBackgroundOutput,
  planStop,
  QUESTION_MARKER,
  resumeOutcome,
  sessionName,
  sessionSettings,
  stillRunning,
} from "./launch.ts";
import {
  type AdapterEvent,
  type AdapterHello,
  type AdapterLink,
  type Connect,
  type Host,
  type RawOutput,
  RequestError,
  type TranscriptOpen,
  type WriteSettings,
} from "./link.ts";
import type { HostSession } from "./sessions.ts";
import { parseSessionList, toAdapterSessions } from "./sessions.ts";
import { statusLineCommand } from "./statusline.ts";
import { claudeParser, findTranscript } from "./transcript.ts";
import type {
  Capabilities,
  DeliverEvent,
  HostEnv,
  InstanceRef,
  LaunchEvent,
  LaunchFailureCode,
} from "./types.ts";
import { capabilitiesFor, supportsTurn } from "./version.ts";

export interface AdapterOptions {
  connect: Connect;
  host: Host;
  writeSettings: WriteSettings;
  /** The data directory; the sessions' settings files go in it (4.2). */
  home: string;
  /** The absolute argv of the batolin CLI, for the hook command (hook/command.ts). */
  batolinArgv: string[];
  /**
   * The adapter's own environment for host commands that belong to no seat (listing, the
   * version): the base variables and the local configuration's default account (4.11).
   */
  env: Record<string, string>;
  version: string;
  pid: number;
  /**
   * The adapter that comes with batolin, started by the local process (4.13): its one
   * connection is inherited, so once it ends (the local process gone, or a refusal such as
   * `taken`) the adapter stops instead of connecting again.
   */
  builtin?: boolean;
  /**
   * The versions `batolin doctor --probe` added to the `later` table (4.11), read again each time
   * the adapter decides whether `turn` can be offered, so a probe takes effect without a restart.
   */
  laterVersions?: () => readonly string[];
  scanIntervalMs?: number;
  /** Finds a session's record under a configuration directory (4.11 "会话记录"). */
  findTranscript?: (configDir: string, sessionId: string) => Promise<string | null>;
  /** How often a followed record is looked at for new lines. */
  transcriptPollMs?: number;
  /** A full status report for every instance at least this often, changed or not. */
  fullReportMs?: number;
  /**
   * The whole budget of one launch, from the event to the result: the command (bounded by the
   * host's own timeout) and polling the list. Under the local process's 60 s launch limit (4.14).
   */
  launchBudgetMs?: number;
  pollIntervalMs?: number;
  backoffMinMs?: number;
  backoffMaxMs?: number;
  now?: () => number;
  log?: (line: string) => void;
  /** The scan timer's functions (tests count them). */
  timers?: {
    setInterval: (fn: () => void, ms: number) => unknown;
    clearInterval: (handle: unknown) => void;
  };
}

interface Owned {
  ref: InstanceRef;
  /** The executable for this instance's host commands (stop). */
  exe: string;
  /** The instance's account environment; null while it is unknown. */
  hostEnv: HostEnv | null;
  cwd: string;
  /**
   * The short id `claude --bg` printed when the adapter started or resumed it, for stopping it
   * while the list shows it without its `id`; null for a claimed session.
   */
  printedId: string | null;
  lastStatus?: string;
  lastReportAt?: number;
  /** The push capabilities last reported for it (JSON), so a change is reported again. */
  reportedPush?: string;
}

/** One read of the session lists, across account environments. */
interface Read {
  sessions: HostSession[];
  /** The account environment each session was listed under. */
  source: Map<string, HostEnv>;
  /** The environments (envKey) whose list was read successfully. */
  listed: Set<string>;
  /** The same environments, as adapter.sessions reports them (4.14 `listed`). */
  listedEnvs: HostEnv[];
}

const key = (r: { line: string; seat: string; instance: string }) =>
  `${r.line}\u0000${r.seat}\u0000${r.instance}`;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The most of the host's waitingFor a seat.report carries (the local process's limit). */
export const MAX_WAITING_FOR_BYTES = 256;

/** `text` cut to at most `max` bytes of UTF-8, never inside a character. */
function cutBytes(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text;
  let out = "";
  for (const ch of text) {
    if (Buffer.byteLength(out + ch) > max) break;
    out += ch;
  }
  return out;
}

/** How much of a session list's stdout the launch log keeps when a started session is missed. */
export const RAW_LIST_LOG_CHARS = 4096;

/** `text` as JSON, cut to its first `max` characters (saying how long it was). */
function clip(text: string, max: number): string {
  return text.length <= max
    ? JSON.stringify(text)
    : `${JSON.stringify(text.slice(0, max))}… (${text.length} characters)`;
}

export class ClaudeCodeAdapter {
  private readonly o: Required<Omit<AdapterOptions, "laterVersions" | "now" | "log" | "timers">> & {
    laterVersions: () => readonly string[];
    now: () => number;
    log: (line: string) => void;
    timers: NonNullable<AdapterOptions["timers"]>;
  };
  private link: AdapterLink | null = null;
  private hostVersion: string | null = null;
  private readonly owned = new Map<string, Owned>();
  /** Session names of launches in flight: not claimed by a scan meanwhile. */
  private readonly launching = new Set<string>();
  /**
   * The last refusal logged for a claim, by session: a session the seat cannot take is claimed
   * again at every scan, and its refusal is logged only when it changes.
   */
  private readonly claimRefusals = new Map<string, string>();
  /**
   * Session runs (`session_id:pid`) whose instance the local process answered `not_found` for:
   * dropped and claimed again, and logged once per run.
   */
  private readonly endedRuns = new Set<string>();
  /** The account environments to scan, by envKey (4.14 `scan`); the default until told. */
  private scanEnvs = new Map<string, HostEnv>([[envKey({}), {}]]);
  private readonly deliveries = new Map<string, Promise<void>>();
  /** The records being followed for the local process (4.14 `transcript.open`). */
  private readonly transcripts: TranscriptStreams;
  private lastSessions: HostSession[] = [];
  private stopped = false;
  /** Settles when stop() is called: a connect still pending is abandoned. */
  private readonly stopSignal: Promise<null>;
  private signalStop: () => void = () => {};
  private wake: (() => void) | null = null;
  private scanTimer: unknown = null;
  private scanning: Promise<void> | null = null;

  constructor(options: AdapterOptions) {
    this.o = {
      laterVersions: () => [],
      builtin: false,
      scanIntervalMs: 2_000,
      findTranscript,
      transcriptPollMs: 500,
      fullReportMs: 30_000,
      launchBudgetMs: 50_000,
      pollIntervalMs: 300,
      backoffMinMs: 1_000,
      backoffMaxMs: 30_000,
      now: Date.now,
      log: () => {},
      timers: {
        setInterval: (fn, ms) => setInterval(fn, ms),
        clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
      },
      ...options,
    };
    this.transcripts = new TranscriptStreams({
      request: (op, params) => this.request(op, params),
      pollMs: this.o.transcriptPollMs,
    });
    this.stopSignal = new Promise<null>((resolve) => {
      this.signalStop = () => resolve(null);
    });
  }

  /**
   * The environment of a host command for an account environment (4.11): the base variables of
   * the adapter's own environment and the account variables of `hostEnv` (an empty value means
   * the default), nothing else. A command that starts the host's resident process passes its
   * environment on to every session it later serves.
   */
  private envFor(hostEnv: HostEnv): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(this.o.env)) {
      if (BASE_VARIABLES.includes(name) || name.startsWith("LC_")) env[name] = value;
    }
    for (const name of ACCOUNT_ENV) {
      const value = hostEnv[name];
      if (value) env[name] = value;
    }
    return env;
  }

  private get turn(): boolean {
    return supportsTurn(this.hostVersion, this.o.laterVersions());
  }

  /**
   * The capabilities this adapter reports for an instance it claims or started: its own group,
   * `push` and `confirms` (4.14 "能力": `take` is reported by the side that takes, the hook).
   */
  private get pushCapabilities(): Pick<Capabilities, "push" | "confirms"> {
    const { push, confirms } = capabilitiesFor(this.hostVersion, this.o.laterVersions());
    return { push, confirms };
  }

  /** The hello this adapter sends. */
  hello(): AdapterHello {
    return {
      op: "hello",
      v: 1,
      client: { kind: "adapter", version: this.o.version },
      pid: this.o.pid,
      adapter: declaration(this.hostVersion, this.o.laterVersions()),
    };
  }

  /** The instances the adapter is responsible for right now. */
  instances(): InstanceRef[] {
    return [...this.owned.values()].map((o) => o.ref);
  }

  /** Runs until stop(): connects, attaches, and reconnects with backoff. */
  async run(): Promise<void> {
    try {
      this.hostVersion = await this.o.host.version(this.envFor({}));
    } catch (error) {
      this.o.log(`cannot read the host version, turn is not offered: ${(error as Error).message}`);
    }
    let backoff = this.o.backoffMinMs;
    while (!this.stopped) {
      const startedAt = this.o.now();
      try {
        await this.session();
      } catch (error) {
        this.o.log(`connection: ${(error as Error).message}`);
        if (this.o.builtin === true && error instanceof RequestError && error.code === "taken") {
          this.o.log("refused taken: the adapter started by the local process stops");
          this.stop();
          break;
        }
      }
      if (this.o.builtin === true && !this.stopped) {
        this.o.log("the connection inherited from the local process is gone; stopping");
        this.stop();
        break;
      }
      if (this.stopped) break;
      // A connection that stayed up for a while resets the backoff.
      if (this.o.now() - startedAt > this.o.backoffMaxMs) backoff = this.o.backoffMinMs;
      await this.pause(backoff);
      backoff = Math.min(backoff * 2, this.o.backoffMaxMs);
    }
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
    }) as Promise<void>;
  }

  stop(): void {
    this.stopped = true;
    this.signalStop();
    this.link?.close();
    this.wake?.();
  }

  /** One connection: hello, attach, scan until it closes. The link is closed on the way out. */
  private async session(): Promise<void> {
    const connecting = this.o.connect(this.hello());
    const link = await Promise.race([connecting, this.stopSignal]);
    if (link === null || this.stopped) {
      // Stopped while connecting: close the link if it ever arrives.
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
      this.scanTimer = this.o.timers.setInterval(() => void this.scanOnce(), this.o.scanIntervalMs);
      void this.scanOnce();
      await link.closed;
    } finally {
      if (this.scanTimer !== null) this.o.timers.clearInterval(this.scanTimer);
      this.scanTimer = null;
      this.link = null;
      // What was followed for this connection's streams ends with it.
      this.transcripts.stopAll();
      // Also when attach failed: a half-open link would keep holding the adapter's slot, and
      // every reconnect would be answered `taken`.
      link.close();
    }
  }

  private async request(op: string, params: Record<string, unknown>): Promise<unknown> {
    const link = this.link;
    if (!link) throw new Error("not connected");
    return link.request(op, params);
  }

  /** A request whose failure is logged and does not stop what the caller is doing. */
  private async tryRequest(op: string, params: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.request(op, params);
    } catch (error) {
      this.o.log(`${op}: ${(error as Error).message}`);
      return undefined;
    }
  }

  /** Handles one stream event. Returns when the work it started is done (tests await it). */
  onEvent(event: AdapterEvent): Promise<void> {
    switch (event.event) {
      case "instances":
        this.replaceInstances(event.instances);
        if (event.scan) this.setScan(event.scan);
        return Promise.resolve();
      case "scan":
        this.setScan(event.scan);
        return Promise.resolve();
      case "assigned":
        this.adoptUnlessOwned(refOf(event), "claude", event.host_env ?? null, "/", true);
        return Promise.resolve();
      case "deliver":
        return this.deliver(event);
      case "launch":
        // What it throws is the link's to log and report (wire.ts).
        return this.launch(event);
      case "stop":
        // The event itself, so its host_env reaches stopInstance.
        return this.stopInstance(event).catch((e) => this.o.log(`stop: ${(e as Error).message}`));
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
   * 4.14 `transcript.open`: follows the instance's record, read-only, and hands the entries back
   * through `adapter.transcript`. An instance this adapter does not hold, or one without a record,
   * ends at once as `gone`.
   */
  private async openTranscript(e: TranscriptOpen): Promise<void> {
    const owned = [...this.owned.values()].find(
      (o) => o.ref.instance === e.instance && o.ref.session_id === e.session_id,
    );
    let path: string | null;
    try {
      path = owned
        ? await this.o.findTranscript(this.configDir(owned.hostEnv), e.session_id)
        : null;
    } catch (error) {
      // Found in more than one project: which one is meant cannot be told.
      if (!(error instanceof AmbiguousRecord)) throw error;
      await this.transcripts.fail(e.tid, "unreadable");
      return;
    }
    await this.transcripts.start(e.tid, e.tail, path, claudeParser);
  }

  /** An account's configuration directory: its own, else the default account's, else ~/.claude. */
  private configDir(hostEnv: HostEnv | null): string {
    const own = hostEnv?.["CLAUDE_CONFIG_DIR"];
    if (own) return own;
    const base = this.o.env["CLAUDE_CONFIG_DIR"];
    if (base) return base;
    return join(this.o.env["HOME"] || homedir(), ".claude");
  }

  /**
   * The full list on (re)attach. What was reported before is void after a disconnect (4.14), so
   * every instance gets a fresh status report on the next scan; what a launch or a scan learned
   * (executable, environment, directory) is kept.
   */
  private replaceInstances(list: InstanceRef[]): void {
    const previous = new Map(this.owned);
    this.owned.clear();
    for (const ref of list) {
      const known = previous.get(key(ref));
      this.owned.set(key(ref), {
        ref: refOf(ref),
        exe: known?.exe ?? "claude",
        hostEnv: ref.host_env ? accountOnly(ref.host_env) : (known?.hostEnv ?? null),
        cwd: known?.cwd ?? "/",
        printedId: known?.ref.session_id === ref.session_id ? known.printedId : null,
      });
    }
  }

  /** The full set of environments to scan (4.14 `scan`). */
  private setScan(list: HostEnv[]): void {
    const next = new Map<string, HostEnv>();
    for (const h of list) next.set(envKey(h), accountOnly(h));
    if (next.size === 0) next.set(envKey({}), {});
    this.scanEnvs = next;
  }

  private ownerOf(sessionId: string, pid: number): Owned | undefined {
    for (const o of this.owned.values()) {
      if (o.ref.session_id === sessionId && o.ref.pid === pid) return o;
    }
    return undefined;
  }

  /**
   * Takes on an instance, unless the same session run is already owned: never downgrade. With
   * `replace` (an `assigned` event: the local process says this run is now that instance, e.g.
   * a seat rebound to a session it had before), the earlier instance's reference gives way, and
   * what it knew (executable, directory, environment) is kept.
   */
  private adoptUnlessOwned(
    ref: InstanceRef,
    exe: string,
    hostEnv: HostEnv | null,
    cwd: string,
    replace = false,
  ): void {
    const existing = this.ownerOf(ref.session_id, ref.pid);
    if (existing && key(existing.ref) !== key(ref)) {
      if (!replace) return;
      this.owned.delete(key(existing.ref));
      this.owned.set(key(ref), {
        ref: refOf(ref),
        exe: existing.exe,
        hostEnv: hostEnv ? accountOnly(hostEnv) : existing.hostEnv,
        cwd: existing.cwd,
        printedId: existing.printedId,
      });
      return;
    }
    if (existing && existing.hostEnv !== null && hostEnv === null) return;
    this.owned.set(key(ref), {
      ref: refOf(ref),
      exe,
      hostEnv: hostEnv ? accountOnly(hostEnv) : null,
      cwd,
      printedId: existing?.printedId ?? null,
    });
  }

  // ---- scanning ----

  /** One scan. Concurrent calls share the scan in progress. */
  scanOnce(): Promise<void> {
    if (!this.scanning) {
      this.scanning = this.scan().finally(() => {
        this.scanning = null;
      });
    }
    return this.scanning;
  }

  /** Reads the list under each environment; throws only when none could be read. */
  private async readSessions(envs: Iterable<HostEnv>): Promise<Read> {
    const sessions = new Map<string, HostSession>();
    const source = new Map<string, HostEnv>();
    const listed = new Set<string>();
    const listedEnvs: HostEnv[] = [];
    for (const hostEnv of envs) {
      try {
        for (const s of await this.o.host.list(this.envFor(hostEnv))) {
          if (sessions.has(s.sessionId)) continue;
          sessions.set(s.sessionId, s);
          source.set(s.sessionId, hostEnv);
        }
        listed.add(envKey(hostEnv));
        listedEnvs.push(hostEnv);
      } catch (error) {
        this.o.log(`session list (${envKey(hostEnv)}): ${(error as Error).message}`);
      }
    }
    // Reported even when no environment could be listed: `listed` says which were (4.14), and
    // nothing in the others is judged by this list.
    return { sessions: [...sessions.values()], source, listed, listedEnvs };
  }

  /** Records the environment of instances whose session showed up in a list. */
  private learnEnvironments(read: Read): void {
    for (const o of this.owned.values()) {
      if (o.hostEnv !== null) continue;
      const hostEnv = read.source.get(o.ref.session_id);
      if (hostEnv) o.hostEnv = hostEnv;
    }
  }

  private async scan(): Promise<void> {
    if (!this.link) return;
    // The instances owned before the list is read. One adopted while the list is read or
    // reported (a launch finishing, an `assigned`) is not in this list and must not be judged
    // exited by it.
    const before = new Map(this.owned);
    // The reports' seq is when the host was observed (4.11, 4.14): taken before the list is read,
    // which runs a host command and takes a while. Taken after, a report would come out later
    // than a hook report made while the list was read (a turn that ended meanwhile), and seem
    // newer than it.
    const seq = this.o.now();
    let read: Read;
    try {
      read = await this.readSessions(this.scanEnvs.values());
    } catch (error) {
      // Without a list nothing can be concluded: no exits, no claims. Try again next scan.
      this.o.log(`scan skipped: ${(error as Error).message}`);
      return;
    }
    this.lastSessions = read.sessions;
    const sessions = toAdapterSessions(read.sessions).map((entry) => ({
      ...entry,
      host_env: read.source.get(entry.session_id) ?? {},
    }));
    await this.tryRequest("adapter.sessions", {
      ...{ sessions, listed: read.listedEnvs },
      scan_started_at: Math.floor(seq),
    });
    this.learnEnvironments(read);

    const current = [...before.values()].filter((o) => this.owned.get(key(o.ref)) === o);
    const { exited, alive, candidates } = reconcile(
      current.map((o) => o.ref),
      read.sessions,
    );
    for (const ref of exited) {
      const o = this.owned.get(key(ref));
      if (!o) continue;
      if (o.hostEnv === null) {
        this.o.log(
          `${ref.seat} ${ref.instance}: not listed and its account environment is unknown; not reported exited`,
        );
        continue;
      }
      if (!read.listed.has(envKey(o.hostEnv))) {
        this.o.log(
          `${ref.seat} ${ref.instance}: its account environment was not listed; not reported exited`,
        );
        continue;
      }
      await this.reportExited(o);
    }
    for (const ref of alive) {
      try {
        await this.reportStatus(ref, read.sessions, seq);
      } catch (error) {
        if (error instanceof RequestError && error.code === "not_found") {
          this.dropEnded(ref);
          continue;
        }
        this.o.log(`seat.report ${ref.seat}: ${(error as Error).message}`);
      }
    }
    for (const c of candidates) {
      if (this.launching.has(sessionName(c.line, c.seat))) continue;
      await this.claim(c, read.source.get(c.session_id) ?? {});
    }
    // A session gone from the lists is forgotten: if it comes back, its refusal is logged again.
    const listedNow = new Set(read.sessions.map((x) => x.sessionId));
    for (const id of this.claimRefusals.keys()) {
      if (!listedNow.has(id)) this.claimRefusals.delete(id);
    }
    const runsNow = new Set(read.sessions.map((x) => `${x.sessionId}:${x.pid}`));
    for (const run of this.endedRuns) {
      if (!runsNow.has(run)) this.endedRuns.delete(run);
    }
  }

  /**
   * The local process no longer has this instance (ended there, e.g. its holder changed): it is
   * not this adapter's any more, and the session, still listed, is claimed again on the next scan.
   */
  private dropEnded(ref: InstanceRef): void {
    this.owned.delete(key(ref));
    const run = `${ref.session_id}:${ref.pid}`;
    if (this.endedRuns.has(run)) return;
    this.endedRuns.add(run);
    this.o.log(`${ref.seat} ${ref.instance}: ended by the local process; claiming it again`);
  }

  /** Reports an exit once: only while this Owned is still the one held for its instance. */
  private async reportExited(o: Owned): Promise<void> {
    if (this.owned.get(key(o.ref)) !== o) return;
    this.owned.delete(key(o.ref));
    await this.tryRequest("adapter.exited", {
      line: o.ref.line,
      seat: o.ref.seat,
      instance: o.ref.instance,
    });
  }

  private async reportStatus(
    ref: InstanceRef,
    sessions: HostSession[],
    seq: number,
  ): Promise<void> {
    const owned = this.owned.get(key(ref));
    const s = sessions.find((x) => x.sessionId === ref.session_id && x.pid === ref.pid);
    if (!owned || !s) return;
    // What it waits for, as the host says it (4.11 waiting_for), within the report's limit.
    const waitingFor = s.waitingFor ? cutBytes(s.waitingFor, MAX_WAITING_FOR_BYTES) : null;
    const status = JSON.stringify([s.status, s.state, waitingFor]);
    // What it can be pushed may change without a restart: a version doctor --probe records (or
    // a table that loses it) changes whether turn is offered (4.11).
    const push = this.pushCapabilities;
    const pushKey = JSON.stringify(push);
    const due =
      owned.lastStatus !== status ||
      owned.lastReportAt === undefined ||
      owned.reportedPush !== pushKey ||
      seq - owned.lastReportAt >= this.o.fullReportMs;
    if (!due) return;
    const observed: Record<string, string> = {};
    if (s.status !== null) observed["host_status"] = s.status;
    if (s.state !== null) observed["host_state"] = s.state;
    // Kept as it is sent, not once answered: a delivery written before the answer asks for the next
    // report to be sent whatever it says (lastReportAt deleted), and that is to stand.
    owned.lastReportAt = seq;
    try {
      await this.request("seat.report", {
        line: ref.line,
        seat: ref.seat,
        instance: ref.instance,
        seq,
        observed,
        ...(waitingFor === null ? {} : { waiting_for: waitingFor }),
        ...(owned.reportedPush === pushKey ? {} : { capabilities: push }),
      });
    } catch (error) {
      delete owned.lastReportAt;
      throw error;
    }
    owned.lastStatus = status;
    owned.reportedPush = pushKey;
  }

  private async claim(
    c: { line: string; seat: string; session_id: string; pid: number },
    hostEnv: HostEnv,
  ): Promise<void> {
    if (this.ownerOf(c.session_id, c.pid)) return;
    // What is sent is what is recorded as reported: the table may change during the request.
    const push = this.pushCapabilities;
    try {
      const result = (await this.request("adapter.claim", {
        ...c,
        host_env: hostEnv,
        capabilities: push,
      })) as { instance?: unknown } | null;
      this.claimRefusals.delete(c.session_id);
      if (typeof result?.instance !== "string") return;
      // A launch may have taken this session on while the claim was in flight.
      if (this.ownerOf(c.session_id, c.pid)) return;
      this.adoptUnlessOwned({ ...c, instance: result.instance }, "claude", hostEnv, "/");
      // The claim reported its push capabilities.
      const claimed = this.owned.get(key({ ...c, instance: result.instance }));
      if (claimed) claimed.reportedPush = JSON.stringify(push);
    } catch (error) {
      // `session_held` (the session is another seat's instance, 4.2) is no fault: retried on the
      // next scan without a word, claimed once it is no seat's (a rename is followed by the
      // local process, not by claiming again).
      if (error instanceof RequestError && error.code === "session_held") return;
      // `taken` (the seat has a live instance) and refusals are retried on the next scan; the
      // same refusal for the same session is logged once.
      const message = (error as Error).message;
      if (this.claimRefusals.get(c.session_id) !== message) {
        this.claimRefusals.set(c.session_id, message);
        this.o.log(`claim ${c.line}:${c.seat} (${c.session_id}): ${message}`);
      }
    }
  }

  // ---- deliver ----

  /** Writes one batch; batches for the same instance go one after another. */
  private deliver(event: DeliverEvent): Promise<void> {
    const k = key(event);
    const previous = this.deliveries.get(k) ?? Promise.resolve();
    const run = () => this.deliverOne(event);
    const next = previous.then(run, run);
    this.deliveries.set(k, next);
    next.then(
      () => this.forget(k, next),
      () => this.forget(k, next),
    );
    return next;
  }

  private forget(k: string, p: Promise<void>): void {
    if (this.deliveries.get(k) === p) this.deliveries.delete(k);
  }

  private async deliverOne(event: DeliverEvent): Promise<void> {
    // Which instance and session a batch went to, and how the write went: the log alone shows
    // where a delivery stopped.
    const what = `deliver ${event.line}:${event.seat} ${event.instance} (session ${event.session_id}, pid ${event.pid}, ${event.mode}, ${event.ids.length} message${event.ids.length === 1 ? "" : "s"})`;
    try {
      // The pid comes from the event; if the latest list shows it belongs to another session
      // now (pid reuse), or the session runs under another pid, nothing is written.
      const reused = this.lastSessions.find(
        (s) =>
          (s.pid === event.pid && s.sessionId !== event.session_id) ||
          (s.sessionId === event.session_id && s.pid !== event.pid),
      );
      if (reused) {
        this.o.log(`${what}: not written, the pid is not this session's in the latest list`);
        await this.tryRequest("inbox.ack", {
          line: event.line,
          seat: event.seat,
          instance: event.instance,
          ids: event.ids,
          stage: "failed",
          reason: "pid_mismatch",
        });
        return;
      }
      const result = await this.o.host.writeInbox({
        pid: event.pid,
        mode: event.mode,
        text: event.text,
        turnSupported: this.turn,
      });
      if (result.status !== "failed") {
        // The next scan reports the session's status even if it looks unchanged: a short turn
        // the delivery started may have ended between two scans, idle before and after, and
        // the local process takes the session for busy until it hears idle again (4.14).
        const owned = this.owned.get(key(event));
        if (owned) delete owned.lastReportAt;
      }
      if (result.status === "written") {
        this.o.log(`${what}: written`);
        return; // handed over at the socket (4.14)
      }
      if (result.status === "uncertain") {
        // Some bytes may have reached the host: not a definite failure (it would be sent again),
        // and never to be known: unconfirmed (4.14), so the sender hears and its place is free.
        this.o.log(`${what}: uncertain (${result.reason}: ${result.detail})`);
        await this.tryRequest("inbox.ack", {
          line: event.line,
          seat: event.seat,
          instance: event.instance,
          ids: event.ids,
          stage: "unconfirmed",
          reason: result.reason,
        });
        return;
      }
      this.o.log(`${what}: failed (${result.reason}: ${result.detail})`);
      await this.tryRequest("inbox.ack", {
        line: event.line,
        seat: event.seat,
        instance: event.instance,
        ids: event.ids,
        stage: "failed",
        reason: result.reason,
        // The session cannot take it now, and may later (4.14).
        ...(CAN_RETRY.has(result.reason) ? { can_retry: true } : {}),
      });
    } catch (error) {
      // writeInbox never rejects; anything else is unexpected. Without knowing whether bytes
      // went out, do not ack.
      this.o.log(`${what}: ${(error as Error).message}`);
    }
  }

  // ---- launch ----

  private async launch(event: LaunchEvent): Promise<void> {
    const name = sessionName(event.line, event.seat);
    this.launching.add(name);
    try {
      const outcome = await this.startSession(event);
      if (!outcome.ok) {
        await this.tryRequest("adapter.failed", {
          launch: event.launch,
          reason: outcome.reason,
          // 4.14: the failure's class, shared by every host's adapter (host_untrusted: the
          // local process marks the seat failed; any other: start_failed's reason).
          code: outcome.code,
        });
        return;
      }
      const push = this.pushCapabilities;
      // Not taken, it is logged alone: the session runs, and the next scan claims it by its name.
      const result = (await this.tryRequest("adapter.started", {
        launch: event.launch,
        session_id: outcome.session.sessionId,
        pid: outcome.session.pid,
        capabilities: push,
        // The host's own id for it, which open_command uses (4.14): the short id the host printed,
        // by which the session was just found in its list.
        host_id: outcome.hostId,
      })) as { instance?: unknown } | null | undefined;
      if (typeof result?.instance === "string") {
        this.owned.set(key({ line: event.line, seat: event.seat, instance: result.instance }), {
          ref: {
            line: event.line,
            seat: event.seat,
            instance: result.instance,
            session_id: outcome.session.sessionId,
            pid: outcome.session.pid,
          },
          exe: event.start.argv[0] ?? "claude",
          hostEnv: accountOnly(event.start.env),
          cwd: event.start.cwd,
          printedId: outcome.hostId,
          reportedPush: JSON.stringify(push),
        });
      }
    } finally {
      this.launching.delete(name);
    }
  }

  private async startSession(
    event: LaunchEvent,
  ): Promise<
    | { ok: true; session: HostSession; hostId: string }
    | { ok: false; reason: string; code: LaunchFailureCode }
  > {
    const deadline = this.o.now() + this.o.launchBudgetMs;
    const exe = event.start.argv[0];
    if (!exe) return { ok: false, reason: "start.argv is empty", code: "bad_start" };
    let path: string;
    try {
      path = launchSettingsPath(this.o.home, event.first_launch);
    } catch (error) {
      return { ok: false, reason: (error as Error).message, code: "bad_start" };
    }
    if (event.resume !== null) {
      // Resuming a session that is still running starts a copy (§8.4); refuse instead, before
      // its settings file is touched: a running session reloads it.
      let current: HostSession[];
      try {
        current = await this.o.host.list(commandEnv(event.start.env));
      } catch (error) {
        return {
          ok: false,
          reason: `session list: ${(error as Error).message}`,
          code: "not_started",
        };
      }
      if (stillRunning(current, event.resume)) {
        return {
          ok: false,
          reason: "the session to resume is still running",
          code: "still_running",
        };
      }
    }
    // The session's own settings, from this launch (4.11): its hooks, and its environment with
    // this launch's credential. A resume rewrites the first start's file, which the host reads
    // again from the same path (§12.3). The local process removes the file once the session
    // will not be resumed.
    try {
      await this.o.writeSettings(
        path,
        sessionSettings(
          hookCommand(this.o.batolinArgv),
          event.start.env,
          SESSION_ONLY_ENV,
          HOOK_TIMEOUT_SECONDS,
          statusLineCommand(this.o.batolinArgv),
          // The question marker of this data directory (4.11 PostToolUse).
          join(this.o.home, QUESTION_MARKER),
        ),
      );
    } catch (error) {
      return {
        ok: false,
        reason: `cannot write the session settings: ${(error as Error).message}`,
        code: "settings_unwritable",
      };
    }

    const name = sessionName(event.line, event.seat);
    const tag = `launch ${name} (${event.launch}${event.resume === null ? "" : `, resume ${event.resume}`})`;
    const began = this.o.now();
    this.o.log(`${tag}: claude --bg started`);
    let output: string;
    try {
      output = await this.o.host.run(buildLaunchCommand(event, path));
    } catch (error) {
      const message = startError(error, event.start.cwd);
      this.o.log(`${tag}: claude --bg failed after ${this.o.now() - began} ms: ${message}`);
      if (hostUntrusted(message)) return untrustedOutcome(tag, event.start.cwd, this.o.log);
      if (message !== (error as Error).message) {
        return { ok: false, reason: message, code: "not_started" };
      }
      // No short id: nothing is stopped by name, which could be a person's session (4.8).
      this.o.log(`${tag}: a session named ${name} may have been left running`);
      return {
        ok: false,
        reason: `${message}; a session named ${name} may have been left running`,
        code: "not_started",
      };
    }
    if (hostUntrusted(output)) return untrustedOutcome(tag, event.start.cwd, this.o.log);
    const short = parseBackgroundOutput(output);
    this.o.log(
      `${tag}: claude --bg returned after ${this.o.now() - began} ms: ${
        short === null
          ? `no short id in ${JSON.stringify(output.slice(0, 200))}`
          : `short id ${short}`
      }`,
    );
    if (short === null) {
      this.o.log(`${tag}: a session named ${name} may have been left running`);
      return {
        ok: false,
        reason: `no session id in the host's output; a session named ${name} may have been left running`,
        code: "no_session",
      };
    }

    // A list that fails keeps the sessions of the one before; `last` says what the last one gave.
    let sessions: HostSession[] = [];
    let last = "no list read";
    for (;;) {
      const listed = await this.listForLaunch(commandEnv(event.start.env));
      last = listed.detail;
      if (listed.sessions === null) this.o.log(`${tag}: session list: ${listed.error}`);
      else sessions = listed.sessions;
      if (event.resume === null) {
        // By the short id the command printed, never by the name: a person may have opened a
        // session with the same `<line>:<seat>` name.
        const found = findStarted(sessions, short);
        const s = found && sessions.find((x) => x.sessionId === found.session_id);
        if (s) {
          this.o.log(
            `${tag}: ${short} in the list after ${this.o.now() - began} ms (pid ${s.pid})${
              found.by === "prefix"
                ? `, by its session id: listed with id ${s.shortId ?? "none"}`
                : ""
            }`,
          );
          return { ok: true, session: s, hostId: short };
        }
      } else {
        const outcome = resumeOutcome(sessions, event.resume, short);
        if (outcome === "same") {
          const s = sessions.find((x) => x.sessionId === event.resume);
          if (s) {
            this.o.log(
              `${tag}: ${short} in the list after ${this.o.now() - began} ms (pid ${s.pid})`,
            );
            return { ok: true, session: s, hostId: short };
          }
        } else if (outcome === "copy") {
          await this.stopCopy(sessions, short, event);
          return {
            ok: false,
            reason: "resuming started a copy under a new session id",
            code: "resume_copy",
          };
        } else if (outcome !== "not_listed") {
          return { ok: false, reason: `resume outcome: ${outcome}`, code: "no_session" };
        }
      }
      if (this.o.now() >= deadline) {
        const listed = sessions.map((x) => `${x.name ?? "-"}/${x.kind}/${x.shortId ?? "-"}`);
        // Listed under the short id, but not taken for the started session: what to look into.
        const unrecognised = sessions.filter(
          (x) => x.shortId === short || x.sessionId.startsWith(short),
        );
        this.o.log(
          unrecognised.length > 0
            ? `${tag}: ${short} listed after ${this.o.now() - began} ms but not taken for the started session: ${unrecognised
                .map(
                  (x) =>
                    `id ${x.shortId ?? "none"}, name ${x.name ?? "-"}, kind ${x.kind}, session ${x.sessionId}, pid ${x.pid}`,
                )
                .join("; ")}`
            : `${tag}: ${short} not in the list after ${this.o.now() - began} ms; listed: ${listed.join(", ") || "none"}`,
        );
        this.o.log(`${tag}: the last session list: ${last}`);
        const removed = await this.removeStarted(short, sessions, event);
        return {
          ok: false,
          reason: `the started session did not appear in the session list; ${removed}`,
          code: "no_session",
        };
      }
      await sleep(this.o.pollIntervalMs);
    }
  }

  /**
   * One session list for a launch: the sessions, or null and why; and what the list command gave,
   * for the log when the started session is not recognised (its exit code and the start of its
   * output as it came, when the host gives them).
   */
  private async listForLaunch(
    env: Record<string, string>,
  ): Promise<{ sessions: HostSession[] | null; error: string; detail: string }> {
    const host = this.o.host;
    if (host.listRaw === undefined) {
      try {
        const sessions = await host.list(env);
        return { sessions, error: "", detail: `${sessions.length} entries` };
      } catch (error) {
        const message = (error as Error).message;
        return { sessions: null, error: message, detail: `failed: ${message}` };
      }
    }
    let raw: RawOutput;
    try {
      raw = await host.listRaw(env);
    } catch (error) {
      const message = (error as Error).message;
      return { sessions: null, error: message, detail: `failed: ${message}` };
    }
    const detail = `exit ${raw.exit ?? "none"}${raw.error === null ? "" : ` (${raw.error})`}, stdout ${clip(raw.stdout, RAW_LIST_LOG_CHARS)}, stderr ${clip(raw.stderr, 500)}`;
    if (raw.exit !== 0) return { sessions: null, error: raw.error ?? `exit ${raw.exit}`, detail };
    try {
      return { sessions: parseSessionList(raw.stdout), error: "", detail };
    } catch (error) {
      return { sessions: null, error: (error as Error).message, detail };
    }
  }

  /**
   * A launch that fails after `claude --bg` printed a short id: the session it started is
   * stopped by that id, so it neither keeps running under the seat's name nor gets claimed in vain
   * (4.14). A first start's is removed too; a resume's is only stopped: it has its history and
   * may be resumed again (its settings file is kept for the same reason, 4.11). The id is the
   * one `claude --bg` just printed: an entry with that short id, or whose session id starts with
   * it, is that session. Not stopped only when another entry's name contains the id, which
   * `claude stop` could select (the host matches part of a name too). Says what was done, for
   * the failure's reason.
   */
  private async removeStarted(
    short: string,
    sessions: readonly HostSession[],
    event: LaunchEvent,
  ): Promise<string> {
    const name = sessionName(event.line, event.seat);
    const ours = (x: HostSession) => x.shortId === short || x.sessionId.startsWith(short);
    const shared = sessions.some((x) => !ours(x) && (x.name ?? "").includes(short));
    if (shared) {
      this.o.log(`launch ${name}: ${short} could select another session; not stopped`);
      return `the session ${short} was not stopped: its id could select another session`;
    }
    const env = commandEnv(event.start.env);
    const errors: string[] = [];
    const resume = event.resume !== null;
    const commands = resume
      ? [["stop", short]]
      : [
          ["stop", short],
          ["rm", short],
        ];
    const done = resume ? "stopped" : "stopped and removed";
    for (const args of commands) {
      try {
        await this.o.host.run({
          exe: event.start.argv[0] ?? "claude",
          args,
          cwd: event.start.cwd,
          env,
        });
      } catch (error) {
        errors.push(`claude ${args.join(" ")}: ${(error as Error).message}`);
      }
    }
    this.o.log(
      `launch ${name}: the started session ${short} ${errors.length === 0 ? done : `not cleanly ${done}: ${errors.join("; ")}`}`,
    );
    return errors.length === 0
      ? `the session ${short} it started was ${done}`
      : `the session ${short} it started was not cleanly ${done}: ${errors.join("; ")}`;
  }

  /**
   * Stops a copy a resume started: it carries the old session's environment and credential. It
   * is found, and stopped, by the short id the resume printed, which its list entry may not show
   * yet.
   */
  private async stopCopy(sessions: HostSession[], short: string, event: LaunchEvent) {
    const r = findByShortId(sessions, short);
    if (!r.found) {
      this.o.log(`cannot stop the copy ${short}: ${r.reason}`);
      return;
    }
    const copy = r.session;
    const exe = event.start.argv[0] ?? "claude";
    const plan = planStop(
      sessions,
      { session_id: copy.sessionId, pid: copy.pid },
      exe,
      commandEnv(event.start.env),
      event.start.cwd,
      short,
    );
    if (!plan.ok) {
      this.o.log(`cannot stop the copy ${copy.sessionId}: ${plan.reason}`);
      return;
    }
    await this.o.host
      .run(plan.command)
      .catch((e) => this.o.log(`stop copy: ${(e as Error).message}`));
  }

  // ---- stop ----

  private async stopInstance(ref: InstanceRef): Promise<void> {
    const owned = this.owned.get(key(ref));
    if (owned && ref.host_env && owned.hostEnv === null) owned.hostEnv = accountOnly(ref.host_env);
    // The event's host_env first. An instance the adapter does not hold, from a local process
    // without host_env, is taken to use the default.
    const known: HostEnv | null = ref.host_env
      ? accountOnly(ref.host_env)
      : owned
        ? owned.hostEnv
        : {};
    let read: Read;
    try {
      read = await this.readSessions(known ? [known] : this.scanEnvs.values());
    } catch (error) {
      this.o.log(`stop ${ref.seat}: ${(error as Error).message}`);
      return;
    }
    if (owned) this.learnEnvironments(read);
    const hostEnv = known ?? owned?.hostEnv ?? null;
    if (hostEnv === null) {
      this.o.log(
        `stop ${ref.seat} ${ref.instance}: not listed and its account environment is unknown; nothing stopped`,
      );
      return;
    }
    const plan = planStop(
      read.sessions,
      ref,
      owned?.exe ?? "claude",
      this.envFor(hostEnv),
      owned?.cwd ?? "/",
      owned?.printedId ?? null,
    );
    if (!plan.ok) {
      if (plan.reason === "exited") {
        if (owned) await this.reportExited(owned);
        else
          await this.tryRequest("adapter.exited", {
            line: ref.line,
            seat: ref.seat,
            instance: ref.instance,
          });
      } else this.o.log(`stop ${ref.seat}: ${plan.reason}: ${plan.detail}`);
      return;
    }
    try {
      await this.o.host.run(plan.command);
    } catch (error) {
      this.o.log(`stop ${ref.seat}: ${(error as Error).message}`);
    }
    // The next scan sees the instance gone and reports adapter.exited.
  }

  /** The session list of the last scan (for tests). */
  get sessions(): HostSession[] {
    return this.lastSessions;
  }
}

function refOf(e: InstanceRef): InstanceRef {
  return { line: e.line, seat: e.seat, instance: e.instance, session_id: e.session_id, pid: e.pid };
}

/** The account variables of an environment, empty values dropped (they mean the default). */
function accountOnly(env: Record<string, string>): HostEnv {
  const out: HostEnv = {};
  for (const name of ACCOUNT_ENV) {
    const value = env[name];
    if (value) out[name] = value;
  }
  return out;
}

/** A stable key for an account environment. */
function envKey(hostEnv: HostEnv): string {
  return JSON.stringify(Object.entries(accountOnly(hostEnv)).sort());
}

/**
 * Whether the host refused to start because nobody has accepted its trust prompt in the working
 * directory yet (research §5a, §12.3: "Workspace not trusted. Run claude in <dir> once and
 * accept the trust prompt, then retry."). batolin does not accept it for the person (4.8).
 */
export function hostUntrusted(output: string): boolean {
  return /\bWorkspace not trusted\b/.test(output);
}

/** The failed launch for an untrusted directory: no session was started, so none is left. */
function untrustedOutcome(
  tag: string,
  cwd: string,
  log: (line: string) => void,
): { ok: false; reason: string; code: "host_untrusted" } {
  log(`${tag}: the host has not been trusted in ${cwd}; no session was started`);
  return {
    ok: false,
    reason: `the host has not been trusted in ${cwd}: open it there once and accept the trust prompt`,
    code: "host_untrusted",
  };
}
