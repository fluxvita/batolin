import assert from "node:assert/strict";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { mkdirSync, writeFileSync } from "node:fs";
import type { Socket } from "node:net";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { readAcceptRecord } from "../../src/hub/lan/accept-record.ts";
import { hubDir, hubStatus } from "../../src/hub/lan/control.ts";
import { Handover } from "../../src/hub/lan/handover.ts";
import { startLanHub } from "../../src/hub/lan/start.ts";
import {
  arrives,
  type Computer,
  computer,
  freePort,
  joinTo,
  newHubPlace,
  rulesHere,
  until,
} from "./lan-network.ts";
import { LOOPBACK_TOO } from "./lan-rig.ts";

// A LAN hub's hand-over whose connection goes in the middle of its last step, hub.transfer.commit
// (5.11): two computers on one machine (lan-network.ts), everything as a person runs it. The old
// hub runs in this process, and its connections are cut at that very moment: once it has taken
// the commit, before the answer is out; or as the commit comes, not taken. Then the same hand-over
// done, and the hub handed back.

type Cut = "the answer" | "the commit";

/** Cuts every connection of the hub at `port`, in this process, at its first commit: how often. */
function cutAtCommit(t: TestContext, port: number, cut: Cut): () => number {
  const open = new Set<Socket>();
  const opened = (m: unknown) => {
    const { socket } = m as { socket: Socket };
    if (socket.localPort === port) open.add(socket);
  };
  subscribe("net.server.socket", opened);
  let cuts = 0;
  const handle = Handover.prototype.handle;
  Handover.prototype.handle = function (this: Handover, ...args: Parameters<typeof handle>) {
    if (args[1] !== "hub.transfer.commit" || cuts > 0) return handle.apply(this, args);
    cuts += 1;
    try {
      if (cut === "the commit") throw new Error("lost on its way, in this test");
      return handle.apply(this, args);
    } finally {
      for (const s of open) s.destroy();
    }
  };
  t.after(() => {
    unsubscribe("net.server.socket", opened);
    Handover.prototype.handle = handle;
  });
  return () => cuts;
}

/** Whether `c` runs a hub that serves: running, and not handed over to another. */
async function serves(c: Computer): Promise<boolean> {
  let s = await hubStatus(hubDir(c.home));
  // Busy, it may not answer in time: asked again, for a while.
  for (let i = 0; i < 20 && s !== null && s.not_answering !== null; i++) {
    await new Promise((r) => setTimeout(r, 250));
    s = await hubStatus(hubDir(c.home));
  }
  return s?.running === true && s.moved_away?.state !== "moved";
}

/**
 * box's hub, handed over to laptop up to its accepting it (`accept`, `hub accept` there); the line
 * team on both, a seat on each. `cut`: the connection cut at the commit (cutAtCommit).
 */
async function handedOver(t: TestContext, cut: Cut | null) {
  const box = await computer(t, "box");
  const laptop = await computer(t, "laptop");
  mkdirSync(join(box.home, "lines", "team"), { recursive: true, mode: 0o700 });
  writeFileSync(join(box.home, "lines", "team", "rules.json"), '{"version": 1}\n', {
    mode: 0o600,
  });
  const port = await freePort();
  const started = await box.cli([
    "hub",
    "start",
    "--listen",
    `127.0.0.1:${port}`,
    "--admin",
    "julian",
    "--passphrase-file",
    box.passFile,
    "--same-user",
  ]);
  assert.equal(started.code, EXIT.ok, started.stderr);
  const cuts = cut === null ? () => 0 : cutAtCommit(t, port, cut);
  // The old hub in this process: only so does it take a new hub on loopback (lan-network.ts).
  assert.equal((await box.cli(["hub", "stop"])).code, EXIT.ok);
  const old = await startLanHub(hubDir(box.home), {
    log: () => {},
    addressCheck: LOOPBACK_TOO,
  });
  t.after(() => old.close());
  assert.ok(await box.connected(), `box: ${box.cloudState()}`);
  await joinTo(box, laptop, port, "laptop");
  const pass = (c: Computer) => ["--passphrase-file", c.passFile, "--timeout", "15"];
  const shared = await box.cli(["line", "share", "team", ...pass(box)]);
  assert.equal(shared.code, EXIT.ok, shared.stderr);
  const added = await laptop.cli(["device", "lines", "add", "team", ...pass(laptop)]);
  assert.equal(added.code, EXIT.ok, added.stderr);
  const dev = await box.seat("team", "dev");
  const ops = await laptop.seat("team", "ops");

  const handed = await box.cli(["hub", "handover", "laptop", "--passphrase-file", box.passFile]);
  assert.equal(handed.code, EXIT.ok, handed.stderr);
  const place = await newHubPlace();
  const at = place.address.includes(":") ? `[${place.address}]` : place.address;
  const accept = () =>
    laptop.cli([
      "hub",
      "accept",
      "--listen",
      `${at}:${place.port}`,
      "--same-user",
      "--passphrase-file",
      laptop.passFile,
    ]);
  return { box, laptop, cuts, dev, ops, accept };
}

/** box follows to laptop's hub and both are connected to it; then a message each way arrives. */
async function goesOn(
  o: Pick<Awaited<ReturnType<typeof handedOver>>, "box" | "laptop" | "dev" | "ops">,
  when: string,
): Promise<void> {
  const { box, laptop, dev, ops } = o;
  assert.ok(
    await until(
      () =>
        box.cloudFile()?.fingerprint === laptop.cloudFile()?.fingerprint &&
        box.cloudState() === "connected",
      60_000,
    ),
    `box follows: ${box.cloudState()}`,
  );
  assert.ok(await laptop.connected(60_000), `laptop: ${laptop.cloudState()}`);
  await rulesHere(box);
  await rulesHere(laptop);
  await dev.send("ops", `${when}, to ops`);
  await arrives(laptop, "ops", `${when}, to ops`);
  await ops.send("dev", `${when}, to dev`);
  await arrives(box, "dev", `${when}, to dev`);
}

describe("a hand-over whose connection goes at its commit (5.11)", () => {
  // Fails if hub accept, its connection cut at the commit, does not say so (exit 1, offline) and
  // keep the hand-over; both computers then serve as the hub, or the old one serves on though it
  // took the commit (or has let go though it did not); or hub accept run again, the same way, does
  // not finish it: laptop the hub at the next epoch, box following it, messages both ways.
  for (const cut of ["the answer", "the commit"] as const) {
    it(`${cut} lost: never two hubs; hub accept again finishes it`, {
      timeout: 180_000,
    }, async (t) => {
      const { box, laptop, cuts, dev, ops, accept } = await handedOver(t, cut);
      const first = await accept();
      assert.equal(cuts(), 1, `cut at the commit\n${first.stdout}${first.stderr}`);
      assert.equal(first.code, EXIT.error, first.stdout + first.stderr);
      assert.match(first.stderr, /offline: .*hub\.transfer\.commit/);
      const kept = readAcceptRecord(hubDir(laptop.home))?.stage;
      assert.ok(kept === "committing" || kept === "committed", `kept: ${kept}`);
      assert.equal(await serves(laptop), false, "laptop is not the hub yet");
      const away = (await hubStatus(hubDir(box.home)))?.moved_away?.state;
      assert.equal(away, cut === "the answer" ? "moved" : "moving", "the old hub");

      // At once, as the answer says: accept waits for the connection itself.
      const second = await accept();
      assert.equal(second.code, EXIT.ok, second.stdout + second.stderr);
      assert.equal(await serves(laptop), true, "laptop is the hub");
      assert.equal(await serves(box), false, "box is not");
      assert.equal(laptop.cloudFile()?.epoch, 2);
      await goesOn({ box, laptop, dev, ops }, "after");
      assert.deepEqual([box.seeks(), laptop.seeks()], [0, 0], "no hub looked for");
    });
  }
});

describe("a hub handed over, then back within its hub.moved's life (5.11)", () => {
  // box keeps its old hub for as long as its hub.moved lives (7 days), to tell the devices still
  // to come where the network went; until then it takes no hub back.
  //
  // Fails if hub accept on box is not refused as a hub already; or if, refused, anything has
  // changed: laptop's hub not serving, or frozen, its epoch another, box's record of the hand-over
  // gone, box off laptop's hub, or messages not getting through.
  it("refused on the computer it came from, and nothing changed", {
    timeout: 180_000,
  }, async (t) => {
    const o = await handedOver(t, null);
    const { box, laptop, accept } = o;
    const accepted = await accept();
    assert.equal(accepted.code, EXIT.ok, accepted.stdout + accepted.stderr);
    await goesOn(o, "handed over");

    const state = async (c: Computer) => {
      const s = await hubStatus(hubDir(c.home));
      return s === null
        ? null
        : { running: s.running, epoch: s.epoch, away: s.moved_away, here: s.handover };
    };
    const before = [await state(box), await state(laptop), box.cloudFile(), laptop.cloudFile()];
    // The hub's own device goes by the computer's name.
    const name = box.cloudFile()?.device_name as string;
    const handed = await laptop.cli([
      "hub",
      "handover",
      name,
      "--passphrase-file",
      laptop.passFile,
    ]);
    assert.equal(handed.code, EXIT.ok, handed.stdout + handed.stderr);
    const place = await newHubPlace();
    const at = place.address.includes(":") ? `[${place.address}]` : place.address;
    const refused = await box.cli([
      "hub",
      "accept",
      "--listen",
      `${at}:${place.port}`,
      "--same-user",
      "--passphrase-file",
      box.passFile,
    ]);
    assert.equal(refused.code, EXIT.error, refused.stdout + refused.stderr);
    assert.match(refused.stderr, /not_allowed: this machine is a hub already/);
    assert.deepEqual(
      [await state(box), await state(laptop), box.cloudFile(), laptop.cloudFile()],
      before,
      "as before",
    );
    assert.equal(await serves(laptop), true);
    await goesOn(o, "refused");
  });
});
