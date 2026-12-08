// Standard output closed under the command line (`batolin log | head`): the command stops and
// ends quietly with exit 0 on EPIPE, never with a stack trace, short commands and long ones
// (--follow) alike; another write error ends a running command with exit 1 and one line.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { type Command, EXIT } from "../src/cli/command.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { AbortedError } from "../src/client.ts";
import { localParts } from "../src/local/process.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";

assertNotRoot();

const CLI = fileURLToPath(new URL("../src/cli/main.ts", import.meta.url));

/** A standard output whose reader is gone: every write fails with `code`. */
function gone(code = "EPIPE"): Writable & { writes: number } {
  const w = new Writable({
    write(_chunk, _encoding, callback) {
      w.writes++;
      callback(Object.assign(new Error(`write ${code}`), { code, errno: -32, syscall: "write" }));
    },
  }) as Writable & { writes: number };
  w.writes = 0;
  return w;
}

async function run(argv: string[], env: NodeJS.ProcessEnv, stdout: Writable) {
  const stderr = new PassThrough();
  const err: string[] = [];
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(argv, { env, stdin: Readable.from([]), stdout, stderr }, COMMANDS);
  // Late errors of the writes made: they must not be thrown either.
  await new Promise((r) => setTimeout(r, 50));
  return { code, stderr: err.join("") };
}

/** A local process with one seat, wired as it runs; env reaches only it. */
async function serve(t: TestContext) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const env: NodeJS.ProcessEnv = { BATOLIN_HOME: sb.home };
  const reg = new PassThrough();
  assert.equal(
    await main(
      ["seat", "register", "dev"],
      { env, stdin: Readable.from([]), stdout: reg, stderr: new PassThrough() },
      COMMANDS,
    ),
    0,
  );
  return { sb, env };
}

describe("standard output closed", () => {
  // Fails if a short command's write to a closed output is thrown (it would end the process
  // with a stack trace) or changes its exit code.
  it("help: exit 0, nothing on standard error", async () => {
    const out = gone();
    const r = await run(["help"], {}, out);
    assert.equal(r.code, EXIT.ok);
    assert.equal(r.stderr, "");
    assert.ok(out.writes >= 1);
  });

  // Fails if status --follow goes on (or hangs) once its output is closed, says it was
  // interrupted, or ends with anything but 0.
  it("status --follow: stops at once, exit 0, quietly", async (t) => {
    const s = await serve(t);
    const r = await run(["status", "--follow"], s.env, gone());
    assert.equal(r.code, EXIT.ok);
    assert.equal(r.stderr, "");
  });

  // Fails if log --follow does not stop when the first event it writes finds its output closed.
  it("log --follow: stops at its first write, exit 0, quietly", async (t) => {
    const s = await serve(t);
    const out = gone();
    const running = run(["log", "--follow"], s.env, out);
    // A run log event: config.json written, then read by a request (adopted).
    await new Promise((r) => setTimeout(r, 200));
    writeFileSync(join(s.sb.home, "config.json"), JSON.stringify({ version: 1 }), {
      mode: 0o600,
    });
    await main(["local", "status"], {
      env: s.env,
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    const r = await running;
    assert.equal(r.code, EXIT.ok);
    assert.equal(r.stderr, "");
    assert.equal(out.writes, 1, "nothing written after the first failure");
  });

  // Fails if a write error other than EPIPE (a full disk) stopping a running command is taken
  // for a reader gone (exit 0) or reported with more than one line.
  it("another write error: exit 1, one line", async (t) => {
    const s = await serve(t);
    const r = await run(["status", "--follow"], s.env, gone("ENOSPC"));
    assert.equal(r.code, EXIT.error);
    assert.equal(r.stderr, "batolin: cannot write the output: write ENOSPC\n");
  });

  // Fails if a command that ends on its own after its output closed loses its exit code (a wait
  // that timed out says 3 whatever became of its output), or one stopped by the closed output
  // through its signal (an AbortedError) is reported as interrupted.
  it("the command's own code kept; stopped through its signal, 0", async () => {
    const ownCode: Command = {
      name: "own",
      summary: "",
      usage: "",
      async run(ctx) {
        ctx.stdout.write("x\n");
        await new Promise((r) => setTimeout(r, 20));
        return EXIT.timeout;
      },
    };
    const aborted: Command = {
      name: "aborted",
      summary: "",
      usage: "",
      async run(ctx) {
        ctx.stdout.write("x\n");
        await new Promise((_r, reject) => {
          ctx.signal.addEventListener("abort", () =>
            reject(new AbortedError("the request", ctx.signal.reason)),
          );
        });
        return EXIT.ok;
      },
    };
    const io = () => ({
      env: {},
      stdin: Readable.from([]),
      stdout: gone(),
      stderr: new PassThrough(),
    });
    assert.equal(await main(["own"], io(), [ownCode]), EXIT.timeout);
    const err: string[] = [];
    const quiet = io();
    quiet.stderr.on("data", (d: Buffer) => err.push(d.toString()));
    assert.equal(await main(["aborted"], quiet, [aborted]), EXIT.ok);
    assert.equal(err.join(""), "", "not reported as interrupted");
  });

  // Fails if a write to a closed standard error (`batolin … 2>&1 | head`) is thrown.
  it("standard error closed too: the usage error's exit code, nothing thrown", async () => {
    const code = await main(
      ["no-such-command"],
      { env: {}, stdin: Readable.from([]), stdout: gone(), stderr: gone() },
      COMMANDS,
    );
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(code, EXIT.usage);
  });

  // Fails if a quiet command (the hook, whose exit code must stay 0, 4.11) gets another exit
  // code, or anything on standard error, when its output fails, the hook itself included.
  it("a quiet command: still 0", async () => {
    const quiet: Command = {
      name: "quiet",
      summary: "",
      usage: "",
      quiet: true,
      async run(ctx) {
        ctx.stdout.write("context\n");
        await new Promise((r) => setTimeout(r, 20));
        return EXIT.ok;
      },
    };
    const err: string[] = [];
    const stderr = new PassThrough();
    stderr.on("data", (d: Buffer) => err.push(d.toString()));
    const io = { env: {}, stdin: Readable.from([]), stdout: gone("ENOSPC"), stderr };
    assert.equal(await main(["quiet"], io, [quiet]), EXIT.ok);
    assert.equal(err.join(""), "");
    const hook = await run(
      ["hook", "claude-code", "SessionStart"],
      { BATOLIN_HOME: "/nonexistent" },
      gone("ENOSPC"),
    );
    assert.equal(hook.code, EXIT.ok);
  });
});

/** The command line as a program, its standard output a pipe closed before it writes. */
function program(args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, [CLI, ...args], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.destroy();
  let stderr = "";
  child.stderr.on("data", (d: Buffer) => {
    stderr += d.toString();
  });
  return new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`batolin ${args.join(" ")} did not end: ${stderr}`));
    }, 20_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stderr });
    });
  });
}

describe("as a program, through a real pipe", () => {
  // Fails if the program prints a stack trace or ends with an error when its reader is gone.
  it("help", async () => {
    const r = await program(["help"], { PATH: process.env["PATH"] ?? "" });
    assert.equal(r.stderr, "");
    assert.equal(r.code, 0);
  });

  // Fails if status --follow keeps running, or ends with a stack trace, once its reader is gone.
  it("status --follow", async (t) => {
    const s = await serve(t);
    const r = await program(["status", "--follow"], { ...s.env, PATH: process.env["PATH"] ?? "" });
    assert.equal(r.stderr, "");
    assert.equal(r.code, 0);
  });
});
