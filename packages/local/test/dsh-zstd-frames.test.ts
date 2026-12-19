// The Zstandard frame splitter (adapters/dsh/zstd-frames.ts) against frames Node's own zlib makes:
// cut at every byte, it gives exactly the complete frames before the cut.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { completeFramesLength, NotZstd } from "../src/adapters/dsh/zstd-frames.ts";

const frame = (data: Buffer, checksum = false) =>
  zstdCompressSync(data, {
    params: { [constants.ZSTD_c_checksumFlag]: checksum ? 1 : 0 },
  });

/** A skippable frame (magic 0x184D2A50, then its size): it carries no data. */
function skippable(n: number): Buffer {
  const b = Buffer.alloc(8 + n);
  b.writeUInt32LE(0x184d2a50, 0);
  b.writeUInt32LE(n, 4);
  return b;
}

test("cut at every byte, exactly the complete frames before the cut", () => {
  const frames = [
    frame(Buffer.from('{"type":"user/message"}\n')),
    frame(Buffer.alloc(3000, 0x61), true), // RLE-friendly, with a checksum
    skippable(5),
    frame(Buffer.from('{"type":"assistant/message"}\n'.repeat(20))),
  ];
  const all = Buffer.concat(frames);
  const ends: number[] = [];
  let at = 0;
  for (const f of frames) {
    at += f.length;
    ends.push(at);
  }
  for (let cut = 0; cut <= all.length; cut++) {
    const expected = Math.max(0, ...ends.filter((e) => e <= cut));
    assert.equal(completeFramesLength(all.subarray(0, cut)), expected, `cut at ${cut}`);
  }
  // And what it gives decodes.
  assert.ok(zstdDecompressSync(all.subarray(0, completeFramesLength(all))).length > 0);
});

test("a frame of several blocks, incompressible data (raw blocks)", () => {
  const big = frame(randomBytes(300 * 1024));
  const two = Buffer.concat([big, frame(Buffer.from("x\n"))]);
  assert.equal(completeFramesLength(two), two.length);
  assert.equal(completeFramesLength(two.subarray(0, big.length - 1)), 0);
  assert.equal(completeFramesLength(two.subarray(0, big.length + 3)), big.length);
});

test("data that is not Zstandard is refused", () => {
  assert.throws(() => completeFramesLength(Buffer.from('{"type":"x"}\n')), NotZstd);
  const good = frame(Buffer.from("a\n"));
  assert.throws(
    () => completeFramesLength(Buffer.concat([good, Buffer.from("garbage!")])),
    NotZstd,
  );
  assert.equal(completeFramesLength(Buffer.alloc(0)), 0);
});

/** A frame of one RLE block: `n` copies of `byte` (single segment, a 1-byte content size). */
function rleFrame(byte: number, n: number): Buffer {
  const b = Buffer.alloc(4 + 1 + 1 + 3 + 1);
  b.writeUInt32LE(0xfd2fb528, 0);
  b[4] = 0x20; // single segment, a 1-byte frame content size, no checksum, no dictionary
  b[5] = n;
  const header = 1 | (1 << 1) | (n << 3); // last block, RLE, size n
  b[6] = header & 0xff;
  b[7] = (header >> 8) & 0xff;
  b[8] = (header >> 16) & 0xff;
  b[9] = byte;
  return b;
}

test("an RLE block counts one byte of data, not its size", () => {
  const rle = rleFrame(0x61, 200);
  assert.equal(zstdDecompressSync(rle).toString(), "a".repeat(200), "a frame zlib reads");
  const two = Buffer.concat([rle, frame(Buffer.from("b\n"))]);
  assert.equal(completeFramesLength(two), two.length);
  assert.equal(completeFramesLength(two.subarray(0, rle.length)), rle.length);
});
