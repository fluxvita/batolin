// Framing of the local protocol: one JSON value per newline-terminated line.

/** Largest frame the local process accepts from a client. */
export const MAX_FRAME_BYTES = 1024 * 1024;

/**
 * Splits a byte stream into newline-terminated frames. A frame that grows past
 * `maxBytes` before its newline arrives triggers `onOverflow` and stops decoding.
 */
export class FrameDecoder {
  private chunks: Buffer[] = [];
  private size = 0;
  private stopped = false;
  private readonly maxBytes: number;
  private readonly onFrame: (frame: string) => void;
  private readonly onOverflow: () => void;

  constructor(maxBytes: number, onFrame: (frame: string) => void, onOverflow: () => void) {
    this.maxBytes = maxBytes;
    this.onFrame = onFrame;
    this.onOverflow = onOverflow;
  }

  push(data: Buffer): void {
    let start = 0;
    while (!this.stopped) {
      const nl = data.indexOf(10, start);
      if (nl === -1) break;
      const piece = data.subarray(start, nl);
      if (this.size + piece.length > this.maxBytes) {
        this.overflow();
        return;
      }
      const frame =
        this.size === 0
          ? piece.toString("utf8")
          : Buffer.concat([...this.chunks, piece]).toString("utf8");
      this.chunks = [];
      this.size = 0;
      start = nl + 1;
      this.onFrame(frame);
    }
    if (this.stopped || start >= data.length) return;
    const rest = data.subarray(start);
    if (this.size + rest.length > this.maxBytes) {
      this.overflow();
      return;
    }
    this.chunks.push(Buffer.from(rest));
    this.size += rest.length;
  }

  stop(): void {
    this.stopped = true;
    this.chunks = [];
  }

  private overflow(): void {
    this.stop();
    this.onOverflow();
  }
}

export function encodeFrame(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}
