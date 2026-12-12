// Who holds a cloud data directory (decision 0009: one cloud process per data directory). The
// lock is the local process's pid lock; whether a holder whose pid is alive still holds it is
// asked of the holder itself, at the address it recorded once it listened, never at the address
// in the newcomer's configuration. Each test makes the lock older than the 30 s after which
// that question decides.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { holderMac } from "@fluxvita/batolin/src/hub/process.ts";
import { ADDR_FILE, CloudStartError, startCloud } from "../src/cloud.ts";
import type { CloudConfig } from "../src/config.ts";

type T = { after: (fn: () => void | Promise<void>) => void };

const quiet = { log: () => {} };

async function prepared(t: T): Promise<CloudConfig & { dir: string }> {
  const parent = mkdtempSync(join(tmpdir(), "bl-cloud-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const config = {
    dataDir: join(parent, "data"),
    host: "127.0.0.1",
    port: 0,
    origin: "https://batolin.example.com",
    providers: [],
    admission: null,
    clientIpHeader: null,
  };
  const first = await startCloud(config, quiet);
  await first.close();
  return { ...config, dir: first.dataDir };
}

/** Makes the lock (and the recorded address) a minute old. */
function age(dir: string): void {
  const old = new Date(Date.now() - 60_000);
  utimesSync(join(dir, "cloud.pid"), old, old);
}

/** A live process that is not a cloud process; killed at the end. */
async function stranger(t: T): Promise<number> {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], {
    stdio: "ignore",
  });
  t.after(() => {
    child.kill("SIGKILL");
  });
  await new Promise((resolve) => child.once("spawn", resolve));
  return child.pid as number;
}

/** A pid that no process has any more. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await new Promise((resolve) => child.once("exit", resolve));
  return child.pid as number;
}

async function listening(t: T, server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

/** A lock held by `pid`, which recorded `addr` (or nothing). */
function plant(dir: string, pid: number, addr: object | null): void {
  writeFileSync(join(dir, "cloud.pid"), `${pid}\n`, { mode: 0o600 });
  if (addr !== null) writeFileSync(join(dir, ADDR_FILE), JSON.stringify(addr), { mode: 0o600 });
  age(dir);
}

const refused = (err: unknown) =>
  err instanceof CloudStartError && /another cloud process holds/.test(err.message);

// Fails if a newcomer asks the address in its own configuration: with another port, or port 0,
// it would not find the holder and would start beside it.
test("a live holder is not taken over, whatever port the newcomer is configured with", async (t) => {
  const config = await prepared(t);
  const holder = await startCloud(config, quiet);
  t.after(() => holder.close());
  age(holder.dataDir);
  for (const port of [0, holder.port + 1]) {
    await assert.rejects(startCloud({ ...config, port }, quiet), refused, `port ${port}`);
  }
  assert.equal(readFileSync(join(holder.dataDir, "cloud.pid"), "utf8"), `${process.pid}\n`);
  const res = await fetch(`http://127.0.0.1:${holder.port}/healthz`);
  assert.equal(res.status, 200);
});

// Fails if a lock whose process is gone is not taken over.
test("a holder whose process is gone is taken over", async (t) => {
  const config = await prepared(t);
  plant(config.dir, await deadPid(), null);
  const cloud = await startCloud(config, quiet);
  assert.equal(readFileSync(join(cloud.dataDir, "cloud.pid"), "utf8"), `${process.pid}\n`);
  await cloud.close();
});

// Fails if any service answering 200 at the recorded address (with that pid, and a MAC not under
// the recorded key; or the old answer's token where a key is recorded), or nothing recorded,
// keeps a lock whose pid now belongs to another process.
test("a reused pid is taken over: another answer, a wrong MAC, or nothing recorded", async (t) => {
  const config = await prepared(t);
  const pid = await stranger(t);
  const otherKey = "o".repeat(43);
  const other = createServer((req, res) => {
    const nonce = new URL(req.url ?? "/", "http://x").searchParams.get("nonce") ?? "";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, pid, mac: holderMac(otherKey, nonce, pid), token: "k" }));
  });
  const port = await listening(t, other);
  const recorded = { pid, host: "127.0.0.1", port, key: "r".repeat(43) };
  for (const addr of [recorded, { ...recorded, token: "k" }, null]) {
    plant(config.dir, pid, addr);
    const cloud = await startCloud(config, quiet);
    assert.equal(readFileSync(join(cloud.dataDir, "cloud.pid"), "utf8"), `${process.pid}\n`);
    await cloud.close();
  }
});

// Fails if a holder that is listening but slow to answer (a busy event loop) is taken over: the
// newcomer would then fail to listen and remove the lock it took, leaving the holder running
// with no lock at all.
test("a holder that does not answer in time is left alone, and its lock kept", async (t) => {
  const config = await prepared(t);
  const pid = await stranger(t);
  const silent = createServer(() => {
    // Never answers.
  });
  const port = await listening(t, silent);
  plant(config.dir, pid, { pid, host: "127.0.0.1", port, key: "r".repeat(43) });
  await assert.rejects(startCloud({ ...config, port }, quiet), refused);
  assert.equal(readFileSync(join(config.dir, "cloud.pid"), "utf8"), `${pid}\n`);
});

// Fails if a public deployment's process recorded by an earlier batolin (its address with a
// token, no key), still running and answering as it did, has its lock taken over during an
// upgrade; or a wrong token keeps it. For judging the lock only (to be removed in 0.3.0).
test("an earlier batolin's holder (its token) is still told apart", async (t) => {
  const config = await prepared(t);
  const pid = await stranger(t);
  const older = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, pid, token: "recorded" }));
  });
  const port = await listening(t, older);
  plant(config.dir, pid, { pid, host: "127.0.0.1", port, token: "recorded" });
  await assert.rejects(startCloud(config, quiet), refused);
  assert.equal(readFileSync(join(config.dir, "cloud.pid"), "utf8"), `${pid}\n`);
  plant(config.dir, pid, { pid, host: "127.0.0.1", port, token: "another" });
  const cloud = await startCloud(config, quiet);
  assert.equal(readFileSync(join(cloud.dataDir, "cloud.pid"), "utf8"), `${process.pid}\n`);
  await cloud.close();
});
