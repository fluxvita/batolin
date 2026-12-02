// Framing of the local protocol (specification 4.14): one JSON object per line, UTF-8,
// terminated by a newline.

import { LIMITS } from "./limits.ts";

/** Largest frame either side accepts (4.14: 4 MiB, initial value). */
export const MAX_FRAME_BYTES = LIMITS.frame;

/**
 * Splits a byte stream into newline-terminated frames. A frame that grows past
 * `maxBytes` before its newline arrives triggers `onOverflow` and stops decoding.
 */
export class FrameDecoder {
  private chunks: Buffer[] = [];
  private size = 0;
  private stopped = false;
  private readonly maxBytes: number;
  private readonly onFrame: (frame: string | null) => void;
  private readonly onOverflow: () => void;

  /**
   * `onFrame` receives each frame's text, or null for a frame that is not valid UTF-8
   * (never silently repaired).
   */
  constructor(maxBytes: number, onFrame: (frame: string | null) => void, onOverflow: () => void) {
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
      const frame = decodeUtf8(this.size === 0 ? piece : Buffer.concat([...this.chunks, piece]));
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

const UTF8 = new TextDecoder("utf-8", { fatal: true });

/** The text of `bytes`, or null if they are not valid UTF-8. */
function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return UTF8.decode(bytes);
  } catch {
    return null;
  }
}

export function encodeFrame(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

/** Parses a frame; null if it is not a JSON object (arrays and other values included). */
export function parseFrame(frame: string | null): Record<string, unknown> | null {
  if (frame === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return null;
  }
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
