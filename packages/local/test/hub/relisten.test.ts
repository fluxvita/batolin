// `batolin hub start --listen` on a hub set up already (5.11 "地址与监听"): another address while
// stopped, refused while running, a bad address refused, the port kept unless given (this
// machine's own cloud.json following a new one), doctor quiet once it listens again. Its
// certificate, network id and epoch stay: what a device finding it at its new address goes by
// (5.11 "地址变了", cloud-link.test.ts's looks for the hub). Loopback only (127.0.0.1 and ::1),
// nothing multicast: a device whose origin is loopback never looks for its hub, so the finding
// itself is not run here.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { hubDir } from "../../src/hub/lan/control.ts";
import { readHub } from "../../src/hub/lan/hub-data.ts";
import { bindable, type Computer, computer, until } from "./lan-network.ts";

async function freePort(address: string): Promise<number> {
  for (let port = 20000 + Math.floor(Math.random() * 20000); ; port++) {
    if ((await bindable("127.0.0.1", port)) && (await bindable(address, port))) return port;
  }
}

async function run(c: Computer, argv: string[], code: number = EXIT.ok): Promise<string> {
  const r = await c.cli(argv);
  assert.equal(r.code, code, `${argv.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout + r.stderr;
}

/** box, its hub started on `listen`. */
async function boxOn(t: TestContext, listen: string): Promise<Computer> {
  const box = await computer(t, "box");
  await run(box, [
    "hub",
    "start",
    "--listen",
    listen,
    "--admin",
    "julian",
    "--passphrase-file",
    box.passFile,
    "--same-user",
  ]);
  assert.ok(await box.connected(30_000), box.cloudState());
  return box;
}

const v6 = () => bindable("::1", 0);

describe("hub start --listen on a hub set up already (5.11)", () => {
  // Fails if a stopped hub does not take another address given (explicit, the port kept, nothing
  // lost), or a running one is changed, or a bad address changes anything, or --admin is taken.
  it("stopped: another address; running, or a bad address: refused, nothing changed", {
    timeout: 120_000,
  }, async (t) => {
    if (!(await v6())) return t.skip("no ::1 here");
    const port = await freePort("::1");
    const box = await boxOn(t, `127.0.0.1:${port}`);
    const dir = hubDir(box.home);
    const before = readFileSync(join(dir, "hub.json"), "utf8");
    const was = readHub(dir)?.file;
    const running = await run(box, ["hub", "start", "--listen", "[::1]"], EXIT.error);
    assert.match(running, /the hub is running .*batolin hub stop first/);
    assert.equal(readFileSync(join(dir, "hub.json"), "utf8"), before, "running: unchanged");
    await run(box, ["hub", "start", "--admin", "maria"], EXIT.usage);
    await run(box, ["hub", "stop"]);
    await run(box, ["hub", "start", "--listen", "0.0.0.0"], EXIT.usage);
    assert.equal(readFileSync(join(dir, "hub.json"), "utf8"), before, "bad address: unchanged");
    // Recorded as lost before (an address gone): dropped by the new one.
    const hub = readHub(dir);
    assert.ok(hub !== null);
    writeFileSync(
      join(dir, "hub.json"),
      JSON.stringify({ ...hub.file, listen: { ...hub.file.listen, lost: "192.168.1.20" } }),
      { mode: 0o600 },
    );
    const started = await run(box, ["hub", "start", "--listen", "[::1]"]);
    assert.match(started, new RegExp(`listening on 127\\.0\\.0\\.1:${port}, \\[::1\\]:${port}`));
    const after = readHub(dir)?.file;
    assert.equal(after?.port, port, "the port kept");
    assert.deepEqual(after?.listen, {
      address: "::1",
      explicit: true,
      interface: null,
      network: null,
      gateway: null,
    });
    // What a device finding it at its new address goes by: unchanged.
    assert.equal(after?.certificate.fingerprint, was?.certificate.fingerprint);
    assert.equal(after?.network_id, was?.network_id);
    assert.equal(after?.epoch, was?.epoch);
    assert.ok(await box.connected(30_000), box.cloudState());
    const r = await box.cli(["doctor", "--json"]);
    const doctor = JSON.parse(r.stdout) as { checks: { code: string }[] };
    assert.ok(!doctor.checks.some((c) => c.code === "hub_lan_lost"), "doctor quiet again");
  });

  // Fails if a port given is not taken, or this machine's own cloud.json does not follow it (its
  // device would no longer reach its own hub).
  it("another port: taken; this machine's device follows", { timeout: 120_000 }, async (t) => {
    const port = await freePort("127.0.0.1");
    const box = await boxOn(t, `127.0.0.1:${port}`);
    await run(box, ["hub", "stop"]);
    const other = await freePort("127.0.0.1");
    await run(box, ["hub", "start", "--listen", `127.0.0.1:${other}`]);
    assert.equal(readHub(hubDir(box.home))?.file.port, other);
    assert.equal(box.cloudFile()?.origin, `https://127.0.0.1:${other}`);
    assert.ok(
      await until(() => box.cloudState() === "connected", 60_000),
      `box reaches its hub again: ${box.cloudState()}`,
    );
  });
});
