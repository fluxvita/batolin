// The cloud process's skeleton (decision 0009): it starts and answers its health check, holds
// its data directory alone, and refuses to start on a database newer than this code or a
// database setting that does not read back.

import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { testHooks } from "@fluxvita/batolin/src/home.ts";
import { holderMac } from "@fluxvita/batolin/src/hub/process.ts";
import { StoreError, sqliteFaults } from "@fluxvita/batolin/src/sqlite.ts";
import { ADDR_FILE, type Cloud, CloudStartError, HEALTH_PATH, startCloud } from "../src/cloud.ts";
import type { CloudConfig } from "../src/config.ts";
import { CONTROL_MIGRATIONS, RELAY_MIGRATIONS } from "../src/storage.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

/** A fresh parent directory; the data directory inside it does not exist yet. */
function sandbox(t: { after: (fn: () => void) => void }): CloudConfig {
  const parent = mkdtempSync(join(tmpdir(), "bl-cloud-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  return {
    dataDir: join(parent, "data"),
    host: "127.0.0.1",
    port: 0,
    origin: "https://batolin.example.com",
    providers: [],
    admission: null,
    clientIpHeader: null,
  };
}

const quiet = { log: () => {} };

/**
 * Runs the command line with `file`; killed after `ms` if still running (a second process that
 * was not refused keeps serving), and on the test's end.
 */
function runMain(
  t: { after: (fn: () => void) => void },
  file: string,
): { child: ChildProcess; stderr: () => string; exit: (ms: number) => Promise<number | null> } {
  const child = spawn(process.execPath, [MAIN, "--config", file], { stdio: "pipe" });
  t.after(() => child.kill("SIGKILL"));
  let stderr = "";
  child.stderr?.on("data", (c) => {
    stderr += c;
  });
  const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
  return {
    child,
    stderr: () => stderr,
    exit: (ms) => {
      const timer = setTimeout(() => child.kill("SIGKILL"), ms);
      return exited.finally(() => clearTimeout(timer));
    },
  };
}

async function get(cloud: Cloud, path: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`http://127.0.0.1:${cloud.port}${path}`);
  return { status: res.status, body: await res.json() };
}

function pragma(db: DatabaseSync, name: string): unknown {
  return Object.values(db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown>)[0];
}

test("starts, answers the health check, and holds two databases set up as the local store", async (t) => {
  const config = sandbox(t);
  const cloud = await startCloud(config, quiet);
  try {
    // To anyone: {ok} alone (no pid, nothing to tell the holder by: #156).
    const health = await get(cloud, HEALTH_PATH);
    assert.equal(health.status, 200);
    assert.deepEqual(health.body, { ok: true });
    assert.deepEqual(await get(cloud, "/nothing-here"), {
      status: 404,
      body: { error: "not_found" },
    });
    const addr = JSON.parse(readFileSync(join(cloud.dataDir, ADDR_FILE), "utf8"));
    assert.deepEqual(Object.keys(addr).sort(), ["host", "key", "pid", "port"]);
    assert.deepEqual(
      { pid: addr.pid, host: addr.host, port: addr.port },
      { pid: process.pid, host: "127.0.0.1", port: cloud.port },
    );
    assert.match(addr.key, /^[A-Za-z0-9_-]{43}$/);
    // Asked with a nonce: the pid and the nonce's MAC under the recorded key, never the key.
    const nonce = "n".repeat(43);
    const challenged = await get(cloud, `${HEALTH_PATH}?nonce=${nonce}`);
    assert.deepEqual(challenged.body, {
      ok: true,
      pid: process.pid,
      mac: holderMac(addr.key, nonce, process.pid),
    });
    assert.doesNotMatch(JSON.stringify(challenged.body), new RegExp(addr.key));
    for (const [db, migrations] of [
      [cloud.stores.control, CONTROL_MIGRATIONS],
      [cloud.stores.relay, RELAY_MIGRATIONS],
    ] as const) {
      assert.equal(pragma(db, "journal_mode"), "wal");
      assert.equal(pragma(db, "synchronous"), 2);
      assert.equal(pragma(db, "user_version"), migrations.length);
    }
    for (const f of ["control.db", "relay.db", "cloud.pid"]) {
      assert.ok(existsSync(join(cloud.dataDir, f)), f);
    }
  } finally {
    await cloud.close();
  }
  assert.ok(!existsSync(join(cloud.dataDir, "cloud.pid")), "the lock is released on close");
  assert.ok(!existsSync(join(cloud.dataDir, ADDR_FILE)), "the address is removed on close");
  assert.ok(!existsSync(join(cloud.dataDir, "control.db-wal")), "control.db is closed");
  // Started again on the same directory: the databases are reopened, not refused.
  const again = await startCloud(config, quiet);
  await again.close();
});

// Fails if a request line that is not an address makes the process throw (and exit) instead of
// answering 400, or a JSON answer lacks the headers every answer carries.
test("a malformed request is answered 400; the process goes on", async (t) => {
  const config = sandbox(t);
  const cloud = await startCloud(config, quiet);
  try {
    const answer = await new Promise<string>((resolve, reject) => {
      const socket = connect(cloud.port, "127.0.0.1", () => {
        socket.write("GET http://[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
      });
      let data = "";
      socket.on("data", (c) => {
        data += c;
      });
      socket.on("end", () => resolve(data));
      socket.on("error", reject);
    });
    assert.match(answer, /^HTTP\/1\.1 400/);
    const res = await fetch(`http://127.0.0.1:${cloud.port}/nothing-here`);
    assert.equal(res.status, 404, "still serving");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  } finally {
    await cloud.close();
  }
});

// Fails if a second cloud process on the same data directory is not refused, or if it touches
// anything (the first one keeps serving).
test("a second cloud process on the same data directory is refused", async (t) => {
  const config = sandbox(t);
  const cloud = await startCloud(config, quiet);
  try {
    await assert.rejects(startCloud(config, quiet), (err: unknown) => {
      return err instanceof CloudStartError && /another cloud process holds/.test(err.message);
    });
    // As its own process, through the command line.
    const file = join(cloud.dataDir, "..", "cloud.json");
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        data_dir: config.dataDir,
        listen: { host: "127.0.0.1", port: 0 },
        origin: "https://batolin.example.com",
        providers: [],
      }),
    );
    const second = runMain(t, file);
    assert.equal(await second.exit(10_000), 1, second.stderr());
    assert.match(second.stderr(), /refusing to start: another cloud process holds .*cloud\.pid/);
    assert.equal((await get(cloud, HEALTH_PATH)).status, 200);
  } finally {
    await cloud.close();
  }
});

// Fails if a database written by a newer version is opened (and possibly damaged) instead of
// refused, or if the refusal leaves the lock held.
test("a database newer than this code is refused, and nothing is left held", async (t) => {
  for (const [name, migrations] of [
    ["control.db", CONTROL_MIGRATIONS],
    ["relay.db", RELAY_MIGRATIONS],
  ] as const) {
    const config = sandbox(t);
    const first = await startCloud(config, quiet);
    await first.close();
    const newer = migrations.length + 1;
    const db = new DatabaseSync(join(first.dataDir, name));
    db.exec(`PRAGMA user_version = ${newer}`);
    db.close();
    await assert.rejects(startCloud(config, quiet), (err: unknown) => {
      return (
        err instanceof StoreError &&
        err.message.includes(name) &&
        err.message.includes(
          `schema version ${newer}, newer than this batolin knows (${migrations.length})`,
        )
      );
    });
    assert.ok(!existsSync(join(first.dataDir, "cloud.pid")), `${name}: the lock is released`);
    // The database opened before the refused one is closed again (its WAL goes on close).
    assert.ok(!existsSync(join(first.dataDir, "control.db-wal")), `${name}: control.db closed`);
  }
});

// Fails if a database whose settings do not read back as set (journal_mode, synchronous) is
// used anyway.
test("a setting that does not read back is refused", async (t) => {
  for (const [name, wrong] of [
    ["journal_mode", "delete"],
    ["synchronous", 1],
  ] as const) {
    const config = sandbox(t);
    sqliteFaults.readBack = (n, value) => (n === name ? wrong : value);
    try {
      await assert.rejects(startCloud(config, quiet), (err: unknown) => {
        return err instanceof StoreError && err.message.startsWith(`PRAGMA ${name} is`);
      });
    } finally {
      sqliteFaults.readBack = null;
    }
    assert.ok(!existsSync(join(config.dataDir, "cloud.pid")), `${name}: the lock is released`);
  }
});

test("the data directory is checked as the local one: a group-readable one is refused", async (t) => {
  const config = sandbox(t);
  mkdirSync(config.dataDir);
  chmodSync(config.dataDir, 0o750);
  await assert.rejects(startCloud(config, quiet), /has mode 0750/);
});

// Fails if the cloud's data directory is held to the local socket's path limit: it has no socket.
test("a data directory too long for the local socket is accepted", async (t) => {
  const config = sandbox(t);
  const long = { ...config, dataDir: join(config.dataDir, "..", "d".repeat(120)) };
  const cloud = await startCloud(long, quiet);
  await cloud.close();
});

// Fails if the cloud's data directory skips the checks above it: an ancestor anyone can write
// to (no sticky bit), or a filesystem that does not decide permissions by owner.
test("the directories above the data directory and its filesystem are checked", async (t) => {
  const config = sandbox(t);
  const open = join(config.dataDir, "..", "open");
  mkdirSync(open);
  chmodSync(open, 0o777);
  const existing = join(config.dataDir, "..", "existing");
  mkdirSync(existing, { mode: 0o700 });
  // A data directory still to be created, and one that exists: two paths through the check.
  for (const dataDir of [join(open, "new"), join(open, "old")]) {
    if (dataDir.endsWith("old")) mkdirSync(dataDir, { mode: 0o700 });
    await assert.rejects(
      startCloud({ ...config, dataDir }, quiet),
      /above the data directory, has mode 0777/,
      dataDir,
    );
  }
  assert.ok(!existsSync(join(open, "new")), "refused before the data directory is created");
  testHooks.fileSystemProblem = () => "a filesystem without owners (test)";
  try {
    for (const dataDir of [config.dataDir, existing]) {
      await assert.rejects(
        startCloud({ ...config, dataDir }, quiet),
        /is on a filesystem without owners \(test\)/,
        dataDir,
      );
    }
    assert.ok(!existsSync(config.dataDir), "refused before the data directory is created");
  } finally {
    testHooks.fileSystemProblem = null;
  }
});

// Fails if a refusal to listen (the port is taken) leaves the lock held or a database open.
test("an address that cannot be listened on is refused, and nothing is left held", async (t) => {
  const config = sandbox(t);
  const taken = createServer();
  await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
  t.after(() => taken.close());
  const port = (taken.address() as AddressInfo).port;
  await assert.rejects(startCloud({ ...config, port }, quiet), (err: unknown) => {
    return err instanceof CloudStartError && /cannot listen on 127\.0\.0\.1:\d+/.test(err.message);
  });
  for (const f of ["cloud.pid", ADDR_FILE, "control.db-wal", "relay.db-wal"]) {
    assert.ok(!existsSync(join(config.dataDir, f)), f);
  }
});

test("the command line: starts from its configuration file and stops on SIGTERM", async (t) => {
  const config = sandbox(t);
  const file = join(config.dataDir, "..", "cloud.json");
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      data_dir: config.dataDir,
      listen: { host: "127.0.0.1", port: 0 },
      origin: "https://batolin.example.com",
      providers: [],
    }),
  );
  const run = runMain(t, file);
  const port = await new Promise<number>((resolve, reject) => {
    run.child.stderr?.on("data", () => {
      const m = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(run.stderr());
      if (m) resolve(Number(m[1]));
    });
    run.child.once("exit", () => reject(new Error(`exited: ${run.stderr()}`)));
  });
  const res = await fetch(`http://127.0.0.1:${port}${HEALTH_PATH}`);
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { ok: unknown }).ok, true);
  const exited = run.exit(10_000);
  run.child.kill("SIGTERM");
  assert.equal(await exited, 0, run.stderr());
  assert.ok(!existsSync(join(config.dataDir, "cloud.pid")));
});
