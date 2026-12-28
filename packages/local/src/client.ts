// Client of the local protocol (specification 4.14). This is the library every client uses:
// the CLI, hooks, adapters and harnesses written against it.
//
//   const client = await Client.connect({ client: { kind: "cli", version: VERSION } });
//   client.caller;                       // as identified by hello
//   const result = await client.request("status.get", { seat: "dev" });
//   const s = await client.stream("status.follow", { seats: ["dev"] }, (event) => { … });
//   await s.close();                     // or: await s.ended
//   client.close();
//
// Errors: a request that fails rejects with RequestError (`code`, `message`, `details`); a
// connection that cannot be made or is lost rejects with LocalUnavailable. A data directory
// or endpoint that fails the checks of specification 4.2 rejects connect with UnsafeHomeError,
// before anything connects.

import { spawn } from "node:child_process";
import { existsSync, lstatSync, statSync, unlinkSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ErrorBody } from "@fluxvita/batolin-protocol/errors.ts";
import { encodeFrame, FrameDecoder, parseFrame } from "@fluxvita/batolin-protocol/frame.ts";
import { LIMITS, type Limits, PROTOCOL_VERSION } from "@fluxvita/batolin-protocol/limits.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import { withoutSessionVariables } from "./env.ts";
import { checkOwnSocket, createOwnFile, readOwnFile } from "./files.ts";
import {
  checkEndpoint,
  checkHome,
  HOME_ENV,
  isDisabled,
  type Paths,
  pathsFor,
  prepareHome,
  resolveEndpoint,
  UnsafeHomeError,
} from "./home.ts";
import { processAlive } from "./local/lock.ts";
import type { AdapterDeclaration } from "./protocol/hello.ts";
import { STOPPING } from "./stopping.ts";

/**
 * A request's frame as the client sends it (4.14): the params, then the frame's own `id` and `op`
 * over them. A param named `id` or `op` is lost: the protocol has none.
 */
export function requestFrame(
  op: string,
  id: string,
  params: Record<string, unknown>,
): Record<string, unknown> {
  return { ...params, id, op };
}

/**
 * How long a client waits for a local process to come up (4.14): `ms`, and up to `aliveMs` while
 * one is seen to be starting. Its disk may stand still for seconds.
 */
const START_WAIT = { ms: 5_000, aliveMs: 20_000 };
/** Longer than any wait: a lock taken for left over would have a second process started. */
const STALE_SPAWN_LOCK_MS = START_WAIT.aliveMs + 5_000;

/** A request (or hello) failed: the local process replied with an error. */
export class RequestError extends Error {
  /** An error code of 4.14; a newer local process may send codes this client does not know. */
  readonly code: string;
  /** The error object's other fields (e.g. `supported` for `unsupported_version`). */
  readonly details: Record<string, unknown>;
  constructor(error: ErrorBody | { code: string; message: string; [k: string]: unknown }) {
    super(error.message);
    const { code, message: _message, ...details } = error;
    this.code = code;
    this.details = details;
  }
}

/**
 * A refusal made here with what to do about it, a line each (also `advice` in --json). Only an
 * error of this class has its lines printed as lines: a message that came over the connection
 * is shown on one, whatever it holds.
 */
export class AdvisedError extends RequestError {
  readonly advice: readonly string[];
  constructor(code: string, message: string, advice: readonly string[]) {
    super({ code, message, advice });
    this.advice = advice;
  }
}

/**
 * The operation was cancelled through its AbortSignal. `name` is `"AbortError"` (as for other
 * cancelled operations in Node); `cause` is the signal's reason.
 */
export class AbortedError extends Error {
  override readonly name = "AbortError";
  constructor(what: string, reason: unknown) {
    super(`${what} was aborted`, { cause: reason });
  }
}

/** Options of a single request or stream. */
export interface CallOptions {
  /**
   * Cancels the call while it waits for its reply. The protocol has no way to cancel one
   * request, so aborting closes the whole connection: other calls still waiting on it reject
   * with LocalUnavailable, and the client is unusable afterwards. A stream's signal covers
   * opening it; once open, use close().
   */
  signal?: AbortSignal;
}

/** The local process is not reachable: not running, or the connection was lost. */
export class LocalUnavailable extends Error {
  /** The error frame the local process sent before closing (e.g. `caller_changed`), if any. */
  readonly error: ErrorBody | null;
  constructor(message: string, error: ErrorBody | null = null) {
    super(message);
    this.error = error;
  }
}

/**
 * The local process is not running and the data directory has the disabled mark (4.13
 * `uninstall`): it is not started. A LocalUnavailable (exit 4) with its own message.
 */
export class DisabledError extends LocalUnavailable {
  override readonly name = "DisabledError";
}

/**
 * The system does not let this program reach the data directory or the socket, though they are this
 * user's. Nothing is started. Not a LocalUnavailable: the local process may well be running, and
 * what goes on without one (`uninstall`, `local stop`) must not go on here.
 */
export class NotLetThroughError extends UnsafeHomeError {
  override readonly name = "NotLetThroughError";
}

/** For EPERM, macOS's sandbox's answer, which a host puts around the commands of its sessions. */
export const IN_SANDBOX =
  "the system does not let this command reach batolin (EPERM). It seems to run in a sandbox, from which batolin cannot be reached.";

const inSandbox = (): NotLetThroughError => new NotLetThroughError(IN_SANDBOX, "EPERM");

const codeOf = (err: unknown): string | undefined =>
  (err as NodeJS.ErrnoException | null)?.code ?? undefined;

/** An event on a stream, as sent: `{event, stream, …fields}`. */
export type StreamEvent = Record<string, unknown> & { event: string; stream: string };

export interface OpenStream {
  /** The id of the request that opened the stream. */
  id: string;
  /** The result of the reply that opened it. */
  result: unknown;
  /** When the stream ends: `end` from the local process, closed here, or connection lost. */
  ended: Promise<{ reason: string }>;
  /** Closes the stream (stream.close); resolves once the local process has confirmed. */
  close(): Promise<void>;
}

export interface ConnectOptions {
  /**
   * Sent as `client` in hello: `kind` (e.g. `cli`, `hook`, `adapter`, `harness`) and version;
   * `agent`: it calls for an agent, and is never an operator (4.2). See `Client.agent`.
   */
  client: { kind: string; version?: string; agent?: true };
  /**
   * Whether what the hub has to tell the person (4.14 `cloud_notices`) is taken: only by who shows it
   * to them there and then, for it counts as shown from then on. Not, unless it is said: a
   * connection that forgets makes a notice late, never lost.
   */
  notices?: boolean;
  /**
   * Data directory to use instead of looking up the endpoint. Without it the endpoint is found
   * from `env` in the order of 4.14: BATOLIN_SOCKET, BATOLIN_HOME, `~/.batolin`.
   */
  home?: string;
  /** Environment for the endpoint lookup (default `process.env`). */
  env?: NodeJS.ProcessEnv;
  /**
   * Start the local process if nothing answers (default true). Only possible when the
   * endpoint is `batolin.sock` in a data directory; a BATOLIN_SOCKET naming another file is
   * only connected to.
   */
  autospawn?: boolean;
  /**
   * Start the local process even with the disabled mark (4.13: start, uninstall and doctor do);
   * default false: with the mark nothing is started (DisabledError).
   */
  ignoreDisabled?: boolean;
  /**
   * When the local process connected to is stopping (it says so, or goes before it answers
   * hello): how long to wait for it to exit, then connect once more, starting another if allowed
   * (ms; default 0: not at all). Only before hello is answered: a request sent is never sent
   * again.
   */
  stoppingWaitMs?: number;
  /** Told once when a start takes longer and is waited for on: for how long at most (ms). */
  onSlowStart?: (ms: number) => void;
  /** Tests only: in place of START_WAIT. */
  startWait?: { ms: number; aliveMs: number };
  /** Sent as `pid` (default: this process's pid; `null` to leave it out). */
  pid?: number | null;
  /** Sent as `session_hint`. */
  sessionHint?: { host: string; session_id: string };
  /**
   * Sent as `credential`. This library does not read BATOLIN_CREDENTIAL itself: the caller
   * (e.g. the CLI) decides to pass it.
   */
  credential?: string;
  /** Sent as `line`. */
  line?: string;
  /** Sent as `adapter` (with `client.kind: "adapter"`). */
  adapter?: AdapterDeclaration;
  /**
   * A connection already made, used instead of looking up the endpoint (the builtin adapter's,
   * inherited from the local process that started it, 4.13). `home`, `env` and `autospawn` are
   * not used then.
   */
  socket?: Socket;
  /**
   * Cancels connect, including waiting for a local process to start and for the hello reply:
   * the socket is destroyed and connect rejects with AbortedError.
   */
  signal?: AbortSignal;
}

interface Pending {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
}

interface StreamState {
  onEvent: (event: StreamEvent) => void;
  end: (reason: string) => void;
}

/** Hello got no answer from a local process that is stopping, or went (`cause`: as it failed). */
class HelloUnanswered extends Error {
  /** Whether it said that it is stopping. */
  readonly stopping: boolean;
  constructor(cause: unknown, stopping: boolean) {
    super("hello was not answered", { cause });
    this.stopping = stopping;
  }
}

function isStopping(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  return e?.code === STOPPING.code && e?.message === STOPPING.message;
}

/** How long one that went without a word is waited for: it exits right after, or never was. */
const LOST_WAIT_MS = 2_000;

/**
 * Waits up to `ms` until the local process that did not answer hello has let its lock go (the
 * last thing it does) or exited; false if it has not, or there is no lock to go by.
 */
async function lockReleased(
  options: ConnectOptions,
  stopping: boolean,
  ms: number,
): Promise<boolean> {
  const home =
    options.home !== undefined
      ? resolve(options.home)
      : resolveEndpoint(options.env ?? process.env).home;
  if (home === null || ms <= 0) return false;
  const deadline = Date.now() + (stopping ? ms : Math.min(ms, LOST_WAIT_MS));
  const holder = () => Number.parseInt(readOwnFile(pathsFor(home).pid) ?? "", 10);
  const pid = holder();
  while (Number.isInteger(pid) && holder() === pid && processAlive(pid)) {
    if (options.signal?.aborted || Date.now() >= deadline) return false;
    await sleep(30);
  }
  return true;
}

/** Client.lineChoice. */
export interface LineChoice {
  from: string | null;
  lines: readonly string[] | null;
}

/** A connection to the local process, after hello. */
export class Client {
  /** The caller as hello identified it. */
  readonly caller: Caller;
  /** The limits the local process announced. */
  readonly limits: Limits;
  /** The protocol version in use. */
  readonly version: number;
  /** The cloud's notices hello brought (an operator's, 4.14 `cloud_notices`), as they came. */
  readonly cloudNotices: readonly Record<string, unknown>[];
  /** One of the operator's reserved connections (4.14): one local.status, and local.stop. */
  readonly reserved: boolean;
  /**
   * How the caller's line was chosen (4.14 `line_from`; null from an older local process), and,
   * when it is the default one because the session is not known, the lines with seats.
   */
  readonly lineChoice: LineChoice;
  /** The seat this session joined, which went to another while it was closed (4.2); as it came. */
  readonly superseded: unknown;
  /** The seat this session is still named for, and is not any more (4.14 `was_seat`); as it came. */
  readonly wasSeat: unknown;
  /** This session's line and seat, removed under it and said once (4.13 `line_removed`); as it came. */
  readonly lineRemoved: unknown;
  /** Whether the local process knows `client.agent`, which was sent; an older one passes it over. */
  readonly agent: boolean;
  /** With `agent`, for a caller that is no seat: what is known of its session (4.14); as it came. */
  readonly session: unknown;
  private readonly conn: Connection;

  private constructor(
    conn: Connection,
    caller: Caller,
    limits: Limits,
    version: number,
    cloudNotices: readonly Record<string, unknown>[],
    reserved: boolean,
    lineChoice: LineChoice,
    superseded: unknown,
    wasSeat: unknown,
    lineRemoved: unknown,
    agent: boolean,
    session: unknown,
  ) {
    this.conn = conn;
    this.caller = caller;
    this.limits = limits;
    this.version = version;
    this.cloudNotices = cloudNotices;
    this.reserved = reserved;
    this.lineChoice = lineChoice;
    this.superseded = superseded;
    this.wasSeat = wasSeat;
    this.lineRemoved = lineRemoved;
    this.agent = agent;
    this.session = session;
  }

  /**
   * Connects and says hello. Rejects with UnsafeHomeError if the data directory or endpoint
   * fails its check (nothing is connected or started then), RequestError if hello is refused
   * (e.g. `unsupported_version`, `not_allowed`), LocalUnavailable if nothing answers.
   */
  static async connect(options: ConnectOptions): Promise<Client> {
    try {
      return await Client.connectOnce(options);
    } catch (err) {
      if (!(err instanceof HelloUnanswered)) throw err;
      const waited =
        options.socket === undefined &&
        (await lockReleased(options, err.stopping, options.stoppingWaitMs ?? 0));
      if (options.signal?.aborted) throw new AbortedError("connect", options.signal.reason);
      if (!waited) throw err.cause;
    }
    try {
      return await Client.connectOnce(options);
    } catch (err) {
      throw err instanceof HelloUnanswered ? err.cause : err;
    }
  }

  private static async connectOnce(options: ConnectOptions): Promise<Client> {
    const signal = options.signal;
    if (signal?.aborted) throw new AbortedError("connect", signal.reason);
    const socket = options.socket ?? (await openEndpoint(options, signal));
    if (signal?.aborted) {
      socket.destroy();
      throw new AbortedError("connect", signal.reason);
    }
    const conn = new Connection(socket);
    return conn.withSignal("connect", signal, () => Client.greet(conn, options));
  }

  private static async greet(conn: Connection, options: ConnectOptions): Promise<Client> {
    const hello: Record<string, unknown> = {
      op: "hello",
      v: PROTOCOL_VERSION,
      client: { ...options.client, notices: options.notices === true },
    };
    const pid = options.pid === undefined ? process.pid : options.pid;
    if (pid !== null) hello["pid"] = pid;
    if (options.sessionHint !== undefined) hello["session_hint"] = options.sessionHint;
    if (options.credential !== undefined) hello["credential"] = options.credential;
    if (options.line !== undefined) hello["line"] = options.line;
    if (options.adapter !== undefined) hello["adapter"] = options.adapter;
    const reply = await conn.hello(hello).catch((err: unknown) => {
      const stopping =
        isStopping(err) || (err instanceof LocalUnavailable && isStopping(err.error));
      const lost = err instanceof LocalUnavailable && err.error === null;
      throw stopping || lost ? new HelloUnanswered(err, stopping) : err;
    });
    const limits = readLimits(reply["limits"]);
    const caller = reply["caller"];
    if (
      limits === null ||
      typeof caller !== "object" ||
      caller === null ||
      typeof reply["v"] !== "number"
    ) {
      conn.close();
      throw new LocalUnavailable("the local process sent a malformed hello reply");
    }
    conn.frameLimit = limits.frame;
    const notices = Array.isArray(reply["cloud_notices"])
      ? (reply["cloud_notices"] as unknown[]).filter(
          (n): n is Record<string, unknown> => n !== null && typeof n === "object",
        )
      : [];
    return new Client(
      conn,
      caller as Caller,
      limits,
      reply["v"],
      notices,
      reply["reserved"] === true,
      {
        from: typeof reply["line_from"] === "string" ? reply["line_from"] : null,
        lines: Array.isArray(reply["lines"])
          ? (reply["lines"] as unknown[]).filter((l): l is string => typeof l === "string")
          : null,
      },
      reply["superseded"] ?? null,
      reply["was_seat"] ?? null,
      reply["line_removed"] ?? null,
      reply["agent"] === true,
      reply["session"] ?? null,
    );
  }

  /** Sends a request; resolves with its `result`. */
  request(
    op: string,
    params: Record<string, unknown> = {},
    options: CallOptions = {},
  ): Promise<unknown> {
    return this.conn.withSignal(op, options.signal, () => this.conn.request(op, params, null));
  }

  /**
   * Opens a stream. `onEvent` receives every event of the stream, `lost` included, but not
   * `end` (that resolves `ended`). Events never arrive before this resolves.
   */
  async stream(
    op: string,
    params: Record<string, unknown>,
    onEvent: (event: StreamEvent) => void,
    options: CallOptions = {},
  ): Promise<OpenStream> {
    let endStream: (reason: string) => void = () => {};
    const ended = new Promise<{ reason: string }>((r) => {
      endStream = (reason) => r({ reason });
    });
    // Events (and end) that arrive with the opening reply are held until this resolves, then
    // delivered in order.
    let held: (() => void)[] | null = [];
    const later = (f: () => void) => (held === null ? f() : held.push(f));
    const { id, result } = await this.conn.withSignal(op, options.signal, () =>
      this.conn.openStream(op, params, {
        onEvent: (event) => later(() => onEvent(event)),
        end: (reason) => later(() => endStream(reason)),
      }),
    );
    // setImmediate, not a microtask: the caller's await resumes first, so it has the handle
    // before any event.
    setImmediate(() => {
      const fs = held ?? [];
      held = null;
      for (const f of fs) f();
    });
    return {
      id,
      result,
      ended,
      close: async () => {
        if (!this.conn.hasStream(id)) return;
        this.conn.dropStream(id, "closed");
        await this.conn.request("stream.close", { stream: id }, null);
      },
    };
  }

  /** Runs when the connection closes; `error` is the error frame that preceded it, if any. */
  onClose(handler: (error: ErrorBody | null) => void): void {
    this.conn.onClose(handler);
  }

  close(): void {
    this.conn.close();
  }
}

/** Framing, request ids and reply pairing over one socket. */
class Connection {
  /** Largest frame this side may send: what hello announced (4.14's value until then). */
  frameLimit = LIMITS.frame;
  private readonly socket: Socket;
  private readonly pending = new Map<string, Pending>();
  private readonly streams = new Map<string, StreamState>();
  private helloWaiter: Pending | null = null;
  private nextId = 1;
  private closed = false;
  private lastError: ErrorBody | null = null;
  private closeHandlers: ((error: ErrorBody | null) => void)[] = [];

  constructor(socket: Socket) {
    this.socket = socket;
    const decoder = new FrameDecoder(
      LIMITS.frame,
      (frame) => this.onFrame(frame),
      () => socket.destroy(),
    );
    socket.on("data", (data) => decoder.push(data));
    socket.on("error", () => {});
    socket.on("close", () => this.onSocketClose());
  }

  hello(frame: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      this.helloWaiter = { resolve: (r) => resolve(r as Record<string, unknown>), reject };
      this.socket.write(encodeFrame(frame));
    });
  }

  request(
    op: string,
    params: Record<string, unknown>,
    stream: StreamState | null,
  ): Promise<unknown> {
    if (this.closed) return Promise.reject(this.unavailable());
    const id = String(this.nextId++);
    const frame = encodeFrame(requestFrame(op, id, params));
    if (Buffer.byteLength(frame) - 1 > this.frameLimit) {
      return Promise.reject(
        new RequestError({
          code: "frame_too_large",
          message: `request exceeds ${this.frameLimit} bytes`,
        }),
      );
    }
    // Registered before sending: events can follow the reply in the same read.
    if (stream !== null) this.streams.set(id, stream);
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: (result) => resolve(stream === null ? result : { id, result }),
        reject: (err) => {
          this.streams.delete(id);
          reject(err);
        },
      });
      this.socket.write(frame);
    });
  }

  openStream(
    op: string,
    params: Record<string, unknown>,
    state: StreamState,
  ): Promise<{ id: string; result: unknown }> {
    return this.request(op, params, state) as Promise<{ id: string; result: unknown }>;
  }

  hasStream(id: string): boolean {
    return this.streams.has(id);
  }

  dropStream(id: string, reason: string): void {
    const s = this.streams.get(id);
    this.streams.delete(id);
    s?.end(reason);
  }

  onClose(handler: (error: ErrorBody | null) => void): void {
    if (this.closed) handler(this.lastError);
    else this.closeHandlers.push(handler);
  }

  close(): void {
    this.socket.end();
  }

  /**
   * Runs `call`. If `signal` aborts before it settles, `call`'s promise rejects at once with
   * AbortedError and the connection is destroyed (other waiting calls then reject with
   * LocalUnavailable).
   */
  withSignal<T>(what: string, signal: AbortSignal | undefined, call: () => Promise<T>): Promise<T> {
    if (signal === undefined) return call();
    if (signal.aborted) return Promise.reject(new AbortedError(what, signal.reason));
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        reject(new AbortedError(what, signal.reason));
        this.socket.destroy();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      call()
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", onAbort));
    });
  }

  private unavailable(): LocalUnavailable {
    const why = this.lastError !== null ? `: ${this.lastError.code}` : "";
    return new LocalUnavailable(`connection to the local process lost${why}`, this.lastError);
  }

  private onFrame(text: string | null): void {
    const frame = parseFrame(text);
    if (frame === null) return; // not ours to answer; ignore
    if (typeof frame["event"] === "string" && typeof frame["stream"] === "string") {
      const s = this.streams.get(frame["stream"]);
      if (s === undefined) return;
      if (frame["event"] === "end") {
        this.dropStream(frame["stream"], String(frame["reason"] ?? ""));
      } else {
        s.onEvent(frame as StreamEvent);
      }
      return;
    }
    const id = frame["id"];
    const ok = frame["ok"] === true;
    const error = (frame["error"] ?? { code: "internal", message: "malformed error" }) as ErrorBody;
    if (this.helloWaiter !== null && id === null) {
      const waiter = this.helloWaiter;
      this.helloWaiter = null;
      if (ok) waiter.resolve(frame);
      else waiter.reject(new RequestError(error));
      return;
    }
    if (typeof id === "string" && this.pending.has(id)) {
      const p = this.pending.get(id) as Pending;
      this.pending.delete(id);
      if (ok) p.resolve(frame["result"]);
      else p.reject(new RequestError(error));
      return;
    }
    if (id === null && !ok) this.lastError = error; // e.g. caller_changed, frame_too_large
  }

  private onSocketClose(): void {
    this.closed = true;
    const err = this.unavailable();
    this.helloWaiter?.reject(err);
    this.helloWaiter = null;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    for (const id of [...this.streams.keys()]) this.dropStream(id, "connection lost");
    for (const h of this.closeHandlers.splice(0)) h(this.lastError);
  }
}

/** The `limits` of a hello reply, or null if any of them is not a positive integer. */
function readLimits(value: unknown): Limits | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0;
  const { frame, body, batch } = v;
  return ok(frame) && ok(body) && ok(batch) ? { frame, body, batch } : null;
}

/**
 * Finds the endpoint, checks it (specification 4.2) and connects, starting the local process
 * first if allowed and needed.
 */
async function openEndpoint(options: ConnectOptions, signal?: AbortSignal): Promise<Socket> {
  try {
    return await findAndOpen(options, signal);
  } catch (err) {
    throw codeOf(err) === "EPERM" ? inSandbox() : err;
  }
}

async function findAndOpen(options: ConnectOptions, signal?: AbortSignal): Promise<Socket> {
  const autospawn = options.autospawn !== false;
  let home: string | null;
  let socketPath: string;
  if (options.home !== undefined) {
    home = resolve(options.home);
    socketPath = pathsFor(home).socket;
  } else {
    ({ socket: socketPath, home } = resolveEndpoint(options.env ?? process.env));
  }
  if (home === null) {
    // BATOLIN_SOCKET naming another file: check its directory, connect, never spawn.
    const real = checkEndpoint(socketPath);
    try {
      return await openSocket(real);
    } catch (err) {
      if (err instanceof UnsafeHomeError) throw err;
      throw new LocalUnavailable(`the local process is not running (no answer on ${real})`);
    }
  }
  if (!autospawn && isMissing(home)) {
    throw new LocalUnavailable(`the local process is not running (no ${home})`);
  }
  const paths = pathsFor((autospawn ? prepareHome(home) : checkHome(home)).path);
  try {
    return await openSocket(paths.socket);
  } catch (err) {
    // Refused by the system: it may well be running, and another could not be reached either.
    if (err instanceof UnsafeHomeError) throw err;
    if (!autospawn) {
      throw new LocalUnavailable(`the local process is not running (no answer on ${paths.socket})`);
    }
  }
  // 4.13 uninstall: with the disabled mark nothing starts the local process by itself.
  if (options.ignoreDisabled !== true && isDisabled(paths.home)) {
    throw new DisabledError("batolin is disabled");
  }
  return spawnAndConnect(paths, options.startWait ?? START_WAIT, signal, options.onSlowStart);
}

/**
 * Connects to the socket at `path` after checking it is ours (checkOwnSocket). Rejects with
 * UnsafeFileError for a socket that is not ours, and with the connect error otherwise.
 */
function openSocket(path: string): Promise<Socket> {
  try {
    if (!checkOwnSocket(path)) {
      return Promise.reject(Object.assign(new Error(`no socket at ${path}`), { code: "ENOENT" }));
    }
  } catch (err) {
    return Promise.reject(refused(path, err as Error));
  }
  return new Promise((resolve, reject) => {
    const s = createConnection(path);
    s.once("connect", () => {
      s.removeAllListeners("error");
      resolve(s);
    });
    s.once("error", (err) => reject(refused(path, err)));
  });
}

/** Not there, for certain: one that may not be looked at is for checkHome to say. */
function isMissing(home: string): boolean {
  try {
    statSync(home);
    return false;
  } catch (err) {
    return codeOf(err) === "ENOENT";
  }
}

/** No permission for the socket: said with its path, and not taken for nobody answering. */
function refused(path: string, err: Error): Error {
  const code = codeOf(err);
  if (code === "EPERM") return inSandbox();
  if (code !== "EACCES") return err;
  return new NotLetThroughError(`no permission to connect to ${path} (EACCES)`, code);
}

/**
 * Starts a detached local process unless another client is already doing so, then waits
 * until the socket answers: for `wait.ms`, and up to `wait.aliveMs` while a local process is
 * alive and has not answered yet. `local.spawn.lock` makes concurrent callers converge on one
 * spawn.
 */
async function spawnAndConnect(
  paths: Paths,
  wait: { ms: number; aliveMs: number },
  signal?: AbortSignal,
  onSlow: (ms: number) => void = () => {},
): Promise<Socket> {
  const began = Date.now();
  let child: Spawned | null = null;
  let slow = false;
  const goOn = () => {
    const waited = Date.now() - began;
    if (waited < wait.ms) return true;
    if (waited >= wait.aliveMs) return false;
    // The spawn lock is this client's own once it has started one: it says nothing then.
    const seen = child === null ? spawnInProgress(paths.spawnLock) : child.alive();
    if (!seen && !lockHeld(paths)) return false;
    if (!slow) onSlow(wait.aliveMs - waited);
    slow = true;
    return true;
  };
  let spawned = false;
  while (goOn()) {
    if (signal?.aborted) throw new AbortedError("connect", signal.reason);
    try {
      return await openSocket(paths.socket);
    } catch (err) {
      if (err instanceof UnsafeHomeError) throw err;
      // Not up yet.
    }
    if (!spawned && takeSpawnLock(paths.spawnLock)) {
      try {
        try {
          return await openSocket(paths.socket);
        } catch (err) {
          if (err instanceof UnsafeHomeError) throw err;
          // Still nobody; we spawn.
        }
        const started = startDetached(paths.home);
        child = started;
        spawned = true;
        try {
          const socket = await pollSocket(paths.socket, goOn, started, signal);
          if (socket !== null) return socket;
        } finally {
          started.release();
        }
      } finally {
        tryUnlink(paths.spawnLock);
      }
    }
    await sleep(20);
  }
  // Not killed: it goes on starting. Nothing was asked of it yet, so the command may run again.
  throw new LocalUnavailable(
    `the local process did not come up within ${Date.now() - began} ms; it may still be starting: run the command again`,
  );
}

/** Whether a live process holds the local process's lock, taken before it opens anything. */
function lockHeld(paths: Paths): boolean {
  const pid = Number.parseInt(readOwnFile(paths.pid) ?? "", 10);
  return Number.isInteger(pid) && pid > 0 && processAlive(pid);
}

async function pollSocket(
  path: string,
  goOn: () => boolean,
  child: Spawned,
  signal?: AbortSignal,
): Promise<Socket | null> {
  while (goOn()) {
    if (signal?.aborted) throw new AbortedError("connect", signal.reason);
    const refusal = child.refusal();
    // Started in the same sandbox, it may not listen either.
    if (refusal !== null && /\bEPERM\b/.test(refusal)) throw inSandbox();
    if (refusal !== null) throw new LocalUnavailable(`the local process did not start: ${refusal}`);
    try {
      return await openSocket(path);
    } catch (err) {
      if (err instanceof UnsafeHomeError) throw err;
      await sleep(15);
    }
  }
  return null;
}

function takeSpawnLock(path: string): boolean {
  if (createOwnFile(path, `${process.pid}\n`)) return true;
  if (spawnLockIsStale(path)) tryUnlink(path);
  return false;
}

/** True while some live process holds the spawn lock (a stale leftover does not count). */
export function spawnInProgress(path: string): boolean {
  return existsSync(path) && !spawnLockIsStale(path);
}

function spawnLockIsStale(path: string): boolean {
  try {
    if (Date.now() - lstatSync(path).mtimeMs > STALE_SPAWN_LOCK_MS) return true;
  } catch {
    return false; // gone meanwhile
  }
  const content = readOwnFile(path); // throws UnsafeFileError for a file that is not ours
  if (content === null) return false;
  const pid = Number.parseInt(content, 10);
  if (!Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** The entry point next to this module: main.ts when run from source, main.js when built. */
export const LOCAL_MAIN = fileURLToPath(
  new URL(`./local/main${import.meta.url.endsWith(".ts") ? ".ts" : ".js"}`, import.meta.url),
);

interface Spawned {
  /** What the process said on stderr if it exited unsuccessfully; null while it runs. */
  refusal(): string | null;
  /** Whether it has not exited. */
  alive(): boolean;
  /** Stops listening to the process and lets this one exit without it. */
  release(): void;
}

/**
 * Starts the local process without the calling session's variables, detached from the
 * caller's process tree: `detached: true` makes Node call setsid(), so it leads a new session
 * and process group and is not taken for part of the calling session (specification 4.14). Its
 * stderr is read until the socket answers, so a refusal to start reaches the caller with its
 * reason.
 */
function startDetached(home: string): Spawned {
  const env = withoutSessionVariables({ ...process.env, [HOME_ENV]: home });
  const child = spawn(process.execPath, [LOCAL_MAIN], {
    detached: true,
    stdio: ["ignore", "ignore", "pipe"],
    env,
  });
  let stderr = "";
  let failed: number | null = null;
  let alive = true;
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (d: string) => {
    if (stderr.length < 4096) stderr += d;
  });
  child.on("error", () => {
    failed = -1;
    alive = false;
  });
  child.on("exit", (code) => {
    alive = false;
    if (code !== 0) failed = code ?? -1;
  });
  return {
    refusal: () => {
      if (failed === null) return null;
      const text = stderr.trim().replace(/^batolin: (refusing to start: )?/, "");
      return text !== "" ? text : `exited with code ${failed}`;
    },
    alive: () => alive,
    release: () => {
      child.stderr?.destroy();
      child.unref();
    },
  };
}

function tryUnlink(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone.
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
