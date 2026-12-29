import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { hookEntryPath, hookEntryScript } from "../../src/hook-entry.ts";
import { processAlive } from "../../src/local/lock.ts";
import { VERSION } from "../../src/version.ts";
import { pidsWithEnv } from "../helpers.ts";
import { type Device, type Devices, devices, ENTRY } from "./devices.ts";
import { E2E_ROOT_ENV } from "./root.ts";

// `batolin ui --app` (4.13 "桌面应用", decision 0060), as the desktop app runs it: from the data
// directory's fixed entry, by a program that stands in for the app and is killed as one that crashes.

/**
 * The app: runs the entry it is given, says its pid, and passes on what that writes. With a FIFO,
 * another child of its own has the other end of what `batolin ui` reads: the app gone, it stays open.
 */
const APP = `
import { spawn } from "node:child_process";
import { constants, openSync } from "node:fs";
const [entry, fifo] = process.argv.slice(2);
let input = "pipe";
if (fifo !== undefined) {
  input = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
  const other = openSync(fifo, "w");
  const holds = spawn("/bin/sleep", ["60"], { stdio: ["ignore", "ignore", "ignore", other], env: {} });
  console.log(JSON.stringify({ holds: holds.pid }));
}
const ui = spawn(entry, ["ui", "--app"], { stdio: [input, "pipe", "inherit"] });
console.log(JSON.stringify({ pid: ui.pid }));
ui.stdout.on("data", (d) => process.stdout.write(d));
ui.on("exit", (code) => console.log(JSON.stringify({ code })));
process.stdin.on("end", () => ui.stdin?.end()).resume();
`;

interface Said {
  pid?: number;
  holds?: number;
  code?: number | null;
  url?: string;
  version?: string;
  contract?: number;
}

/** The entry batolin's local process writes, for this device: what the app runs. */
function entryOf(box: Device): string {
  const file = hookEntryPath(box.home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, hookEntryScript(box.home, { node: process.execPath, main: ENTRY }));
  chmodSync(file, 0o700);
  return file;
}

/** The app started on `box`, and what it and `batolin ui` have said so far. */
function app(t: TestContext, all: Devices, box: Device, fifo?: string) {
  const file = join(box.userHome, "app.mjs");
  writeFileSync(file, APP);
  const args = [file, entryOf(box), ...(fifo === undefined ? [] : [fifo])];
  const child = spawn(process.execPath, args, { env: box.environment(), stdio: "pipe" });
  box.started(child);
  let out = "";
  let err = "";
  child.stdout.on("data", (d: Buffer) => {
    out += d.toString();
  });
  child.stderr.on("data", (d: Buffer) => {
    err += d.toString();
  });
  const said = <K extends keyof Said>(key: K) =>
    all.wait(`the app has said ${key}`, async () => {
      const lines = out.split("\n").slice(0, -1);
      const its = lines.map((l) => JSON.parse(l) as Said).find((x) => key in x);
      return (its as (Said & Required<Pick<Said, K>>) | undefined) ?? null;
    });
  t.after(async () => {
    for (const { holds } of out
      .split("\n")
      .flatMap((l) => (l === "" ? [] : [JSON.parse(l) as Said])))
      if (holds !== undefined && processAlive(holds)) process.kill(holds, "SIGKILL");
  });
  return { child, said, out: () => out, err: () => err };
}

const gone = (all: Devices, pid: number, ms: number) =>
  all.wait("batolin ui is gone", async () => (processAlive(pid) ? null : true), ms);

const dies = async (child: ChildProcess) => {
  const ended = once(child, "exit");
  child.kill("SIGKILL");
  await ended;
};

/** All that is written in the data directory. */
const written = (dir: string): string =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), "latin1"))
    .join("\n");

describe("batolin ui --app", () => {
  // Fails if the app is not given a line it can open the page with, or one that opens another
  // computer's; if the token is in a command line or a file; or if `batolin ui`, its standard input
  // ended, goes on or leaves anything but the local process.
  it("one line, the token in it alone; over when its input ends", async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const a = app(t, all, box);
    const { pid } = await a.said("pid");
    const line = await a.said("url");
    assert.deepEqual(Object.keys(line), ["url", "version", "contract"]);
    assert.deepEqual([line.version, line.contract], [VERSION, 1]);
    const url = new URL(line.url);
    assert.deepEqual([url.protocol, url.hostname], ["http:", "127.0.0.1"]);
    const token = url.hash.replace(/^#token=/, "");
    assert.match(token, /^[\w-]{20,}$/);
    const commands = execFileSync("/bin/ps", ["-A", "-o", "args="], { encoding: "utf8" });
    assert.ok(commands.includes("ui --app"), "it is among them");
    assert.ok(!commands.includes(token), "in no command line");
    assert.ok(!written(box.home).includes(token), "in no file");
    assert.equal(existsSync(join(box.home, "ui")), false, "nor any made for a browser");
    const open = () =>
      fetch(new URL("session", url), {
        method: "POST",
        headers: { origin: url.origin },
        body: JSON.stringify({ token }),
      });
    assert.equal((await open()).status, 200, "it opens the page");
    assert.ok(!written(box.home).includes(token));

    a.child.stdin?.end();
    assert.equal((await a.said("code")).code, 0);
    assert.equal(processAlive(pid), false);
    await assert.rejects(open(), "nobody listens there");
    assert.equal(a.err(), "");
    all.done();
  });

  // Fails if `batolin ui` outlives an app that crashed, when nothing tells it but its input.
  it("the app killed: over", async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const a = app(t, all, box);
    const { pid } = await a.said("pid");
    await a.said("url");
    await dies(a.child);
    await gone(all, pid, 10_000);
    all.done();
  });

  // Fails if it outlives the app where its input does not end, another of the app's children having
  // the other end: only that its parent is another says so. Or if that input keeps it running.
  it("the app killed, its other child holding the input open: over all the same", async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const fifo = join(box.userHome, "input");
    execFileSync("/usr/bin/mkfifo", [fifo]);
    const a = app(t, all, box, fifo);
    const { holds } = await a.said("holds");
    const { pid } = await a.said("pid");
    await a.said("url");
    await dies(a.child);
    await gone(all, pid, 15_000);
    assert.equal(processAlive(holds), true, "the input was open still");
    all.done();
  });

  // Fails if an app gone while the local process is started for it leaves `batolin ui` behind, or
  // anything but that local process, or is given the address after all.
  it("the app gone before it is ready: over, and nothing written", async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const ui = spawn(entryOf(box), ["ui", "--app"], { env: box.environment(), stdio: "pipe" });
    box.started(ui);
    let out = "";
    ui.stdout.on("data", (d: Buffer) => {
      out += d.toString();
    });
    ui.stdin.end();
    const [code] = await once(ui, "exit");
    assert.deepEqual([code, out], [0, ""]);
    // The local process it had begun, if it had, is no part of it, and goes on starting. Nothing else
    // is left; and no command is run meanwhile, which could begin a second one, that gives way.
    const left = pidsWithEnv(E2E_ROOT_ENV, all.root);
    assert.ok(left.length <= 1, `left: ${left.join(", ")}`);
    const lock = join(box.home, "local.pid");
    for (const pid of left) {
      await all.wait("what is left is the local process", async () =>
        existsSync(lock) && Number.parseInt(readFileSync(lock, "utf8"), 10) === pid ? true : null,
      );
    }
    all.done();
  });

  // Fails if the address can come into a file, or it runs on with an input that never ends: with
  // either stream not a pipe, or with an option that would fix its port or print the address for a
  // person, nothing is to be started.
  it("anything but pipes, or another option: a usage error, nothing started", async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const entry = entryOf(box);
    const file = join(box.userHome, "file");
    writeFileSync(file, "");
    const run = async (stdio: ("pipe" | "ignore" | number)[], args: string[] = []) => {
      const ui = spawn(entry, ["ui", "--app", ...args], {
        ...{ env: box.environment(), stdio: [...stdio, "pipe"] },
      });
      box.started(ui);
      let err = "";
      ui.stderr?.on("data", (d: Buffer) => {
        err += d.toString();
      });
      const [code] = await once(ui, "exit");
      return { code, err };
    };
    for (const [stdin, stdout] of [
      ["pipe", "file"],
      ["file", "pipe"],
      ["pipe", "ignore"],
      ["ignore", "pipe"],
    ] as const) {
      const fd = openSync(file, "r+");
      const as = (s: "pipe" | "file" | "ignore") => (s === "file" ? fd : s);
      const r = await run([as(stdin), as(stdout)]);
      closeSync(fd);
      assert.equal(r.code, 2, `${stdin}, ${stdout}: ${r.err}`);
      assert.match(r.err, /--app is run by batolin's desktop app/);
    }
    for (const args of [["--no-open"], ["--port", "8080"]]) {
      const r = await run(["pipe", "pipe"], args);
      assert.equal(r.code, 2, r.err);
      assert.match(r.err, /--app takes neither --port nor --no-open/);
    }
    assert.equal(readFileSync(file, "utf8"), "");
    assert.equal(existsSync(join(box.home, "local.pid")), false, "no local process either");
    all.done();
  });

  // Fails if a session that runs it, or the app's own program, is given an operator's page.
  it("from a session: refused", async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const ui = spawn(entryOf(box), ["ui", "--app"], {
      ...{ env: { ...box.environment(), CLAUDE_CODE_SESSION_ID: "s" }, stdio: "pipe" },
    });
    box.started(ui);
    let out = "";
    let err = "";
    ui.stdout.on("data", (d: Buffer) => {
      out += d.toString();
    });
    ui.stderr.on("data", (d: Buffer) => {
      err += d.toString();
    });
    const [code] = await once(ui, "exit");
    assert.deepEqual([code, out], [1, ""], err);
    assert.match(err, /batolin ui is for operators|not_allowed|session/);
    all.done();
  });
});
