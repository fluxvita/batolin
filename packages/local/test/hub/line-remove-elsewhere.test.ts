import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { ENDING_KEEP_MS } from "../../src/local/line-removal.ts";
import { arrives, type Computer, computer, joinTo, rulesHere, until } from "./lan-network.ts";
import { freePort } from "./ports.ts";

// A line removed on one computer while the other is switched off (5.0 "line 被删除", decision
// 0047): a real hub, two computers of one account, with what each finds when it is on again.

const run = async (c: Computer, args: string[]) => {
  const r = await c.cli(args);
  assert.equal(r.code, EXIT.ok, `${c.name} ${args.join(" ")}: ${r.stderr}`);
};
const pass = (c: Computer) => ["--passphrase-file", c.passFile, "--timeout", "15"];

/** box's hub, `team` shared, dev on box, ops on laptop with a message each has had. */
async function network(t: TestContext) {
  const box = await computer(t, "box");
  const laptop = await computer(t, "laptop");
  const port = await freePort();
  const hub = ["hub", "start", "--listen", `127.0.0.1:${port}`, "--admin", "julian"];
  await run(box, [...hub, "--passphrase-file", box.passFile, "--same-user"]);
  assert.ok(await box.connected(30_000), `box: ${box.cloudState()}`);
  await joinTo(box, laptop, port, "laptop");
  await run(box, ["line", "init", "team"]);
  await run(box, ["line", "share", "team", ...pass(box)]);
  await run(laptop, ["device", "lines", "add", "team", ...pass(laptop)]);
  await rulesHere(box);
  await rulesHere(laptop);
  const dev = await box.seat("team", "dev");
  const ops = await laptop.seat("team", "ops");
  assert.equal((await dev.send("ops", "to ops"))["relayed"], true);
  await arrives(laptop, "ops", "to ops");
  const propose = async (kind: string, params: Record<string, unknown>) => {
    const made = (await box.request("cloud.propose", { kind, params })) as { proposal_id: string };
    await run(box, ["confirm", made.proposal_id, "--passphrase-file", box.passFile]);
    return made.proposal_id;
  };
  const removeOnBox = async () => {
    const proposal_id = await propose("line.remove", { line: "team" });
    await box.request("line.remove", { line: "team", proposal_id });
  };
  const ending = async (c: Computer) =>
    ((await c.request("local.status")) as { ending_lines: Record<string, unknown>[] }).ending_lines;
  return { box, laptop, ops, propose, removeOnBox, ending };
}

// Fails if the laptop, on again, is still on the line on the hub, has lost its seat or what waited
// for it, does not say that it ends, by whom and when, or cannot keep it; or if box says so too.
it("switched off meanwhile: goes on alone, seven days from when it is on again; kept", {
  timeout: 240_000,
}, async (t) => {
  const { box, laptop, removeOnBox, ending } = await network(t);
  laptop.stopLocal();
  await removeOnBox();
  const from = Date.now();
  await laptop.startLocal();
  assert.ok(await laptop.connected(60_000), `laptop: ${laptop.cloudState()}`);
  assert.ok(await until(async () => (await ending(laptop)).length === 1));
  const [e] = await ending(laptop);
  // The hub's own computer goes by the name it gave itself, not the test's.
  const devices = (await box.request("cloud.devices")) as { name: string }[];
  const boxName = devices.find((d) => d.name !== "laptop")?.name;
  assert.deepEqual([e?.["line"], e?.["by"]], ["team", boxName]);
  const left = Number(e?.["clears_at"]) - from;
  assert.ok(left >= ENDING_KEEP_MS && left < ENDING_KEEP_MS + 120_000, String(left));
  assert.ok((await laptop.queuedFor("team", "ops")).includes("to ops"));
  assert.deepEqual(await ending(box), []);
  await laptop.request("line.keep", { line: "team" });
  assert.deepEqual(await ending(laptop), []);
  assert.ok((await laptop.queuedFor("team", "ops")).includes("to ops"));
});

// Fails if a message the laptop could not send before the line was removed reaches the line made
// since under the same name; if its sender is not told; or if the new line is taken to end there.
it("made again under the name meanwhile: nothing old reaches the new line", {
  timeout: 240_000,
}, async (t) => {
  const { box, laptop, ops, propose, removeOnBox, ending } = await network(t);
  await run(box, ["hub", "stop"]);
  assert.ok(await until(() => laptop.cloudState() !== "connected"));
  await ops.send("dev", "for the old line");
  laptop.stopLocal();
  await run(box, ["hub", "start"]);
  assert.ok(await box.connected(60_000), `box: ${box.cloudState()}`);
  await removeOnBox();
  await run(box, ["line", "init", "team"]);
  await run(box, ["line", "share", "team", ...pass(box)]);
  await rulesHere(box);
  await box.seat("team", "dev");
  const devices = (await box.request("cloud.devices")) as { device: string; name: string }[];
  const device = devices.find((d) => d.name === "laptop")?.device;
  await propose("device.lines", { device, lines: ["team"], base: [] });

  await laptop.startLocal();
  assert.ok(await laptop.connected(60_000), `laptop: ${laptop.cloudState()}`);
  await rulesHere(laptop);
  // What is sent now does arrive: whatever was to be sent before it would have been by then.
  const again = await laptop.seat("team", "fresh");
  await again.send("dev", "for the new line");
  const got = await arrives(box, "dev", "for the new line");
  assert.deepEqual(got, ["for the new line"]);
  assert.deepEqual(await ending(laptop), []);
  const told = JSON.stringify(await laptop.queuedFor("team", "ops").catch(() => []));
  assert.match(told, /not sent/, `its sender is told: ${told}`);
});
