// Streams opened on the cloud connection (4.14 "请求、回复与事件", 5.10 status.follow): their
// events, which carry the id of the request that opened them, go to the stream's own handlers,
// never to the connection's (CloudHandler); a stream ends with the cloud's `end`, or `offline`
// when the connection goes (4.14: a connection's streams end with it).
//
// The cloud may send a stream's first event (the current value) before the reply that opens it
// reaches the caller: events come in as soon as the request is sent, are kept in order, and are
// handed over only once the caller has the stream (after openStream resolves).

import type { ConnectionState } from "./connection.ts";

export interface StreamHandlers {
  /** An event of the stream, in order (not `end`). */
  onEvent(frame: Record<string, unknown>): void;
  /** The stream ended: the cloud's reason, or offline (the connection went). Called once. */
  onEnd(reason: string): void;
}

interface Entry {
  handlers: StreamHandlers;
  /** Events kept until the caller has the stream; null once handed over as they come. */
  kept: Record<string, unknown>[] | null;
  /** Ended while kept: its reason, told after the kept events. */
  endedWith: string | null;
}

export class CloudStreams {
  private readonly open = new Map<string, Entry>();
  private readonly log: (line: string) => void;

  constructor(log: (line: string) => void) {
    this.log = log;
  }

  /** The request opening a stream is being sent with `id`: its events are kept from now. */
  opening(id: string, handlers: StreamHandlers): void {
    this.open.set(id, { handlers, kept: [], endedWith: null });
  }

  /** The request was refused or never answered: no stream. */
  failed(id: string): void {
    this.open.delete(id);
  }

  /** The caller has the stream: what was kept is handed over, in order, then events as they come. */
  opened(id: string): void {
    const e = this.open.get(id);
    if (e === undefined || e.kept === null) return;
    const kept = e.kept;
    e.kept = null;
    for (const f of kept) this.call(e, () => e.handlers.onEvent(f));
    if (e.endedWith !== null) {
      this.open.delete(id);
      this.call(e, () => e.handlers.onEnd(e.endedWith as string));
    }
  }

  /** Closed by the caller: nothing more is told (stream.close is the caller's to send). */
  closed(id: string): boolean {
    return this.open.delete(id);
  }

  /** As a CloudHandler: an event with a stream is that stream's (taken, also if unknown). */
  event(f: Record<string, unknown>): boolean {
    const id = f["stream"];
    if (typeof id !== "string") return false;
    const e = this.open.get(id);
    if (e === undefined) return true;
    if (f["event"] === "end") {
      const reason = typeof f["reason"] === "string" ? f["reason"] : "unknown";
      if (e.kept !== null) {
        e.endedWith = reason;
        return true;
      }
      this.open.delete(id);
      this.call(e, () => e.handlers.onEnd(reason));
      return true;
    }
    if (e.kept !== null) e.kept.push(f);
    else this.call(e, () => e.handlers.onEvent(f));
    return true;
  }

  /** As a CloudHandler: any state but connected ends every stream (offline). */
  state(state: ConnectionState): void {
    if (state !== "connected") this.endAll("offline");
  }

  /** As a CloudHandler: a new connection's hello; any stream left of the last one is over. */
  hello(): void {
    this.endAll("offline");
  }

  /**
   * Ends every stream the caller has. One still being opened is just dropped: its request
   * fails too (offline), so the caller never had it.
   */
  private endAll(reason: string): void {
    const all = [...this.open.values()];
    this.open.clear();
    for (const e of all) {
      if (e.kept === null) this.call(e, () => e.handlers.onEnd(reason));
    }
  }

  private call(_e: Entry, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.log(`cloud: a stream handler failed: ${String(err)}`);
    }
  }
}
