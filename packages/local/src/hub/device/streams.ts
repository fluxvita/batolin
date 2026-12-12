// Stream events on a device connection (5.10 `status.follow`, 4.14 `lost`): the cloud holds at
// most so many events of a connection's streams written and not yet flushed to the socket
// (counted in events, initial value 256). Past that, a stream's events are dropped and counted;
// once there is room again it gets `{"event":"lost","stream":…,"count":…}` and then its current
// value again, so that what the device has is never stale without its knowing.

/** At most this many stream events written and not yet flushed, per connection (5.10). */
export const STREAM_EVENTS = 256;

/** A stream whose events go through the buffer: its id, and its current value as an event. */
export interface BufferedStream {
  readonly id: string;
  /** The event giving the stream's current value (sent again after `lost`). */
  current(): Record<string, unknown>;
}

export class StreamEvents {
  private readonly limit: number;
  private readonly write: (frame: Record<string, unknown>, flushed: () => void) => void;
  private inFlight = 0;
  /** Paced senders waiting for room (sendPaced), in order. */
  private readonly waiting: (() => void)[] = [];
  /** Streams with events dropped, and how many. */
  private readonly lost = new Map<BufferedStream, number>();

  /** `write` sends a frame and calls `flushed` once it is off to the socket. */
  constructor(
    write: (frame: Record<string, unknown>, flushed: () => void) => void,
    limit: number = STREAM_EVENTS,
  ) {
    this.write = write;
    this.limit = limit;
  }

  /** Sends one of `stream`'s events, or drops and counts it if the buffer is full. */
  emit(stream: BufferedStream, event: Record<string, unknown>): void {
    if (this.lost.has(stream) || this.inFlight >= this.limit) {
      this.lost.set(stream, (this.lost.get(stream) ?? 0) + 1);
      return;
    }
    this.send(event);
  }

  /**
   * The stream ends with `frame` (never dropped). If it still owed a catch-up, `lost` goes
   * first, so that what the device had last is not taken as complete.
   */
  end(stream: BufferedStream, frame: Record<string, unknown>): void {
    const count = this.lost.get(stream);
    this.lost.delete(stream);
    if (count !== undefined) this.send({ event: "lost", stream: stream.id, count });
    this.send(frame);
  }

  /**
   * Sends `frame` once there is room, never dropping it (a stream whose every event counts: a
   * LAN hub's hand-over, 5.11). Resolves once it is written; waits behind other paced frames.
   */
  async sendPaced(frame: Record<string, unknown>): Promise<void> {
    while (this.inFlight >= this.limit || this.waiting.length > 0) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
      if (this.inFlight < this.limit) break;
    }
    this.send(frame);
  }

  /** The stream was closed: nothing owed to it any more. */
  forget(stream: BufferedStream): void {
    this.lost.delete(stream);
  }

  private send(frame: Record<string, unknown>): void {
    this.inFlight++;
    this.write(frame, () => {
      this.inFlight--;
      // A paced sender first (its frame may not be dropped), then the streams owed a catch-up.
      const next = this.waiting.shift();
      if (next !== undefined) next();
      else this.catchUp();
    });
  }

  /** Streams that lost events, while there is room: `lost`, then their current value. */
  private catchUp(): void {
    for (const [stream, count] of [...this.lost]) {
      if (this.inFlight + 2 > this.limit) return;
      this.lost.delete(stream);
      this.send({ event: "lost", stream: stream.id, count });
      this.send(stream.current());
    }
  }
}
