import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { hubDir } from "../../src/hub/lan/control.ts";
import { type Computer, computer, joinTo, until } from "./lan-network.ts";

const NONE = { taken: () => false, joined: () => false };

// A line that is `ops` on box and `home` on the hub, and so on laptop (0043): with a real hub, and as
// its commands are used.

// Fails if anything of the line does not get through: made on the hub by its name there, its seats,
// messages each way, their state, its rules, and laptop leaving it; if either name is to be seen on
// the other side; or if a line `home` of box's own is taken for it.
it("one line, two names: each computer by its own", { timeout: 120_000 }, async (t) => {
  const box = await computer(t, "box");
  const laptop = await computer(t, "laptop");
  const run = async (c: Computer, args: string[]) => {
    const r = await c.cli(args);
    assert.equal(r.code, EXIT.ok, `${c.name}: ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  const pass = (c: Computer) => ["--passphrase-file", c.passFile, "--timeout", "10"];
  await run(box, [
    ...["hub", "start", "--listen", "127.0.0.1:0", "--admin", "joseph", "--same-user"],
    ...["--passphrase-file", box.passFile],
  ]);
  assert.ok(await box.connected());
  await joinTo(box, laptop, Number(new URL(box.cloudFile()?.origin ?? "").port), "laptop");
  await run(box, ["line", "init", "ops"]);
  const orch = await box.seat("ops", "orch");
  const link = box.store().cloudLines.link() as string;
  box.store().hubSettings("").nameLine(link, { here: "ops", there: "home" }, NONE);
  await run(box, ["line", "share", "ops", ...pass(box)]);
  await run(laptop, ["device", "lines", "add", "home", ...pass(laptop)]);
  const dev = await laptop.seat("home", "dev");
  const lines = async (c: Computer) =>
    (JSON.parse(await run(c, ["device", "lines", "--json"])) as { lines: string[] }).lines;
  assert.deepEqual([await lines(box), await lines(laptop)], [["ops"], ["home"]]);

  const has = (seat: { queued(): Promise<string[]> }, body: string) =>
    until(async () => (await seat.queued()).includes(body));
  const seen = (c: Computer, line: string, seat: string) =>
    until(async () => (await run(c, ["status", line])).includes(seat));
  assert.ok(await seen(box, "ops", "dev"), "dev seen on box");
  assert.ok(await seen(laptop, "home", "orch"), "orch seen on laptop");
  await orch.send("dev", "from orch");
  assert.ok(await has(dev, "from orch"));
  await dev.send("orch", "from dev");
  assert.ok(await has(orch, "from dev"));
  await run(box, ["rules", "pull", "ops"]);
  await run(box, ["line", "describe", "ops", "--title", "Ours"]).catch(() => "");

  // A line of box's own that is called as the other is on the hub: never taken for it.
  await run(box, ["line", "init", "home"]);
  const own = await box.seat("home", "orch");
  await dev.send("orch", "once more");
  assert.ok(await has(orch, "once more"));
  assert.deepEqual(await own.queued(), []);
  assert.doesNotMatch(await run(box, ["status", "home"]), /dev/);

  const db = new DatabaseSync(join(hubDir(box.home), "control.db"), { readOnly: true });
  t.after(() => db.close());
  const there = db.prepare("SELECT name FROM lines").all() as { name: string }[];
  assert.deepEqual(
    there.map((l) => l.name),
    ["home"],
  );

  await run(box, ["device", "lines", "remove", "ops", ...pass(box)]);
  assert.deepEqual(await lines(box), []);
  assert.ok(await has(orch, "once more"), "what is here stays");
});

// Fails if a message of a line that is not let in, as its name is another line's here, is gone
// without a word once the next is acknowledged; if its sender is not told; or if what comes after it
// waits. (No command makes it so: a line on the hub is not given another name.)
it("not let in: the sender is told, and the rest goes on", { timeout: 120_000 }, async (t) => {
  const box = await computer(t, "box");
  const laptop = await computer(t, "laptop");
  const run = async (c: Computer, args: string[]) => {
    const r = await c.cli(args);
    assert.equal(r.code, EXIT.ok, `${c.name}: ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  const pass = (c: Computer) => ["--passphrase-file", c.passFile, "--timeout", "10"];
  await run(box, [
    ...["hub", "start", "--listen", "127.0.0.1:0", "--admin", "joseph", "--same-user"],
    ...["--passphrase-file", box.passFile],
  ]);
  assert.ok(await box.connected());
  await joinTo(box, laptop, Number(new URL(box.cloudFile()?.origin ?? "").port), "laptop");
  for (const line of ["aa", "bb"]) {
    await run(box, ["line", "init", line]);
    await run(box, ["line", "share", line, ...pass(box)]);
    await run(laptop, ["device", "lines", "add", line, ...pass(laptop)]);
  }
  const [from, other] = [await box.seat("aa", "from"), await box.seat("bb", "from")];
  const [a, b] = [await laptop.seat("aa", "to"), await laptop.seat("bb", "to")];
  for (const line of ["aa", "bb"]) {
    assert.ok(await until(async () => (await run(box, ["status", line])).includes("to ")));
  }
  const link = laptop.store().cloudLines.link() as string;
  laptop.store().hubSettings("").nameLine(link, { here: "aa", there: "cc" }, NONE);
  const sent = (await from.send("to", "not let in")) as { id: string };
  await other.send("to", "the next one");
  assert.ok(await until(async () => (await b.queued()).includes("the next one")));
  assert.deepEqual(await a.queued(), []);
  const told = () =>
    box
      .store()
      .events()
      .some((e) => e.type === "rejected" && e.message_id === sent.id);
  assert.ok(await until(told), "box is told");
});
