import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { execNoInherit } from "../src/adapters/claude-code/exec.ts";
import { execCommand, execRaw } from "../src/adapters/claude-code/host.ts";

// Host commands as the adapter runs them (exec.ts): execFile's results, and never the builtin
// adapter's connection on fd 3 (4.13).

const run = (file: string, args: string[], timeout?: number, maxBuffer?: number) =>
  new Promise<{
    error: (Error & { code?: unknown; killed?: boolean }) | null;
    out: string;
    err: string;
  }>((resolve) =>
    execNoInherit(
      file,
      args,
      {
        ...(timeout === undefined ? {} : { timeout }),
        ...(maxBuffer === undefined ? {} : { maxBuffer }),
      },
      (error, out, err) => resolve({ error, out, err }),
    ),
  );

// Fails if the results differ from execFile's in a way the host code relies on: output, the
// exit code of a failure, a command that does not start, a timeout, too much output.
test("execNoInherit: execFile's results", async () => {
  const ok = await run("/bin/sh", ["-c", "printf out; printf err >&2"]);
  assert.deepEqual([ok.error, ok.out, ok.err], [null, "out", "err"]);
  const failed = await run("/bin/sh", ["-c", "printf why >&2; exit 3"]);
  assert.equal(failed.error?.code, 3);
  assert.equal(failed.err, "why");
  const missing = await run("/nonexistent/claude", []);
  assert.equal(missing.error?.code, "ENOENT");
  const slow = await run("/bin/sh", ["-c", "sleep 5"], 200);
  assert.equal(slow.error?.killed, true);
  const big = await run("/bin/sh", ["-c", "head -c 5000 /dev/zero"], undefined, 1000);
  assert.equal(big.error?.code, "ERR_CHILD_PROCESS_STDIO_MAXBUFFER");
  // As the host code sees them.
  assert.equal(
    await execCommand({ exe: "/bin/sh", args: ["-c", "printf a"], cwd: "/", env: {} }, 5000),
    "a",
  );
  assert.deepEqual(
    await execRaw({ exe: "/bin/sh", args: ["-c", "printf x; exit 2"], cwd: "/", env: {} }, 5000),
    { exit: 2, stdout: "x", stderr: "", error: "Command failed: /bin/sh -c printf x; exit 2" },
  );
});

const EXEC = fileURLToPath(new URL("../src/adapters/claude-code/exec.ts", import.meta.url));

// Fails if a host command run by a process holding a unix socket on fd 3 (the builtin adapter's
// inherited connection) does not get /dev/null there instead (whether or not the platform would
// hand fd 3 on by itself). Linux only: there libuv starts children with fork and
// dup2, which hands fd 3 on; macOS's posix_spawn does not. The script first checks fd 3 is a
// socket in the process that runs the command, and reports what plain execFile hands on too.
test("a host command does not inherit the connection on fd 3", {
  skip: process.platform !== "linux",
}, async () => {
  const script = `
    const { readlinkSync } = require("node:fs");
    const { execFile } = require("node:child_process");
    import(${JSON.stringify(EXEC)}).then(({ execNoInherit }) => {
      const own = readlinkSync("/proc/self/fd/3");
      const probe = ["-c", "readlink /proc/self/fd/3 || echo none"];
      execFile("/bin/sh", probe, (e1, plain) => {
        execNoInherit("/bin/sh", probe, {}, (e2, ours) => {
          console.log(JSON.stringify({ own, plain: plain.trim(), ours: ours.trim() }));
        });
      });
    });`;
  const child = spawn(process.execPath, ["-e", script], {
    stdio: ["ignore", "pipe", "inherit", "pipe"],
  });
  let out = "";
  child.stdout?.on("data", (d) => {
    out += String(d);
  });
  await new Promise((r) => child.once("exit", r));
  const r = JSON.parse(out) as { own: string; plain: string; ours: string };
  console.log(`fd 3: in the adapter ${r.own}; plain execFile ${r.plain}; execNoInherit ${r.ours}`);
  assert.match(r.own, /^socket:/, "the setup: fd 3 is a socket where the command is run");
  // Bound to /dev/null whether or not this platform would hand fd 3 on by itself.
  assert.equal(r.ours, "/dev/null");
});
