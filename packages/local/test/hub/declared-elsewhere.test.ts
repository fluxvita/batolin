import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { type Computer, computer, joinTo, rulesHere, until } from "./lan-network.ts";
import { freePort } from "./ports.ts";

// A seat declared on one computer whose name another of the user's holds (4.14 local.status
// `declared_elsewhere`, 5.0): which computer that is, as the hub said when it refused the name.
//
// Fails if a seat a person starts (run: manual) is told of without the computer's name, though the
// hub gave it, as one batolin starts is told of with it; or doctor does not say it.
it("which computer holds the name, for a seat of either kind", {
  timeout: 180_000,
}, async (t) => {
  const box = await computer(t, "box");
  const laptop = await computer(t, "laptop");
  const run = async (c: Computer, args: string[]) => {
    const r = await c.cli(args);
    assert.equal(r.code, EXIT.ok, `${c.name} ${args.join(" ")}: ${r.stderr}`);
  };
  const pass = (c: Computer) => ["--passphrase-file", c.passFile, "--timeout", "15"];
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
  await laptop.seat("team", "hand");
  await laptop.seat("team", "auto");

  const seat = (name: string, how: string) => ({
    line: "team",
    name,
    kind: "claude-code",
    run: how,
    start: { argv: ["claude"], cwd: "/tmp" },
  });
  writeFileSync(
    join(box.home, "config.json"),
    JSON.stringify({ version: 1, seats: [seat("hand", "manual"), seat("auto", "on_message")] }),
    { mode: 0o600 },
  );
  const elsewhere = async () =>
    ((await box.request("local.status")) as { declared_elsewhere: Record<string, unknown>[] })
      .declared_elsewhere;
  await until(async () => {
    const e = await elsewhere();
    return e.length === 2 && e.every((x) => x["device_name"] !== null);
  }, 15_000);
  assert.deepEqual(await elsewhere(), [
    { line: "team", seat: "hand", device_name: "laptop" },
    { line: "team", seat: "auto", device_name: "laptop" },
  ]);
  const said = (await box.cli(["doctor", "--json"])).stdout;
  assert.match(said, /seat hand on line team is declared here, but your device \\"laptop\\" holds/);
});
