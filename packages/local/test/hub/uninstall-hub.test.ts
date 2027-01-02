import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { hubGoes } from "../../src/cli/commands/uninstall.ts";
import {
  type HubStatus,
  hubDir,
  hubEnabled,
  hubStatus,
  initializeHub,
} from "../../src/hub/lan/control.ts";
import { writeHandedOver } from "../../src/hub/lan/handed-over.ts";
import { type Hub, readHub } from "../../src/hub/lan/hub-data.ts";
import { writeLastBackup } from "../../src/hub/lan/last-backup.ts";
import { processAlive } from "../../src/local/lock.ts";
import { Sandbox, writeFileSync } from "../helpers.ts";
import { confirmJwk } from "./confirm-jwk.ts";
import { computer, joinTo } from "./lan-network.ts";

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
    "joseph",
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
  // Fails if a person whose hub went to another computer is told that the network ends here, or to
  // hand it over first; or, while it is being handed over, that it is over already.
  it("a hub handed over: the network goes on, and is not said to end", (t) => {
    const sb = new Sandbox(t);
    const dir = hubDir(sb.home);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const away = (state: string, device_name: string | null = "mini") =>
      ({
        fingerprint: "F".repeat(43),
        moved_away: { ...{ device: "B".repeat(43), device_name, address: null }, state },
      }) as unknown as HubStatus;
    const moved = hubGoes(sb.home, away("moved"));
    assert.match(
      moved,
      /The network goes on with the hub on "mini"\. A computer that has not gone over yet no longer learns here where it went, and has to join again$/,
    );
    assert.doesNotMatch(moved, /ends|backup/);
    assert.ok(hubGoes(sb.home, away("moved", null)).includes("B".repeat(43)));
    assert.match(hubGoes(sb.home, away("moving")), /the network ends for good/);
    // Past its time: nothing but the record is left.
    writeHandedOver(dir, {
      ...{ network_id: "n", epoch: 2, at: 1, exp: 2 },
      to: { device_name: "mini", address: null, fingerprint: null },
    });
    assert.match(hubGoes(sb.home, null), /goes on with the hub on "mini"$/);
  });

  // Fails if a person is not told, before the question, that nothing brings the network back; if
  // they are told of a backup that does not; or if the only one goes with the directory without a
  // word.
  it("--purge-hub says whether a backup brings the network back", async (t) => {
    const sb = new Sandbox(t);
    const listen = { address: null, explicit: true, interface: null, network: null, gateway: null };
    initializeHub(sb.home, {
      ...{ port: 7443, listen, admin: "joseph" },
      device: { id: "A".repeat(43), name: "box", confirmKey: confirmJwk() },
    });
    const dir = hubDir(sb.home);
    const { fingerprint } = (readHub(dir) as Hub).file.certificate;
    const standing = (await hubStatus(dir)) as HubStatus;
    const goes = (s: HubStatus | null = standing) => hubGoes(sb.home, s);
    const at = "2026-01-02T10:00:00.000Z";
    assert.match(goes(), /ends for good, as there is no backup of it\. Every computer/);
    writeLastBackup(dir, { at, fingerprint });
    const back = (file = "that file") =>
      new RegExp(
        `ends here\\. It can be brought back from the backup made at 2026-01-0[123] \\d\\d:\\d\\d, as it was then, if you still have ${file} and its passphrase: batolin hub restore <file>$`,
      );
    assert.match(goes(), back());
    const [inside, outside] = [join(sb.home, "kept.backup"), join(dirname(sb.home), "kept.backup")];
    for (const path of [inside, outside]) writeFileSync(path, "");
    writeLastBackup(dir, { at, fingerprint, path: inside });
    assert.ok(
      goes().endsWith(
        `\n     the backup at ${inside} is in it, and goes too: copy it elsewhere first`,
      ),
    );
    writeLastBackup(dir, { at, fingerprint, path: outside });
    assert.ok(goes().includes(`if you still have that file (${outside}) and its passphrase`));
    rmSync(inside);
    writeLastBackup(dir, { at, fingerprint, path: inside });
    assert.match(goes(), back(), "moved away already");
    // Made before its certificate changed: it brings less back, and only where the file still is.
    const before = (path?: string) => {
      const said = { at, fingerprint: "B".repeat(43), ...(path === undefined ? {} : { path }) };
      writeLastBackup(dir, said);
      return goes();
    };
    const less =
      /is from before its certificate changed\. If you still have that file(.*) and its passphrase, it brings back accounts, lines and rules as they were then, and every computer has to join again\. To back it up now: batolin hub backup <file>/;
    assert.equal(less.exec(before())?.[1], "");
    assert.equal(less.exec(before(outside))?.[1], ` (${outside})`);
    assert.doesNotMatch(goes(), /goes too/);
    const gone = before(inside);
    assert.doesNotMatch(gone, less);
    assert.ok(
      gone.includes(`that file is not at ${inside} now: unless you have it elsewhere, nothing`),
    );
    writeFileSync(inside, "");
    assert.match(before(inside), less);
    assert.ok(
      goes().endsWith(
        `\n     the backup at ${inside} is in it, and goes too: copy it elsewhere first`,
      ),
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
      /this computer is the LAN hub: uninstalling it leaves every other computer without its hub/,
    );
    assert.match(done.stdout, /hand it over first: batolin hub handover <device>/);
    assert.match(done.stdout, /stop the LAN hub's process/);
    assert.match(done.stdout, /keep the data directory .*--purge-hub deletes it too/);
    assert.match(done.stdout, /^the LAN hub is stopped \(its data kept\)$/m);
    assert.doesNotMatch(done.stdout, /is deleted, for good|Lines that are on a hub go on/);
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

  // Fails if this computer is revoked on its own hub though both stay (#1291): the hub refuses it
  // for the administrator's last device, which made uninstall fail; with another device of the
  // administrator's it goes through, and the next start finds itself revoked. Or if its key or its
  // registration is not there for that start.
  it("--purge alone: not revoked on its own hub, whatever other devices there are", {
    timeout: 120_000,
  }, async (t) => {
    const { box, uninstall } = await hubComputer(t);
    const files = ["device-key.json", "cloud.json"].map((f) => join(box.home, f));
    const before = files.map((f) => readFileSync(f, "utf8"));
    const last = await uninstall(["--yes", "--purge", "--json"]);
    const result = JSON.parse(last.stdout.trim().split("\n").at(-1) as string);
    assert.equal(result.revoke, null, last.stdout);
    assert.doesNotMatch(last.stdout + last.stderr, /revoke this computer|not submitted/);
    assert.equal(last.code, EXIT.ok, last.stderr);
    assert.deepEqual(
      files.map((f) => readFileSync(f, "utf8")),
      before,
    );

    // Another device of the administrator's: nothing would hold the hub back.
    const again = await hubComputer(t);
    const laptop = await computer(t, "laptop");
    const port = Number(new URL(again.box.cloudFile()?.origin ?? "").port);
    await joinTo(again.box, laptop, port, "laptop");
    const forced = await again.uninstall(["--yes", "--purge", "--force"]);
    assert.doesNotMatch(forced.stdout + forced.stderr, /revoke this computer|WARNING/);
    const db = new DatabaseSync(join(hubDir(again.box.home), "control.db"), { readOnly: true });
    t.after(() => db.close());
    const asked = db.prepare("SELECT count(*) AS n FROM proposals WHERE kind = 'device.revoke'");
    assert.deepEqual({ ...asked.get() }, { n: 0 });
    // By number: the hub's own computer is there by this machine's name.
    const left = db.prepare("SELECT count(*) AS n FROM devices WHERE revoked_at IS NULL").get();
    assert.deepEqual({ ...left }, { n: 2 });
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
    // What the next step deletes is not said to stay.
    assert.match(done.stdout, /stop the LAN hub's process\n/);
    assert.doesNotMatch(done.stdout, /stays as it is|its data kept/);
    assert.match(done.stdout, /^the LAN hub is stopped$/m);
    assert.match(done.stdout, /2\. revoke this computer on its hub/, "as before");
    // Its own hub goes with it: no line goes on there.
    assert.match(done.stdout, /^With --purge, .* is deleted, for good/);
    assert.doesNotMatch(done.stdout, /Lines that are on a hub go on/);
    assert.equal(processAlive(pid), false, "the hub's process stopped");
    assert.equal(existsSync(box.home), false, "deleted");
  });
});
