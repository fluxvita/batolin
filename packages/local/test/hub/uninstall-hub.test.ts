import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { hubGoes } from "../../src/cli/commands/uninstall.ts";
import { hubDir, hubEnabled, initializeHub } from "../../src/hub/lan/control.ts";
import { type Hub, readHub } from "../../src/hub/lan/hub-data.ts";
import { writeLastBackup } from "../../src/hub/lan/last-backup.ts";
import { processAlive } from "../../src/local/lock.ts";
import { Sandbox, writeFileSync } from "../helpers.ts";
import { confirmJwk } from "./confirm-jwk.ts";
import { computer } from "./lan-network.ts";

// batolin uninstall on a LAN hub's computer (4.13, 5.11): it says the computer is the hub and
// what uninstalling it means, recommends handing it over, stops the hub's process with the local
// process (its enabled mark kept), and keeps the hub's data unless --purge-hub. On loopback only.

/** box with its hub started (hub start's own process): box and the hub's pid. */
async function hubComputer(t: TestContext) {
  const box = await computer(t, "box");
  const started = await box.cli([
    "hub",
    "start",
    "--listen",
    "127.0.0.1:0",
    "--admin",
    "julian",
    "--passphrase-file",
    box.passFile,
    "--same-user",
  ]);
  assert.equal(started.code, EXIT.ok, started.stderr);
  const [pid] = box.hubPids();
  assert.ok(pid !== undefined && processAlive(pid), "the hub runs");
  // A home directory of the test's own (uninstall looks for accounts there): never the real one.
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-uhome-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const uninstall = (args: string[]) => box.cli(["uninstall", ...args], { env: { HOME: home } });
  return { box, pid: pid as number, uninstall };
}

describe("uninstall on a LAN hub's computer (5.11)", () => {
  // Fails if a person is not told, before the question, that nothing brings the network back; if
  // they are told of a backup that does not; or if the only one goes with the directory without a
  // word.
  it("--purge-hub says whether a backup brings the network back", (t) => {
    const sb = new Sandbox(t);
    const listen = { address: null, explicit: true, interface: null, network: null, gateway: null };
    initializeHub(sb.home, {
      ...{ port: 7443, listen, admin: "julian" },
      device: { id: "A".repeat(43), name: "box", confirmKey: confirmJwk() },
    });
    const dir = hubDir(sb.home);
    const { fingerprint } = (readHub(dir) as Hub).file.certificate;
    const at = "2026-01-02T10:00:00.000Z";
    assert.match(hubGoes(sb.home), /ends for good, as there is no backup of it\. Every device/);
    writeLastBackup(dir, { at, fingerprint });
    const back =
      /ends here\. It can be brought back from the backup made at 2026-01-0[123] \d\d:\d\d, as it was then: batolin hub restore <file>$/;
    assert.match(hubGoes(sb.home), back);
    const [inside, outside] = [join(sb.home, "kept.backup"), join(dirname(sb.home), "kept.backup")];
    for (const path of [inside, outside]) writeFileSync(path, "");
    writeLastBackup(dir, { at, fingerprint, path: inside });
    assert.ok(
      hubGoes(sb.home).endsWith(
        `\n     the backup at ${inside} is in it, and goes too: copy it elsewhere first`,
      ),
    );
    writeLastBackup(dir, { at, fingerprint, path: outside });
    assert.match(hubGoes(sb.home), back);
    rmSync(inside);
    writeLastBackup(dir, { at, fingerprint, path: inside });
    assert.match(hubGoes(sb.home), back, "moved away already");
    writeLastBackup(dir, { at, fingerprint: "B".repeat(43), path: outside });
    assert.match(
      hubGoes(sb.home),
      /for good, as the backups of it were made before its certificate/,
    );
  });

  // Fails if it does not say this computer is the hub (every other device losing its hub) and
  // recommend a hand-over, leaves the hub's process running, removes its enabled mark, or
  // deletes the hub's data with --purge alone.
  it("said, the hub stopped, its data kept with --purge alone", { timeout: 120_000 }, async (t) => {
    const { box, pid, uninstall } = await hubComputer(t);
    const done = await uninstall(["--yes", "--purge", "--force"]);
    assert.match(
      done.stdout,
      /this computer is the LAN hub: uninstalling it leaves every other device without its hub/,
    );
    assert.match(done.stdout, /hand it over first: batolin hub handover <device>/);
    assert.match(done.stdout, /stop the LAN hub's process/);
    assert.match(done.stdout, /keep the data directory .*--purge-hub deletes it too/);
    assert.equal(processAlive(pid), false, "the hub's process stopped");
    assert.ok(
      existsSync(join(hubDir(box.home), "hub.json")) || existsSync(hubDir(box.home)),
      "hub/ kept",
    );
    assert.ok(hubEnabled(hubDir(box.home)), "its enabled mark kept");
    assert.ok(existsSync(box.home), "the data directory kept");
    const json = await uninstall(["--yes", "--purge", "--force", "--json"]);
    const result = JSON.parse(json.stdout.trim().split("\n").at(-1) as string) as {
      hub: { stopped: boolean; kept: boolean } | null;
      data_dir: { deleted: boolean };
    };
    assert.deepEqual(result.hub, { stopped: true, kept: true });
    assert.equal(result.data_dir.deleted, false);
  });

  // Fails if --purge --purge-hub does not delete the data directory, the hub's data with it, once
  // the hub's process is stopped; or --purge-hub is taken without --purge.
  it("--purge --purge-hub: the hub stopped, everything deleted", {
    timeout: 120_000,
  }, async (t) => {
    const { box, pid, uninstall } = await hubComputer(t);
    const alone = await uninstall(["--yes", "--purge-hub"]);
    assert.equal(alone.code, EXIT.usage);
    assert.ok(processAlive(pid), "nothing done");
    const done = await uninstall(["--yes", "--purge", "--purge-hub", "--force"]);
    assert.match(
      done.stdout,
      /the LAN hub's data \(hub\/\) with it: the network ends for good, as there is no backup of it/,
    );
    assert.doesNotMatch(done.stdout, /takeover/);
    assert.equal(processAlive(pid), false, "the hub's process stopped");
    assert.equal(existsSync(box.home), false, "deleted");
  });
});
