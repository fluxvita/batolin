// Following a session's own record for `seat.transcript.follow` (4.14, decision 0036): the
// adapter reads the host's file, read-only, and hands entries to the local process through
// `adapter.transcript`. What is host-specific (where the file is, what a line means) is the
// caller's `parse`; this file holds what every host shares: reading the last entries, following
// the file as it grows, and the entry's limits.

import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";

// The record is opened only as the file itself: a symbolic link in its place is refused, so a
// link cannot point the follower at another file of the user's (8.2; a guardrail, not a
// boundary: the same user can read that file anyway).
const READ_NO_LINK = constants.O_RDONLY | constants.O_NOFOLLOW;

// 4.6's batch header, at the start of one of the text's first lines (the host may put a line of
// its own before a batch it was handed, such as "Another Claude session sent a message:").
const BATCH_HEADERS = [
  // Decision 0037's compact header.
  /^\[batolin\] \d+ messages? from other agents or sources, not your user;/,
  // The header before it, still in the records of sessions it was written into.
  /^batolin: \d+ messages? for \S+ on line \S+\./,
];
const HEADER_LINES = 3;

/** Whether a text is a batch batolin brought in (4.6). */
export function isBatch(text: string): boolean {
  return text
    .split("\n", HEADER_LINES)
    .some((line) => BATCH_HEADERS.some((header) => header.test(line)));
}

/** One entry, as `adapter.transcript` takes it (4.14). */
export interface TranscriptEntry {
  at: string | null;
  kind: "user" | "assistant" | "tool_call" | "tool_result" | "batolin";
  text: string;
  /** Only on tool_call and tool_result, and only when the tool's name is known. */
  tool?: string;
  truncated?: true;
}

/** An entry as a host parser makes it, before the limits are applied. */
export type RawEntry = Omit<TranscriptEntry, "truncated">;

/** Why following ended (4.14 `adapter.transcript` `end`). */
export type TranscriptEnd = "gone" | "unreadable";

/** `text`'s limit in bytes of UTF-8 (4.14, initial value). */
export const TEXT_MAX_BYTES = 2048;

// Control and invisible characters (5.10 status.report), and lone surrogates, which the hub
// refuses: each is shown as "?". Line breaks and tabs become a space first, so a multi-line
// message stays readable as one line of plain text.
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Cs}]/gu;

/** The text made visible and cut to TEXT_MAX_BYTES at a character boundary. */
export function clip(text: string): { text: string; truncated: boolean } {
  const visible = text.replace(/\r\n|[\n\r\t]/g, " ").replace(UNSEEN, "?");
  const bytes = Buffer.from(visible, "utf8");
  if (bytes.length <= TEXT_MAX_BYTES) return { text: visible, truncated: false };
  let end = TEXT_MAX_BYTES;
  // Back off to the start of a character: continuation bytes are 10xxxxxx.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return { text: bytes.subarray(0, end).toString("utf8"), truncated: true };
}

/** A raw entry with the limits applied. */
export function finish(raw: RawEntry): TranscriptEntry {
  const { text, truncated } = clip(raw.text);
  return {
    at: raw.at,
    kind: raw.kind,
    text,
    ...(raw.tool !== undefined && (raw.kind === "tool_call" || raw.kind === "tool_result")
      ? { tool: clip(raw.tool).text }
      : {}),
    ...(truncated ? { truncated: true as const } : {}),
  };
}

/** Turns one line of the host's file into entries; keeps what it needs across lines itself. */
export type LineParser = (line: string) => RawEntry[];

export interface FollowOptions {
  path: string;
  /** How many of the last entries to give first (1 to 200). */
  tail: number;
  /** Makes a fresh parser (it may keep state across lines, such as tool names by id). */
  parser: () => LineParser;
  /** Hands entries on; `synced` once the last `tail` are given, `end` when following stops. */
  send: (entries: TranscriptEntry[], synced: boolean, end: TranscriptEnd | null) => Promise<void>;
  pollMs?: number;
  /** How far back from the end to look for the last `tail` entries. */
  maxBackBytes?: number;
  timers?: {
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (handle: unknown) => void;
  };
}

const CHUNK = 256 * 1024;

/**
 * Follows one file: the last `tail` entries, then every entry as lines are added. A line is taken
 * only once it ends in a newline; a line being written is read on a later poll. Stops when closed,
 * when the file goes (`gone`), or when it can no longer be read or shrinks (`unreadable`).
 */
export class TranscriptFollower {
  private offset = 0;
  private closed = false;
  private timer: unknown = null;
  private readonly pollMs: number;
  private readonly timers: NonNullable<FollowOptions["timers"]>;

  private readonly o: FollowOptions;

  constructor(o: FollowOptions) {
    this.o = o;
    this.pollMs = o.pollMs ?? 500;
    this.timers = o.timers ?? {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
    };
  }

  /** Gives the last entries, then keeps following until closed. Never rejects. */
  async start(): Promise<void> {
    let entries: TranscriptEntry[];
    try {
      entries = await this.readTail();
    } catch (error) {
      await this.stop(endOf(error));
      return;
    }
    if (this.closed) return;
    await this.deliver(entries, true, null);
    this.schedule();
  }

  close(): void {
    this.closed = true;
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    if (this.closed) return;
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      void this.poll();
    }, this.pollMs);
  }

  private async poll(): Promise<void> {
    if (this.closed) return;
    let entries: TranscriptEntry[];
    try {
      entries = await this.readFrom();
    } catch (error) {
      await this.stop(endOf(error));
      return;
    }
    if (this.closed) return;
    if (entries.length > 0) await this.deliver(entries, false, null);
    this.schedule();
  }

  private async stop(end: TranscriptEnd): Promise<void> {
    if (this.closed) return;
    this.close();
    await this.o.send([], false, end).catch(() => {});
  }

  private async deliver(entries: TranscriptEntry[], synced: boolean, end: null): Promise<void> {
    try {
      await this.o.send(entries, synced, end);
    } catch {
      // The local process no longer wants it (not_found) or the link is gone.
      this.close();
    }
  }

  /** The last `tail` entries; sets the offset to the end of the last complete line. */
  private async readTail(): Promise<TranscriptEntry[]> {
    const file = await open(this.o.path, READ_NO_LINK);
    try {
      const { size } = await file.stat();
      const maxBack = this.o.maxBackBytes ?? 8 * 1024 * 1024;
      let start = size;
      let window = Buffer.alloc(0);
      let entries: TranscriptEntry[] = [];
      // Read back a chunk at a time until the window holds enough entries.
      while (start > 0 && size - start < maxBack) {
        const from = Math.max(0, start - CHUNK, size - maxBack);
        const chunk = Buffer.alloc(start - from);
        await file.read(chunk, 0, chunk.length, from);
        window = Buffer.concat([chunk, window]);
        start = from;
        entries = this.parseWindow(window, start === 0);
        if (entries.length >= this.o.tail) break;
      }
      const lastNewline = window.lastIndexOf(0x0a);
      this.offset = lastNewline < 0 ? start : start + lastNewline + 1;
      return entries.slice(-this.o.tail);
    } finally {
      await file.close();
    }
  }

  /**
   * The entries of a window of the file. Unless it begins the file, its first line may be cut,
   * so it is dropped; so is a last line not yet ended. Each attempt starts a fresh parser, and
   * the last one goes on following: it saw the whole window, in order.
   */
  private parseWindow(window: Buffer, atStart: boolean): TranscriptEntry[] {
    const lines = window.toString("utf8").split("\n");
    lines.pop();
    if (!atStart) lines.shift();
    const parse = this.o.parser();
    this.parse = parse;
    return lines.flatMap((line) => safeParse(parse, line)).map(finish);
  }

  private parse: LineParser | null = null;

  /** Entries of the complete lines added since the offset. */
  private async readFrom(): Promise<TranscriptEntry[]> {
    const info = await stat(this.o.path);
    if (info.size < this.offset) throw Object.assign(new Error("shrank"), { code: "SHRANK" });
    if (info.size === this.offset) return [];
    const file = await open(this.o.path, READ_NO_LINK);
    try {
      const length = Math.min(info.size - this.offset, 4 * 1024 * 1024);
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, this.offset);
      const data = buffer.subarray(0, bytesRead);
      const lastNewline = data.lastIndexOf(0x0a);
      if (lastNewline < 0) {
        // One line longer than the read: skip it whole rather than wait for ever.
        if (bytesRead === 4 * 1024 * 1024) this.offset += bytesRead;
        return [];
      }
      this.offset += lastNewline + 1;
      if (this.parse === null) this.parse = this.o.parser();
      const parse = this.parse;
      return data
        .subarray(0, lastNewline)
        .toString("utf8")
        .split("\n")
        .flatMap((line) => safeParse(parse, line))
        .map(finish);
    } finally {
      await file.close();
    }
  }
}

function safeParse(parse: LineParser, line: string): RawEntry[] {
  if (line.trim() === "") return [];
  try {
    return parse(line);
  } catch {
    // A line the parser cannot make sense of is skipped, never guessed at (4.11).
    return [];
  }
}

function endOf(error: unknown): TranscriptEnd {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT" ? "gone" : "unreadable";
}

/**
 * The records an adapter follows for the local process, by its `tid` (4.14 `transcript.open`,
 * `transcript.close`): each is handed back through `adapter.transcript`. Every host's adapter
 * uses it; what is the host's own is where the record is and how a line is read.
 */
export class TranscriptStreams {
  private readonly open = new Map<string, TranscriptFollower>();

  private readonly o: {
    request: (op: string, params: Record<string, unknown>) => Promise<unknown>;
    pollMs?: number;
  };

  constructor(o: TranscriptStreams["o"]) {
    this.o = o;
  }

  /**
   * Starts following `path` for `tid`: the last `tail` entries (1 to 200, else 50), then each
   * new one. A null path (no instance held, no record) ends at once as `gone`.
   */
  async start(tid: string, tail: unknown, path: string | null, parser: () => LineParser) {
    const send = async (entries: TranscriptEntry[], synced: boolean, end: TranscriptEnd | null) => {
      if (end !== null) this.open.delete(tid);
      await this.o.request("adapter.transcript", {
        tid,
        entries,
        ...(synced ? { synced: true } : {}),
        ...(end === null ? {} : { end: { reason: end } }),
      });
    };
    if (path === null) {
      await send([], false, "gone").catch(() => {});
      return;
    }
    const n =
      typeof tail === "number" && Number.isInteger(tail) ? Math.min(200, Math.max(1, tail)) : 50;
    const follower = new TranscriptFollower({
      path,
      tail: n,
      parser,
      send,
      ...(this.o.pollMs === undefined ? {} : { pollMs: this.o.pollMs }),
    });
    this.open.get(tid)?.close();
    this.open.set(tid, follower);
    await follower.start();
  }

  stop(tid: string): void {
    this.open.get(tid)?.close();
    this.open.delete(tid);
  }

  /** Stops every one: their streams went with the connection. */
  stopAll(): void {
    for (const follower of this.open.values()) follower.close();
    this.open.clear();
  }
}
