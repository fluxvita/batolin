// Loaded into every test process (`node --test --import <this>`), the runner's and each test
// file's. With --test-force-exit a test file's process ends with process.exit once its tests are
// done. On macOS a write to a pipe is asynchronous, so the results not yet written to the runner
// were lost: the runner counted what it had, and passed (the tail of a file, failures included,
// went unseen). Linux writes to a pipe synchronously, so CI did not see it.
//
// - stdout is made blocking, so every result is written before the process ends;
// - and should one still be left unwritten when it ends, the process ends with code 1, so the
//   runner fails the file instead of counting less.

// Nothing of the person's own written, no account of theirs found.
import "./test-guard.ts";
// A batolin process the file's tests left running fails it.
import "./test-left.ts";

type Handle = { setBlocking?: (blocking: boolean) => unknown };

const handle = (process.stdout as unknown as { _handle?: Handle })._handle;
handle?.setBlocking?.(true);

process.on("exit", () => {
  if (process.stdout.writableLength > 0) {
    process.stderr.write(
      `test-stdout: ${process.stdout.writableLength} bytes of results not written when the process ended\n`,
    );
    process.exitCode = 1;
  }
});
