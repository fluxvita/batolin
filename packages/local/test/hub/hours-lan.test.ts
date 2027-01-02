import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { connect } from "../helpers.ts";
import { type Computer, computer, joinTo, rulesHere, until } from "./lan-network.ts";
import { freePort } from "./ports.ts";

// The hours in which a computer takes no work (0061), by the command line, on two computers of one
// person's with a hub on one of them.

async function pair(t: TestContext) {
  const box = await computer(t, "box");
  const laptop = await computer(t, "laptop");
  const run = async (c: Computer, args: string[]) => {
    const r = await c.cli(args);
    assert.equal(r.code, EXIT.ok, `${c.name} ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  const pass = (c: Computer) => ["--passphrase-file", c.passFile, "--timeout", "15"];
  const port = await freePort();
  await run(box, [
    ...["hub", "start", "--listen", `127.0.0.1:${port}`, "--admin", "joseph"],
    ...["--passphrase-file", box.passFile, "--same-user"],
  ]);
  assert.ok(await box.connected(30_000));
  await joinTo(box, laptop, port, "laptop");
  await run(box, ["line", "init", "team"]);
  await run(box, ["line", "share", "team", ...pass(box)]);
  await run(laptop, ["device", "lines", "add", "team", ...pass(laptop)]);
  await rulesHere(box);
  await rulesHere(laptop);
  return { box, laptop, run };
}

// Fails if what is set is not what is shown and written, or a mistake in the hours is taken; if a
// message to a computer that takes none is refused, or goes in; if it does not go in once the
// computer takes work; or if a hub on one's other computer is told until when.
it("set, shown, waited for, and over", { timeout: 180_000 }, async (t) => {
  const { box, laptop, run } = await pair(t);
  const dev = await laptop.seat("team", "dev");
  const orch = await box.seat("team", "orch");
  const config = () =>
    JSON.parse(readFileSync(join(laptop.home, "config.json"), "utf8")) as Record<string, unknown>;
  const before = config();
  const there = async () =>
    (JSON.parse(await run(box, ["status", "team", "--json"])) as Record<string, unknown>[]).find(
      (o) => o["seat"] === "dev",
    );
  assert.ok(await until(async () => (await there()) !== undefined, 20_000));
  assert.match(
    await run(laptop, ["hours"]),
    /^This computer takes work at any time\. To take none/,
  );
  for (const wrong of ["22-08", "25:00-08:00", "08:00-08:00"]) {
    assert.equal((await laptop.cli(["hours", "closed", wrong])).code, EXIT.usage, wrong);
  }
  const set = await run(laptop, [
    ...["hours", "closed", "22:00-08:00", "--days", "weekdays", "--own-seats"],
  ]);
  assert.match(set, /^Done\. .* goes together after 08:00\. When too many wait, .* are refused$/m);
  assert.match(
    set,
    /^Takes no work from Monday to Friday from 22:00 to 08:00, from your own seats/m,
  );
  const days = ["mon", "tue", "wed", "thu", "fri"];
  const kept = JSON.parse(await run(laptop, ["hours", "--json"])) as Record<string, unknown>;
  assert.deepEqual(kept["spans"], [{ days, from: "22:00", to: "08:00" }]);
  assert.equal(kept["own_seats"], true);
  // An earlier batolin refuses a configuration with a key it does not know (0061).
  assert.deepEqual(config(), before);
  const closed = await run(laptop, ["hours", "close", "--until", "2h"]);
  assert.match(closed, /^Takes no work from now on, until .*\. To take it sooner/);

  // The other computer sees that it takes none, and not until when: its hub is not known here to
  // be one's own.
  const seen = async () => (await there())?.["closed"] ?? null;
  assert.ok(await until(async () => (await seen()) !== null, 10_000));
  assert.deepEqual(await seen(), { until: null, others_only: false });
  assert.match(await run(box, ["status", "team"]), /dev .*takes no work now$/m);

  await orch.send("dev", "from orch");
  assert.ok(await until(async () => (await dev.queued()).length === 1, 10_000));
  assert.match(await run(laptop, ["queue", "team:dev"]), /closed: takes no work now; waits until /);
  assert.match(
    await run(laptop, ["status", "team"]),
    /^This computer takes no work now, until .*; 1 message waits\./m,
  );
  assert.match(await run(laptop, ["hours"]), /^Takes no work now, until .*\. 1 message waits$/m);

  assert.match(await run(laptop, ["hours", "open"]), /^Takes work now, until .*; then as usual$/m);
  assert.ok(await until(async () => (await seen()) === null, 10_000));
  const json = JSON.parse(await run(laptop, ["queue", "team:dev", "--json"]));
  assert.notEqual(json[0].stage, "closed");
  const all = ["00:00-12:00", "12:00-00:00"];
  for (const span of all) {
    await run(laptop, ["hours", "closed", span, "--add", "--seat", "team:dev", "--seat", "team:x"]);
  }
  assert.match(
    await run(laptop, ["hours", "open"]),
    /take no work yet: team:dev, team:x\. .*: batolin hours clear --seat team:dev --seat team:x$/m,
  );
  assert.match(await run(laptop, ["hours"]), /^Your other computers see that this one/m);
  await run(laptop, ["hours", "clear", "--seat", "team:dev", "--seat", "team:x"]);
  await run(laptop, ["hours", "clear"]);
  assert.match(await run(laptop, ["hours"]), /at any time/);
  assert.deepEqual(config(), before);
});

// Fails if a seat's own hours are set for the computer, --add writes over what was there, or a
// session can see or change any of it.
it("a seat's own, more than one span, and not by a session", { timeout: 60_000 }, async (t) => {
  const c = await computer(t, "alone");
  const run = async (args: string[]) => {
    const r = await c.cli(args);
    assert.equal(r.code, EXIT.ok, r.stderr);
    return r.stdout;
  };
  await run(["hours", "closed", "12:00-13:00", "--seat", "default:ci"]);
  await run([
    "hours",
    "closed",
    "9:30-10:00",
    "--days",
    "sun,mon",
    "--add",
    "--seat",
    "default:ci",
  ]);
  const { seats } = JSON.parse(await run(["hours", "--json"])) as {
    seats: { line: string; seat: string; spans: object[] }[];
  };
  assert.deepEqual(
    seats.map(({ line, seat, spans }) => ({ line, seat, spans })),
    [
      {
        ...{ line: "default", seat: "ci" },
        spans: [
          { days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], from: "12:00", to: "13:00" },
          { days: ["mon", "sun"], from: "09:30", to: "10:00" },
        ],
      },
    ],
  );
  assert.match(
    await run(["hours"]),
    /^default:ci takes no work every day from 12:00 to 13:00, and on Mondays, and Sundays from 09:30/m,
  );
  const both = await c.cli(["hours", "closed", "1:00-2:00", "--own-seats", "--seat", "default:ci"]);
  assert.equal(both.code, EXIT.usage);
  for (const wrong of [
    ["--sources", "--no-sources"],
    ["--sources", "--seat", "default:ci"],
    ["--no-sources", "--seat", "default:ci"],
  ]) {
    assert.equal((await c.cli(["hours", "closed", "1:00-2:00", ...wrong])).code, EXIT.usage);
  }
  // The sources' switch: what is said stays with --add, and goes with hours set anew or cleared.
  const held = async (...args: string[]) => {
    const h = JSON.parse(await run(["hours", ...args, "--json"])) as Record<string, unknown>;
    return [h["own_seats"], h["sources"]];
  };
  const [one, two] = ["1:00-2:00", "3:00-4:00"];
  assert.deepEqual(await held("closed", one, "--sources"), [false, true]);
  assert.deepEqual(await held("closed", two, "--add"), [false, true]);
  assert.deepEqual(await held("closed", one), [false, false]);
  assert.deepEqual(await held("closed", one, "--own-seats"), [true, true]);
  assert.deepEqual(await held("closed", one, "--own-seats", "--no-sources"), [true, false]);
  assert.deepEqual(await held("closed", two, "--add"), [true, false]);
  assert.deepEqual(await held("closed", one, "--sources"), [false, true]);
  assert.deepEqual(await held("clear"), [false, false]);
  const { credential } = (await c.request("seat.register", { name: "dev" })) as {
    credential: string;
  };
  const seat = await connect(c.home, {
    client: { kind: "test", version: "0.0.0-test" },
    credential,
  });
  t.after(() => seat.close());
  const ops: [string, object][] = [
    ["hours.get", {}],
    ["hours.set", { spans: [] }],
    ["hours.now", { state: "open" }],
  ];
  for (const [op, params] of ops) {
    await assert.rejects(seat.request(op, params as Record<string, unknown>), {
      code: "not_allowed",
    });
  }
});
