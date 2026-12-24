import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { type CloudFile, writeCloudFile } from "../../src/cloud/cloud-file.ts";
import { hubDir, hubStatus, runningHub } from "../../src/hub/lan/control.ts";
import { setAsideDir } from "../../src/hub/lan/hand-back.ts";
import { readHub } from "../../src/hub/lan/hub-data.ts";
import { startLanHub } from "../../src/hub/lan/start.ts";
import {
  arrives,
  type Computer,
  computer,
  joinTo,
  newHubPlace,
  rulesHere,
  until,
} from "./lan-network.ts";
import { LOOPBACK_TOO } from "./lan-rig.ts";

// A LAN hub handed over and back within its hub.moved's life (5.11 "移回来"): three computers on
// one machine (lan-network.ts), everything as a person runs it. The hub that hands over runs in
// this process (only so does it take a new hub on loopback); the one that is stopped and set
// aside is its real process.

const at = (p: { address: string; port: number }) =>
  `${p.address.includes(":") ? `[${p.address}]` : p.address}:${p.port}`;

/** `c`'s hub run in this process from now on, until the test ends or `stop`. */
async function here(t: TestContext, c: Computer): Promise<() => Promise<void>> {
  assert.equal((await c.cli(["hub", "stop"])).code, EXIT.ok);
  const hub = await startLanHub(hubDir(c.home), { log: () => {}, addressCheck: LOOPBACK_TOO });
  let closed = false;
  const stop = async () => {
    if (!closed) await hub.close();
    closed = true;
  };
  t.after(stop);
  assert.ok(await c.connected(60_000), `${c.name}: ${c.cloudState()}`);
  return stop;
}

/** The hub handed over from `from` to `to`, which takes it at `place`. */
async function handOver(from: Computer, to: Computer, place: { address: string; port: number }) {
  const name = to.cloudFile()?.device_name as string;
  const handed = await from.cli(["hub", "handover", name, "--passphrase-file", from.passFile]);
  assert.equal(handed.code, EXIT.ok, handed.stdout + handed.stderr);
  return to.cli([
    "hub",
    "accept",
    "--listen",
    at(place),
    "--same-user",
    "--passphrase-file",
    to.passFile,
  ]);
}

const follows = async (c: Computer, hub: Computer) =>
  assert.ok(
    await until(
      () =>
        c.cloudFile()?.fingerprint === hub.cloudFile()?.fingerprint &&
        c.cloudState() === "connected",
      40_000,
    ),
    `${c.name} follows: ${c.cloudState()}`,
  );

// Fails if box does not take its hub back at the very address and port it had, its old hub still
// listening there; if that old hub, or its key, is left; if the epoch is not one more each time;
// if accept does not say that tablet is yet to come; or if tablet, off through both hand-overs
// and pinning box's first certificate at that same address, does not come back by itself, with
// what was sent to it meanwhile.
it("handed back at once: the device that was off all along comes back by itself", {
  timeout: 240_000,
}, async (t) => {
  const boxAt = await newHubPlace();
  const box = await computer(t, "box");
  const laptop = await computer(t, "laptop");
  // box's address as tablet has it: by a name, since a device never looks for a hub it has at a
  // loopback address (its own machine's).
  const named = `https://localhost:${boxAt.port}`;
  const tablet = await computer(t, "tablet", {
    addressCheck: (a) => (a === named ? null : LOOPBACK_TOO(a)),
    // Its look for the hub finds what box's advertises (mDNS stood in for).
    discover: async () => {
      const hub = readHub(hubDir(box.home));
      if (hub === null) return [];
      const { network_id: networkId, certificate } = hub.file;
      const fingerprint10 = certificate.fingerprint.slice(0, 10);
      return [{ address: "localhost", port: boxAt.port, networkId, fingerprint10 }];
    },
  });
  mkdirSync(join(box.home, "lines", "team"), { recursive: true, mode: 0o700 });
  writeFileSync(join(box.home, "lines", "team", "rules.json"), '{"version": 1}\n', {
    mode: 0o600,
  });
  const started = await box.cli([
    "hub",
    "start",
    "--listen",
    at(boxAt),
    "--admin",
    "julian",
    "--passphrase-file",
    box.passFile,
    "--same-user",
  ]);
  assert.equal(started.code, EXIT.ok, started.stderr);
  const stopFirst = await here(t, box);
  await joinTo(box, laptop, boxAt.port, "laptop");
  await joinTo(box, tablet, boxAt.port, "tablet");
  const pass = (c: Computer) => ["--passphrase-file", c.passFile, "--timeout", "15"];
  const shared = await box.cli(["line", "share", "team", ...pass(box)]);
  assert.equal(shared.code, EXIT.ok, shared.stderr);
  for (const c of [laptop, tablet]) {
    const added = await c.cli(["device", "lines", "add", "team", ...pass(c)]);
    assert.equal(added.code, EXIT.ok, added.stderr);
    await rulesHere(c);
  }
  await tablet.seat("team", "docs");
  const ops = await laptop.seat("team", "ops");
  const first = tablet.cloudFile()?.fingerprint;

  tablet.stopLocal();
  writeCloudFile(tablet.home, { ...(tablet.cloudFile() as CloudFile), origin: named });
  await ops.send("docs", "while tablet was off");
  const taken = await handOver(box, laptop, await newHubPlace());
  assert.equal(taken.code, EXIT.ok, taken.stdout + taken.stderr);
  await follows(box, laptop);
  // box's old hub as its own process: it tells devices where the network went, on box's port.
  await stopFirst();
  const again = await box.cli(["hub", "start"]);
  assert.equal(again.code, EXIT.ok, again.stdout + again.stderr);
  const old = await runningHub(hubDir(box.home));
  assert.notEqual(old, null);

  await here(t, laptop);
  await follows(box, laptop);
  const back = await handOver(laptop, box, boxAt);
  assert.equal(back.code, EXIT.ok, back.stdout + back.stderr);
  // Which device has yet to come is said; not laptop, which followed.
  assert.match(back.stdout, /not seen since the hub went from here: tablet\. /);
  const now = await hubStatus(hubDir(box.home));
  assert.deepEqual([now?.running, now?.epoch, now?.moved_away ?? null], [true, 3, null]);
  assert.notEqual(now?.pid, old);
  assert.equal(existsSync(setAsideDir(box.home)), false, "the old hub, and its key, are gone");
  await follows(laptop, box);

  assert.equal(tablet.cloudFile()?.fingerprint, first, "tablet pins box's first certificate");
  await tablet.startLocal();
  assert.ok(
    await until(() => tablet.cloudFile()?.fingerprint === box.cloudFile()?.fingerprint, 40_000),
    `tablet pins box's new certificate: ${tablet.cloudState()}`,
  );
  assert.deepEqual([tablet.cloudFile()?.epoch, tablet.cloudFile()?.origin], [3, named]);
  // The name was a stand-in: a hub is connected to at its address only.
  tablet.stopLocal();
  writeCloudFile(tablet.home, {
    ...(tablet.cloudFile() as CloudFile),
    origin: `https://${at(boxAt)}`,
  });
  await tablet.startLocal();
  await follows(tablet, box);
  await rulesHere(tablet);
  await arrives(tablet, "docs", "while tablet was off");
  await ops.send("docs", "after");
  await arrives(tablet, "docs", "after");
});
