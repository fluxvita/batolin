import assert from "node:assert/strict";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it, type TestContext } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { type CloudFile, writeCloudFile } from "../../src/cloud/cloud-file.ts";
import { makeBackup, openBackup } from "../../src/hub/lan/backup.ts";
import { hubDir } from "../../src/hub/lan/control.ts";
import { type Hub, readHub, writeHubFile } from "../../src/hub/lan/hub-data.ts";
import { installRestored, restoreHub } from "../../src/hub/lan/restore.ts";
import { arrives, type Computer, computer, joinTo, rulesHere, until } from "./lan-network.ts";
import { freePort } from "./ports.ts";

// What the devices find once their hub is back from a backup (5.11, decision 0052): a real hub, two
// computers of one account. Everything is on 127.0.0.1 here, where a device does not look for its
// hub: the pin that hub.moved gives it is written instead.

const run = async (c: Computer, args: string[]) => {
  const r = await c.cli(args);
  assert.equal(r.code, EXIT.ok, `${c.name} ${args.join(" ")}: ${r.stderr}`);
};
const pass = (c: Computer) => ["--passphrase-file", c.passFile, "--timeout", "15"];

/** box's hub, `team` shared: dev on box, ops on laptop. `goBack`: the hub made again. */
async function network(t: TestContext) {
  const box = await computer(t, "box");
  const laptop = await computer(t, "laptop");
  const port = await freePort();
  const start = ["hub", "start", "--listen", `127.0.0.1:${port}`, "--admin", "julian"];
  await run(box, [...start, "--passphrase-file", box.passFile, "--same-user"]);
  assert.ok(await box.connected(30_000), `box: ${box.cloudState()}`);
  await joinTo(box, laptop, port, "laptop");
  await run(box, ["line", "init", "team"]);
  await run(box, ["line", "share", "team", ...pass(box)]);
  await rulesHere(box);
  await run(laptop, ["device", "lines", "add", "team", ...pass(laptop)]);
  await rulesHere(laptop);
  const dev = await box.seat("team", "dev");
  const ops = await laptop.seat("team", "ops");
  await dev.send("ops", "before");
  await arrives(laptop, "ops", "before");
  const dir = hubDir(box.home);
  const backup = openBackup(
    makeBackup(dir, "a passphrase of its own", null),
    "a passphrase of its own",
  );
  const stop = async () => {
    await run(box, ["hub", "stop"]);
    assert.ok(await until(() => [box, laptop].every((c) => c.cloudState() !== "connected")));
  };
  const goBack = async () => {
    const { listen } = (readHub(dir) as Hub).file;
    renameSync(dir, join(box.home, `hub.removed-${Date.now()}`));
    restoreHub(box.home, backup, { listen: { ...listen, address: "192.0.2.7" }, port });
    installRestored(box.home);
    const made = readHub(dir) as Hub;
    writeHubFile(dir, { ...made.file, listen });
    await run(box, ["hub", "start"]);
    for (const c of [box, laptop]) {
      writeCloudFile(c.home, {
        ...(c.cloudFile() as CloudFile),
        certificate: made.der.toString("base64url"),
        fingerprint: made.file.certificate.fingerprint,
        epoch: made.file.epoch,
      });
    }
  };
  const back = async () => {
    for (const c of [box, laptop]) assert.ok(await c.connected(60_000), c.cloudState());
  };
  /** Submitted and confirmed on box, whatever device it is about. */
  const propose = async (kind: string, params: Record<string, unknown>) => {
    const made = (await box.request("cloud.propose", { kind, params })) as { proposal_id: string };
    await run(box, ["confirm", made.proposal_id, "--passphrase-file", box.passFile]);
    return made.proposal_id;
  };
  const removeLine = async (line = "team") => {
    const proposal_id = await propose("line.remove", { line });
    await box.request("line.remove", { line, proposal_id });
  };
  /** What the hub has of `team`: the devices that take part in it, by name. */
  const takingPart = () => {
    const db = new DatabaseSync(join(dir, "control.db"), { readOnly: true, timeout: 5000 });
    try {
      return db
        .prepare(
          `SELECT d.name FROM device_lines l JOIN devices d ON d.id = l.device
           WHERE l.line = 'team' ORDER BY d.name = 'laptop'`,
        )
        .all()
        .map((r) => (r as { name: string }).name);
    } finally {
      db.close();
    }
  };
  return { box, laptop, dev, ops, stop, goBack, back, propose, removeLine, takingPart };
}

// Fails if a seat registered before the backup is not the same instance after the restore, or a
// message sent while the hub was away does not arrive, or one does not go each way afterwards.
it("the seats there were go on as they are; what waited arrives", {
  timeout: 240_000,
}, async (t) => {
  const { box, laptop, dev, ops, stop, goBack, back } = await network(t);
  await stop();
  await dev.send("ops", "while it was away, to ops");
  await ops.send("dev", "while it was away, to dev");
  await goBack();
  await back();
  await arrives(laptop, "ops", "while it was away, to ops");
  await arrives(box, "dev", "while it was away, to dev");
  await dev.send("ops", "after, to ops");
  await arrives(laptop, "ops", "after, to ops");
});

// Fails if a line removed since the backup is back on the computer that has cleared it, there or on
// the hub; if the laptop, which had not cleared it yet, does not take part again with its seat and
// what waits for it, or still ends it.
it("a line removed since: not back where it is gone, whole where it was not yet", {
  timeout: 240_000,
}, async (t) => {
  const { box, laptop, stop, goBack, back, removeLine, takingPart } = await network(t);
  const has = async (c: Computer) =>
    ((await c.request("line.list")) as { line: string }[]).some((l) => l.line === "team");
  const ending = async () =>
    ((await laptop.request("local.status")) as { ending_lines: unknown[] }).ending_lines.length;
  const wentBack = async () =>
    ((await laptop.request("local.status")) as { cloud: { hub_went_back_at: number | null } }).cloud
      .hub_went_back_at;
  assert.equal(takingPart().length, 2);
  assert.equal(await wentBack(), null);
  await removeLine();
  assert.ok(await until(async () => (await ending()) === 1));
  assert.equal(await has(box), false);
  await stop();
  await goBack();
  await back();
  assert.ok(await until(() => takingPart().join() === "laptop"), takingPart().join());
  assert.notEqual(await wentBack(), null);
  await rulesHere(laptop);
  assert.ok(await until(async () => (await ending()) === 0));
  assert.ok((await laptop.queuedFor("team", "ops")).includes("before"));
  assert.equal(await has(box), false);
  // For good: not at the next connection either.
  box.stopLocal();
  await box.startLocal();
  await back();
  assert.deepEqual([await has(box), takingPart()], [false, ["laptop"]]);
});

// Fails if a line made since the backup, and again after the restore, begins at a version below the
// one the laptop knew: put on it again from box while it is off, and removed before it is on, it
// would take the notice for an older removal, and keep the line for good without a word.
it("a line made since, again and removed: the laptop, off meanwhile, hears of it", {
  timeout: 240_000,
}, async (t) => {
  const { box, laptop, stop, goBack, back, propose, removeLine } = await network(t);
  const shared = async () => {
    await run(box, ["line", "share", "later", ...pass(box)]);
  };
  await run(box, ["line", "init", "later"]);
  await shared();
  await run(laptop, ["device", "lines", "add", "later", ...pass(laptop)]);
  assert.ok(
    await until(async () => {
      const l = (await laptop.request("line.list")) as { line: string; rules: { state: string } }[];
      return l.some((x) => x.line === "later" && x.rules.state !== "pending");
    }),
  );
  // Each raises the line's version, well past what one made anew comes to here.
  for (let i = 0; i < 12; i++) await laptop.seat("later", `s${i}`);
  await stop();
  await goBack();
  await back();
  const lines = async () =>
    ((await laptop.request("local.status")) as { cloud: { lines: { line: string }[] } }).cloud
      .lines;
  assert.ok(await until(async () => !(await lines()).some((l) => l.line === "later")));
  const id = (laptop.cloudFile() as CloudFile).device_id;
  laptop.stopLocal();
  await shared();
  await propose("device.lines", { device: id, lines: ["later", "team"], base: ["team"] });
  await removeLine("later");
  await laptop.startLocal();
  await back();
  const ending = async () =>
    ((await laptop.request("local.status")) as { ending_lines: { line: string }[] }).ending_lines;
  assert.ok(await until(async () => (await ending()).some((e) => e.line === "later")));
});
