// What batolin ui forwards to (4.13): the local process over the local socket, as an operator,
// one connection per line asked about (a connection is on one line); and doctor's checks and
// account ls's rows, from the command line's library. When the connection ends, the state is
// `disconnected` and it is opened again with a growing delay (without starting the local
// process: a `batolin local stop` is not undone by a page left open); with the data directory's
// disabled mark, the state is `disabled` until it goes.

import type { CommandContext } from "../cli/command.ts";
import { accountRows } from "../cli/commands/account.ts";
import { doctorReport } from "../cli/commands/doctor.ts";
import { type Client, DisabledError } from "../client.ts";
import { isDisabled } from "../home.ts";
import type { Timers, UiBackend, UpstreamState } from "./server.ts";

/** The first and the longest wait before connecting again (ms). */
export const RECONNECT_MIN_MS = 1_000;
export const RECONNECT_MAX_MS = 30_000;

export interface CliBackendOptions {
  ctx: CommandContext;
  /** The data directory, for its disabled mark (null: a BATOLIN_SOCKET outside one). */
  home: string | null;
  timers?: Timers;
}

export class CliBackend implements UiBackend {
  private readonly o: CliBackendOptions;
  private readonly timers: Timers;
  private main: Client | null = null;
  private readonly byLine = new Map<string, Promise<Client>>();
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

  async request(
    op: string,
    params: Record<string, unknown>,
    line: string | null,
  ): Promise<unknown> {
    if (op === "doctor") return (await doctorReport(this.o.ctx, false)).json.checks;
    const client = await this.clientFor(line);
    if (op === "account.list") return accountRows(this.o.ctx, client);
    return client.request(op, params, { signal: this.o.ctx.signal });
  }

  async follow(
    op: string,
    params: Record<string, unknown>,
    line: string | null,
    onEvent: (event: Record<string, unknown>) => void,
  ): Promise<{ result: unknown; ended: Promise<{ reason: string }>; close(): void }> {
    const client = await this.clientFor(line);
    const stream = await client.stream(op, params, onEvent, { signal: this.o.ctx.signal });
    return {
      result: stream.result,
      ended: stream.ended,
      close: () => {
        stream.close().catch(() => {});
      },
    };
  }

  stop(): void {
    this.stopped = true;
    this.timers.clearTimeout(this.timer);
    this.main?.close();
    for (const c of this.byLine.values()) void c.then((x) => x.close()).catch(() => {});
    this.byLine.clear();
  }

  private clientFor(line: string | null): Promise<Client> {
    const main = this.main;
    if (main === null || this.current !== "connected") {
      return Promise.reject(Object.assign(new Error("not connected"), { code: this.current }));
    }
    if (line === null) return Promise.resolve(main);
    let c = this.byLine.get(line);
    if (c === undefined) {
      c = this.o.ctx.connect({ line, autospawn: false });
      this.byLine.set(line, c);
      c.then(
        (client) => client.onClose(() => this.byLine.delete(line)),
        () => this.byLine.delete(line),
      );
    }
    return c;
  }

  private attach(client: Client): void {
    this.main = client;
    this.delay = RECONNECT_MIN_MS;
    this.set("connected");
    client.onClose(() => {
      if (this.main !== client) return;
      this.main = null;
      for (const c of this.byLine.values()) void c.then((x) => x.close()).catch(() => {});
      this.byLine.clear();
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
      const client = await this.o.ctx.connect({ autospawn: false });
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
