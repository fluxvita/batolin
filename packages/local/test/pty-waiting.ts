// A wait of the command line (cli/waiting.ts) on a real pseudo-terminal (pty.ts), as a command has
// it: how it ends is the first argument.

import { waiting } from "../src/cli/waiting.ts";

const stop = new AbortController();
process.on("SIGINT", () => stop.abort(new Error("interrupted")));
const ctx = {
  ...{ env: process.env, stdout: process.stdout, stderr: process.stderr, json: false },
  ...{ signal: stop.signal, inHostSession: async () => false },
};
const how = process.argv[2];
try {
  await waiting(
    ctx,
    "Looking for hubs on this network",
    () =>
      new Promise<void>((done, failed) => {
        stop.signal.addEventListener("abort", () => failed(stop.signal.reason));
        if (how === "exits") setTimeout(() => process.exit(3), 600);
        if (how === "fails") setTimeout(() => failed(new Error("no network")), 600);
        if (how === "done") setTimeout(done, 600);
        if (how === "waits") setTimeout(done, 20_000);
      }),
    { done: () => ({ state: "done", text: "Found one hub" }) },
  );
  process.stdout.write("after\n");
} catch (err) {
  process.stdout.write(`${(err as Error).message}\n`);
  process.exitCode = 1;
}
