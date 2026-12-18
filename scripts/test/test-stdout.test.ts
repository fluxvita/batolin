// scripts/test-stdout.ts, the preload of every test process: a process that writes a lot to a
// pipe and ends at once with process.exit, as a test file's does under --test-force-exit. Its
// output must arrive whole; and output left unwritten must make the process end with code 1.
// Only macOS writes to a pipe asynchronously: elsewhere nothing is left unwritten to look at.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PRELOAD = fileURLToPath(new URL("../test-stdout.ts", import.meta.url));
const SIZE = 4 * 1024 * 1024;

/** Runs `body` with the preload; what reached the pipe, and the exit code. */
function child(body: string): Promise<{ bytes: number; code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["--import", PRELOAD, "--input-type=module", "-e", body], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let bytes = 0;
    let stderr = "";
    // Read slowly at first, so the pipe fills while the child is still writing.
    p.stdout.pause();
    setTimeout(() => p.stdout.resume(), 200);
    p.stdout.on("data", (d: Buffer) => {
      bytes += d.length;
    });
    p.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    p.on("error", reject);
    p.on("close", (code) => resolve({ bytes, code, stderr }));
  });
}

const WRITE_AND_EXIT = `process.stdout.write(Buffer.alloc(${SIZE}, 120)); process.exit(0);`;

// Fails if the preload does not make stdout blocking: what was written before process.exit is
// cut short (on macOS).
test("written to a pipe, then process.exit: all of it arrives", async () => {
  const r = await child(WRITE_AND_EXIT);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.bytes, SIZE);
});

// Fails if output left unwritten at the end does not end the process with code 1 (the test
// runner would count less, and pass).
test("left unwritten at the end: code 1, said on stderr", {
  skip: process.platform !== "darwin" && "a pipe is written synchronously here",
}, async () => {
  const r = await child(`process.stdout._handle.setBlocking(false); ${WRITE_AND_EXIT}`);
  assert.ok(r.bytes < SIZE, `all ${r.bytes} bytes arrived: nothing was left to see`);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /bytes of results not written when the process ended/);
});
