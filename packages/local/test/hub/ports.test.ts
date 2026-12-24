import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deadPid } from "../helpers.ts";
import { bindable, claimPort, freePort } from "./ports.ts";

// Fails if a port for a hub is given from the ephemeral range (where any listen(0) or outgoing
// connection running alongside may be given it before the hub listens: EADDRINUSE), or one that
// cannot be listened on now on every address asked.
test("freePort: below the ephemeral ranges, bindable now", async () => {
  for (let i = 0; i < 20; i++) {
    const port = await freePort("127.0.0.1");
    assert.ok(port >= 1024 && port < 32_768, String(port));
    assert.equal(await bindable("127.0.0.1", port), true);
  }
  // One taken is not given.
  const taken = createServer();
  const port = await freePort("127.0.0.1");
  await new Promise<void>((r) => taken.listen(port, "127.0.0.1", () => r()));
  try {
    assert.equal(await bindable("127.0.0.1", port), false);
  } finally {
    await new Promise((r) => taken.close(r));
  }
});

// Fails if a port one running process claimed is given to another, or to the same again; if one
// whose process is gone stays claimed, or its file stays; or if one that was not to be had leaves
// a claim behind.
test("a port claimed: no other's while its process runs", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-claims-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const other = process.ppid;
  assert.equal(claimPort(20_001, other, dir), true);
  assert.equal(claimPort(20_001, process.pid, dir), false);
  assert.deepEqual(readdirSync(dir), [`20001.${other}`], "nothing left of the one refused");
  assert.equal(claimPort(20_002, process.pid, dir), true, "another port");
  assert.equal(claimPort(20_002, process.pid, dir), false, "not twice");
  const gone = await deadPid();
  writeFileSync(join(dir, `20003.${gone}`), "");
  assert.equal(claimPort(20_003, process.pid, dir), true);
  assert.equal(existsSync(join(dir, `20003.${gone}`)), false);
});
