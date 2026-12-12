// What batolin ui forwards to (4.13): the local process over the local socket, as an operator,
// one connection per line asked about (a connection is on one line); and doctor's checks and
// account ls's rows, from the command line's library. When the connection ends, the state is
// `disconnected` and it is opened again with a growing delay (without starting the local
// process: a `batolin local stop` is not undone by a page left open); with the data directory's
// disabled mark, the state is `disabled` until it goes.
//
// The connections are this process's own, never the command's (which keeps every connection
// until it exits), and none starts the local process. A line gets a connection only when
// line.list has it; at most MAX_LINE_CONNECTIONS are kept, the least recently used one with no
// stream open closed for a new one. doctor's connections are closed once it is done.

import type { CommandContext } from "../cli/command.ts";
import { accountRows } from "../cli/commands/account.ts";
import { doctorReport } from "../cli/commands/doctor.ts";
import { sessionHint } from "../cli/session-env.ts";
import { Client, DisabledError } from "../client.ts";
import { isDisabled } from "../home.ts";
import { VERSION } from "../version.ts";
import type { Timers, UiBackend, UpstreamState } from "./server.ts";

/** The first and the longest wait before connecting again (ms). */
export const RECONNECT_MIN_MS = 1_000;
export const RECONNECT_MAX_MS = 30_000;
/** The connections kept for lines other than the current one (guardrail). */
export const MAX_LINE_CONNECTIONS = 8;

/** Opens an operator's connection on `line` (null: the current line), never starting anything. */
export type Connector = (line: string | null) => Promise<Client>;

export interface CliBackendOptions {
  ctx: CommandContext;
  /** The data directory, for its disabled mark (null: a BATOLIN_SOCKET outside one). */
  home: string | null;
  timers?: Timers;
  connect?: Connector;
}

interface LineClient {
  client: Promise<Client>;
  /** Streams open on it: it is not closed for another line while any is. */
  streams: number;
}

/** The default connector: the command line's endpoint lookup, without starting the process. */
export function connectorFor(ctx: CommandContext): Connector {
  return (line) => {
    const hint = sessionHint(ctx.env);
    return Client.connect({
      client: { kind: "cli", version: VERSION },
      env: ctx.env,
      autospawn: false,
      signal: ctx.signal,
      ...(hint === null ? {} : { sessionHint: hint }),
      ...(line === null ? {} : { line }),
    });
  };
}

export class CliBackend implements UiBackend {
  private readonly o: CliBackendOptions;
  private readonly timers: Timers;
  private readonly connect: Connector;
  private main: Client | null = null;
  private readonly byLine = new Map<string, LineClient>();
  private current: UpstreamState = "disconnected";
  private readonly listeners = new Set<(s: UpstreamState) => void>();
  private delay = RECONNECT_MIN_MS;
  private timer: unknown = null;
  private stopped = false;

  constructor(options: CliBackendOptions) {
    this.o = options;
    this.timers = options.timers ?? {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
    };
    this.connect = options.connect ?? connectorFor(options.ctx);
  }

  /** Starts on this connection (the command's first), or disabled (null). */
  begin(first: Client | null): void {
    if (first === null) {
      this.set("disabled");
      this.later();
    } else this.attach(first);
  }

  state(): UpstreamState {
    return this.current;
  }

  onState(listener: (s: UpstreamState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The connections open now (tests: none is kept that is not needed). */
  get openConnections(): number {
    return (this.main === null ? 0 : 1) + this.byLine.size;
  }

  async request(
    op: string,
    params: Record<string, unknown>,
    line: string | null,
  ): Promise<unknown> {
    if (op === "doctor") return this.doctor();
    const { client } = await this.clientFor(line);
    if (op === "account.list") return accountRows(this.o.ctx, client);
    return client.request(op, params, { signal: this.o.ctx.signal });
  }

  async follow(
    op: string,
    params: Record<string, unknown>,
    line: string | null,
    onEvent: (event: Record<string, unknown>) => void,
  ): Promise<{ result: unknown; ended: Promise<{ reason: string }>; close(): void }> {
    const { client, entry } = await this.clientFor(line);
    if (entry !== null) entry.streams++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (entry !== null) entry.streams--;
    };
    let stream: Awaited<ReturnType<Client["stream"]>>;
    try {
      stream = await client.stream(op, params, onEvent, { signal: this.o.ctx.signal });
    } catch (err) {
      release();
      throw err;
    }
    void stream.ended.then(release);
    return {
      result: stream.result,
      ended: stream.ended,
      close: () => {
        release();
        stream.close().catch(() => {});
      },
    };
  }

  stop(): void {
    this.stopped = true;
    this.timers.clearTimeout(this.timer);
    this.main?.close();
    this.dropLines();
  }

  /** doctor's checks, on connections of its own, closed when it is done. */
  private async doctor(): Promise<unknown> {
    if (this.main === null || this.current !== "connected") throw notConnected(this.current);
    const opened: Client[] = [];
    const ctx: CommandContext = {
      ...this.o.ctx,
      connect: async (o = {}) => {
        const c = await this.connect(o.line ?? null);
        opened.push(c);
        return c;
      },
    };
    try {
      return (await doctorReport(ctx, false)).json.checks;
    } finally {
      for (const c of opened) c.close();
    }
  }

  private async clientFor(
    line: string | null,
  ): Promise<{ client: Client; entry: LineClient | null }> {
    const main = this.main;
    if (main === null || this.current !== "connected") throw notConnected(this.current);
    if (line === null) return { client: main, entry: null };
    const hit = this.byLine.get(line);
    if (hit !== undefined) {
      // Most recently used last.
      this.byLine.delete(line);
      this.byLine.set(line, hit);
      return { client: await hit.client, entry: hit };
    }
    const lines = (await main.request("line.list", {}, { signal: this.o.ctx.signal })) as {
      line: string;
    }[];
    if (!lines.some((l) => l.line === line)) {
      throw Object.assign(new Error(`there is no line ${line} on this device`), {
        code: "unknown_name",
      });
    }
    // Raced with another request for the same line meanwhile.
    const again = this.byLine.get(line);
    if (again !== undefined) return { client: await again.client, entry: again };
    if (this.byLine.size >= MAX_LINE_CONNECTIONS && !this.evictOne()) {
      throw Object.assign(new Error("too many lines followed at once"), {
        code: "limit_reached",
      });
    }
    const entry: LineClient = { client: this.connect(line), streams: 0 };
    this.byLine.set(line, entry);
    entry.client.then(
      (c) =>
        c.onClose(() => {
          if (this.byLine.get(line) === entry) this.byLine.delete(line);
        }),
      () => {
        if (this.byLine.get(line) === entry) this.byLine.delete(line);
      },
    );
    return { client: await entry.client, entry };
  }

  /** Closes the least recently used line connection with no stream open; false if none. */
  private evictOne(): boolean {
    for (const [line, entry] of this.byLine) {
      if (entry.streams > 0) continue;
      this.byLine.delete(line);
      void entry.client.then((c) => c.close()).catch(() => {});
      return true;
    }
    return false;
  }

  private dropLines(): void {
    for (const e of this.byLine.values()) void e.client.then((c) => c.close()).catch(() => {});
    this.byLine.clear();
  }

  private attach(client: Client): void {
    this.main = client;
    this.delay = RECONNECT_MIN_MS;
    this.set("connected");
    client.onClose(() => {
      if (this.main !== client) return;
      this.main = null;
      this.dropLines();
      if (this.stopped) return;
      this.set("disconnected");
      this.later();
    });
  }

  private later(): void {
    if (this.stopped) return;
    const wait = this.delay;
    this.delay = Math.min(this.delay * 2, RECONNECT_MAX_MS);
    this.timer = this.timers.setTimeout(() => void this.again(), wait);
  }

  private async again(): Promise<void> {
    if (this.stopped) return;
    if (this.o.home !== null && isDisabled(this.o.home)) {
      this.set("disabled");
      return this.later();
    }
    try {
      const client = await this.connect(null);
      if (this.stopped) return client.close();
      this.attach(client);
    } catch (err) {
      this.set(err instanceof DisabledError ? "disabled" : "disconnected");
      this.later();
    }
  }

  private set(state: UpstreamState): void {
    if (state === this.current) return;
    this.current = state;
    for (const l of [...this.listeners]) {
      try {
        l(state);
      } catch {
        // A listener's failure is its own.
      }
    }
  }
}

function notConnected(state: UpstreamState): Error {
  return Object.assign(new Error("not connected to the local process"), { code: state });
}
