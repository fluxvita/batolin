// A short hold shared by processes (held.ts), and allowed.json changed under it (4.13 "放行 batolin 的
// 命令"): each other one a process of its own. Each test says what makes it fail.

import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { readAllowed, recordAllowed, recordAllowedSoon } from "../src/allowed-record.ts";
import { whileHeld } from "../src/held.ts";

const url = (path: string) => new URL(`../src/${path}`, import.meta.url).href;

function data(t: TestContext): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-held-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

/** Another process that runs `code`. */
function other(t: TestContext, code: string): ChildProcess {
  const args = ["--input-type=module", "-e", code];
  const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  return child;
}

// Fails if an entry of one process is lost to the other's: what nobody has on record is never taken
// out of a person's settings again.
test("two processes recording at once: nothing lost", async (t) => {
  const home = data(t);
  const write = (who: string) =>
    other(
      t,
      `import { recordAllowed } from ${JSON.stringify(url("allowed-record.ts"))};
       for (let i = 0; i < 40; i++) recordAllowed(${JSON.stringify(home)}, "/${who}/" + i, true);`,
    );
  const ends = await Promise.all(["a", "b", "c"].map((w) => once(write(w), "exit")));
  assert.deepEqual(
    ends.map(([code]) => code),
    [0, 0, 0],
  );
  const now = readAllowed(home);
  assert.equal("dirs" in now && now.dirs.size, 120);
});

// Fails if it is not waited for, if what could not be recorded passes for recorded, or if one that was
// killed holds the others up.
test("held by another: waited for, then refused; gone with its process", async (t) => {
  const home = data(t);
  const holder = other(
    t,
    `import { whileHeld } from ${JSON.stringify(url("held.ts"))};
     whileHeld(${JSON.stringify(home)}, "allowed.lock", () => {
       console.log("held");
       Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
     });`,
  );
  assert.ok(holder.stdout !== null);
  await once(holder.stdout, "data");
  assert.throws(() => whileHeld(home, "allowed.lock", () => {}, 200), /held by another process/);
  assert.throws(() => recordAllowed(home, "/a", true), /held by another process/);
  assert.deepEqual(readAllowed(home), { dirs: new Set() });
  holder.kill("SIGKILL");
  await once(holder, "exit");
  recordAllowed(home, "/a", true);
  assert.deepEqual(readAllowed(home), { dirs: new Set(["/a"]) });
});

// Fails if this process does nothing else while it waits (the local process has every session's messages
// to carry), or gives up though it comes free in time.
test("waited for without standing still", async (t) => {
  const home = data(t);
  const holder = other(
    t,
    `import { whileHeld } from ${JSON.stringify(url("held.ts"))};
     whileHeld(${JSON.stringify(home)}, "allowed.lock", () => {
       console.log("held");
       Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700);
     });`,
  );
  assert.ok(holder.stdout !== null);
  await once(holder.stdout, "data");
  let last = performance.now();
  let longest = 0;
  let ticks = 0;
  const timer = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
    ticks++;
  }, 10);
  await recordAllowedSoon(home, "/a", true);
  clearInterval(timer);
  assert.deepEqual(readAllowed(home), { dirs: new Set(["/a"]) });
  assert.ok(ticks >= 5, `it went on meanwhile: ${ticks} times`);
  assert.ok(longest < 400, `never still for long: ${Math.round(longest)} ms`);
});

// Fails if a link put in its place is followed, and a file elsewhere opened.
test("not through a link", (t) => {
  const home = data(t);
  symlinkSync(join(home, "elsewhere"), join(home, "allowed.lock"));
  assert.throws(() => recordAllowed(home, "/a", true));
});
