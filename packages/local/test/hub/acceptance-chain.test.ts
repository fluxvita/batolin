import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { hubDir, hubStatus } from "../../src/hub/lan/control.ts";
import { type Computer, computer, lanHubPlace, until } from "./lan-network.ts";

// #188's acceptance chain: one account, three computers of a LAN network on one machine, used as
// a person uses them, through the command line and the local protocol only. The hub started on
// box; laptop and desk joined and approved on box; a line shared and the others added to it;
// seats sending to each other across devices; desk switched off while a message is sent to it;
// the hub handed over to laptop and taken over there; messages again; desk back, following the
// hand-over, its message there once.

/** `b` joins the hub at `port` as `name` of lan:julian, approved on `a` (device approve). */
async function joinTo(a: Computer, b: Computer, port: number, name: string): Promise<void> {
  const approvals: Promise<Record<string, unknown>>[] = [];
  const joined = await b.cli(
    [
      "device",
      "join",
      "--lan",
      `127.0.0.1:${port}`,
      "--account",
      "lan:julian",
      "--name",
      name,
      "--passphrase-file",
      b.passFile,
      "--timeout",
      "30",
      "--json",
    ],
    {
      onLine: (line) => {
        const f = JSON.parse(line) as Record<string, unknown>;
        if (f["state"] === "pending") approvals.push(a.approve(f["user_code"] as string));
      },
    },
  );
  assert.equal(joined.code, EXIT.ok, joined.stderr + joined.stdout);
  assert.deepEqual(
    (await Promise.all(approvals)).map((r) => r["state"]),
    ["confirmed"],
  );
  assert.ok(await b.connected(), `${name}: ${b.cloudState()}`);
}

/** Waits until `seat`'s queue on `c` holds `body`; its queue then. */
async function arrives(c: Computer, seat: string, body: string): Promise<string[]> {
  let queued: string[] = [];
  const ok = await until(async () => {
    queued = await c.queuedFor("team", seat);
    return queued.includes(body);
  }, 30_000);
  assert.ok(ok, `${c.name}'s ${seat} has "${body}" (it has ${JSON.stringify(queued)})`);
  return queued;
}

describe("#188's acceptance chain: one account, three computers (5.11)", () => {
  // Fails if any step a person takes breaks: hub start; device join --lan approved with device
  // approve; line share and device lines add, each confirmed on the spot; seats' messages both
  // ways between devices; hub handover and hub accept; messages both ways after; or a message
  // sent to a computer switched off through the hand-over not delivered there once it is back,
  // or delivered twice.
  it("start, join, share, send; hand over; send again; the one away gets it once", {
    timeout: 180_000,
  }, async (t) => {
    const box = await computer(t, "box");
    const laptop = await computer(t, "laptop");
    const desk = await computer(t, "desk");
    mkdirSync(join(box.home, "lines", "team"), { recursive: true, mode: 0o700 });
    writeFileSync(join(box.home, "lines", "team", "rules.json"), '{"version": 1}\n', {
      mode: 0o600,
    });

    // The hub on box; laptop and desk join, approved on box.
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
    assert.ok(await box.connected(), `box: ${box.cloudState()}`);
    const port = (await hubStatus(hubDir(box.home)))?.port as number;
    await joinTo(box, laptop, port, "laptop");
    await joinTo(box, desk, port, "desk");

    // The line: shared from box (it takes part from its creation), added on laptop and desk;
    // each confirmed on the spot with the passphrase file.
    const pass = (c: Computer) => ["--passphrase-file", c.passFile, "--timeout", "15"];
    const shared = await box.cli(["line", "share", "team", ...pass(box)]);
    assert.equal(shared.code, EXIT.ok, shared.stderr);
    for (const c of [laptop, desk]) {
      const added = await c.cli(["device", "lines", "add", "team", ...pass(c)]);
      assert.equal(added.code, EXIT.ok, `${c.name}: ${added.stderr}`);
    }

    // A seat on each computer; messages both ways across devices.
    const dev = await box.seat("team", "dev");
    const ops = await laptop.seat("team", "ops");
    await desk.seat("team", "qa");
    assert.equal((await dev.send("ops", "before, to ops"))["relayed"], true);
    await arrives(laptop, "ops", "before, to ops");
    await ops.send("dev", "before, to dev");
    await arrives(box, "dev", "before, to dev");

    // desk switched off; a message to its seat waits at the hub, delivered to no one.
    desk.stopLocal();
    assert.equal((await dev.send("qa", "while desk is off"))["relayed"], true);

    // The hand-over: confirmed on box (the administrator's) on the spot, taken over on laptop.
    const handed = await box.cli(["hub", "handover", "laptop", "--passphrase-file", box.passFile]);
    assert.equal(handed.code, EXIT.ok, `${handed.stderr}\n${handed.stdout}`);
    // A real hub process takes over a LAN address only (hub.transfer's check): this machine's.
    const place = await lanHubPlace();
    if (place === null) {
      t.skip("this machine has no LAN address for the new hub");
      return;
    }
    const listen = place.address;
    const accepted = await laptop.cli([
      "hub",
      "accept",
      "--listen",
      `${listen}:${place.port}`,
      "--same-user",
      "--passphrase-file",
      laptop.passFile,
    ]);
    assert.equal(accepted.code, EXIT.ok, accepted.stderr);
    assert.equal(laptop.hubPids().length, 1, "the new hub's pid noted on laptop");
    const moved = () => laptop.cloudFile()?.fingerprint;
    assert.ok(
      await until(
        () => box.cloudFile()?.fingerprint === moved() && box.cloudState() === "connected",
        60_000,
      ),
      `box follows the hand-over: ${box.cloudState()}`,
    );
    assert.ok(await laptop.connected(60_000), `laptop: ${laptop.cloudState()}`);

    // Messages both ways again, through the new hub.
    assert.equal((await dev.send("ops", "after, to ops"))["relayed"], true);
    await arrives(laptop, "ops", "after, to ops");
    await ops.send("dev", "after, to dev");
    await arrives(box, "dev", "after, to dev");

    // desk back: it follows the hand-over from the old hub and gets its message, once.
    await desk.startLocal();
    assert.ok(
      await until(
        () => desk.cloudFile()?.fingerprint === moved() && desk.cloudState() === "connected",
        60_000,
      ),
      `desk follows the hand-over: ${desk.cloudState()}`,
    );
    const queued = await arrives(desk, "qa", "while desk is off");
    assert.equal(queued.filter((b) => b === "while desk is off").length, 1, "once");
  });
});
