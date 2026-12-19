// Where the complete Zstandard frames of a growing file end (RFC 8878 §3.1), so a record dsh
// appends to (`session.v4.jsonl.zstd`, one frame per write) can be followed frame by frame: only
// frames written in full are decoded; one still being written is left for a later read.
//
// Only the frame and block headers are read, never the compressed data: a frame is its header,
// then blocks each with a 3-byte header giving its size, the last one flagged, then a 4-byte
// checksum when the header says so. Skippable frames (magic 0x184D2A5?) carry their own size.

const MAGIC = 0xfd2fb528;
const SKIPPABLE_MASK = 0xfffffff0;
const SKIPPABLE = 0x184d2a50;

/** The data is not Zstandard frames: the record cannot be read. */
export class NotZstd extends Error {}

/**
 * The length of the leading complete frames of `data` (0 when the first is not complete yet).
 * Throws NotZstd when a frame does not begin with a frame magic number, or its header is invalid.
 */
export function completeFramesLength(data: Uint8Array): number {
  let at = 0;
  for (;;) {
    const end = frameEnd(data, at);
    if (end === null) return at;
    at = end;
    if (at === data.length) return at;
  }
}

/** Where each leading complete frame of `data` ends, in order (none when the first is not). */
export function completeFrameEnds(data: Uint8Array): number[] {
  const ends: number[] = [];
  let at = 0;
  for (;;) {
    const end = frameEnd(data, at);
    if (end === null) return ends;
    ends.push(end);
    at = end;
    if (at === data.length) return ends;
  }
}

/** Where the frame starting at `at` ends, or null when it is not all there yet. */
function frameEnd(data: Uint8Array, at: number): number | null {
  if (data.length - at < 4) return null;
  const magic = readU32(data, at);
  if ((magic & SKIPPABLE_MASK) >>> 0 === SKIPPABLE) {
    if (data.length - at < 8) return null;
    const end = at + 8 + readU32(data, at + 4);
    return end <= data.length ? end : null;
  }
  if (magic !== MAGIC) throw new NotZstd(`no frame magic number at byte ${at}`);
  if (data.length - at < 5) return null;
  const fhd = data[at + 4] as number;
  const fcsFlag = fhd >> 6;
  const singleSegment = (fhd >> 5) & 1;
  if ((fhd >> 3) & 1) throw new NotZstd(`reserved bit set in the frame header at byte ${at}`);
  const checksum = (fhd >> 2) & 1;
  const dictIdFlag = fhd & 3;
  const fcsSize = fcsFlag === 0 ? singleSegment : ([1, 2, 4, 8][fcsFlag] ?? 0);
  const headerSize = 1 + (singleSegment ? 0 : 1) + ([0, 1, 2, 4][dictIdFlag] ?? 0) + fcsSize;
  let p = at + 4 + headerSize;
  for (;;) {
    if (data.length - p < 3) return null;
    const header =
      (data[p] as number) | ((data[p + 1] as number) << 8) | ((data[p + 2] as number) << 16);
    const last = header & 1;
    const type = (header >> 1) & 3;
    const size = header >>> 3;
    if (type === 3) throw new NotZstd(`reserved block type at byte ${p}`);
    // An RLE block holds one byte, repeated `size` times.
    p += 3 + (type === 1 ? 1 : size);
    if (last) break;
  }
  p += checksum ? 4 : 0;
  return p <= data.length ? p : null;
}

function readU32(data: Uint8Array, at: number): number {
  return (
    ((data[at] as number) |
      ((data[at + 1] as number) << 8) |
      ((data[at + 2] as number) << 16) |
      ((data[at + 3] as number) << 24)) >>>
    0
  );
}
