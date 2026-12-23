// scripts/test-guard.ts: what a test may not reach of the person's own. Only ever tried on a
// stand-in: a temporary directory the guard is told to take for one of theirs.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";

const PRELOAD = fileURLToPath(new URL("../test-stdout.ts", import.meta.url));

/** A stand-in account with its settings, a directory of the test's own, and a process beside. */
function place(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-guard-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const theirs = join(dir, "theirs");
  const mine = join(dir, "mine");
  mkdirSync(join(theirs, ".claude-accounts"), { recursive: true });
  mkdirSync(mine);
  const settings = join(theirs, ".claude-accounts", "settings.json");
  writeFileSync(settings, "{}");
  symlinkSync(join(theirs, ".claude-accounts"), join(mine, "link"));
  /** Runs `body` as a test process of its own, the first one of its run. */
  const run = (body: string) => {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env["PATH"],
      TMPDIR: process.env["TMPDIR"],
      BL_TEST_GUARD_HOME: theirs,
      // Not this process's: a run of its own notes its own.
      BL_TEST_GUARD_LOG: undefined,
      BL_TEST_GUARD_ROOT: undefined,
      SETTINGS: settings,
      MINE: mine,
    };
    const head =
      'import fs from "node:fs"; import { spawnSync, execFile } from "node:child_process"; const { SETTINGS, MINE } = process.env;';
    // Without the NODE_OPTIONS this process gives its children: as the first one of a run is started.
    return spawnSync(
      "/bin/sh",
      [
        "-c",
        'unset NODE_OPTIONS; exec "$0" "$@"',
        process.execPath,
        ...["--import", PRELOAD, "--input-type=module", "-e", `${head}\n${body}`],
      ],
      { encoding: "utf8", env },
    );
  };
  const untouched = () => {
    assert.equal(readFileSync(settings, "utf8"), "{}");
    assert.deepEqual(readdirSync(join(theirs, ".claude-accounts")), ["settings.json"]);
  };
  return { theirs, mine, settings, run, untouched };
}

// Fails if a way of writing reaches a file of the person's, through a link too; is refused
// without failing the run although the code took the error; or does not say what it was.
test("a write outside the temporary directory: refused, and the run fails", (t) => {
  const p = place(t);
  for (const write of [
    'fs.writeFileSync(SETTINGS, "x")',
    'fs.appendFileSync(SETTINGS, "x")',
    'fs.writeFileSync(MINE + "/link/new.json", "x")',
    "fs.closeSync(fs.openSync(SETTINGS, fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW))",
    'fs.writeFileSync(MINE + "/a", "x"); fs.renameSync(MINE + "/a", SETTINGS)',
    'fs.writeFileSync(MINE + "/a", "x"); fs.copyFileSync(MINE + "/a", SETTINGS)',
    "fs.renameSync(SETTINGS, MINE + '/taken')",
    "fs.unlinkSync(SETTINGS)",
    "fs.rmSync(SETTINGS)",
    'fs.mkdirSync(MINE + "/link/skills")',
    'fs.symlinkSync("/x", MINE + "/link/s")',
    'fs.linkSync(SETTINGS, MINE + "/same"); fs.writeFileSync(MINE + "/same", "x")',
    'fs.symlinkSync(SETTINGS, MINE + "/to"); fs.linkSync(MINE + "/to", MINE + "/same"); fs.writeFileSync(MINE + "/same", "x")',
    'await fs.promises.writeFile(SETTINGS, "x")',
    'await (await fs.promises.open(SETTINGS, "w")).close()',
    'await new Promise((ok, no) => fs.writeFile(SETTINGS, "x", (e) => (e ? no(e) : ok())))',
    'await new Promise((ok, no) => fs.createWriteStream(SETTINGS).on("error", no).end("x", ok))',
  ]) {
    const r = p.run(`try { ${write} } catch (e) { process.stdout.write(String(e.code)); }`);
    assert.equal(r.stdout, "ETESTGUARD", `${write}\n${r.stderr}`);
    assert.equal(r.status, 1, write);
    assert.match(r.stderr, /test-guard: refused .*:\n\d+ \w+ .*theirs/);
    p.untouched();
  }
  // Nor of this Node.js: what is done to the new name is done to it.
  const node = p.run('fs.linkSync(process.execPath, MINE + "/node")');
  assert.match(node.stderr, /test-guard: refused .*:\n\d+ link /);
  assert.ok(!existsSync(join(p.mine, "node")));
});

// Fails if a path is judged by its words and not by where the system takes it: a link to what is
// not there yet, `..` after a link, a link inside a directory copied into; or if a link of the
// tests' own that leads out cannot be taken away.
test("a path is where it leads", (t) => {
  const p = place(t);
  symlinkSync(join(p.theirs, ".claude-accounts", "new.json"), join(p.mine, "dangling"));
  symlinkSync("dangling", join(p.mine, "again"));
  mkdirSync(join(p.theirs, ".claude-accounts", "deep"));
  symlinkSync(join(p.theirs, ".claude-accounts", "deep"), join(p.mine, "deep"));
  mkdirSync(join(p.mine, "from", "sub"), { recursive: true });
  writeFileSync(join(p.mine, "from", "sub", "f"), "x");
  mkdirSync(join(p.mine, "to"));
  symlinkSync(join(p.theirs, ".claude-accounts"), join(p.mine, "to", "sub"));
  for (const write of [
    'fs.writeFileSync(MINE + "/dangling", "x")',
    'fs.writeFileSync(MINE + "/again", "x")',
    'process.chdir(MINE); fs.writeFileSync("dangling", "x")',
    'fs.writeFileSync(MINE + "/deep/../new.json", "x")',
    'fs.mkdirSync(MINE + "/deep/../new")',
    'fs.cpSync(MINE + "/from", MINE + "/to", { recursive: true })',
    'await fs.promises.cp(MINE + "/from", MINE + "/to", { recursive: true })',
    'fs.writeFileSync(Uint8Array.from(Buffer.from(SETTINGS)), "x")',
  ]) {
    const r = p.run(`try { ${write} } catch (e) { process.stdout.write(String(e.code)); }`);
    assert.deepEqual([r.stdout, r.status], ["ETESTGUARD", 1], `${write}\n${r.stderr}`);
    assert.deepEqual(readdirSync(join(p.theirs, ".claude-accounts")).sort(), [
      "deep",
      "settings.json",
    ]);
  }
  const ok = p.run(
    'fs.unlinkSync(MINE + "/dangling"); fs.rmSync(MINE + "/again"); fs.rmSync(MINE + "/to", { recursive: true });',
  );
  assert.equal(ok.status, 0, ok.stderr);
  rmSync(join(p.theirs, ".claude-accounts", "deep"), { recursive: true });
  p.untouched();
});

// Fails if a write by a child is not refused, one given an environment of its own among them, or
// one by a child's child; or does not fail the run.
test("the same for the processes a test starts", (t) => {
  const p = place(t);
  const body = JSON.stringify('try { require("fs").writeFileSync(process.argv[1], "x") } catch {}');
  const node = JSON.stringify(process.execPath);
  for (const child of [
    `spawnSync(${node}, ["-e", ${body}, SETTINGS])`,
    `spawnSync(${node}, ["-e", ${body}, SETTINGS], { env: {} })`,
    `spawnSync("/bin/sh", ["-c", 'exec "$0" -e "$1" "$2"', ${node}, ${body}, SETTINGS], { env: {} })`,
    `await new Promise((ok) => execFile(${node}, ["-e", ${body}, SETTINGS], { env: {} }, ok))`,
    // The option taken out of, or replaced in, this process's own environment.
    `delete process.env.NODE_OPTIONS; spawnSync(${node}, ["-e", ${body}, SETTINGS])`,
    `process.env.NODE_OPTIONS = "--no-warnings"; await new Promise((ok) => execFile(${node}, ["-e", ${body}, SETTINGS], ok))`,
    `const { promisify } = await import("node:util"); await promisify(execFile)(${node}, ["-e", ${body}, SETTINGS], { env: {} })`,
  ]) {
    const r = p.run(child);
    p.untouched();
    assert.equal(r.status, 1, `${child}\n${r.stderr}`);
  }
});

// Fails if a host's program of this computer is started (by name or by path), or a stand-in in the
// tests' own directory is not.
test("a host's program: only a stand-in of the tests' own", (t) => {
  const p = place(t);
  const program = (dir: string) => {
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, "bin", "claude"), "#!/bin/sh\necho ran\n", { mode: 0o755 });
    return join(dir, "bin");
  };
  // In no temporary directory as far as the guard can tell: the stand-in's place is not allowed.
  const theirs = program(p.theirs);
  const mine = program(p.mine);
  const start = (file: string, path: string) =>
    p.run(
      `try { process.stdout.write(spawnSync(${JSON.stringify(file)}, [], { encoding: "utf8", env: { PATH: ${JSON.stringify(path)} } }).stdout); }
       catch (e) { process.stdout.write(String(e.code)); }`,
    );
  for (const [file, path] of [
    ["claude", `${theirs}:/usr/bin:/bin`],
    [join(theirs, "claude"), "/usr/bin:/bin"],
  ] as const) {
    const r = start(file, path);
    assert.deepEqual([r.stdout, r.status], ["ETESTGUARD", 1], r.stderr);
  }
  // Promisified, and by a link of the tests' own to it.
  symlinkSync(join(theirs, "claude"), join(p.mine, "claude"));
  for (const how of [
    `(await import("node:util")).promisify(execFile)("claude", [], { env: { PATH: ${JSON.stringify(theirs)} } })`,
    'execFile(MINE + "/claude", () => {})',
  ]) {
    const r = p.run(`try { await ${how}; } catch (e) { process.stdout.write(String(e.code)); }`);
    assert.deepEqual([r.stdout, r.status], ["ETESTGUARD", 1], `${how}\n${r.stderr}`);
  }
  const ok = start("claude", `${mine}:/usr/bin:/bin`);
  assert.deepEqual([ok.stdout, ok.status], ["ran\n", 0], ok.stderr);
});

// Fails if the guard is in the way of what tests do: read anything, write in their own directory.
test("reading, and writing in the temporary directory: as ever", (t) => {
  const p = place(t);
  const r = p.run(
    `fs.readFileSync(SETTINGS); fs.closeSync(fs.openSync(SETTINGS, "r")); fs.writeFileSync(MINE + "/b", "x");
     fs.renameSync(MINE + "/b", MINE + "/c"); process.stdout.write("ok");`,
  );
  assert.deepEqual([r.stdout, r.status], ["ok", 0], r.stderr);
  assert.ok(existsSync(join(p.mine, "c")));
});

// Fails if a test can read the environment of a process no test started (how an account in use is
// found), or not that of one it started.
test("another process's environment: only of those the tests started", async (t) => {
  const p = place(t);
  // Not below the run: a process beside it, as a session of the person's is.
  const beside = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], {
    env: { ...process.env, BL_GUARD_SECRET: "theirs" },
    stdio: "ignore",
  });
  t.after(() => beside.kill());
  const reader = new URL("../../packages/local/src/local/resident.ts", import.meta.url).href;
  const r = p.run(`
    const { platformEnvReader } = await import(${JSON.stringify(reader)});
    const { spawn } = await import("node:child_process");
    const read = platformEnvReader();
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { env: { BL_GUARD_OWN: "mine" }, stdio: "ignore" });
    await new Promise((ok) => setTimeout(ok, 500));
    const args = process.execPath + " -e setTimeout(() => {}, 20000)";
    const own = await read(child.pid, args);
    const other = await read(${beside.pid}, args);
    child.kill();
    process.stdout.write(JSON.stringify([own?.env.BL_GUARD_OWN ?? null, other?.env.BL_GUARD_SECRET ?? null, other]));
  `);
  assert.deepEqual(JSON.parse(r.stdout || "null"), ["mine", null, null], r.stderr);
  assert.equal(r.status, 0, r.stderr);
});

// Fails if promisify(execFile) no longer gives what it gave.
test("promisify(execFile): both outputs, and the error's", (t) => {
  const p = place(t);
  const r = p.run(`
    const { promisify } = await import("node:util");
    const ran = promisify(execFile)("/bin/sh", ["-c", "echo out; echo err >&2"]);
    const pid = typeof ran.child.pid;
    const bad = await promisify(execFile)("/bin/sh", ["-c", "echo half; exit 3"]).catch((e) => [e.code, e.stdout]);
    process.stdout.write(JSON.stringify([pid, await ran, bad]));
  `);
  assert.deepEqual(JSON.parse(r.stdout || "null"), [
    "number",
    { stdout: "out\n", stderr: "err\n" },
    [3, "half\n"],
  ]);
});

// Fails if a test file run without the guard goes on, nothing said.
test("without the guard: the tests' helpers refuse", () => {
  const helpers = new URL("../../packages/local/test/helpers.ts", import.meta.url).href;
  const r = spawnSync(
    "/bin/sh",
    [
      "-c",
      'unset NODE_OPTIONS; exec "$0" "$@"',
      process.execPath,
      "-e",
      `import(${JSON.stringify(helpers)})`,
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 1);
  assert.match(r.stderr, /the tests' guard is not loaded: run them with pnpm test/);
});
