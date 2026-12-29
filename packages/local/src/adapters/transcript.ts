// Following a session's own record for `seat.transcript.follow` (4.14, decision 0036): the
// adapter reads the host's file, read-only, and hands entries to the local process through
// `adapter.transcript`. What is host-specific (where the file is, what a line means) is the
// caller's `parse`; this file holds what every host shares: reading the last entries, following
// the file as it grows, and the entry's limits.

import { constants } from "node:fs";
import { type FileHandle, lstat, open, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { completeFrameEnds } from "./zstd-frames.ts";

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
  /** `unknown`: what the adapter says it could not show (a part of the record skipped). */
  kind: "user" | "assistant" | "tool_call" | "tool_result" | "batolin" | "unknown";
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
/** An `assistant` entry's, where line breaks were asked for (4.14, initial value). */
export const REPLY_MAX_BYTES = 16 * 1024;
/**
 * With line breaks, the most the latest entries before `synced` may have together to be given whole,
 * in bytes as they are written in JSON (4.14, initial value): the local process drops events for a
 * reader with 1 MiB waiting on its connection, and 200 entries come at once.
 */
export const TAIL_MAX_BYTES = 256 * 1024;

// Control and invisible characters (5.10 status.report), and lone surrogates, which the hub
// refuses: each is shown as "?". Line breaks and tabs become a space first, so a multi-line
// message stays readable as one line of plain text.
export const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Cs}]/gu;

/**
 * The text made visible and cut to `max` bytes at a character boundary: in one line, or with
 * `lineBreaks` its line breaks (as `\n`) and tabs kept, and nothing else that is not seen.
 */
export function clip(
  text: string,
  { lineBreaks = false, max = TEXT_MAX_BYTES } = {},
): { text: string; truncated: boolean } {
  const visible = lineBreaks
    ? text.replace(/\r\n?/g, "\n").replace(UNSEEN, (c) => (c === "\n" || c === "\t" ? c : "?"))
    : text.replace(/\r\n|[\n\r\t]/g, " ").replace(UNSEEN, "?");
  const bytes = Buffer.from(visible, "utf8");
  if (bytes.length <= max) return { text: visible, truncated: false };
  let end = max;
  // Back off to the start of a character: continuation bytes are 10xxxxxx.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return { text: bytes.subarray(0, end).toString("utf8"), truncated: true };
}

/** An entry's text as a stream that asked for `lineBreaks`, or did not, has it (4.14). */
export const clipEntry = (kind: string, text: string, lineBreaks: boolean) =>
  clip(text, { lineBreaks, max: lineBreaks && kind === "assistant" ? REPLY_MAX_BYTES : undefined });

/** A raw entry with the limits applied. */
export function finish(raw: RawEntry, lineBreaks = false): TranscriptEntry {
  const { text, truncated } = clipEntry(raw.kind, raw.text, lineBreaks);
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

/** What `c` takes as it is written in JSON, in bytes: a quote, a line break and such take two. */
const inJson = (c: string) => Buffer.byteLength(JSON.stringify(c)) - 2;

/**
 * The entries before `synced`, whole from the latest back while they fit in TAIL_MAX_BYTES. The
 * older ones, of every kind, have TEXT_MAX_BYTES each, as written in JSON too: so all of them
 * together have a bound, whatever is in them.
 */
export function withinTail(entries: readonly TranscriptEntry[]): TranscriptEntry[] {
  let left = TAIL_MAX_BYTES;
  const out: TranscriptEntry[] = [];
  for (const e of [...entries].reverse()) {
    const size = inJson(e.text);
    if (left >= 0) left -= size;
    if (left >= 0 || size <= TEXT_MAX_BYTES) {
      out.push(e);
      continue;
    }
    let text = "";
    let taken = 0;
    for (const c of e.text) {
      taken += inJson(c);
      if (taken > TEXT_MAX_BYTES) break;
      text += c;
    }
    out.push({ ...e, text, truncated: true });
  }
  return out.reverse();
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
  /** Asked for with line breaks (4.14 `line_breaks`). */
  lineBreaks?: boolean;
  pollMs?: number;
  /** How far back from the end to look for the last `tail` entries (lines only). */
  maxBackBytes?: number;
  /**
   * How the file is written: `lines` (the default), or `zstd`, Zstandard frames each holding
   * whole or partial lines (dsh). A zstd record is read from its start for its last entries, a
   * chunk at a time, only its last `tail` entries kept.
   */
  framing?: "lines" | "zstd";
  /** zstd: the most bytes read at a poll; a frame larger than this is not followed. */
  maxZstdRead?: number;
  /** zstd: the most bytes one frame may decode to; a larger frame is skipped. */
  maxFrameOutput?: number;
  /** zstd: the most bytes of a line split across frames; a longer one is dropped. */
  maxLine?: number;
  timers?: {
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (handle: unknown) => void;
  };
}

const CHUNK = 256 * 1024;
/** The most of a zstd record read at a poll: frames past it are read at the next one. */
const MAX_ZSTD_READ = 16 * 1024 * 1024;
/** What one zstd frame may decode to: a frame decoding to more is skipped, never held whole. */
const MAX_FRAME_OUTPUT = 16 * 1024 * 1024;
/** The longest line taken; past it, the line is dropped up to its newline. */
const MAX_LINE = 4 * 1024 * 1024;

/** The most entries one `adapter.transcript` carries; the local process refuses more (4.14). */
export const MAX_ENTRIES_PER_SEND = 500;
/** The most bytes of text one `adapter.transcript` carries, so one request stays bounded. */
export const MAX_SEND_BYTES = 512 * 1024;

/** Entries cut into sends of at most MAX_ENTRIES_PER_SEND entries and MAX_SEND_BYTES of text. */
export function batches(entries: TranscriptEntry[]): TranscriptEntry[][] {
  const out: TranscriptEntry[][] = [];
  let current: TranscriptEntry[] = [];
  let bytes = 0;
  for (const e of entries) {
    const size = Buffer.byteLength(e.text) + Buffer.byteLength(e.tool ?? "");
    if (
      current.length > 0 &&
      (current.length >= MAX_ENTRIES_PER_SEND || bytes + size > MAX_SEND_BYTES)
    ) {
      out.push(current);
      current = [];
      bytes = 0;
    }
    current.push(e);
    bytes += size;
  }
  if (current.length > 0) out.push(current);
  return out;
}

/**
 * Whether `path` is a regular file reached from `base` through real directories only: its real
 * path is `base`'s real path joined with the same relative path, so no directory between the two
 * (nor the file) is a symbolic link (8.2: a guardrail, not a boundary).
 */
export async function plainUnder(base: string, path: string): Promise<boolean> {
  try {
    if (!(await lstat(path)).isFile()) return false;
    return (await realpath(path)) === join(await realpath(base), relative(base, path));
  } catch {
    return false;
  }
}

/** A record found more than once, so which one is meant cannot be told: ended `unreadable`. */
export class AmbiguousRecord extends Error {}

/** Thrown when the record is not the file it was: replaced, or no longer a regular file. */
class Replaced extends Error {
  readonly code = "REPLACED";
}

/**
 * Follows one file: the last `tail` entries, then every entry as lines are added. A line is taken
 * only once it ends in a newline; a line being written is read on a later poll. Stops when closed,
 * when the file goes (`gone`), or when it can no longer be read or shrinks (`unreadable`).
 */
export class TranscriptFollower {
  private offset = 0;
  /** The file followed, as first opened: a different file at the path later is not read. */
  private identity: { dev: number; ino: number } | null = null;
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
    await this.deliver(this.o.lineBreaks === true ? withinTail(entries) : entries, true, null);
    this.schedule();
  }

  private readonly finish = (raw: RawEntry) => finish(raw, this.o.lineBreaks === true);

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

  /**
   * Hands entries on in bounded sends (`synced` on the last). A send refused as not_found means
   * the local process no longer follows this stream: stop quietly. Any other refusal stops it
   * with an `unreadable` end, so the one following is told instead of waiting for ever.
   */
  private async deliver(entries: TranscriptEntry[], synced: boolean, end: null): Promise<void> {
    const parts = batches(entries);
    if (parts.length === 0) parts.push([]);
    for (const [i, part] of parts.entries()) {
      if (this.closed) return;
      try {
        await this.o.send(part, synced && i === parts.length - 1, end);
      } catch (error) {
        if ((error as { code?: unknown })?.code === "not_found") this.close();
        else await this.stop("unreadable");
        return;
      }
    }
  }

  /** The last `tail` entries; sets the offset to the end of the last complete line. */
  private async readTail(): Promise<TranscriptEntry[]> {
    const file = await open(this.o.path, READ_NO_LINK);
    try {
      const info = await file.stat();
      if (!info.isFile()) throw new Replaced("not a regular file");
      this.identity = { dev: info.dev, ino: info.ino };
      if (this.o.framing === "zstd") return await this.readTailZstd(file, info.size);
      const { size } = info;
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
    return lines.flatMap((line) => safeParse(parse, line)).map(this.finish);
  }

  private parse: LineParser | null = null;
  /** zstd: the text after the last newline of what was decoded, ended by a later frame. */
  private rest = "";
  /** A line longer than is taken is being dropped, up to its newline. */
  private dropping = false;

  /**
   * Entries of the complete lines in `text` after `rest`; what follows the last newline kept,
   * up to maxLine: a longer line is dropped (never held whole), up to its newline.
   */
  private linesOf(text: string): TranscriptEntry[] {
    let all = this.rest + text;
    if (this.dropping) {
      const nl = all.indexOf("\n");
      if (nl < 0) {
        this.rest = "";
        return [];
      }
      this.dropping = false;
      all = all.slice(nl + 1);
    }
    const lastNewline = all.lastIndexOf("\n");
    this.rest = lastNewline < 0 ? all : all.slice(lastNewline + 1);
    // A line past maxLine is never held whole: dropped up to its newline, and said.
    let skipped: TranscriptEntry[] = [];
    const maxLine = this.o.maxLine ?? MAX_LINE;
    if (this.rest.length > maxLine) {
      this.rest = "";
      this.dropping = true;
      skipped = [skippedLine(`${maxLine} characters`)];
    }
    if (lastNewline < 0) return skipped;
    if (this.parse === null) this.parse = this.o.parser();
    const parse = this.parse;
    return [
      ...all
        .slice(0, lastNewline)
        .split("\n")
        .flatMap((line) => safeParse(parse, line))
        .map(this.finish),
      ...skipped,
    ];
  }

  /** zstd: the whole record read once, a chunk at a time; only the last `tail` entries kept. */
  private async readTailZstd(file: FileHandle, size: number): Promise<TranscriptEntry[]> {
    this.parse = this.o.parser();
    this.rest = "";
    let kept: TranscriptEntry[] = [];
    let pending = Buffer.alloc(0);
    let at = 0;
    while (at < size) {
      const chunk = Buffer.alloc(Math.min(CHUNK, size - at));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, at);
      if (bytesRead === 0) break;
      at += bytesRead;
      pending = Buffer.concat([pending, chunk.subarray(0, bytesRead)]);
      const ends = completeFrameEnds(pending);
      if (ends.length > 0) {
        kept = [...kept, ...this.decodeFrames(pending, ends)];
        if (kept.length > this.o.tail) kept = kept.slice(-this.o.tail);
        pending = pending.subarray(ends.at(-1) as number);
      }
      // What waits for its frame to end is bounded: a frame larger than a read is not followed,
      // as at a poll.
      if (pending.length >= (this.o.maxZstdRead ?? MAX_ZSTD_READ)) {
        throw new Replaced("a frame larger than a read");
      }
    }
    // A frame still being written is read again once it is complete.
    this.offset = at - pending.length;
    return kept;
  }

  /** zstd: the entries of the frames completed since the offset. */
  private async readFromZstd(file: FileHandle, size: number): Promise<TranscriptEntry[]> {
    const max = this.o.maxZstdRead ?? MAX_ZSTD_READ;
    const length = Math.min(size - this.offset, max);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await file.read(buffer, 0, length, this.offset);
    const data = buffer.subarray(0, bytesRead);
    const ends = completeFrameEnds(data);
    // One frame larger than a read: not followed (no partial frame is ever decoded).
    if (ends.length === 0 && bytesRead === max) throw new Replaced("a frame larger than a read");
    if (ends.length === 0) return [];
    this.offset += ends.at(-1) as number;
    return this.decodeFrames(data, ends);
  }

  /**
   * The entries of complete frames, each decoded on its own to at most maxFrameOutput bytes: a
   * frame that decodes to more is skipped (what it holds is not shown).
   */
  private decodeFrames(data: Buffer, ends: number[]): TranscriptEntry[] {
    const out: TranscriptEntry[] = [];
    let start = 0;
    for (const end of ends) {
      let text: string;
      try {
        text = zstdDecompressSync(data.subarray(start, end), {
          maxOutputLength: this.o.maxFrameOutput ?? MAX_FRAME_OUTPUT,
        }).toString("utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ERR_BUFFER_TOO_LARGE") throw error;
        // The line it may have split is not JSON without it, and is skipped when parsed. Said
        // in the record, so the one following sees that something was left out.
        this.rest = "";
        const max = this.o.maxFrameOutput ?? MAX_FRAME_OUTPUT;
        out.push(
          finish({
            at: null,
            kind: "unknown",
            text: `[a part of the record was skipped: it decodes to more than ${max} bytes]`,
          }),
        );
        start = end;
        continue;
      }
      out.push(...this.linesOf(text));
      start = end;
    }
    return out;
  }

  private same(info: { dev: number; ino: number; isFile(): boolean }): boolean {
    const id = this.identity;
    return info.isFile() && id !== null && info.dev === id.dev && info.ino === id.ino;
  }

  /** Entries of the complete lines added since the offset. */
  private async readFrom(): Promise<TranscriptEntry[]> {
    const file = await open(this.o.path, READ_NO_LINK);
    try {
      // What the path names now is the file first opened: one renamed into its place is not read.
      const info = await file.stat();
      if (!this.same(info)) throw new Replaced("the record was replaced");
      if (info.size < this.offset) throw Object.assign(new Error("shrank"), { code: "SHRANK" });
      if (info.size === this.offset) return [];
      if (this.o.framing === "zstd") return await this.readFromZstd(file, info.size);
      const length = Math.min(info.size - this.offset, MAX_LINE);
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, this.offset);
      const data = buffer.subarray(0, bytesRead);
      const lastNewline = data.lastIndexOf(0x0a);
      if (lastNewline < 0) {
        // One line longer than the read: skip it whole rather than wait for ever, and say so once.
        if (bytesRead < MAX_LINE) return [];
        this.offset += bytesRead;
        if (this.dropping) return [];
        this.dropping = true;
        return [skippedLine(`${MAX_LINE} bytes`)];
      }
      this.offset += lastNewline + 1;
      // The end of a line being skipped is no line of its own.
      const from = this.dropping ? data.indexOf(0x0a) + 1 : 0;
      this.dropping = false;
      if (from > lastNewline) return [];
      if (this.parse === null) this.parse = this.o.parser();
      const parse = this.parse;
      return data
        .subarray(from, lastNewline)
        .toString("utf8")
        .split("\n")
        .flatMap((line) => safeParse(parse, line))
        .map(this.finish);
    } finally {
      await file.close();
    }
  }
}

/** The entry that says a line was left out. */
function skippedLine(limit: string): TranscriptEntry {
  const text = `[a line of the record was skipped: it is longer than ${limit}]`;
  return finish({ at: null, kind: "unknown", text });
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

/** What a `transcript.open` says of how a record is read. */
export interface Asked {
  tid: string;
  tail: unknown;
  line_breaks?: unknown;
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
   * new one. A null path (no instance held, no record) ends at once as `gone`. `asked`: the
   * `transcript.open` it is for.
   */
  async start(
    { tid, tail, line_breaks: lineBreaks }: Asked,
    path: string | null,
    parser: () => LineParser,
    framing: "lines" | "zstd" = "lines",
  ) {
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
      framing,
      lineBreaks: lineBreaks === true,
      ...(this.o.pollMs === undefined ? {} : { pollMs: this.o.pollMs }),
    });
    this.open.get(tid)?.close();
    this.open.set(tid, follower);
    await follower.start();
  }

  /** Ends `tid` at once with `reason` (a record that cannot be told apart, say). */
  async fail(tid: string, reason: TranscriptEnd): Promise<void> {
    this.stop(tid);
    await this.o
      .request("adapter.transcript", { tid, entries: [], end: { reason } })
      .catch(() => {});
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
